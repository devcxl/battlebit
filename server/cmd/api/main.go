package main

import (
	"database/sql"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	_ "github.com/go-sql-driver/mysql"

	"github.com/devcxl/battlebit/server/internal/api"
	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/db"
	"github.com/devcxl/battlebit/server/internal/logging"
	"github.com/devcxl/battlebit/server/internal/matches"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

func main() {
	logging.Init("api")
	port := getenv("PORT", "8080")
	dsn := os.Getenv("DB_DSN")
	if dsn == "" {
		log.Fatal("DB_DSN is required")
	}
	if err := db.Migrate(dsn); err != nil {
		log.Fatalf("migrate database: %v", err)
	}

	database, err := sql.Open("mysql", dsn)
	if err != nil {
		log.Fatalf("open mysql: %v", err)
	}
	defer database.Close()
	database.SetMaxOpenConns(10)
	database.SetMaxIdleConns(5)

	accessTTL := durationEnv("JWT_ACCESS_TTL", 15*time.Minute)
	refreshTTL := durationEnv("JWT_REFRESH_TTL", 30*24*time.Hour)
	tokenManager, err := auth.NewTokenManager(
		os.Getenv("JWT_PRIVATE_KEY"),
		os.Getenv("JWT_PUBLIC_KEY"),
		getenv("JWT_ISSUER", auth.JWTIssuer),
		accessTTL,
	)
	if err != nil {
		log.Fatalf("init jwt: %v", err)
	}
	workerID, _ := strconv.ParseInt(getenv("SNOWFLAKE_WORKER_ID", "0"), 10, 64)
	ids := auth.NewSnowflake(workerID)
	service, err := auth.NewService(
		auth.NewMySQLStore(database),
		auth.DefaultPasswordHasher(),
		tokenManager,
		ids,
		refreshTTL,
	)
	if err != nil {
		log.Fatalf("init auth service: %v", err)
	}

	production := strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "production")
	oauthMockEnabled := boolEnv("GITHUB_OAUTH_MOCK", false)
	if production {
		gin.SetMode(gin.ReleaseMode)
		if oauthMockEnabled {
			log.Fatal("production config: GITHUB_OAUTH_MOCK must be false in production")
		}
		if !boolEnv("COOKIE_SECURE", true) {
			log.Fatal("production config: COOKIE_SECURE must be true in production")
		}
	}

	oauthPublicURL := strings.TrimRight(getenv("OAUTH_PUBLIC_URL", "https://localhost"), "/")
	oauthClientID := os.Getenv("GITHUB_OAUTH_CLIENT_ID")
	oauthClientSecret := os.Getenv("GITHUB_OAUTH_CLIENT_SECRET")
	var oauthProvider auth.OAuthProvider
	var oauthMock *auth.MockGitHub
	if oauthMockEnabled {
		if oauthClientID == "" {
			oauthClientID = "mock-client"
		}
		if oauthClientSecret == "" {
			oauthClientSecret = "mock-secret"
		}
		oauthMock = auth.NewMockGitHub(oauthClientID, oauthClientSecret)
		internalBase := getenv("OAUTH_INTERNAL_BASE_URL", "http://127.0.0.1:"+port)
		oauthProvider = auth.NewMockGitHubProvider(oauthPublicURL, internalBase, oauthClientID, oauthClientSecret)
	} else if oauthClientID != "" && oauthClientSecret != "" {
		oauthProvider = auth.NewGitHubOAuthProvider(auth.GitHubOAuthConfig{
			AuthorizeURL: os.Getenv("GITHUB_OAUTH_AUTHORIZE_URL"),
			TokenURL:     os.Getenv("GITHUB_OAUTH_TOKEN_URL"),
			UserInfoURL:  os.Getenv("GITHUB_OAUTH_USERINFO_URL"),
			ClientID:     oauthClientID,
			ClientSecret: oauthClientSecret,
			CallbackURL:  getenv("GITHUB_OAUTH_CALLBACK_URL", oauthPublicURL+"/oauth2/callback/github"),
		})
	}
	redirectURIs := splitList(os.Getenv("OAUTH_REDIRECT_URIS"))
	if len(redirectURIs) == 0 {
		redirectURIs = splitList(os.Getenv("CORS_ALLOWED_ORIGINS"))
	}
	if len(redirectURIs) == 0 {
		redirectURIs = []string{
			"https://localhost",
			"https://127.0.0.1",
			"http://localhost:5173",
			"http://127.0.0.1:5173",
		}
	}
	providers := map[string]auth.OAuthProvider{}
	if oauthProvider != nil {
		providers[auth.ProviderGitHub] = oauthProvider
	}
	service.ConfigureOAuth(auth.OAuthConfig{
		Providers:           providers,
		AllowedRedirectURIs: redirectURIs,
		StateTTL:            durationEnv("OAUTH_STATE_TTL", 10*time.Minute),
		CodeTTL:             durationEnv("OAUTH_CODE_TTL", 60*time.Second),
	})

	allowedOrigins := splitList(os.Getenv("CORS_ALLOWED_ORIGINS"))
	serviceToken := getenv("SERVICE_TOKEN", servicetoken.DefaultDevToken)
	if production {
		if len(allowedOrigins) == 0 {
			log.Fatal("production config: CORS_ALLOWED_ORIGINS is required in production")
		}
		if err := servicetoken.ValidateForProduction(serviceToken); err != nil {
			log.Fatalf("production config: %v", err)
		}
	}
	cfg := api.Config{
		Auth:            service,
		Matches:         matches.NewService(matches.NewMySQLStore(database), ids),
		RefreshTTL:      refreshTTL,
		CookieSecure:    boolEnv("COOKIE_SECURE", true),
		AllowedOrigins:  allowedOrigins,
		OAuthMock:       oauthMock,
		ServersGameURL:  getenv("GAME_INTERNAL_URL", "http://game:8081"),
		ServiceToken:    serviceToken,
		ServersCacheTTL: durationEnv("SERVERS_CACHE_TTL", 1500*time.Millisecond),
		RateLimits: auth.RateLimitConfig{
			IPBurst:          floatEnv("AUTH_RATE_IP_BURST", 100),
			IPRefillPerSec:   floatEnv("AUTH_RATE_IP_REFILL_PER_SEC", 1),
			AcctBurst:        floatEnv("AUTH_RATE_ACCOUNT_BURST", 5),
			AcctRefillPerSec: floatEnv("AUTH_RATE_ACCOUNT_REFILL_PER_SEC", 1.0/30.0),
		},
	}
	router := api.NewRouter(api.MySQLChecker{DB: database}, api.WithConfig(cfg))
	log.Printf("api listening on :%s", port)
	if err := router.Run(":" + port); err != nil {
		log.Fatalf("api server: %v", err)
	}
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func boolEnv(key string, fallback bool) bool {
	v := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	switch v {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}

func durationEnv(key string, fallback time.Duration) time.Duration {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		log.Printf("invalid %s=%q, using %s", key, v, fallback)
		return fallback
	}
	return d
}

func floatEnv(key string, fallback float64) float64 {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f <= 0 {
		log.Printf("invalid %s=%q, using %v", key, v, fallback)
		return fallback
	}
	return f
}

func splitList(v string) []string {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	parts := strings.Split(v, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
