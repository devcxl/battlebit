package auth

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"
)

// MemoryStore is a thread-safe in-memory Store used by unit tests and local
// experiments.
type MemoryStore struct {
	mu              sync.Mutex
	users           map[int64]User
	identities      map[string]LocalIdentity // provider + ":" + identifierHash
	oauthIdentities map[string]OAuthIdentity // provider + ":" + subjectHash
	profiles        map[int64]Profile        // userID
	nicknames       map[string]int64         // lower nickname -> userID
	refreshByID     map[int64]RefreshToken
	refreshHash     map[string]int64 // tokenHash -> token ID
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		users:           map[int64]User{},
		identities:      map[string]LocalIdentity{},
		oauthIdentities: map[string]OAuthIdentity{},
		profiles:        map[int64]Profile{},
		nicknames:       map[string]int64{},
		refreshByID:     map[int64]RefreshToken{},
		refreshHash:     map[string]int64{},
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

func (s *MemoryStore) CreateOAuthAccount(ctx context.Context, user *User, identity *OAuthIdentity, profile *Profile) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := identity.Provider + ":" + identity.SubjectHash
	if _, exists := s.oauthIdentities[key]; exists {
		return ErrIdentityTaken
	}
	nickKey := strings.ToLower(profile.Nickname)
	if _, exists := s.nicknames[nickKey]; exists {
		return ErrNicknameTaken
	}
	s.users[user.ID] = *user
	s.oauthIdentities[key] = *identity
	s.profiles[profile.UserID] = *profile
	s.nicknames[nickKey] = profile.UserID
	return nil
}

func (s *MemoryStore) FindOAuthIdentity(ctx context.Context, provider, subjectHash string) (*OAuthIdentity, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ident, ok := s.oauthIdentities[provider+":"+subjectHash]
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

func (s *MemoryStore) LinkOAuthIdentity(ctx context.Context, identity *OAuthIdentity) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	user, ok := s.users[identity.UserID]
	if !ok || user.Deleted != 0 || user.Status != 1 {
		return ErrNotFound
	}
	key := identity.Provider + ":" + identity.SubjectHash
	if existing, exists := s.oauthIdentities[key]; exists {
		if existing.Deleted == 0 && existing.Status == 1 {
			if existing.UserID == identity.UserID {
				return nil
			}
			return ErrIdentityTaken
		}
		// Revive a previously unbound identity row.
		existing.UserID = identity.UserID
		existing.Deleted = 0
		existing.Status = 1
		s.oauthIdentities[key] = existing
		return nil
	}
	s.oauthIdentities[key] = *identity
	return nil
}

func (s *MemoryStore) UnlinkOAuthIdentity(ctx context.Context, userID int64, provider string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	active := 0
	for _, ident := range s.identities {
		if ident.UserID == userID && ident.Provider == ProviderLocal && ident.Deleted == 0 && ident.Status == 1 {
			active++
		}
	}
	var removeKeys []string
	for key, ident := range s.oauthIdentities {
		if ident.UserID == userID && ident.Provider == provider && ident.Deleted == 0 && ident.Status == 1 {
			active++
			removeKeys = append(removeKeys, key)
		}
	}
	if len(removeKeys) == 0 {
		return ErrIdentityNotFound
	}
	if len(removeKeys) >= active {
		return ErrLastIdentity
	}
	for _, key := range removeKeys {
		ident := s.oauthIdentities[key]
		ident.Deleted = 1
		ident.Status = 0
		s.oauthIdentities[key] = ident
	}
	return nil
}

func (s *MemoryStore) ListIdentities(ctx context.Context, userID int64) ([]IdentityInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	byProvider := map[string]IdentityInfo{}
	for _, ident := range s.identities {
		if ident.UserID == userID && ident.Provider == ProviderLocal && ident.Deleted == 0 && ident.Status == 1 {
			byProvider[ident.Provider] = IdentityInfo{Provider: ident.Provider, HasPassword: ident.PasswordHash != ""}
		}
	}
	for _, ident := range s.oauthIdentities {
		if ident.UserID == userID && ident.Deleted == 0 && ident.Status == 1 {
			if _, ok := byProvider[ident.Provider]; !ok {
				byProvider[ident.Provider] = IdentityInfo{Provider: ident.Provider}
			}
		}
	}
	out := make([]IdentityInfo, 0, len(byProvider))
	for _, info := range byProvider {
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Provider < out[j].Provider })
	return out, nil
}

func (s *MemoryStore) UpdateLocalPassword(ctx context.Context, userID int64, passwordHash string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, ident := range s.identities {
		if ident.UserID == userID && ident.Provider == ProviderLocal && ident.Deleted == 0 && ident.Status == 1 {
			ident.PasswordHash = passwordHash
			s.identities[key] = ident
			return nil
		}
	}
	return ErrLocalIdentityMissing
}

func (s *MemoryStore) FindLocalIdentityByUserID(ctx context.Context, userID int64) (*LocalIdentity, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, ident := range s.identities {
		if ident.UserID == userID && ident.Provider == ProviderLocal && ident.Deleted == 0 && ident.Status == 1 {
			cp := ident
			return &cp, nil
		}
	}
	return nil, ErrLocalIdentityMissing
}

var _ Store = (*MemoryStore)(nil)
