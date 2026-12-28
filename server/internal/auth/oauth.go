package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	ProviderGitHub = "github"

	oauthStateTTL = 10 * time.Minute
	oauthCodeTTL  = 60 * time.Second
	oauthProofTTL = 15 * time.Minute
)

var (
	ErrOAuthNotConfigured   = errors.New("oauth provider not configured")
	ErrOAuthUnsupported     = errors.New("oauth provider unsupported")
	ErrOAuthRedirectURI     = errors.New("redirect uri not allowed")
	ErrInvalidOAuthState    = errors.New("invalid oauth state")
	ErrInvalidOAuthCode     = errors.New("invalid oauth code")
	ErrOAuthProviderFailure = errors.New("oauth provider failure")
	ErrOAuthLoginRequired   = errors.New("oauth login required")
)

// OAuthUser is the normalized profile returned by an OAuth provider.
type OAuthUser struct {
	Subject string
	Login   string
	Email   string
}

// OAuthProvider abstracts an OAuth2 authorization-code provider with PKCE.
type OAuthProvider interface {
	Name() string
	CallbackURL() string
	AuthCodeURL(state, codeChallenge string) string
	ExchangeCode(ctx context.Context, code, codeVerifier string) (string, error)
	FetchUser(ctx context.Context, accessToken string) (OAuthUser, error)
}

// OAuthConfig configures providers, frontend redirect whitelist and TTLs.
type OAuthConfig struct {
	Providers           map[string]OAuthProvider
	AllowedRedirectURIs []string
	StateTTL            time.Duration
	CodeTTL             time.Duration
	ProofTTL            time.Duration
}

// GitHubOAuthConfig holds GitHub OAuth endpoint and client configuration.
type GitHubOAuthConfig struct {
	AuthorizeURL string
	TokenURL     string
	UserInfoURL  string
	ClientID     string
	ClientSecret string
	CallbackURL  string
	Scopes       string
	HTTPClient   *http.Client
}

// GitHubOAuthProvider implements OAuthProvider for GitHub-compatible endpoints.
type GitHubOAuthProvider struct {
	cfg    GitHubOAuthConfig
	client *http.Client
}

func NewGitHubOAuthProvider(cfg GitHubOAuthConfig) *GitHubOAuthProvider {
	if cfg.AuthorizeURL == "" {
		cfg.AuthorizeURL = "https://github.com/login/oauth/authorize"
	}
	if cfg.TokenURL == "" {
		cfg.TokenURL = "https://github.com/login/oauth/access_token"
	}
	if cfg.UserInfoURL == "" {
		cfg.UserInfoURL = "https://api.github.com/user"
	}
	if cfg.Scopes == "" {
		cfg.Scopes = "read:user user:email"
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return &GitHubOAuthProvider{cfg: cfg, client: client}
}

func (p *GitHubOAuthProvider) Name() string        { return ProviderGitHub }
func (p *GitHubOAuthProvider) CallbackURL() string { return p.cfg.CallbackURL }
func (p *GitHubOAuthProvider) Configured() bool {
	return p.cfg.ClientID != "" && p.cfg.ClientSecret != "" && p.cfg.CallbackURL != ""
}

func (p *GitHubOAuthProvider) AuthCodeURL(state, codeChallenge string) string {
	u, err := url.Parse(p.cfg.AuthorizeURL)
	if err != nil {
		return ""
	}
	q := u.Query()
	q.Set("client_id", p.cfg.ClientID)
	q.Set("redirect_uri", p.cfg.CallbackURL)
	q.Set("scope", p.cfg.Scopes)
	q.Set("state", state)
	q.Set("code_challenge", codeChallenge)
	q.Set("code_challenge_method", "S256")
	u.RawQuery = q.Encode()
	return u.String()
}

type githubTokenResponse struct {
	AccessToken string `json:"access_token"`
	TokenType   string `json:"token_type"`
	Error       string `json:"error"`
	ErrorDesc   string `json:"error_description"`
}

func (p *GitHubOAuthProvider) ExchangeCode(ctx context.Context, code, codeVerifier string) (string, error) {
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("redirect_uri", p.cfg.CallbackURL)
	form.Set("client_id", p.cfg.ClientID)
	form.Set("client_secret", p.cfg.ClientSecret)
	form.Set("code_verifier", codeVerifier)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.cfg.TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := p.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrOAuthProviderFailure, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrOAuthProviderFailure, err)
	}
	var parsed githubTokenResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", fmt.Errorf("%w: invalid token response", ErrOAuthProviderFailure)
	}
	if resp.StatusCode != http.StatusOK || parsed.Error != "" || parsed.AccessToken == "" {
		return "", fmt.Errorf("%w: %s", ErrOAuthProviderFailure, parsed.Error)
	}
	return parsed.AccessToken, nil
}

