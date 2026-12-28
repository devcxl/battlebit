package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"sync"
	"time"
)

const (
	ProviderLocal = "local"

	defaultRefreshTTL = 30 * 24 * time.Hour
)

// UserView is the public account/profile representation.
type UserView struct {
	ID             int64
	Nickname       string
	PreferredClass string
}

// SessionResult is returned by login and refresh.
type SessionResult struct {
	AccessToken  string
	ExpiresIn    int
	User         UserView
	RefreshToken string
	RefreshUntil time.Time
}

// Service implements local account registration, login, refresh rotation,
// logout and access token authentication.
type Service struct {
	store      Store
	hasher     PasswordHasher
	tokens     *TokenManager
	ids        *Snowflake
	refreshTTL time.Duration
	now        func() time.Time
	dummyHash  string

	oauthMu        sync.Mutex
	oauthCfg       OAuthConfig
	oauthProviders map[string]OAuthProvider
	oauthStates    map[string]oauthState
	oauthCodes     map[string]oauthCode
	oauthProofs    map[int64]time.Time
}

func NewService(store Store, hasher PasswordHasher, tokens *TokenManager, ids *Snowflake, refreshTTL time.Duration) (*Service, error) {
	if store == nil {
		return nil, errors.New("store is required")
	}
	if tokens == nil {
		return nil, errors.New("token manager is required")
	}
	if ids == nil {
		ids = NewSnowflake(0)
	}
	if refreshTTL <= 0 {
		refreshTTL = defaultRefreshTTL
	}
	dummy, err := hasher.Hash("battlebit-dummy-password-1")
	if err != nil {
		return nil, fmt.Errorf("create dummy password hash: %w", err)
	}
	return &Service{
		store:          store,
		hasher:         hasher,
		tokens:         tokens,
		ids:            ids,
		refreshTTL:     refreshTTL,
		now:            time.Now,
		dummyHash:      dummy,
		oauthProviders: map[string]OAuthProvider{},
		oauthStates:    map[string]oauthState{},
		oauthCodes:     map[string]oauthCode{},
		oauthProofs:    map[int64]time.Time{},
	}, nil
}

// SetClock overrides the service clock; intended for tests.
func (s *Service) SetClock(now func() time.Time) {
	if now != nil {
		s.now = now
	}
}

// RefreshTTL returns the refresh token lifetime.
func (s *Service) RefreshTTL() time.Duration { return s.refreshTTL }

// Register creates a local account and profile.
func (s *Service) Register(ctx context.Context, username, password, nickname string) (UserView, error) {
	normUser := NormalizeUsername(username)
	nick := NormalizeNickname(nickname)
	if !ValidUsername(normUser) || !ValidPassword(password) {
		return UserView{}, ErrInvalidCredentials
	}
	if !ValidNickname(nick) {
		return UserView{}, ErrInvalidNickname
	}
	passwordHash, err := s.hasher.Hash(password)
	if err != nil {
		return UserView{}, err
	}
	userID := s.ids.Next()
	identityID := s.ids.Next()
	profileID := s.ids.Next()
	user := &User{ID: userID, Status: 1, Deleted: 0}
	identity := &LocalIdentity{
		ID:             identityID,
		UserID:         userID,
		Provider:       ProviderLocal,
		IdentifierHash: HashIdentifier(normUser),
		PasswordHash:   passwordHash,
		Status:         1,
		Deleted:        0,
	}
	profile := &Profile{
		ID:             profileID,
		UserID:         userID,
		Nickname:       nick,
		PreferredClass: "",
		Status:         1,
		Deleted:        0,
	}
	if err := s.store.CreateAccount(ctx, user, identity, profile); err != nil {
		return UserView{}, err
	}
	return UserView{ID: userID, Nickname: nick, PreferredClass: ""}, nil
}

// Login verifies credentials and opens a new device session (token family).
func (s *Service) Login(ctx context.Context, username, password, userAgent string) (*SessionResult, error) {
	normUser := NormalizeUsername(username)
	if !ValidUsername(normUser) || password == "" || len(password) > 128 {
		_, _ = s.hasher.Verify(password, s.dummyHash)
		return nil, ErrInvalidCredentials
	}
	ident, err := s.store.FindLocalIdentity(ctx, HashIdentifier(normUser))
	if errors.Is(err, ErrNotFound) {
		_, _ = s.hasher.Verify(password, s.dummyHash)
		return nil, ErrInvalidCredentials
	}
	if err != nil {
		return nil, err
	}
	ok, err := s.hasher.Verify(password, ident.PasswordHash)
	if err != nil || !ok {
		return nil, ErrInvalidCredentials
	}
	profile, err := s.store.FindUserProfile(ctx, ident.UserID)
	if errors.Is(err, ErrNotFound) {
		return nil, ErrInvalidCredentials
	}
	if err != nil {
		return nil, err
	}
	return s.startSession(ctx, profile, userAgent, false)
}

// startSession creates a new device session (refresh token family) and access
// token for a user profile.
func (s *Service) startSession(ctx context.Context, profile *Profile, userAgent string, oauthLogin bool) (*SessionResult, error) {
	now := s.now()
	familyID := s.ids.Next()
	rawRefresh, err := generateRefreshToken()
	if err != nil {
		return nil, err
	}
	until := now.Add(s.refreshTTL)
	refresh := &RefreshToken{
		ID:         s.ids.Next(),
		UserID:     profile.UserID,
		FamilyID:   familyID,
		TokenHash:  HashToken(rawRefresh),
		UserAgent:  truncateUserAgent(userAgent),
		ExpireTime: until,
		Status:     1,
		Deleted:    0,
	}
	if err := s.store.CreateRefreshToken(ctx, refresh); err != nil {
		return nil, err
	}
	accessToken, err := s.tokens.Issue(profile.UserID, familyID, now)
	if err != nil {
		return nil, err
	}
	if oauthLogin {
		s.recordOAuthProof(familyID, now)
	}
	return &SessionResult{
		AccessToken:  accessToken,
		ExpiresIn:    int(s.tokens.AccessTTL().Seconds()),
		User:         viewFromProfile(profile),
		RefreshToken: rawRefresh,
		RefreshUntil: until,
	}, nil
}

