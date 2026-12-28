package api

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/devcxl/battlebit/server/internal/auth"
)

func newAuthTestRouter(t *testing.T, cfg Config) (*gin.Engine, *auth.MemoryStore) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tm, err := auth.NewTokenManager(base64.StdEncoding.EncodeToString(priv.Seed()), "", auth.JWTIssuer, 15*time.Minute)
	if err != nil {
		t.Fatalf("token manager: %v", err)
	}
	store := auth.NewMemoryStore()
	svc, err := auth.NewService(store, auth.TestPasswordHasher(), tm, auth.NewSnowflake(1), 30*24*time.Hour)
	if err != nil {
		t.Fatalf("service: %v", err)
	}
	cfg.Auth = svc
	if cfg.RefreshTTL == 0 {
		cfg.RefreshTTL = 30 * 24 * time.Hour
	}
	router := NewRouter(fakeChecker{}, WithConfig(cfg))
	return router, store
}

func doJSONRequest(router http.Handler, method, path string, body any, headers map[string]string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	for _, ck := range cookies {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func responseCookie(rec *httptest.ResponseRecorder, name string) *http.Cookie {
	for _, ck := range rec.Result().Cookies() {
		if ck.Name == name {
			return ck
		}
	}
	return nil
}

func responseError(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode error body %q: %v", rec.Body.String(), err)
	}
	s, _ := body["error"].(string)
	return s
}

func TestLocalAuthHTTPFlow(t *testing.T) {
	router, _ := newAuthTestRouter(t, Config{CookieSecure: true})

	// Register.
	rec := doJSONRequest(router, http.MethodPost, "/api/auth/register", map[string]string{
		"username": "Player_01", "password": "Passw0rd123", "nickname": "NickOne",
	}, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register status = %d body=%s", rec.Code, rec.Body.String())
	}

	// Nickname conflict is distinct.
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/register", map[string]string{
		"username": "Player_02", "password": "Passw0rd123", "nickname": "nickone",
	}, nil)
	if rec.Code != http.StatusConflict || responseError(t, rec) != "nickname_taken" {
		t.Fatalf("nickname conflict status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Weak password and wrong credentials share the unified failure message.
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/register", map[string]string{
		"username": "Player_03", "password": "weakpass", "nickname": "NickThree",
	}, nil)
	if rec.Code != http.StatusBadRequest || responseError(t, rec) != "invalid credentials" {
		t.Fatalf("weak password status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "Player_01", "password": "WrongPass123",
	}, nil)
	if rec.Code != http.StatusUnauthorized || responseError(t, rec) != "invalid credentials" {
		t.Fatalf("wrong login status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Login.
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "Player_01", "password": "Passw0rd123",
	}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("login status = %d body=%s", rec.Code, rec.Body.String())
	}
	var loginBody struct {
		AccessToken string `json:"accessToken"`
		TokenType   string `json:"tokenType"`
		ExpiresIn   int    `json:"expiresIn"`
		User        struct {
			ID       string `json:"id"`
			Nickname string `json:"nickname"`
		} `json:"user"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &loginBody); err != nil {
		t.Fatalf("decode login: %v", err)
	}
	if loginBody.TokenType != "Bearer" || loginBody.ExpiresIn != 900 || loginBody.User.Nickname != "NickOne" {
		t.Fatalf("unexpected login body: %+v", loginBody)
	}
	headerPart := strings.Split(loginBody.AccessToken, ".")[0]
	headerJSON, err := base64.RawURLEncoding.DecodeString(headerPart)
	if err != nil || !strings.Contains(string(headerJSON), `"alg":"EdDSA"`) {
		t.Fatalf("jwt header = %s err=%v, want EdDSA", headerJSON, err)
	}
	loginCookie := responseCookie(rec, RefreshCookieName)
	if loginCookie == nil || loginCookie.Value == "" {
		t.Fatal("missing refresh cookie on login")
	}
	if !loginCookie.HttpOnly || !loginCookie.Secure || loginCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("cookie security attrs wrong: %+v", loginCookie)
	}
	if loginCookie.Path != "/api/auth" || loginCookie.MaxAge <= 0 {
		t.Fatalf("cookie path/maxage wrong: %+v", loginCookie)
	}

	// /api/me requires valid Bearer.
	rec = doJSONRequest(router, http.MethodGet, "/api/me", nil, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("me without token status=%d", rec.Code)
	}
	rec = doJSONRequest(router, http.MethodGet, "/api/me", nil, map[string]string{
		"Authorization": "Bearer " + loginBody.AccessToken,
	})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"nickname":"NickOne"`) {
		t.Fatalf("me status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Refresh rotates cookie and access token.
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/refresh", nil, nil, loginCookie)
	if rec.Code != http.StatusOK {
		t.Fatalf("refresh status=%d body=%s", rec.Code, rec.Body.String())
	}
	var refreshBody struct {
		AccessToken string `json:"accessToken"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &refreshBody)
	refreshCookie := responseCookie(rec, RefreshCookieName)
	if refreshCookie == nil || refreshCookie.Value == loginCookie.Value {
		t.Fatalf("refresh cookie not rotated: %+v", refreshCookie)
	}
	rec = doJSONRequest(router, http.MethodGet, "/api/me", nil, map[string]string{
		"Authorization": "Bearer " + refreshBody.AccessToken,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("me after refresh status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Reusing the old rotated cookie revokes the family.
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/refresh", nil, nil, loginCookie)
	if rec.Code != http.StatusUnauthorized || responseError(t, rec) != "invalid credentials" {
		t.Fatalf("reuse old refresh status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSONRequest(router, http.MethodGet, "/api/me", nil, map[string]string{
		"Authorization": "Bearer " + refreshBody.AccessToken,
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("me after family revoke status=%d, want 401", rec.Code)
	}

	// Fresh login -> logout revokes session and clears cookie.
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "Player_01", "password": "Passw0rd123",
	}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("second login status=%d body=%s", rec.Code, rec.Body.String())
	}
	var secondLogin struct {
		AccessToken string `json:"accessToken"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &secondLogin)
	secondCookie := responseCookie(rec, RefreshCookieName)
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/logout", nil, nil, secondCookie)
	if rec.Code != http.StatusOK {
		t.Fatalf("logout status=%d body=%s", rec.Code, rec.Body.String())
	}
	cleared := responseCookie(rec, RefreshCookieName)
	if cleared == nil || cleared.MaxAge >= 0 {
		t.Fatalf("logout did not clear cookie: %+v", cleared)
	}
	rec = doJSONRequest(router, http.MethodGet, "/api/me", nil, map[string]string{
		"Authorization": "Bearer " + secondLogin.AccessToken,
	})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("me after logout status=%d, want 401", rec.Code)
	}
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/refresh", nil, nil, secondCookie)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("refresh after logout status=%d, want 401", rec.Code)
	}
}