func (p *GitHubOAuthProvider) FetchUser(ctx context.Context, accessToken string) (OAuthUser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.cfg.UserInfoURL, nil)
	if err != nil {
		return OAuthUser{}, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "battlebit-api")
	resp, err := p.client.Do(req)
	if err != nil {
		return OAuthUser{}, fmt.Errorf("%w: %v", ErrOAuthProviderFailure, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return OAuthUser{}, fmt.Errorf("%w: user info status %d", ErrOAuthProviderFailure, resp.StatusCode)
	}
	var raw struct {
		ID    json.RawMessage `json:"id"`
		Login string          `json:"login"`
		Email string          `json:"email"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&raw); err != nil {
		return OAuthUser{}, fmt.Errorf("%w: invalid user response", ErrOAuthProviderFailure)
	}
	subject := strings.TrimSpace(strings.Trim(string(raw.ID), `"`))
	if subject == "" || subject == "null" {
		return OAuthUser{}, fmt.Errorf("%w: missing user id", ErrOAuthProviderFailure)
	}
	return OAuthUser{Subject: subject, Login: raw.Login, Email: raw.Email}, nil
}

type oauthState struct {
	Provider    string
	RedirectURI string
	Verifier    string
	Mode        string
	UserID      int64
	ExpiresAt   time.Time
}

type oauthCode struct {
	UserID    int64
	ExpiresAt time.Time
}

// OAuthCallbackResult describes where to redirect the browser after callback.
type OAuthCallbackResult struct {
	RedirectURL string
	Mode        string
}

// HashOAuthSubject returns the SHA-256 hex digest bound to provider+subject.
func HashOAuthSubject(provider, subject string) string {
	sum := sha256.Sum256([]byte("oauth:" + provider + ":" + subject))
	return fmt.Sprintf("%x", sum[:])
}

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func randomToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// ConfigureOAuth installs OAuth providers and security settings.
func (s *Service) ConfigureOAuth(cfg OAuthConfig) {
	if cfg.StateTTL <= 0 {
		cfg.StateTTL = oauthStateTTL
	}
	if cfg.CodeTTL <= 0 {
		cfg.CodeTTL = oauthCodeTTL
	}
	if cfg.ProofTTL <= 0 {
		cfg.ProofTTL = oauthProofTTL
	}
	providers := make(map[string]OAuthProvider, len(cfg.Providers))
	for name, provider := range cfg.Providers {
		if provider == nil {
			continue
		}
		if gh, ok := provider.(*GitHubOAuthProvider); ok && !gh.Configured() {
			continue
		}
		if name == "" {
			name = provider.Name()
		}
		providers[name] = provider
	}
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	s.oauthCfg = cfg
	s.oauthProviders = providers
	s.oauthStates = map[string]oauthState{}
	s.oauthCodes = map[string]oauthCode{}
	s.oauthProofs = map[int64]time.Time{}
}

func (s *Service) oauthProvider(name string) (OAuthProvider, OAuthConfig, error) {
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	provider, ok := s.oauthProviders[name]
	if !ok {
		if _, known := map[string]bool{ProviderGitHub: true}[name]; known {
			return nil, OAuthConfig{}, ErrOAuthNotConfigured
		}
		return nil, OAuthConfig{}, ErrOAuthUnsupported
	}
	return provider, s.oauthCfg, nil
}

func (s *Service) validateRedirectURI(cfg OAuthConfig, raw string) error {
	if raw == "" {
		return ErrOAuthRedirectURI
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ErrOAuthRedirectURI
	}
	target := canonicalHostPort(u)
	for _, allowedRaw := range cfg.AllowedRedirectURIs {
		allowed, err := url.Parse(strings.TrimSpace(allowedRaw))
		if err != nil || allowed.Host == "" {
			continue
		}
		if canonicalHostPort(allowed) == target {
			return nil
		}
	}
	return ErrOAuthRedirectURI
}

func canonicalHostPort(u *url.URL) string {
	host := strings.ToLower(u.Hostname())
	port := u.Port()
	if port == "" {
		switch strings.ToLower(u.Scheme) {
		case "https":
			port = "443"
		case "http":
			port = "80"
		}
	}
	return host + ":" + port
}

func (s *Service) newOAuthState(provider, redirectURI, mode string, userID int64, ttl time.Duration) (state, verifier, challenge string, err error) {
	state, err = randomToken()
	if err != nil {
		return "", "", "", err
	}
	verifier, err = randomToken()
	if err != nil {
		return "", "", "", err
	}
	challenge = pkceChallenge(verifier)
	s.oauthMu.Lock()
	s.oauthStates[state] = oauthState{
		Provider:    provider,
		RedirectURI: redirectURI,
		Verifier:    verifier,
		Mode:        mode,
		UserID:      userID,
		ExpiresAt:   s.now().Add(ttl),
	}
	s.oauthMu.Unlock()
	return state, verifier, challenge, nil
}

// BeginOAuthLogin creates OAuth state+PKCE and returns the provider authorize
// URL together with the state cookie value.
func (s *Service) BeginOAuthLogin(provider, redirectURI string) (authorizeURL, state string, err error) {
	p, cfg, err := s.oauthProvider(provider)
	if err != nil {
		return "", "", err
	}
	if err := s.validateRedirectURI(cfg, redirectURI); err != nil {
		return "", "", err
	}
	state, _, challenge, err := s.newOAuthState(provider, redirectURI, "login", 0, cfg.StateTTL)
	if err != nil {
		return "", "", err
	}
	authorizeURL = p.AuthCodeURL(state, challenge)
	if authorizeURL == "" {
		return "", "", ErrOAuthNotConfigured
	}
	return authorizeURL, state, nil
}

// BeginOAuthBind creates a bind-mode OAuth state tied to the authenticated
// user and returns the provider authorize URL and state cookie value.
func (s *Service) BeginOAuthBind(ctx context.Context, accessToken, provider, redirectURI string) (authorizeURL, state string, err error) {
	profile, _, err := s.authenticateSession(ctx, accessToken)
	if err != nil {
		return "", "", err
	}
	p, cfg, err := s.oauthProvider(provider)
	if err != nil {
		return "", "", err
	}
	if err := s.validateRedirectURI(cfg, redirectURI); err != nil {
		return "", "", err
	}
	state, _, challenge, err := s.newOAuthState(provider, redirectURI, "bind", profile.UserID, cfg.StateTTL)
	if err != nil {
		return "", "", err
	}
	authorizeURL = p.AuthCodeURL(state, challenge)
	if authorizeURL == "" {
		return "", "", ErrOAuthNotConfigured
	}
	return authorizeURL, state, nil
}

func (s *Service) consumeOAuthState(state, provider string) (oauthState, error) {
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	st, ok := s.oauthStates[state]
	if ok {
		delete(s.oauthStates, state)
	}
	if !ok || st.Provider != provider || !st.ExpiresAt.After(s.now()) {
		return oauthState{}, ErrInvalidOAuthState
	}
	return st, nil
}

func redirectWithParams(base string, values map[string]string) string {
	u, err := url.Parse(base)
	if err != nil {
		return base
	}
	q := u.Query()
	for k, v := range values {
		q.Set(k, v)
	}
	u.RawQuery = q.Encode()
	return u.String()
}

// CompleteOAuthCallback validates state, exchanges the provider code, matches
// or creates the identity and returns the frontend redirect (one-time code for
// login, oauth=bound for bind).
func (s *Service) CompleteOAuthCallback(ctx context.Context, provider, stateParam, codeParam, providerError string) (OAuthCallbackResult, error) {
	p, cfg, err := s.oauthProvider(provider)
	if err != nil {
		return OAuthCallbackResult{}, err
	}
	st, err := s.consumeOAuthState(stateParam, provider)
	if err != nil {
		return OAuthCallbackResult{}, err
	}
	if providerError != "" || codeParam == "" {
		return OAuthCallbackResult{
			RedirectURL: redirectWithParams(st.RedirectURI, map[string]string{"error": "oauth_denied"}),
			Mode:        st.Mode,
		}, nil
	}
	accessToken, err := p.ExchangeCode(ctx, codeParam, st.Verifier)
	if err != nil {
		return OAuthCallbackResult{
			RedirectURL: redirectWithParams(st.RedirectURI, map[string]string{"error": "oauth_failed"}),
			Mode:        st.Mode,
		}, nil
	}
	userInfo, err := p.FetchUser(ctx, accessToken)
	if err != nil || userInfo.Subject == "" {
		return OAuthCallbackResult{
			RedirectURL: redirectWithParams(st.RedirectURI, map[string]string{"error": "oauth_failed"}),
			Mode:        st.Mode,
		}, nil
	}
	subjectHash := HashOAuthSubject(provider, userInfo.Subject)

	if st.Mode == "bind" {
		identity := &OAuthIdentity{
			ID:          s.ids.Next(),
			UserID:      st.UserID,
			Provider:    provider,
			SubjectHash: subjectHash,
			Status:      1,
			Deleted:     0,
		}
		if err := s.store.LinkOAuthIdentity(ctx, identity); err != nil {
			if errors.Is(err, ErrIdentityTaken) {
				return OAuthCallbackResult{
					RedirectURL: redirectWithParams(st.RedirectURI, map[string]string{"error": "identity_taken"}),
					Mode:        st.Mode,
				}, nil
			}
			return OAuthCallbackResult{}, err
		}
		return OAuthCallbackResult{
			RedirectURL: redirectWithParams(st.RedirectURI, map[string]string{"oauth": "bound"}),
			Mode:        st.Mode,
		}, nil
	}

	userID, err := s.matchOrCreateOAuthUser(ctx, provider, subjectHash, userInfo)
	if err != nil {
		return OAuthCallbackResult{}, err
	}
	code, err := randomToken()
	if err != nil {
		return OAuthCallbackResult{}, err
	}
	s.oauthMu.Lock()
	s.oauthCodes[code] = oauthCode{UserID: userID, ExpiresAt: s.now().Add(cfg.CodeTTL)}
	s.oauthMu.Unlock()
	return OAuthCallbackResult{
		RedirectURL: redirectWithParams(st.RedirectURI, map[string]string{"code": code}),
		Mode:        st.Mode,
	}, nil
}

func (s *Service) matchOrCreateOAuthUser(ctx context.Context, provider, subjectHash string, userInfo OAuthUser) (int64, error) {
	ident, err := s.store.FindOAuthIdentity(ctx, provider, subjectHash)
	if err == nil {
		return ident.UserID, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return 0, err
	}
	base := oauthNicknameBase(userInfo.Login)
	for attempt := 0; attempt < 8; attempt++ {
		nickname := base
		if attempt > 0 {
			suffix, rerr := randomNicknameSuffix()
			if rerr != nil {
				return 0, rerr
			}
			trimmed := base
			maxRunes := 20 - len(suffix)
			if runes := []rune(trimmed); len(runes) > maxRunes {
				trimmed = string(runes[:maxRunes])
			}
			nickname = trimmed + suffix
		}
		userID := s.ids.Next()
		identityID := s.ids.Next()
		profileID := s.ids.Next()
		user := &User{ID: userID, Status: 1, Deleted: 0}
		identity := &OAuthIdentity{
			ID:          identityID,
			UserID:      userID,
			Provider:    provider,
			SubjectHash: subjectHash,
			Status:      1,
			Deleted:     0,
		}
		profile := &Profile{
			ID:             profileID,
			UserID:         userID,
			Nickname:       nickname,
			PreferredClass: "",
			Status:         1,
			Deleted:        0,
		}
		err := s.store.CreateOAuthAccount(ctx, user, identity, profile)
		if err == nil {
			return userID, nil
		}
		if errors.Is(err, ErrNicknameTaken) {
			continue
		}
		if errors.Is(err, ErrIdentityTaken) {
			// A concurrent callback created the identity; use it.
			existing, ferr := s.store.FindOAuthIdentity(ctx, provider, subjectHash)
			if ferr == nil {
				return existing.UserID, nil
			}
		}
		return 0, err
	}
	return 0, ErrNicknameTaken
}

func oauthNicknameBase(login string) string {
	var b strings.Builder
	for _, r := range login {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '_', r == '-':
			b.WriteRune(r)
		}
	}
	out := b.String()
	if len([]rune(out)) > 20 {
		out = string([]rune(out)[:20])
	}
	if len([]rune(out)) < 2 {
		out = "gh_" + out
	}
	return out
}

