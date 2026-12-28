package api

import (
	"bytes"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// TestAuthIntegrationFlow exercises a real api+mysql+Caddy Compose stack.
// Enable it with BATTLEBIT_API_URL=https://localhost (e.g. after
// `cp .env.example .env && docker compose up -d --build`).
func TestAuthIntegrationFlow(t *testing.T) {
	baseURL := strings.TrimRight(os.Getenv("BATTLEBIT_API_URL"), "/")
	if baseURL == "" {
		t.Skip("set BATTLEBIT_API_URL to run Compose integration test")
	}
	client := &http.Client{Transport: &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // self-signed Caddy local CA
	}, Timeout: 10 * time.Second}

	suffix := fmt.Sprintf("%012d_%03d", time.Now().UnixNano()%1_000_000_000_000, time.Now().Nanosecond()%1000)
	username := "it_" + suffix
	nickname := "IT" + suffix
	password := "Passw0rd123"

	// Register.
	status, body, _ := integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/register",
		map[string]string{"username": username, "password": password, "nickname": nickname}, "", nil)
	if status != http.StatusCreated {
		t.Fatalf("register status=%d body=%s", status, body)
	}

	// Nickname conflict.
	status, body, _ = integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/register",
		map[string]string{"username": username + "x", "password": password, "nickname": strings.ToLower(nickname)}, "", nil)
	if status != http.StatusConflict || !strings.Contains(string(body), "nickname_taken") {
		t.Fatalf("nickname conflict status=%d body=%s", status, body)
	}

	// Unified failure message for weak password and bad credentials.
	status, body, _ = integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/register",
		map[string]string{"username": "weak_" + suffix, "password": "weakpass", "nickname": "W" + suffix}, "", nil)
	if status != http.StatusBadRequest || !strings.Contains(string(body), "invalid credentials") {
		t.Fatalf("weak password status=%d body=%s", status, body)
	}
	status, body, _ = integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/login",
		map[string]string{"username": username, "password": "WrongPass123"}, "", nil)
	if status != http.StatusUnauthorized || !strings.Contains(string(body), "invalid credentials") {
		t.Fatalf("bad login status=%d body=%s", status, body)
	}

	// Login.
	status, body, loginCookie := integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/login",
		map[string]string{"username": username, "password": password}, "", nil)
	if status != http.StatusOK {
		t.Fatalf("login status=%d body=%s", status, body)
	}
	var loginResp struct {
		AccessToken string `json:"accessToken"`
		TokenType   string `json:"tokenType"`
		ExpiresIn   int    `json:"expiresIn"`
		User        struct {
			ID       string `json:"id"`
			Nickname string `json:"nickname"`
		} `json:"user"`
	}
	if err := json.Unmarshal(body, &loginResp); err != nil {
		t.Fatalf("decode login: %v body=%s", err, body)
	}
	if loginResp.TokenType != "Bearer" || loginResp.ExpiresIn != 900 || loginResp.User.Nickname != nickname {
		t.Fatalf("unexpected login response: %+v", loginResp)
	}
	if loginCookie == nil || loginCookie.Value == "" {
		t.Fatal("login did not set refresh cookie")
	}
	if !loginCookie.HttpOnly || loginCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("cookie attrs wrong: %+v", loginCookie)
	}
	if strings.HasPrefix(baseURL, "https://") && !loginCookie.Secure {
		t.Fatal("HTTPS stack should set Secure cookie")
	}
	assertEdDSAJWT(t, loginResp.AccessToken)

	// /api/me with Bearer.
	status, body, _ = integrationJSON(t, client, baseURL, http.MethodGet, "/api/me", nil, loginResp.AccessToken, nil)
	if status != http.StatusOK || !strings.Contains(string(body), nickname) {
		t.Fatalf("me status=%d body=%s", status, body)
	}
	status, _, _ = integrationJSON(t, client, baseURL, http.MethodGet, "/api/me", nil, "", nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("me without token status=%d, want 401", status)
	}

	// Refresh rotates cookie + token.
	status, body, refreshedCookie := integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/refresh",
		nil, "", []*http.Cookie{loginCookie})
	if status != http.StatusOK {
		t.Fatalf("refresh status=%d body=%s", status, body)
	}
	var refreshResp struct {
		AccessToken string `json:"accessToken"`
	}
	if err := json.Unmarshal(body, &refreshResp); err != nil {
		t.Fatalf("decode refresh: %v", err)
	}
	if refreshedCookie == nil || refreshedCookie.Value == "" || refreshedCookie.Value == loginCookie.Value {
		t.Fatalf("refresh cookie not rotated: old=%v new=%v", loginCookie, refreshedCookie)
	}
	assertEdDSAJWT(t, refreshResp.AccessToken)
	status, body, _ = integrationJSON(t, client, baseURL, http.MethodGet, "/api/me", nil, refreshResp.AccessToken, nil)
	if status != http.StatusOK {
		t.Fatalf("me after refresh status=%d body=%s", status, body)
	}

	// Reusing the old rotated cookie fails and revokes the family.
	status, body, _ = integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/refresh",
		nil, "", []*http.Cookie{loginCookie})
	if status != http.StatusUnauthorized || !strings.Contains(string(body), "invalid credentials") {
		t.Fatalf("old refresh reuse status=%d body=%s", status, body)
	}
	status, _, _ = integrationJSON(t, client, baseURL, http.MethodGet, "/api/me", nil, refreshResp.AccessToken, nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("access after family revoke status=%d, want 401", status)
	}

	// Login again, then logout invalidates the session.
	status, body, logoutCookie := integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/login",
		map[string]string{"username": username, "password": password}, "", nil)
	if status != http.StatusOK {
		t.Fatalf("second login status=%d body=%s", status, body)
	}
	var secondLogin struct {
		AccessToken string `json:"accessToken"`
	}
	_ = json.Unmarshal(body, &secondLogin)
	if logoutCookie == nil {
		t.Fatal("second login missing cookie")
	}
	status, body, cleared := integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/logout",
		nil, "", []*http.Cookie{logoutCookie})
	if status != http.StatusOK {
		t.Fatalf("logout status=%d body=%s", status, body)
	}
	if cleared == nil || cleared.MaxAge >= 0 {
		t.Fatalf("logout cookie not cleared: %+v", cleared)
	}
	status, _, _ = integrationJSON(t, client, baseURL, http.MethodGet, "/api/me", nil, secondLogin.AccessToken, nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("me after logout status=%d, want 401", status)
	}
	status, _, _ = integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/refresh",
		nil, "", []*http.Cookie{logoutCookie})
	if status != http.StatusUnauthorized {
		t.Fatalf("refresh after logout status=%d, want 401", status)
	}

	// Rate limit on repeated bad credentials for one account.
	limitedUser := "rl_" + suffix
	for i := 0; i < 5; i++ {
		status, body, _ = integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/login",
			map[string]string{"username": limitedUser, "password": "WrongPass123"}, "", nil)
		if status != http.StatusUnauthorized || !strings.Contains(string(body), "invalid credentials") {
			t.Fatalf("rate-limit attempt %d status=%d body=%s", i+1, status, body)
		}
	}
	status, body, _ = integrationJSON(t, client, baseURL, http.MethodPost, "/api/auth/login",
		map[string]string{"username": limitedUser, "password": "WrongPass123"}, "", nil)
	if status != http.StatusTooManyRequests || !strings.Contains(string(body), "too many requests") {
		t.Fatalf("rate limit status=%d body=%s", status, body)
	}
}

