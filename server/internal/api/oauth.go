package api

import (
	"crypto/subtle"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/devcxl/battlebit/server/internal/auth"
)

const oauthStateCookieName = "bb_oauth_state"

type oauthBindRequest struct {
	RedirectURI string `json:"redirectUri"`
}

type oauthExchangeRequest struct {
	Code string `json:"code"`
}

type changePasswordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

type resetPasswordRequest struct {
	NewPassword string `json:"newPassword"`
}

func (h *authHandler) oauthAuthorize(c *gin.Context) {
	provider := c.Param("provider")
	redirectURI := c.Query("redirect_uri")
	if !h.allowRate(c, "") {
		return
	}
	authorizeURL, state, err := h.svc.BeginOAuthLogin(provider, redirectURI)
	if err != nil {
		h.metrics.oauthFailures.Add(1)
		auditLog(slog.LevelWarn, c, "oauth.authorize_rejected", "provider", provider, "reason", err.Error())
		writeOAuthError(c, err)
		return
	}
	h.setStateCookie(c, state)
	c.Redirect(http.StatusFound, authorizeURL)
}

func (h *authHandler) oauthCallback(c *gin.Context) {
	provider := c.Param("provider")
	stateParam := c.Query("state")
	cookieState, _ := c.Cookie(oauthStateCookieName)
	h.clearStateCookie(c)
	if stateParam == "" || cookieState == "" ||
		subtle.ConstantTimeCompare([]byte(stateParam), []byte(cookieState)) != 1 {
		h.metrics.oauthFailures.Add(1)
		auditLog(slog.LevelWarn, c, "oauth.state_rejected", "provider", provider, "reason", "state_mismatch")
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_state"})
		return
	}
	result, err := h.svc.CompleteOAuthCallback(c.Request.Context(), provider, stateParam,
		c.Query("code"), c.Query("error"))
	if err != nil {
		h.metrics.oauthFailures.Add(1)
		auditLog(slog.LevelWarn, c, "oauth.callback_rejected", "provider", provider, "reason", err.Error())
		writeOAuthError(c, err)
		return
	}
	c.Redirect(http.StatusFound, result.RedirectURL)
}

