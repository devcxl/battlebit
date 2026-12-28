package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func testKeyMaterial(t *testing.T) (seedB64, privPEMB64, pubPEMB64 string, priv ed25519.PrivateKey) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	seedB64 = base64.StdEncoding.EncodeToString(priv.Seed())
	pkcs8, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal private: %v", err)
	}
	privPEMB64 = base64.StdEncoding.EncodeToString(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8}))
	pkix, err := x509.MarshalPKIXPublicKey(priv.Public())
	if err != nil {
		t.Fatalf("marshal public: %v", err)
	}
	pubPEMB64 = base64.StdEncoding.EncodeToString(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pkix}))
	return
}

func TestTokenManagerEdDSA(t *testing.T) {
	seedB64, privPEMB64, pubPEMB64, _ := testKeyMaterial(t)
	for name, privMaterial := range map[string]string{
		"seed_base64":   seedB64,
		"pkcs8_pem_b64": privPEMB64,
		"pkcs8_raw_pem": mustPEM(t, privPEMB64),
	} {
		t.Run(name, func(t *testing.T) {
			tm, err := NewTokenManager(privMaterial, pubPEMB64, "battlebit-api", 15*time.Minute)
			if err != nil {
				t.Fatalf("NewTokenManager: %v", err)
			}
			now := time.Now()
			token, err := tm.Issue(42, 99, now)
			if err != nil {
				t.Fatalf("Issue: %v", err)
			}
			parts := strings.Split(token, ".")
			if len(parts) != 3 {
				t.Fatalf("token parts = %d", len(parts))
			}
			headerJSON, err := base64.RawURLEncoding.DecodeString(parts[0])
			if err != nil {
				t.Fatalf("decode header: %v", err)
			}
			var header map[string]any
			if err := json.Unmarshal(headerJSON, &header); err != nil {
				t.Fatalf("unmarshal header: %v", err)
			}
			if header["alg"] != "EdDSA" {
				t.Fatalf("alg = %v, want EdDSA", header["alg"])
			}
			claims, err := tm.Verify(token)
			if err != nil {
				t.Fatalf("Verify: %v", err)
			}
			if claims.Subject != "42" || claims.SessionID != "99" {
				t.Fatalf("claims = %+v", claims)
			}
			exp := claims.ExpiresAt.Sub(claims.IssuedAt.Time)
			if exp != 15*time.Minute {
				t.Fatalf("ttl = %s, want 15m", exp)
			}
		})
	}
}

func mustPEM(t *testing.T, b64 string) string {
	t.Helper()
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		t.Fatalf("decode pem: %v", err)
	}
	return string(raw)
}

func TestTokenManagerRejectsInvalidTokens(t *testing.T) {
	seedB64, _, pubPEMB64, _ := testKeyMaterial(t)
	tm, err := NewTokenManager(seedB64, pubPEMB64, "battlebit-api", 15*time.Minute)
	if err != nil {
		t.Fatalf("NewTokenManager: %v", err)
	}
	// Expired token.
	expired, err := tm.Issue(1, 2, time.Now().Add(-16*time.Minute))
	if err != nil {
		t.Fatalf("Issue expired: %v", err)
	}
	if _, err := tm.Verify(expired); err == nil {
		t.Fatal("accepted expired token")
	}
	// HS256 token must be rejected even if signed by another algorithm.
	hs := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": "1", "sid": "2", "iss": "battlebit-api", "aud": "battlebit",
		"exp": time.Now().Add(time.Minute).Unix(),
	})
	hsToken, err := hs.SignedString([]byte("secret"))
	if err != nil {
		t.Fatalf("sign hs256: %v", err)
	}
	if _, err := tm.Verify(hsToken); err == nil {
		t.Fatal("accepted HS256 token")
	}
	// Wrong issuer.
	other, err := NewTokenManager(seedB64, pubPEMB64, "other-issuer", 15*time.Minute)
	if err != nil {
		t.Fatalf("NewTokenManager other: %v", err)
	}
	otherToken, err := other.Issue(1, 2, time.Now())
	if err != nil {
		t.Fatalf("Issue other: %v", err)
	}
	if _, err := tm.Verify(otherToken); err == nil {
		t.Fatal("accepted token with wrong issuer")
	}
	// Tampered token.
	valid, err := tm.Issue(1, 2, time.Now())
	if err != nil {
		t.Fatalf("Issue valid: %v", err)
	}
	if _, err := tm.Verify(valid + "x"); err == nil {
		t.Fatal("accepted tampered token")
	}
}

func TestTokenManagerKeyValidation(t *testing.T) {
	seedB64, _, pubPEMB64, _ := testKeyMaterial(t)
	if _, err := NewTokenManager("", "", "", time.Minute); err == nil {
		t.Fatal("expected error for missing private key")
	}
	if _, err := NewTokenManager(seedB64, "invalid", "", time.Minute); err == nil {
		t.Fatal("expected error for invalid public key")
	}
	if _, err := ParsePublicKey("!!!"); err == nil {
		t.Fatal("expected error for malformed public key")
	}
	if _, err := NewTokenManager(seedB64, pubPEMB64, "", 15*time.Minute); err != nil {
		t.Fatalf("valid keypair rejected: %v", err)
	}
}

func TestSnowflakeMonotonicUnique(t *testing.T) {
	g1 := NewSnowflake(1)
	g2 := NewSnowflake(2)
	seen := map[int64]bool{}
	var last int64
	for i := 0; i < 5000; i++ {
		id := g1.Next()
		if id <= 0 || seen[id] {
			t.Fatalf("invalid/duplicate id %d at %d", id, i)
		}
		if id < last {
			t.Fatalf("non-monotonic id %d < %d", id, last)
		}
		seen[id] = true
		last = id
	}
	for i := 0; i < 100; i++ {
		seen[g2.Next()] = true
	}
	if len(seen) != 5100 {
		t.Fatalf("unique count = %d, want 5100", len(seen))
	}
}

func TestValidationRules(t *testing.T) {
	if !ValidUsername(NormalizeUsername("Player_01")) {
		t.Fatal("expected username to be valid after normalization")
	}
	if ValidUsername(NormalizeUsername("ab")) || ValidUsername("has space") || ValidUsername("bad-name") {
		t.Fatal("invalid username accepted")
	}
	for _, p := range []string{"short1", "allletters", "12345678", strings.Repeat("a1", 70)} {
		if ValidPassword(p) {
			t.Fatalf("weak password accepted: %q", p)
		}
	}
	if !ValidPassword("Passw0rd123") || !ValidPassword("密码Password1") {
		t.Fatal("valid password rejected")
	}
	if !ValidNickname("玩家_01") || !ValidNickname("Player-1") {
		t.Fatal("valid nickname rejected")
	}
	for _, n := range []string{"a", "bad name", "bad!name", strings.Repeat("a", 21)} {
		if ValidNickname(n) {
			t.Fatalf("invalid nickname accepted: %q", n)
		}
	}
}
