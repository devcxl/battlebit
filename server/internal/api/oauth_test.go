package api

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
)

const testFrontendRedirect = "https://frontend.test/auth/callback"

type oauthTestEnv struct {
	t      *testing.T
	server *httptest.Server
	svc    *auth.Service
	store  *auth.MemoryStore
	client *http.Client

	clockMu sync.Mutex
	now     time.Time
}

func newOAuthTestEnv(t *testing.T, mockClientID, mockSecret string) *oauthTestEnv {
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
	svc, err := auth.NewService(store, auth.TestPasswordHasher(), tm, auth.NewSnowflake(7), 30*24*time.Hour)
	if err != nil {
		t.Fatalf("service: %v", err)
	}
	env := &oauthTestEnv{
		t:      t,
		svc:    svc,
		store:  store,
		client: &http.Client{Timeout: 10 * time.Second},
		now:    time.Now().Add(-10 * time.Minute),
	}
	svc.SetClock(func() time.Time {
		env.clockMu.Lock()
		defer env.clockMu.Unlock()
		return env.now
	})
	mock := auth.NewMockGitHub(mockClientID, mockSecret)
	router := NewRouter(fakeChecker{}, WithConfig(Config{
		Auth:           svc,
		RefreshTTL:     30 * 24 * time.Hour,
		CookieSecure:   true,
		AllowedOrigins: []string{testFrontendRedirect},
		OAuthMock:      mock,
	}))
	env.server = httptest.NewServer(router)
	t.Cleanup(env.server.Close)
	svc.ConfigureOAuth(auth.OAuthConfig{
		Providers: map[string]auth.OAuthProvider{
			auth.ProviderGitHub: auth.NewMockGitHubProvider(env.server.URL, env.server.URL, mockClientID, mockSecret),
		},
		AllowedRedirectURIs: []string{testFrontendRedirect, "https://frontend.test"},
		StateTTL:            10 * time.Minute,
		CodeTTL:             60 * time.Second,
	})
	return env
}

func (e *oauthTestEnv) advance(d time.Duration) {
	e.clockMu.Lock()
	e.now = e.now.Add(d)
	e.clockMu.Unlock()
}

