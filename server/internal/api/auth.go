package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/devcxl/battlebit/server/internal/auth"
)

const (
	// RefreshCookieName is the HttpOnly refresh token cookie.
	RefreshCookieName = "bb_refresh"

	defaultRefreshTTL = 30 * 24 * time.Hour
	maxJSONBodyBytes  = 16 << 10
)

type authHandler struct {
	svc     *auth.Service
	limiter *auth.RateLimiter
	cfg     Config
	metrics *apiMetrics
}

func newAuthHandler(svc *auth.Service, cfg Config, limiter *auth.RateLimiter) *authHandler {
	if cfg.RefreshTTL <= 0 {
		cfg.RefreshTTL = defaultRefreshTTL
	}
	cfg.RateLimits = normalizeRateLimits(cfg.RateLimits)
	if limiter == nil {
		limiter = auth.NewRateLimiter()
	}
	return &authHandler{svc: svc, limiter: limiter, cfg: cfg, metrics: newAPIMetrics()}
}

func normalizeRateLimits(c auth.RateLimitConfig) auth.RateLimitConfig {
	def := auth.DefaultRateLimitConfig()
	if c.IPBurst <= 0 {
		c.IPBurst = def.IPBurst
	}
	if c.IPRefillPerSec <= 0 {
		c.IPRefillPerSec = def.IPRefillPerSec
	}
	if c.AcctBurst <= 0 {
		c.AcctBurst = def.AcctBurst
	}
	if c.AcctRefillPerSec <= 0 {
		c.AcctRefillPerSec = def.AcctRefillPerSec
	}
	return c
}

type registerRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Nickname string `json:"nickname"`
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (h *authHandler) register(c *gin.Context) {
	var req registerRequest
	if err := decodeJSON(c, &req); err != nil {
		if !h.allowRate(c, "") {
			return
		}
		h.metrics.authFailures.Add(1)
		auditLog(slog.LevelWarn, c, "auth.register_rejected", "reason", "invalid_request")
		writeAuthError(c, auth.ErrInvalidCredentials, http.StatusBadRequest)
		return
	}
	if !h.allowRate(c, accountKey(req.Username)) {
		return
	}
	user, err := h.svc.Register(c.Request.Context(), req.Username, req.Password, req.Nickname)
	if err != nil {
		if errors.Is(err, auth.ErrNicknameTaken) {
			c.JSON(http.StatusConflict, gin.H{"error": "nickname_taken"})
			return
		}
		if errors.Is(err, auth.ErrUsernameTaken) {
			c.JSON(http.StatusConflict, gin.H{"error": "username_taken"})
			return
		}
		if errors.Is(err, auth.ErrInvalidNickname) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid nickname"})
			return
		}
		h.metrics.authFailures.Add(1)
		auditLog(slog.LevelWarn, c, "auth.register_rejected", "account_hash", accountKey(req.Username), "reason", "registration_failed")
		writeAuthError(c, err, http.StatusBadRequest)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"user": userDTO(user)})
}

func (h *authHandler) login(c *gin.Context) {
	var req loginRequest
	if err := decodeJSON(c, &req); err != nil {
		if !h.allowRate(c, "") {
			return
		}
		h.metrics.authFailures.Add(1)
		auditLog(slog.LevelWarn, c, "auth.login_failed", "reason", "invalid_request")
		writeAuthError(c, auth.ErrInvalidCredentials, http.StatusUnauthorized)
		return
	}
	if !h.allowRate(c, accountKey(req.Username)) {
		return
	}
	res, err := h.svc.Login(c.Request.Context(), req.Username, req.Password, c.GetHeader("User-Agent"))
	if err != nil {
		h.metrics.authFailures.Add(1)
		auditLog(slog.LevelWarn, c, "auth.login_failed", "account_hash", accountKey(req.Username), "reason", "invalid_credentials")
		writeAuthError(c, err, http.StatusUnauthorized)
		return
	}
	h.setRefreshCookie(c, res.RefreshToken, res.RefreshUntil)
	c.JSON(http.StatusOK, sessionDTO(res))
}

func (h *authHandler) refresh(c *gin.Context) {
	raw, _ := c.Cookie(RefreshCookieName)
	acct := ""
	if raw != "" {
		acct = "refresh:" + auth.HashToken(raw)
	}
	if !h.allowRate(c, acct) {
		return
	}
	res, err := h.svc.Refresh(c.Request.Context(), raw, c.GetHeader("User-Agent"))
	if err != nil {
		if errors.Is(err, auth.ErrUnauthorized) || errors.Is(err, auth.ErrInvalidCredentials) {
			h.clearRefreshCookie(c)
			writeAuthError(c, auth.ErrUnauthorized, http.StatusUnauthorized)
			return
		}
		writeAuthError(c, err, http.StatusUnauthorized)
		return
	}
	h.setRefreshCookie(c, res.RefreshToken, res.RefreshUntil)
	c.JSON(http.StatusOK, sessionDTO(res))
}

