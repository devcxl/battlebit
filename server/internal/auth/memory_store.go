package auth

import (
	"context"
	"strings"
	"sync"
	"time"
)

// MemoryStore is a thread-safe in-memory Store used by unit tests and local
// experiments.
type MemoryStore struct {
	mu          sync.Mutex
	users       map[int64]User
	identities  map[string]LocalIdentity // provider + ":" + identifierHash
	profiles    map[int64]Profile        // userID
	nicknames   map[string]int64         // lower nickname -> userID
	refreshByID map[int64]RefreshToken
	refreshHash map[string]int64 // tokenHash -> token ID
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		users:       map[int64]User{},
		identities:  map[string]LocalIdentity{},
		profiles:    map[int64]Profile{},
		nicknames:   map[string]int64{},
		refreshByID: map[int64]RefreshToken{},
		refreshHash: map[string]int64{},
	}
}

func (s *MemoryStore) CreateAccount(ctx context.Context, user *User, identity *LocalIdentity, profile *Profile) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	identKey := identity.Provider + ":" + identity.IdentifierHash
	if _, exists := s.identities[identKey]; exists {
		return ErrUsernameTaken
	}
	nickKey := strings.ToLower(profile.Nickname)
	if _, exists := s.nicknames[nickKey]; exists {
		return ErrNicknameTaken
	}
	s.users[user.ID] = *user
	s.identities[identKey] = *identity
	s.profiles[profile.UserID] = *profile
	s.nicknames[nickKey] = profile.UserID
	return nil
}

func (s *MemoryStore) FindLocalIdentity(ctx context.Context, identifierHash string) (*LocalIdentity, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ident, ok := s.identities["local:"+identifierHash]
	if !ok || ident.Deleted != 0 || ident.Status != 1 {
		return nil, ErrNotFound
	}
	user, ok := s.users[ident.UserID]
	if !ok || user.Deleted != 0 || user.Status != 1 {
		return nil, ErrNotFound
	}
	cp := ident
	return &cp, nil
}

func (s *MemoryStore) FindUserProfile(ctx context.Context, userID int64) (*Profile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	user, ok := s.users[userID]
	if !ok || user.Deleted != 0 || user.Status != 1 {
		return nil, ErrNotFound
	}
	profile, ok := s.profiles[userID]
	if !ok || profile.Deleted != 0 || profile.Status != 1 {
		return nil, ErrNotFound
	}
	cp := profile
	return &cp, nil
}

func (s *MemoryStore) CreateRefreshToken(ctx context.Context, token *RefreshToken) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.refreshHash[token.TokenHash]; exists {
		return ErrTokenAlreadyUsed
	}
	s.refreshByID[token.ID] = *token
	s.refreshHash[token.TokenHash] = token.ID
	return nil
}

func (s *MemoryStore) FindRefreshTokenByHash(ctx context.Context, tokenHash string) (*RefreshToken, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, ok := s.refreshHash[tokenHash]
	if !ok {
		return nil, ErrNotFound
	}
	token, ok := s.refreshByID[id]
	if !ok || token.Deleted != 0 {
		return nil, ErrNotFound
	}
	cp := token
	return &cp, nil
}

func (s *MemoryStore) RotateRefreshToken(ctx context.Context, oldID int64, next *RefreshToken, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, ok := s.refreshByID[oldID]
	if !ok || old.Revoked || old.Deleted != 0 || old.Status != 1 {
		return ErrTokenAlreadyUsed
	}
	if _, exists := s.refreshHash[next.TokenHash]; exists {
		return ErrTokenAlreadyUsed
	}
	old.Revoked = true
	old.ReplacedByID = next.ID
	s.refreshByID[oldID] = old
	s.refreshByID[next.ID] = *next
	s.refreshHash[next.TokenHash] = next.ID
	return nil
}

func (s *MemoryStore) RevokeFamily(ctx context.Context, familyID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, token := range s.refreshByID {
		if token.FamilyID == familyID && !token.Revoked {
			token.Revoked = true
			s.refreshByID[id] = token
		}
	}
	return nil
}

func (s *MemoryStore) HasActiveSession(ctx context.Context, familyID, userID int64, now time.Time) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, token := range s.refreshByID {
		if token.FamilyID == familyID && token.UserID == userID &&
			!token.Revoked && token.Deleted == 0 && token.Status == 1 && token.ExpireTime.After(now) {
			return true, nil
		}
	}
	return false, nil
}

var _ Store = (*MemoryStore)(nil)
