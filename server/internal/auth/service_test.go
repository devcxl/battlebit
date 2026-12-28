package auth

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"testing"
	"time"
)

func newTestService(t *testing.T) (*Service, *MemoryStore, *TokenManager) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tm, err := NewTokenManager(base64.StdEncoding.EncodeToString(priv.Seed()), "", JWTIssuer, 15*time.Minute)
	if err != nil {
		t.Fatalf("NewTokenManager: %v", err)
	}
	store := NewMemoryStore()
	svc, err := NewService(store, TestPasswordHasher(), tm, NewSnowflake(1), 30*24*time.Hour)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	return svc, store, tm
}

func TestRegisterAndLogin(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestService(t)
	user, err := svc.Register(ctx, "Player_01", "Passw0rd123", "NickOne")
	if err != nil {
		t.Fatalf("Register: %v", err)
	}
	if user.ID <= 0 || user.Nickname != "NickOne" {
		t.Fatalf("unexpected user: %+v", user)
	}
	// Case-insensitive username login.
	session, err := svc.Login(ctx, "player_01", "Passw0rd123", "test-agent")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	if session.AccessToken == "" || session.RefreshToken == "" || session.ExpiresIn != 900 {
		t.Fatalf("unexpected session: %+v", session)
	}
	if session.User.Nickname != "NickOne" {
		t.Fatalf("user = %+v", session.User)
	}
	view, err := svc.Authenticate(ctx, session.AccessToken)
	if err != nil {
		t.Fatalf("Authenticate: %v", err)
	}
	if view.ID != user.ID || view.Nickname != "NickOne" {
		t.Fatalf("view = %+v", view)
	}
}

func TestRegisterValidationAndConflicts(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestService(t)
	if _, err := svc.Register(ctx, "Player_01", "Passw0rd123", "NickOne"); err != nil {
		t.Fatalf("Register: %v", err)
	}
	if _, err := svc.Register(ctx, "Player_02", "Passw0rd123", "nickone"); !errors.Is(err, ErrNicknameTaken) {
		t.Fatalf("duplicate nickname err = %v, want ErrNicknameTaken", err)
	}
	if _, err := svc.Register(ctx, "PLAYER_01", "Passw0rd123", "NickTwo"); !errors.Is(err, ErrUsernameTaken) {
		t.Fatalf("duplicate username err = %v, want ErrUsernameTaken", err)
	}
	if _, err := svc.Register(ctx, "Player_03", "weakpass", "NickThree"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("weak password err = %v, want ErrInvalidCredentials", err)
	}
	if _, err := svc.Register(ctx, "x", "Passw0rd123", "NickThree"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("invalid username err = %v, want ErrInvalidCredentials", err)
	}
	if _, err := svc.Register(ctx, "Player_04", "Passw0rd123", "bad nick!"); !errors.Is(err, ErrInvalidNickname) {
		t.Fatalf("invalid nickname err = %v, want ErrInvalidNickname", err)
	}
	if _, err := svc.Login(ctx, "Player_01", "WrongPass123", ""); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("wrong password err = %v, want ErrInvalidCredentials", err)
	}
	if _, err := svc.Login(ctx, "Nobody_99", "WrongPass123", ""); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("unknown user err = %v, want ErrInvalidCredentials", err)
	}
}