func randomNicknameSuffix() (string, error) {
	buf := make([]byte, 3)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
	out := make([]byte, 0, 5)
	out = append(out, '_')
	for i := 0; i < 4; i++ {
		out = append(out, alphabet[int(buf[i%len(buf)])%len(alphabet)])
	}
	return string(out), nil
}

// ExchangeOAuthCode consumes a one-time login code and creates a session.
func (s *Service) ExchangeOAuthCode(ctx context.Context, rawCode, userAgent string) (*SessionResult, error) {
	if rawCode == "" {
		return nil, ErrInvalidOAuthCode
	}
	now := s.now()
	s.oauthMu.Lock()
	entry, ok := s.oauthCodes[rawCode]
	if ok {
		delete(s.oauthCodes, rawCode)
	}
	s.oauthMu.Unlock()
	if !ok || !entry.ExpiresAt.After(now) {
		return nil, ErrInvalidOAuthCode
	}
	profile, err := s.store.FindUserProfile(ctx, entry.UserID)
	if errors.Is(err, ErrNotFound) {
		return nil, ErrInvalidOAuthCode
	}
	if err != nil {
		return nil, err
	}
	return s.startSession(ctx, profile, userAgent, true)
}

func (s *Service) recordOAuthProof(familyID int64, now time.Time) {
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	s.oauthProofs[familyID] = now.Add(s.oauthCfg.ProofTTL)
}