func (h *authHandler) oauthExchange(c *gin.Context) {
	var req oauthExchangeRequest
	if err := decodeJSON(c, &req); err != nil {
		h.metrics.oauthFailures.Add(1)
		auditLog(slog.LevelWarn, c, "oauth.code_rejected", "reason", "invalid_request")
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid_code"})
		return
	}
	if !h.allowRate(c, "oauth:"+auth.HashToken(req.Code)) {
		return
	}
	res, err := h.svc.ExchangeOAuthCode(c.Request.Context(), req.Code, c.GetHeader("User-Agent"))
	if err != nil {
		if errors.Is(err, auth.ErrInvalidOAuthCode) {
			h.metrics.oauthFailures.Add(1)
			auditLog(slog.LevelWarn, c, "oauth.code_rejected", "reason", "invalid_expired_or_replayed")
			c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid_code"})
			return
		}
		slog.Error("oauth exchange error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	h.setRefreshCookie(c, res.RefreshToken, res.RefreshUntil)
	c.JSON(http.StatusOK, sessionDTO(res))
}

func (h *authHandler) resetPassword(c *gin.Context) {
	token := bearerToken(c.GetHeader("Authorization"))
	if token == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	var req resetPasswordRequest
	if err := decodeJSON(c, &req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid credentials"})
		return
	}
	if !h.allowRate(c, "reset:"+auth.HashToken(req.NewPassword)) {
		return
	}
	err := h.svc.ResetPasswordWithOAuth(c.Request.Context(), token, req.NewPassword)
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrUnauthorized):
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		case errors.Is(err, auth.ErrOAuthLoginRequired):
			c.JSON(http.StatusForbidden, gin.H{"error": "oauth_login_required"})
		case errors.Is(err, auth.ErrLocalIdentityMissing):
			c.JSON(http.StatusBadRequest, gin.H{"error": "no_local_identity"})
		case errors.Is(err, auth.ErrInvalidCredentials):
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid credentials"})
		default:
			slog.Error("reset password error", "event", "api.error", "error", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		}
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *authHandler) listIdentities(c *gin.Context) {
	user, _, ok := h.requireUser(c)
	if !ok {
		return
	}
	identities, err := h.svc.ListIdentities(c.Request.Context(), user.ID)
	if err != nil {
		slog.Error("list identities error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	out := make([]gin.H, 0, len(identities))
	for _, info := range identities {
		entry := gin.H{"provider": info.Provider}
		if info.Provider == auth.ProviderLocal {
			entry["hasPassword"] = info.HasPassword
		}
		out = append(out, entry)
	}
	c.JSON(http.StatusOK, gin.H{"identities": out})
}

func (h *authHandler) bindOAuth(c *gin.Context) {
	_, token, ok := h.requireUser(c)
	if !ok {
		return
	}
	var req oauthBindRequest
	if err := decodeJSON(c, &req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_request"})
		return
	}
	authorizeURL, state, err := h.svc.BeginOAuthBind(c.Request.Context(), token, c.Param("provider"), req.RedirectURI)
	if err != nil {
		writeOAuthError(c, err)
		return
	}
	h.setStateCookie(c, state)
	c.JSON(http.StatusOK, gin.H{"authorizeUrl": authorizeURL})
}

func (h *authHandler) unlinkOAuth(c *gin.Context) {
	user, _, ok := h.requireUser(c)
	if !ok {
		return
	}
	err := h.svc.UnlinkOAuth(c.Request.Context(), user.ID, c.Param("provider"))
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrIdentityNotFound):
			c.JSON(http.StatusNotFound, gin.H{"error": "identity_not_found"})
		case errors.Is(err, auth.ErrLastIdentity):
			c.JSON(http.StatusConflict, gin.H{"error": "last_identity"})
		default:
			slog.Error("unlink identity error", "event", "api.error", "error", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		}
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *authHandler) changePassword(c *gin.Context) {
	user, _, ok := h.requireUser(c)
	if !ok {
		return
	}
	var req changePasswordRequest
	if err := decodeJSON(c, &req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid credentials"})
		return
	}
	if !h.allowRate(c, "") {
		return
	}
	err := h.svc.ChangePassword(c.Request.Context(), user.ID, req.CurrentPassword, req.NewPassword)
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrInvalidCredentials):
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid credentials"})
		case errors.Is(err, auth.ErrLocalIdentityMissing):
			c.JSON(http.StatusBadRequest, gin.H{"error": "no_local_identity"})
		default:
			slog.Error("change password error", "event", "api.error", "error", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		}
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *authHandler) requireUser(c *gin.Context) (auth.UserView, string, bool) {
	token := bearerToken(c.GetHeader("Authorization"))
	if token == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return auth.UserView{}, "", false
	}
	user, err := h.svc.Authenticate(c.Request.Context(), token)
	if err != nil {
		if errors.Is(err, auth.ErrUnauthorized) {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
			return auth.UserView{}, "", false
		}
		slog.Error("authenticate error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return auth.UserView{}, "", false
	}
	return user, token, true
}

func writeOAuthError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, auth.ErrOAuthNotConfigured):
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "oauth_not_configured"})
	case errors.Is(err, auth.ErrOAuthUnsupported):
		c.JSON(http.StatusNotFound, gin.H{"error": "unsupported_provider"})
	case errors.Is(err, auth.ErrOAuthRedirectURI):
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_redirect_uri"})
	case errors.Is(err, auth.ErrInvalidOAuthState):
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_state"})
	case errors.Is(err, auth.ErrInvalidOAuthCode):
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid_code"})
	case errors.Is(err, auth.ErrUnauthorized):
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
	default:
		slog.Error("oauth error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
	}
}

func (h *authHandler) setStateCookie(c *gin.Context, state string) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     oauthStateCookieName,
		Value:    state,
		Path:     "/oauth2",
		MaxAge:   int((10 * time.Minute) / time.Second),
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *authHandler) clearStateCookie(c *gin.Context) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     oauthStateCookieName,
		Value:    "",
		Path:     "/oauth2",
		Expires:  time.Unix(0, 0).UTC(),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}
