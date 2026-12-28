package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/matches"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

// Config controls optional API route groups and security settings.
type Config struct {
	Auth           *auth.Service
	RefreshTTL     time.Duration
	CookieSecure   bool
	AllowedOrigins []string
	RateLimits     auth.RateLimitConfig
	OAuthMock      *auth.MockGitHub
	// Matches persists game-reported match records and serves player stats.
	Matches *matches.Service

	// ServersGameURL is the internal game service base URL (e.g.
	// http://game:8081). GET /api/servers proxies GET /internal/rooms with the
	// service token and caches the result for SERVERS_CACHE_TTL.
	ServersGameURL  string
	ServiceToken    string
	ServersCacheTTL time.Duration
	// Now overrides time.Now for deterministic cache tests.
	Now func() time.Time
}

// RouterOption customizes NewRouter.
type RouterOption func(*Config)

// WithConfig sets the auth service and security configuration.
func WithConfig(cfg Config) RouterOption {
	return func(dst *Config) {
		*dst = cfg
	}
}

func defaultAllowedOrigins() []string {
	return []string{
		"https://localhost",
		"https://127.0.0.1",
		"http://localhost:5173",
		"http://127.0.0.1:5173",
	}
}

func normalizeOrigins(origins []string) []string {
	if len(origins) == 0 {
		return defaultAllowedOrigins()
	}
	out := make([]string, 0, len(origins))
	for _, origin := range origins {
		origin = strings.TrimSpace(origin)
		if origin != "" {
			out = append(out, origin)
		}
	}
	if len(out) == 0 {
		return defaultAllowedOrigins()
	}
	return out
}

// NewRouter wires the API HTTP routes. health may be nil, in which case the
// health endpoint reports the database as unavailable.
func NewRouter(health HealthChecker, opts ...RouterOption) *gin.Engine {
	var cfg Config
	for _, opt := range opts {
		opt(&cfg)
	}
	origins := normalizeOrigins(cfg.AllowedOrigins)
	if cfg.ServersCacheTTL <= 0 {
		cfg.ServersCacheTTL = 1500 * time.Millisecond
	}
	cfg.ServiceToken = servicetoken.Normalize(cfg.ServiceToken)
	directory := newServerDirectory(cfg.ServersGameURL, cfg.ServiceToken, cfg.ServersCacheTTL, cfg.Now)

	router := gin.New()
	_ = router.SetTrustedProxies([]string{
		"127.0.0.1", "::1",
		"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
	})
	router.Use(gin.Recovery())
	router.Use(corsMiddleware(origins))

	router.GET("/api/health", func(c *gin.Context) {
		if health == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"status": "degraded", "mysql": "unavailable"})
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		defer cancel()
		if err := health.Check(ctx); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"status": "degraded", "mysql": "unavailable"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ok", "mysql": "ok"})
	})

	var authHandler *authHandler
	if cfg.Auth != nil {
		authHandler = newAuthHandler(cfg.Auth, cfg, nil)
	}

	router.GET("/api/servers", func(c *gin.Context) {
		if authHandler != nil {
			token := bearerToken(c.GetHeader("Authorization"))
			if token == "" {
				c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
				return
			}
			if _, err := authHandler.svc.Authenticate(c.Request.Context(), token); err != nil {
				if errors.Is(err, auth.ErrUnauthorized) {
					c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
					return
				}
				log.Printf("servers authenticate error: %v", err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
				return
			}
		}
		servers, err := directory.List(c.Request.Context())
		if err != nil {
			log.Printf("servers query error: %v", err)
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "servers_unavailable"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"servers": servers})
	})

	// Internal service endpoints (game -> api) are authenticated with the
	// shared service token header (or Authorization: Bearer service token).
	if cfg.Matches != nil {
		h := newMatchHandler(cfg.Matches, cfg.Auth)
		router.POST("/internal/matches", func(c *gin.Context) {
			if !servicetoken.CheckRequest(c.Request, cfg.ServiceToken) {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "invalid service token"})
				return
			}
			c.Next()
		}, h.record)
		if cfg.Auth != nil {
			router.GET("/api/me/stats", h.myStats)
			router.GET("/api/players/:id/stats", h.playerStats)
		}
	} else {
		router.POST("/internal/matches", func(c *gin.Context) {
			if !servicetoken.CheckRequest(c.Request, cfg.ServiceToken) {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "invalid service token"})
				return
			}
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "matches_unavailable"})
		})
	}

	if cfg.Auth != nil {
		h := authHandler
		router.POST("/api/auth/register", h.register)
		router.POST("/api/auth/login", h.login)
		router.POST("/api/auth/refresh", h.refresh)
		router.POST("/api/auth/logout", h.logout)
		router.GET("/api/me", h.me)
		router.POST("/api/auth/oauth/exchange", h.oauthExchange)
		router.POST("/api/auth/reset-password", h.resetPassword)
		router.GET("/api/me/identities", h.listIdentities)
		router.POST("/api/me/identities/:provider/bind", h.bindOAuth)
		router.DELETE("/api/me/identities/:provider", h.unlinkOAuth)
		router.POST("/api/me/password", h.changePassword)
		router.GET("/oauth2/authorize/:provider", h.oauthAuthorize)
		router.GET("/oauth2/callback/:provider", h.oauthCallback)
	}
	if cfg.OAuthMock != nil {
		router.GET("/oauth2/mock/github/authorize", gin.WrapF(cfg.OAuthMock.AuthorizeHandler))
		router.POST("/oauth2/mock/github/token", gin.WrapF(cfg.OAuthMock.TokenHandler))
		router.GET("/oauth2/mock/github/user", gin.WrapF(cfg.OAuthMock.UserHandler))
	}

	return router
}

func corsMiddleware(allowedOrigins []string) gin.HandlerFunc {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, origin := range allowedOrigins {
		allowed[origin] = struct{}{}
	}
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" {
			c.Header("Vary", "Origin")
			if _, ok := allowed[origin]; !ok {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "forbidden origin"})
				return
			}
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type")
			c.Header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
			c.Header("Access-Control-Max-Age", "600")
		}
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}