func TestRefreshRotationAndReuseRevokesFamily(t *testing.T) {
	ctx := context.Background()
	svc, store, tm := newTestService(t)
	if _, err := svc.Register(ctx, "Player_01", "Passw0rd123", "NickOne"); err != nil {
		t.Fatalf("Register: %v", err)
	}
	first, err := svc.Login(ctx, "Player_01", "Passw0rd123", "dev-a")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	firstClaims, err := tm.Verify(first.AccessToken)
	if err != nil {
		t.Fatalf("verify access: %v", err)
	}
	second, err := svc.Refresh(ctx, first.RefreshToken, "dev-a")
	if err != nil {
		t.Fatalf("Refresh: %v", err)
	}
	if second.RefreshToken == first.RefreshToken {
		t.Fatal("refresh token did not rotate")
	}
	secondClaims, err := tm.Verify(second.AccessToken)
	if err != nil {
		t.Fatalf("verify second access: %v", err)
	}
	if secondClaims.SessionID != firstClaims.SessionID {
		t.Fatalf("session family changed: %s -> %s", firstClaims.SessionID, secondClaims.SessionID)
	}
	oldRecord, err := store.FindRefreshTokenByHash(ctx, HashToken(first.RefreshToken))
	if err != nil {
		t.Fatalf("find old: %v", err)
	}
	if !oldRecord.Revoked || oldRecord.ReplacedByID == 0 {
		t.Fatalf("old token not marked rotated: %+v", oldRecord)
	}
	newRecord, err := store.FindRefreshTokenByHash(ctx, HashToken(second.RefreshToken))
	if err != nil {
		t.Fatalf("find new: %v", err)
	}
	if oldRecord.ReplacedByID != newRecord.ID {
		t.Fatalf("replaced_by_id = %d, want %d", oldRecord.ReplacedByID, newRecord.ID)
	}
	if _, err := svc.Authenticate(ctx, second.AccessToken); err != nil {
		t.Fatalf("Authenticate after refresh: %v", err)
	}
	// Reusing the old rotated token must fail and revoke the whole family.
	if _, err := svc.Refresh(ctx, first.RefreshToken, "dev-a"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("reuse err = %v, want ErrUnauthorized", err)
	}
	if _, err := svc.Refresh(ctx, second.RefreshToken, "dev-a"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("refresh after reuse err = %v, want ErrUnauthorized", err)
	}
	if _, err := svc.Authenticate(ctx, second.AccessToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("access after family revoke err = %v, want ErrUnauthorized", err)
	}
}

func TestLogoutRevokesSessionAndMultipleDevices(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestService(t)
	if _, err := svc.Register(ctx, "Player_01", "Passw0rd123", "NickOne"); err != nil {
		t.Fatalf("Register: %v", err)
	}
	devA, err := svc.Login(ctx, "Player_01", "Passw0rd123", "dev-a")
	if err != nil {
		t.Fatalf("login A: %v", err)
	}
	devB, err := svc.Login(ctx, "Player_01", "Passw0rd123", "dev-b")
	if err != nil {
		t.Fatalf("login B: %v", err)
	}
	if err := svc.Logout(ctx, devA.RefreshToken); err != nil {
		t.Fatalf("Logout: %v", err)
	}
	if _, err := svc.Refresh(ctx, devA.RefreshToken, "dev-a"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("refresh after logout err = %v", err)
	}
	if _, err := svc.Authenticate(ctx, devA.AccessToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("access after logout err = %v", err)
	}
	// Other device session remains valid.
	if _, err := svc.Refresh(ctx, devB.RefreshToken, "dev-b"); err != nil {
		t.Fatalf("other device refresh: %v", err)
	}
	if _, err := svc.Authenticate(ctx, devB.AccessToken); err != nil {
		t.Fatalf("other device access: %v", err)
	}
	// Logout without cookie is idempotent.
	if err := svc.Logout(ctx, ""); err != nil {
		t.Fatalf("empty logout: %v", err)
	}
}

func TestExpiredRefreshToken(t *testing.T) {
	ctx := context.Background()
	svc, store, _ := newTestService(t)
	if _, err := svc.Register(ctx, "Player_01", "Passw0rd123", "NickOne"); err != nil {
		t.Fatalf("Register: %v", err)
	}
	session, err := svc.Login(ctx, "Player_01", "Passw0rd123", "")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	record, err := store.FindRefreshTokenByHash(ctx, HashToken(session.RefreshToken))
	if err != nil {
		t.Fatalf("find: %v", err)
	}
	updated := *record
	updated.ExpireTime = time.Now().Add(-time.Minute)
	store.mu.Lock()
	store.refreshByID[updated.ID] = updated
	store.mu.Unlock()
	if _, err := svc.Refresh(ctx, session.RefreshToken, ""); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expired refresh err = %v, want ErrUnauthorized", err)
	}
}