func integrationJSON(t *testing.T, client *http.Client, baseURL, method, path string, payload any, bearer string, cookies []*http.Cookie) (int, []byte, *http.Cookie) {
	t.Helper()
	var reader io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal payload: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, baseURL+path, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	for _, ck := range cookies {
		req.AddCookie(&http.Cookie{Name: ck.Name, Value: ck.Value})
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s failed: %v", method, path, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	var refresh *http.Cookie
	for _, ck := range resp.Cookies() {
		if ck.Name == RefreshCookieName {
			refresh = ck
			break
		}
	}
	return resp.StatusCode, body, refresh
}

func assertEdDSAJWT(t *testing.T, token string) {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("jwt parts = %d", len(parts))
	}
	headerRaw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		t.Fatalf("decode jwt header: %v", err)
	}
	var header map[string]any
	if err := json.Unmarshal(headerRaw, &header); err != nil {
		t.Fatalf("unmarshal jwt header: %v", err)
	}
	if header["alg"] != "EdDSA" {
		t.Fatalf("jwt alg = %v, want EdDSA", header["alg"])
	}
	payloadRaw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode jwt payload: %v", err)
	}
	var claims struct {
		Sub string `json:"sub"`
		SID string `json:"sid"`
		Iat int64  `json:"iat"`
		Exp int64  `json:"exp"`
	}
	if err := json.Unmarshal(payloadRaw, &claims); err != nil {
		t.Fatalf("unmarshal jwt claims: %v", err)
	}
	if claims.Sub == "" || claims.SID == "" {
		t.Fatalf("missing sub/sid claims: %s", payloadRaw)
	}
	if claims.Exp-claims.Iat != 900 {
		t.Fatalf("access ttl = %d, want 900", claims.Exp-claims.Iat)
	}
}