// Refresh rotates a refresh token within its family and issues a new access
// token. Reusing an already-rotated token revokes the whole family.
func (s *Service) Refresh(ctx context.Context, rawRefresh, userAgent string) (*SessionResult, error) {
	if rawRefresh == "" {
		return nil, ErrUnauthorized
	}
	record, err := s.store.FindRefreshTokenByHash(ctx, HashToken(rawRefresh))
	if errors.Is(err, ErrNotFound) {
		return nil, ErrUnauthorized
	}
	if err != nil {
		return nil, err
	}
	if record.Deleted != 0 || record.Status != 1 {
		return nil, ErrUnauthorized
	}
	if record.Revoked {
		_ = s.store.RevokeFamily(ctx, record.FamilyID)
		return nil, ErrUnauthorized
	}
	now := s.now()
	if !record.ExpireTime.After(now) {
		return nil, ErrUnauthorized
	}
	profile, err := s.store.FindUserProfile(ctx, record.UserID)
	if errors.Is(err, ErrNotFound) {
		_ = s.store.RevokeFamily(ctx, record.FamilyID)
		return nil, ErrUnauthorized
	}
	if err != nil {
		return nil, err
	}
	rawNext, err := generateRefreshToken()
	if err != nil {
		return nil, err
	}
	until := now.Add(s.refreshTTL)
	next := &RefreshToken{
		ID:         s.ids.Next(),
		UserID:     record.UserID,
		FamilyID:   record.FamilyID,
		TokenHash:  HashToken(rawNext),
		UserAgent:  truncateUserAgent(userAgent),
		ExpireTime: until,
		Status:     1,
		Deleted:    0,
	}
	if err := s.store.RotateRefreshToken(ctx, record.ID, next, now); err != nil {
		if errors.Is(err, ErrTokenAlreadyUsed) {
			_ = s.store.RevokeFamily(ctx, record.FamilyID)
			return nil, ErrUnauthorized
		}
		return nil, err
	}
	accessToken, err := s.tokens.Issue(record.UserID, record.FamilyID, now)
	if err != nil {
		return nil, err
	}
	return &SessionResult{
		AccessToken:  accessToken,
		ExpiresIn:    int(s.tokens.AccessTTL().Seconds()),
		User:         viewFromProfile(profile),
		RefreshToken: rawNext,
		RefreshUntil: until,
	}, nil
}

// Logout revokes the refresh token family for the presented refresh token.
// It is idempotent: unknown/empty tokens succeed without revealing anything.
func (s *Service) Logout(ctx context.Context, rawRefresh string) error {
	if rawRefresh == "" {
		return nil
	}
	record, err := s.store.FindRefreshTokenByHash(ctx, HashToken(rawRefresh))
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	return s.store.RevokeFamily(ctx, record.FamilyID)
}

// Authenticate validates an access token and returns the current profile.
func (s *Service) Authenticate(ctx context.Context, accessToken string) (UserView, error) {
	profile, _, err := s.authenticateSession(ctx, accessToken)
	if err != nil {
		return UserView{}, err
	}
	return viewFromProfile(profile), nil
}

// ProfileByUserID returns the public profile view for an active account.
func (s *Service) ProfileByUserID(ctx context.Context, userID int64) (UserView, error) {
	if userID <= 0 {
		return UserView{}, ErrNotFound
	}
	profile, err := s.store.FindUserProfile(ctx, userID)
	if errors.Is(err, ErrNotFound) {
		return UserView{}, ErrNotFound
	}
	if err != nil {
		return UserView{}, err
	}
	return viewFromProfile(profile), nil
}

func (s *Service) authenticateSession(ctx context.Context, accessToken string) (*Profile, int64, error) {
	claims, err := s.tokens.Verify(accessToken)
	if err != nil {
		return nil, 0, ErrUnauthorized
	}
	userID, err := strconv.ParseInt(claims.Subject, 10, 64)
	if err != nil || userID <= 0 {
		return nil, 0, ErrUnauthorized
	}
	familyID, err := strconv.ParseInt(claims.SessionID, 10, 64)
	if err != nil || familyID <= 0 {
		return nil, 0, ErrUnauthorized
	}
	active, err := s.store.HasActiveSession(ctx, familyID, userID, s.now())
	if err != nil {
		return nil, 0, err
	}
	if !active {
		return nil, 0, ErrUnauthorized
	}
	profile, err := s.store.FindUserProfile(ctx, userID)
	if errors.Is(err, ErrNotFound) {
		return nil, 0, ErrUnauthorized
	}
	if err != nil {
		return nil, 0, err
	}
	return profile, familyID, nil
}

func viewFromProfile(profile *Profile) UserView {
	return UserView{ID: profile.UserID, Nickname: profile.Nickname, PreferredClass: profile.PreferredClass}
}

func generateRefreshToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate refresh token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func truncateUserAgent(ua string) string {
	if len(ua) > 255 {
		return ua[:255]
	}
	return ua
}
