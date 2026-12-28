package auth

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
)

type mockGitHubCode struct {
	challenge   string
	redirectURI string
	user        OAuthUser
}

type mockGitHubToken struct {
	user OAuthUser
}

// MockGitHub is a local OAuth2 provider used for tests and E2E runs. It
// implements the GitHub authorize/token/user endpoints with PKCE S256.
type MockGitHub struct {
	mu           sync.Mutex
	clientID     string
	clientSecret string
	codes        map[string]mockGitHubCode
	tokens       map[string]mockGitHubToken
}

func NewMockGitHub(clientID, clientSecret string) *MockGitHub {
	return &MockGitHub{
		clientID:     clientID,
		clientSecret: clientSecret,
		codes:        map[string]mockGitHubCode{},
		tokens:       map[string]mockGitHubToken{},
	}
}

func (m *MockGitHub) AuthorizeHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	clientID := q.Get("client_id")
	if m.clientID != "" && clientID != m.clientID {
		http.Error(w, `{"error":"invalid_client"}`, http.StatusBadRequest)
		return
	}
	redirectURI := q.Get("redirect_uri")
	state := q.Get("state")
	challenge := q.Get("code_challenge")
	if redirectURI == "" || state == "" || challenge == "" || q.Get("code_challenge_method") != "S256" {
		http.Error(w, `{"error":"invalid_request"}`, http.StatusBadRequest)
		return
	}
	subject := ""
	if ck, err := r.Cookie("mock_github_user"); err == nil {
		subject = strings.TrimSpace(ck.Value)
	}
	if subject == "" {
		subject = strings.TrimSpace(q.Get("mock_user"))
	}
	if subject == "" {
		subject = "1001"
	}
	login := oauthNicknameBase(subject)
	codeBytes := make([]byte, 24)
	if _, err := rand.Read(codeBytes); err != nil {
		http.Error(w, `{"error":"server_error"}`, http.StatusInternalServerError)
		return
	}
	code := base64.RawURLEncoding.EncodeToString(codeBytes)
	m.mu.Lock()
	m.codes[code] = mockGitHubCode{
		challenge:   challenge,
		redirectURI: redirectURI,
		user: OAuthUser{
			Subject: subject,
			Login:   login,
			Email:   "mock@example.com",
		},
	}
	m.mu.Unlock()

	u, err := url.Parse(redirectURI)
	if err != nil {
		http.Error(w, `{"error":"invalid_request"}`, http.StatusBadRequest)
		return
	}
	rq := u.Query()
	rq.Set("code", code)
	rq.Set("state", state)
	u.RawQuery = rq.Encode()
	http.Redirect(w, r, u.String(), http.StatusFound)
}

func (m *MockGitHub) TokenHandler(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		writeMockError(w, "invalid_request")
		return
	}
	clientID := r.Form.Get("client_id")
	clientSecret := r.Form.Get("client_secret")
	if (m.clientID != "" && clientID != m.clientID) || (m.clientSecret != "" && clientSecret != m.clientSecret) {
		writeMockError(w, "invalid_client")
		return
	}
	code := r.Form.Get("code")
	redirectURI := r.Form.Get("redirect_uri")
	verifier := r.Form.Get("code_verifier")
	if code == "" || verifier == "" {
		writeMockError(w, "invalid_grant")
		return
	}
	m.mu.Lock()
	entry, ok := m.codes[code]
	if ok {
		delete(m.codes, code)
	}
	m.mu.Unlock()
	if !ok || entry.redirectURI != redirectURI || pkceChallenge(verifier) != entry.challenge {
		writeMockError(w, "invalid_grant")
		return
	}
	tokenBytes := make([]byte, 24)
	if _, err := rand.Read(tokenBytes); err != nil {
		writeMockError(w, "server_error")
		return
	}
	token := base64.RawURLEncoding.EncodeToString(tokenBytes)
	m.mu.Lock()
	m.tokens[token] = mockGitHubToken{user: entry.user}
	m.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"access_token": token,
		"token_type":   "bearer",
		"scope":        "read:user user:email",
	})
}

func (m *MockGitHub) UserHandler(w http.ResponseWriter, r *http.Request) {
	header := r.Header.Get("Authorization")
	token := ""
	if parts := strings.SplitN(header, " ", 2); len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		token = strings.TrimSpace(parts[1])
	}
	m.mu.Lock()
	entry, ok := m.tokens[token]
	m.mu.Unlock()
	if token == "" || !ok {
		writeMockError(w, "bad_credentials")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"id":    entry.user.Subject,
		"login": entry.user.Login,
		"email": entry.user.Email,
	})
}

func writeMockError(w http.ResponseWriter, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusBadRequest)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": code})
}

// NewMockGitHubProvider returns a GitHubOAuthProvider pointing at the mock
// endpoints under the given public base and internal base URLs.
func NewMockGitHubProvider(publicBase, internalBase, clientID, clientSecret string) *GitHubOAuthProvider {
	return NewGitHubOAuthProvider(GitHubOAuthConfig{
		AuthorizeURL: strings.TrimRight(publicBase, "/") + "/oauth2/mock/github/authorize",
		TokenURL:     strings.TrimRight(internalBase, "/") + "/oauth2/mock/github/token",
		UserInfoURL:  strings.TrimRight(internalBase, "/") + "/oauth2/mock/github/user",
		ClientID:     clientID,
		ClientSecret: clientSecret,
		CallbackURL:  strings.TrimRight(publicBase, "/") + "/oauth2/callback/github",
	})
}