func (h *authHandler) logout(c *gin.Context) {
	raw, _ := c.Cookie(RefreshCookieName)
	acct := ""
	if raw != "" {
		acct = "refresh:" + auth.HashToken(raw)
	}
	if !h.allowRate(c, acct) {
		return
	}
	if err := h.svc.Logout(c.Request.Context(), raw); err != nil {
		slog.Error("logout error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	h.clearRefreshCookie(c)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *authHandler) me(c *gin.Context) {
	token := bearerToken(c.GetHeader("Authorization"))
	if token == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	user, err := h.svc.Authenticate(c.Request.Context(), token)
	if err != nil {
		if errors.Is(err, auth.ErrUnauthorized) {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
			return
		}
		slog.Error("authenticate error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	c.JSON(http.StatusOK, userDTO(user))
}

func (h *authHandler) allowRate(c *gin.Context, accountKey string) bool {
	ipKey := "ip:" + c.ClientIP()
	if ok, retry := h.limiter.Allow(ipKey, h.cfg.RateLimits.IPBurst, h.cfg.RateLimits.IPRefillPerSec); !ok {
		h.metrics.authRateLimited.Add(1)
		auditLog(slog.LevelWarn, c, "auth.rate_limited", "scope", "ip", "retry_after_s", int(retry.Seconds()))
		writeRateLimited(c, retry)
		return false
	}
	if accountKey != "" {
		key := "acct:" + accountKey
		if ok, retry := h.limiter.Allow(key, h.cfg.RateLimits.AcctBurst, h.cfg.RateLimits.AcctRefillPerSec); !ok {
			h.metrics.authRateLimited.Add(1)
			auditLog(slog.LevelWarn, c, "auth.rate_limited", "scope", "account", "retry_after_s", int(retry.Seconds()))
			writeRateLimited(c, retry)
			return false
		}
	}
	return true
}

func writeRateLimited(c *gin.Context, retry time.Duration) {
	seconds := int(retry.Seconds())
	if seconds < 1 {
		seconds = 1
	}
	c.Header("Retry-After", strconv.Itoa(seconds))
	c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many requests"})
}

func writeAuthError(c *gin.Context, err error, fallbackStatus int) {
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials), errors.Is(err, auth.ErrUnauthorized):
		c.JSON(fallbackStatus, gin.H{"error": "invalid credentials"})
	case errors.Is(err, auth.ErrNicknameTaken):
		c.JSON(http.StatusConflict, gin.H{"error": "nickname_taken"})
	case errors.Is(err, auth.ErrUsernameTaken):
		c.JSON(http.StatusConflict, gin.H{"error": "username_taken"})
	case errors.Is(err, auth.ErrInvalidNickname):
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid nickname"})
	default:
		slog.Error("auth internal error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
	}
}

func accountKey(username string) string {
	norm := auth.NormalizeUsername(username)
	if norm == "" {
		return ""
	}
	return auth.HashIdentifier(norm)
}

func decodeJSON(c *gin.Context, dst any) error {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxJSONBodyBytes)
	dec := json.NewDecoder(c.Request.Body)
	return dec.Decode(dst)
}

func bearerToken(header string) string {
	if header == "" {
		return ""
	}
	parts := strings.SplitN(header, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return ""
	}
	return strings.TrimSpace(parts[1])
}

func userDTO(u auth.UserView) gin.H {
	return gin.H{
		"id":             strconv.FormatInt(u.ID, 10),
		"nickname":       u.Nickname,
		"preferredClass": u.PreferredClass,
	}
}

func sessionDTO(res *auth.SessionResult) gin.H {
	return gin.H{
		"accessToken": res.AccessToken,
		"tokenType":   "Bearer",
		"expiresIn":   res.ExpiresIn,
		"user":        userDTO(res.User),
	}
}

func (h *authHandler) setRefreshCookie(c *gin.Context, raw string, until time.Time) {
	maxAge := int(h.cfg.RefreshTTL / time.Second)
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     RefreshCookieName,
		Value:    raw,
		Path:     "/api/auth",
		Expires:  until.UTC(),
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *authHandler) clearRefreshCookie(c *gin.Context) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     RefreshCookieName,
		Value:    "",
		Path:     "/api/auth",
		Expires:  time.Unix(0, 0).UTC(),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}