func (s *Service) hasOAuthProof(familyID int64, now time.Time) bool {
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	until, ok := s.oauthProofs[familyID]
	if !ok {
		return false
	}
	if !until.After(now) {
		delete(s.oauthProofs, familyID)
		return false
	}
	return true
}

// ChangePassword sets or changes the local password of the authenticated user.
func (s *Service) ChangePassword(ctx context.Context, userID int64, currentPassword, newPassword string) error {
	if !ValidPassword(newPassword) {
		return ErrInvalidCredentials
	}
	identities, err := s.store.ListIdentities(ctx, userID)
	if err != nil {
		return err
	}
	hasLocal := false
	for _, info := range identities {
		if info.Provider == ProviderLocal {
			hasLocal = true
			break
		}
	}
	if !hasLocal {
		return ErrLocalIdentityMissing
	}
	// Verify existing password when one is already set.
	hasPassword := false
	for _, info := range identities {
		if info.Provider == ProviderLocal && info.HasPassword {
			hasPassword = true
		}
	}
	if hasPassword {
		ident, err := s.findLocalIdentityByUserID(ctx, userID)
		if err != nil {
			return err
		}
		ok, err := s.hasher.Verify(currentPassword, ident.PasswordHash)
		if err != nil || !ok {
			return ErrInvalidCredentials
		}
	}
	hash, err := s.hasher.Hash(newPassword)
	if err != nil {
		return err
	}
	return s.store.UpdateLocalPassword(ctx, userID, hash)
}