func (e *oauthTestEnv) request(method, rawURL string, body any, headers map[string]string, cookies ...*http.Cookie) (*http.Response, []byte) {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, rawURL, reader)
	if err != nil {
		e.t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	for _, ck := range cookies {
		req.AddCookie(ck)
	}
	client := *e.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		e.t.Fatalf("%s %s: %v", method, rawURL, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp, data
}

func findCookie(cookies []*http.Cookie, name string) *http.Cookie {
	for _, c := range cookies {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func (e *oauthTestEnv) oauthLogin(mockSubject string) (frontendLocation string) {
	e.t.Helper()
	authorizeURL := e.server.URL + "/oauth2/authorize/github?redirect_uri=" + url.QueryEscape(testFrontendRedirect)
	resp, _ := e.request(http.MethodGet, authorizeURL, nil, nil)
	if resp.StatusCode != http.StatusFound {
		e.t.Fatalf("authorize status=%d", resp.StatusCode)
	}
	stateCookie := findCookie(resp.Cookies(), oauthStateCookieName)
	if stateCookie == nil || stateCookie.Value == "" || !stateCookie.HttpOnly {
		e.t.Fatalf("missing state cookie: %+v", stateCookie)
	}
	providerLoc := resp.Header.Get("Location")
	pu, err := url.Parse(providerLoc)
	if err != nil {
		e.t.Fatalf("parse provider location: %v", err)
	}
	q := pu.Query()
	if q.Get("code_challenge") == "" || q.Get("code_challenge_method") != "S256" {
		e.t.Fatalf("authorize missing PKCE: %s", providerLoc)
	}
	if q.Get("state") == "" || q.Get("redirect_uri") != e.server.URL+"/oauth2/callback/github" {
		e.t.Fatalf("authorize params wrong: %s", providerLoc)
	}

	// Simulate the browser following the provider authorize endpoint.
	resp2, _ := e.request(http.MethodGet, providerLoc, nil, nil, &http.Cookie{Name: "mock_github_user", Value: mockSubject})
	if resp2.StatusCode != http.StatusFound {
		e.t.Fatalf("mock authorize status=%d", resp2.StatusCode)
	}
	callbackLoc := resp2.Header.Get("Location")
	if !strings.HasPrefix(callbackLoc, e.server.URL+"/oauth2/callback/github?") {
		e.t.Fatalf("unexpected callback location: %s", callbackLoc)
	}
	resp3, _ := e.request(http.MethodGet, callbackLoc, nil, nil, stateCookie)
	if resp3.StatusCode != http.StatusFound {
		e.t.Fatalf("callback status=%d body=%s", resp3.StatusCode, resp3.Header.Get("Location"))
	}
	frontendLoc := resp3.Header.Get("Location")
	// Replaying the same state must be rejected (state is one-time).
	respReplay, _ := e.request(http.MethodGet, callbackLoc, nil, nil, stateCookie)
	if respReplay.StatusCode != http.StatusBadRequest {
		e.t.Fatalf("state replay status=%d, want 400", respReplay.StatusCode)
	}
	if cleared := findCookie(resp3.Cookies(), oauthStateCookieName); cleared == nil || cleared.MaxAge >= 0 {
		e.t.Fatalf("state cookie not cleared: %+v", cleared)
	}
	return frontendLoc
}

func (e *oauthTestEnv) oauthBind(bearerToken, mockSubject string) string {
	e.t.Helper()
	resp, data := e.request(http.MethodPost, e.server.URL+"/api/me/identities/github/bind",
		map[string]string{"redirectUri": testFrontendRedirect},
		map[string]string{"Authorization": "Bearer " + bearerToken})
	if resp.StatusCode != http.StatusOK {
		e.t.Fatalf("bind start status=%d body=%s", resp.StatusCode, data)
	}
	var body struct {
		AuthorizeURL string `json:"authorizeUrl"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		e.t.Fatalf("decode bind response: %v body=%s", err, data)
	}
	stateCookie := findCookie(resp.Cookies(), oauthStateCookieName)
	if stateCookie == nil {
		e.t.Fatal("bind missing state cookie")
	}
	resp2, _ := e.request(http.MethodGet, body.AuthorizeURL, nil, nil, &http.Cookie{Name: "mock_github_user", Value: mockSubject})
	if resp2.StatusCode != http.StatusFound {
		e.t.Fatalf("mock authorize status=%d", resp2.StatusCode)
	}
	resp3, _ := e.request(http.MethodGet, resp2.Header.Get("Location"), nil, nil, stateCookie)
	if resp3.StatusCode != http.StatusFound {
		e.t.Fatalf("bind callback status=%d", resp3.StatusCode)
	}
	return resp3.Header.Get("Location")
}

func (e *oauthTestEnv) exchangeCode(code string) (*http.Response, map[string]any) {
	e.t.Helper()
	resp, data := e.request(http.MethodPost, e.server.URL+"/api/auth/oauth/exchange", map[string]string{"code": code}, nil)
	var body map[string]any
	_ = json.Unmarshal(data, &body)
	return resp, body
}

func codeFromLocation(t *testing.T, loc string) string {
	t.Helper()
	u, err := url.Parse(loc)
	if err != nil {
		t.Fatalf("parse frontend location %q: %v", loc, err)
	}
	if !strings.HasPrefix(loc, testFrontendRedirect) {
		t.Fatalf("redirect left whitelist: %s", loc)
	}
	q := u.Query()
	for key := range q {
		if key != "code" && key != "oauth" && key != "error" {
			t.Fatalf("unexpected redirect param %q in %s", key, loc)
		}
	}
	code := q.Get("code")
	if code == "" {
		t.Fatalf("missing one-time code in %s", loc)
	}
	if strings.Contains(loc, "eyJ") || strings.Contains(strings.ToLower(loc), "access_token") || strings.Contains(strings.ToLower(loc), "bearer") {
		t.Fatalf("token leaked into URL: %s", loc)
	}
	if strings.Count(code, ".") == 2 {
		t.Fatalf("redirect code looks like a JWT: %s", code)
	}
	return code
}

func (e *oauthTestEnv) registerLocal(username, nickname, password string) {
	e.t.Helper()
	resp, data := e.request(http.MethodPost, e.server.URL+"/api/auth/register",
		map[string]string{"username": username, "password": password, "nickname": nickname}, nil)
	if resp.StatusCode != http.StatusCreated {
		e.t.Fatalf("register status=%d body=%s", resp.StatusCode, data)
	}
}

func (e *oauthTestEnv) loginLocal(username, password string) (*http.Response, map[string]any) {
	e.t.Helper()
	resp, data := e.request(http.MethodPost, e.server.URL+"/api/auth/login",
		map[string]string{"username": username, "password": password}, nil)
	var body map[string]any
	_ = json.Unmarshal(data, &body)
	return resp, body
}

func accessTokenFrom(body map[string]any) string {
	token, _ := body["accessToken"].(string)
	return token
}

func userIDFrom(body map[string]any) string {
	u, _ := body["user"].(map[string]any)
	id, _ := u["id"].(string)
	return id
}

func TestOAuthAuthorizeRedirectWhitelistAndStateCookie(t *testing.T) {
	env := newOAuthTestEnv(t, "mock-client", "mock-secret")

	// Redirect URI host not in whitelist is rejected.
	resp, data := env.request(http.MethodGet,
		env.server.URL+"/oauth2/authorize/github?redirect_uri="+url.QueryEscape("https://evil.example/callback"), nil, nil)
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(data), "invalid_redirect_uri") {
		t.Fatalf("bad redirect status=%d body=%s", resp.StatusCode, data)
	}

	// Whitelisted redirect redirects to provider with state + PKCE.
	resp, _ = env.request(http.MethodGet, env.server.URL+"/oauth2/authorize/github?redirect_uri="+
		url.QueryEscape(testFrontendRedirect), nil, nil)
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("authorize status=%d", resp.StatusCode)
	}
	if findCookie(resp.Cookies(), oauthStateCookieName) == nil {
		t.Fatal("authorize did not set state cookie")
	}
	loc := resp.Header.Get("Location")
	if !strings.Contains(loc, "/oauth2/mock/github/authorize?") ||
		!strings.Contains(loc, "code_challenge=") || !strings.Contains(loc, "code_challenge_method=S256") {
		t.Fatalf("unexpected authorize redirect: %s", loc)
	}

	// Callback with mismatched state cookie is rejected.
	resp, _ = env.request(http.MethodGet, env.server.URL+"/oauth2/callback/github?state=abc&code=xyz", nil, nil,
		&http.Cookie{Name: oauthStateCookieName, Value: "mismatch"})
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("state mismatch status=%d, want 400", resp.StatusCode)
	}
}

func TestOAuthLoginFlowAndOneTimeCode(t *testing.T) {
	env := newOAuthTestEnv(t, "mock-client", "mock-secret")

	loc := env.oauthLogin("alice")
	code := codeFromLocation(t, loc)

	// Exchange succeeds and returns a session with refresh cookie.
	resp, body := env.exchangeCode(code)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("exchange status=%d body=%v", resp.StatusCode, body)
	}
	if accessTokenFrom(body) == "" || userIDFrom(body) == "" {
		t.Fatalf("unexpected exchange body: %v", body)
	}
	refresh := findCookie(resp.Cookies(), RefreshCookieName)
	if refresh == nil || !refresh.HttpOnly || !refresh.Secure || refresh.SameSite != http.SameSiteLaxMode {
		t.Fatalf("refresh cookie attrs wrong: %+v", refresh)
	}

	// Replay is rejected.
	resp, body = env.exchangeCode(code)
	if resp.StatusCode != http.StatusUnauthorized || body["error"] != "invalid_code" {
		t.Fatalf("replay status=%d body=%v", resp.StatusCode, body)
	}

	// Expiry (>60s) is rejected.
	expiredLoc := env.oauthLogin("bob")
	expiredCode := codeFromLocation(t, expiredLoc)
	env.advance(61 * time.Second)
	resp, body = env.exchangeCode(expiredCode)
	if resp.StatusCode != http.StatusUnauthorized || body["error"] != "invalid_code" {
		t.Fatalf("expired code status=%d body=%v", resp.StatusCode, body)
	}
}

func TestOAuthMatchesProviderSubjectNotEmail(t *testing.T) {
	env := newOAuthTestEnv(t, "mock-client", "mock-secret")

	// Same subject logs into the same account.
	firstCode := codeFromLocation(t, env.oauthLogin("alice"))
	_, firstBody := env.exchangeCode(firstCode)
	firstID := userIDFrom(firstBody)

	secondCode := codeFromLocation(t, env.oauthLogin("alice"))
	_, secondBody := env.exchangeCode(secondCode)
	if userIDFrom(secondBody) != firstID {
		t.Fatalf("same subject created different user: %s vs %s", firstID, userIDFrom(secondBody))
	}

	// Different subject with the same mock email creates a separate account.
	otherCode := codeFromLocation(t, env.oauthLogin("bob"))
	_, otherBody := env.exchangeCode(otherCode)
	if userIDFrom(otherBody) == firstID {
		t.Fatalf("different subject merged into existing user %s", firstID)
	}

	// A local account is not merged by email with an OAuth login.
	env.registerLocal("local_user", "LocalNick", "Passw0rd123")
	localResp, localBody := env.loginLocal("local_user", "Passw0rd123")
	if localResp.StatusCode != http.StatusOK {
		t.Fatalf("local login status=%d", localResp.StatusCode)
	}
	localID := userIDFrom(localBody)
	oauthCode := codeFromLocation(t, env.oauthLogin("carol"))
	_, oauthBody := env.exchangeCode(oauthCode)
	if userIDFrom(oauthBody) == localID {
		t.Fatalf("OAuth login merged into local account by email")
	}
}

func TestOAuthBindUnbindRequiresAuthAndIdentityUniqueness(t *testing.T) {
	env := newOAuthTestEnv(t, "mock-client", "mock-secret")

	// Unauthenticated bind/unbind are rejected.
	resp, _ := env.request(http.MethodPost, env.server.URL+"/api/me/identities/github/bind",
		map[string]string{"redirectUri": testFrontendRedirect}, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauth bind status=%d, want 401", resp.StatusCode)
	}
	resp, _ = env.request(http.MethodDelete, env.server.URL+"/api/me/identities/github", nil, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauth unbind status=%d, want 401", resp.StatusCode)
	}

	env.registerLocal("binder", "Binder", "Passw0rd123")
	_, loginBody := env.loginLocal("binder", "Passw0rd123")
	token := accessTokenFrom(loginBody)

	// Bind GitHub.
	loc := env.oauthBind(token, "alice")
	u, _ := url.Parse(loc)
	if u.Query().Get("oauth") != "bound" || u.Query().Get("token") != "" || u.Query().Get("code") != "" {
		t.Fatalf("unexpected bind redirect: %s", loc)
	}

	// Identities list shows local + github.
	resp, data := env.request(http.MethodGet, env.server.URL+"/api/me/identities", nil,
		map[string]string{"Authorization": "Bearer " + token})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list identities status=%d body=%s", resp.StatusCode, data)
	}
	var identities struct {
		Identities []map[string]any `json:"identities"`
	}
	_ = json.Unmarshal(data, &identities)
	var providers []string
	for _, info := range identities.Identities {
		providers = append(providers, info["provider"].(string))
	}
	if !contains(providers, "local") || !contains(providers, "github") {
		t.Fatalf("identities = %v, want local+github", providers)
	}

	// Another local user cannot bind the same GitHub identity.
	env.registerLocal("other", "OtherNick", "Passw0rd123")
	_, otherBody := env.loginLocal("other", "Passw0rd123")
	otherToken := accessTokenFrom(otherBody)
	conflictLoc := env.oauthBind(otherToken, "alice")
	cu, _ := url.Parse(conflictLoc)
	if cu.Query().Get("error") != "identity_taken" {
		t.Fatalf("bind conflict redirect = %s", conflictLoc)
	}

	// Unbind GitHub keeps local identity.
	resp, data = env.request(http.MethodDelete, env.server.URL+"/api/me/identities/github", nil,
		map[string]string{"Authorization": "Bearer " + token})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("unbind status=%d body=%s", resp.StatusCode, data)
	}
	resp, data = env.request(http.MethodGet, env.server.URL+"/api/me/identities", nil,
		map[string]string{"Authorization": "Bearer " + token})
	_ = json.Unmarshal(data, &identities)
	if len(identities.Identities) != 1 || identities.Identities[0]["provider"] != "local" {
		t.Fatalf("identities after unbind = %v", identities.Identities)
	}
	// Unbinding again reports not found.
	resp, data = env.request(http.MethodDelete, env.server.URL+"/api/me/identities/github", nil,
		map[string]string{"Authorization": "Bearer " + token})
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("second unbind status=%d body=%s", resp.StatusCode, data)
	}

	// OAuth-only user cannot unbind their last identity.
	oauthOnlyCode := codeFromLocation(t, env.oauthLogin("onlyoauth"))
	_, oauthOnlyBody := env.exchangeCode(oauthOnlyCode)
	oauthOnlyToken := accessTokenFrom(oauthOnlyBody)
	resp, data = env.request(http.MethodDelete, env.server.URL+"/api/me/identities/github", nil,
		map[string]string{"Authorization": "Bearer " + oauthOnlyToken})
	if resp.StatusCode != http.StatusConflict || !strings.Contains(string(data), "last_identity") {
		t.Fatalf("unbind last identity status=%d body=%s", resp.StatusCode, data)
	}
}

func TestOAuthPasswordResetAndChangePassword(t *testing.T) {
	env := newOAuthTestEnv(t, "mock-client", "mock-secret")

	env.registerLocal("resetuser", "ResetUser", "OldPass123")
	resp, localBody := env.loginLocal("resetuser", "OldPass123")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("local login status=%d", resp.StatusCode)
	}
	localToken := accessTokenFrom(localBody)

	// Without an OAuth login proof reset is rejected.
	resp, data := env.request(http.MethodPost, env.server.URL+"/api/auth/reset-password",
		map[string]string{"newPassword": "NewPass123"},
		map[string]string{"Authorization": "Bearer " + localToken})
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(data), "oauth_login_required") {
		t.Fatalf("reset without oauth status=%d body=%s", resp.StatusCode, data)
	}

	// Bind GitHub, then log in through OAuth: same GitHub subject matches the
	// bound local account.
	bindLoc := env.oauthBind(localToken, "alice")
	if bu, _ := url.Parse(bindLoc); bu.Query().Get("oauth") != "bound" {
		t.Fatalf("bind failed: %s", bindLoc)
	}
	oauthCode := codeFromLocation(t, env.oauthLogin("alice"))
	_, oauthBody := env.exchangeCode(oauthCode)
	oauthToken := accessTokenFrom(oauthBody)
	if userIDFrom(oauthBody) != userIDFrom(localBody) {
		t.Fatalf("bound GitHub login did not match local account")
	}

	// Reset local password via recent OAuth login.
	resp, data = env.request(http.MethodPost, env.server.URL+"/api/auth/reset-password",
		map[string]string{"newPassword": "NewPass123"},
		map[string]string{"Authorization": "Bearer " + oauthToken})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("reset password status=%d body=%s", resp.StatusCode, data)
	}
	resp, _ = env.loginLocal("resetuser", "OldPass123")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("old password still works: status=%d", resp.StatusCode)
	}
	resp, localBody = env.loginLocal("resetuser", "NewPass123")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("new password login status=%d", resp.StatusCode)
	}
	localToken = accessTokenFrom(localBody)

	// Change password requires the current password.
	resp, data = env.request(http.MethodPost, env.server.URL+"/api/me/password",
		map[string]string{"currentPassword": "WrongPass123", "newPassword": "ThirdPass123"},
		map[string]string{"Authorization": "Bearer " + localToken})
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("wrong current password status=%d body=%s", resp.StatusCode, data)
	}
	unauth, _ := env.request(http.MethodPost, env.server.URL+"/api/me/password",
		map[string]string{"currentPassword": "NewPass123", "newPassword": "ThirdPass123"}, nil)
	if unauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauth change password status=%d", unauth.StatusCode)
	}
	resp, data = env.request(http.MethodPost, env.server.URL+"/api/me/password",
		map[string]string{"currentPassword": "NewPass123", "newPassword": "ThirdPass123"},
		map[string]string{"Authorization": "Bearer " + localToken})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("change password status=%d body=%s", resp.StatusCode, data)
	}
	resp, _ = env.loginLocal("resetuser", "ThirdPass123")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login with changed password status=%d", resp.StatusCode)
	}

	// OAuth-only accounts have no local identity to reset.
	onlyCode := codeFromLocation(t, env.oauthLogin("oauthonly2"))
	_, onlyBody := env.exchangeCode(onlyCode)
	onlyToken := accessTokenFrom(onlyBody)
	resp, data = env.request(http.MethodPost, env.server.URL+"/api/auth/reset-password",
		map[string]string{"newPassword": "NewPass123"},
		map[string]string{"Authorization": "Bearer " + onlyToken})
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(data), "no_local_identity") {
		t.Fatalf("oauth-only reset status=%d body=%s", resp.StatusCode, data)
	}
}

func contains(list []string, target string) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}