func TestCookieSecureConfigurable(t *testing.T) {
	router, _ := newAuthTestRouter(t, Config{CookieSecure: false})
	rec := doJSONRequest(router, http.MethodPost, "/api/auth/register", map[string]string{
		"username": "Player_01", "password": "Passw0rd123", "nickname": "NickOne",
	}, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register status=%d", rec.Code)
	}
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "Player_01", "password": "Passw0rd123",
	}, nil)
	cookie := responseCookie(rec, RefreshCookieName)
	if cookie == nil || cookie.Secure {
		t.Fatalf("expected non-secure cookie when CookieSecure=false: %+v", cookie)
	}
	if !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("cookie attrs wrong: %+v", cookie)
	}
}

func TestCORSRestrictsOrigins(t *testing.T) {
	router, _ := newAuthTestRouter(t, Config{CookieSecure: true, AllowedOrigins: []string{"https://game.example"}})

	rec := doJSONRequest(router, http.MethodGet, "/api/health", nil, map[string]string{
		"Origin": "https://game.example",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("allowed origin status=%d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://game.example" {
		t.Fatalf("ACAO = %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
		t.Fatalf("ACAC = %q", got)
	}

	rec = doJSONRequest(router, http.MethodOptions, "/api/auth/login", nil, map[string]string{
		"Origin":                        "https://game.example",
		"Access-Control-Request-Method": "POST",
	})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("preflight status=%d", rec.Code)
	}

	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "a", "password": "b",
	}, map[string]string{"Origin": "https://evil.example"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("disallowed origin status=%d, want 403", rec.Code)
	}
}

func TestAuthRateLimit(t *testing.T) {
	router, _ := newAuthTestRouter(t, Config{
		CookieSecure: true,
		RateLimits: auth.RateLimitConfig{
			IPBurst:          100,
			IPRefillPerSec:   1,
			AcctBurst:        2,
			AcctRefillPerSec: 0.001,
		},
	})
	body := map[string]string{"username": "Target_01", "password": "WrongPass123"}
	for i := 0; i < 2; i++ {
		rec := doJSONRequest(router, http.MethodPost, "/api/auth/login", body, nil)
		if rec.Code != http.StatusUnauthorized || responseError(t, rec) != "invalid credentials" {
			t.Fatalf("attempt %d status=%d body=%s", i+1, rec.Code, rec.Body.String())
		}
	}
	rec := doJSONRequest(router, http.MethodPost, "/api/auth/login", body, nil)
	if rec.Code != http.StatusTooManyRequests || responseError(t, rec) != "too many requests" {
		t.Fatalf("rate limited status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Fatal("missing Retry-After header")
	}
	// Another account is unaffected by the account bucket.
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "Other_01", "password": "WrongPass123",
	}, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("other account status=%d, want 401", rec.Code)
	}
}

func TestAuthRateLimitByIP(t *testing.T) {
	router, _ := newAuthTestRouter(t, Config{
		CookieSecure: true,
		RateLimits: auth.RateLimitConfig{
			IPBurst:          2,
			IPRefillPerSec:   0.001,
			AcctBurst:        100,
			AcctRefillPerSec: 1,
		},
	})
	for i := 0; i < 2; i++ {
		rec := doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
			"username": "User_" + string(rune('a'+i)), "password": "WrongPass123",
		}, nil)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d status=%d", i+1, rec.Code)
		}
	}
	rec := doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "User_z", "password": "WrongPass123",
	}, nil)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("IP rate limit status=%d, want 429", rec.Code)
	}
}
