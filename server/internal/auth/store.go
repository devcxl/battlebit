package auth

import (
	"context"
	"errors"
	"time"
)

var (
	ErrNotFound             = errors.New("not found")
	ErrUsernameTaken        = errors.New("username taken")
	ErrNicknameTaken        = errors.New("nickname taken")
	ErrTokenAlreadyUsed     = errors.New("refresh token already used")
	ErrInvalidCredentials   = errors.New("invalid credentials")
	ErrInvalidNickname      = errors.New("invalid nickname")
	ErrUnauthorized         = errors.New("unauthorized")
	ErrIdentityTaken        = errors.New("identity taken")
	ErrIdentityNotFound     = errors.New("identity not found")
	ErrLastIdentity         = errors.New("last identity")
	ErrLocalIdentityMissing = errors.New("local identity missing")
)

type User struct {
	ID      int64
	Status  int8
	Deleted int8
}

type LocalIdentity struct {
	ID             int64
	UserID         int64
	Provider       string
	IdentifierHash string
	PasswordHash   string
	Status         int8
	Deleted        int8
}

// OAuthIdentity is a provider+subject login identity stored in t_user_identity.
// SubjectHash is a SHA-256 digest of the provider subject so raw provider
// identifiers are not persisted.
type OAuthIdentity struct {
	ID          int64
	UserID      int64
	Provider    string
	SubjectHash string
	Status      int8
	Deleted     int8
}

// IdentityInfo is the public summary of one bound login identity.
type IdentityInfo struct {
	Provider    string
	HasPassword bool
}

type Profile struct {
	ID             int64
	UserID         int64
	Nickname       string
	PreferredClass string
	Status         int8
	Deleted        int8
}

type RefreshToken struct {
	ID           int64
	UserID       int64
	FamilyID     int64
	TokenHash    string
	ReplacedByID int64
	UserAgent    string
	ExpireTime   time.Time
	Revoked      bool
	Status       int8
	Deleted      int8
}

// Store persists account data. Implementations must enforce uniqueness and
// only return active, non-deleted records for identity/profile lookups.
type Store interface {
	CreateAccount(ctx context.Context, user *User, identity *LocalIdentity, profile *Profile) error
	FindLocalIdentity(ctx context.Context, identifierHash string) (*LocalIdentity, error)
	FindUserProfile(ctx context.Context, userID int64) (*Profile, error)
	CreateRefreshToken(ctx context.Context, token *RefreshToken) error
	FindRefreshTokenByHash(ctx context.Context, tokenHash string) (*RefreshToken, error)
	RotateRefreshToken(ctx context.Context, oldID int64, next *RefreshToken, now time.Time) error
	RevokeFamily(ctx context.Context, familyID int64) error
	HasActiveSession(ctx context.Context, familyID, userID int64, now time.Time) (bool, error)

	CreateOAuthAccount(ctx context.Context, user *User, identity *OAuthIdentity, profile *Profile) error
	FindOAuthIdentity(ctx context.Context, provider, subjectHash string) (*OAuthIdentity, error)
	LinkOAuthIdentity(ctx context.Context, identity *OAuthIdentity) error
	UnlinkOAuthIdentity(ctx context.Context, userID int64, provider string) error
	ListIdentities(ctx context.Context, userID int64) ([]IdentityInfo, error)
	UpdateLocalPassword(ctx context.Context, userID int64, passwordHash string) error
	FindLocalIdentityByUserID(ctx context.Context, userID int64) (*LocalIdentity, error)
}