// ResetPasswordWithOAuth resets the local password when the session was
// recently established through an OAuth login.
func (s *Service) ResetPasswordWithOAuth(ctx context.Context, accessToken, newPassword string) error {
	if !ValidPassword(newPassword) {
		return ErrInvalidCredentials
	}
	profile, familyID, err := s.authenticateSession(ctx, accessToken)
	if err != nil {
		return err
	}
	if !s.hasOAuthProof(familyID, s.now()) {
		return ErrOAuthLoginRequired
	}
	hash, err := s.hasher.Hash(newPassword)
	if err != nil {
		return err
	}
	if err := s.store.UpdateLocalPassword(ctx, profile.UserID, hash); err != nil {
		return err
	}
	return nil
}

func (s *Service) findLocalIdentityByUserID(ctx context.Context, userID int64) (*LocalIdentity, error) {
	return s.store.FindLocalIdentityByUserID(ctx, userID)
}

// ListIdentities returns the bound login identities for a user.
func (s *Service) ListIdentities(ctx context.Context, userID int64) ([]IdentityInfo, error) {
	return s.store.ListIdentities(ctx, userID)
}

// UnlinkOAuth removes the given OAuth provider identity from a user.
func (s *Service) UnlinkOAuth(ctx context.Context, userID int64, provider string) error {
	if provider == ProviderLocal {
		return ErrIdentityNotFound
	}
	return s.store.UnlinkOAuthIdentity(ctx, userID, provider)
}
