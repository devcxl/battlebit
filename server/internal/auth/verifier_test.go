package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"testing"
	"time"
)

func TestTokenVerifierPublicKeyOnly(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	privMaterial := base64.StdEncoding.EncodeToString(priv.Seed())
	pubMaterial := base64.StdEncoding.EncodeToString(pub)
	tm, err := NewTokenManager(privMaterial, "", JWTIssuer, 15*time.Minute)
	if err != nil {
		t.Fatalf("NewTokenManager: %v", err)
	}
	verifier, err := NewTokenVerifier(pubMaterial, JWTIssuer)
	if err != nil {
		t.Fatalf("NewTokenVerifier: %v", err)
	}
	token, err := tm.Issue(42, 99, time.Now())
	if err != nil {
		t.Fatalf("Issue: %v", err)
	}
	claims, err := verifier.Verify(token)
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if claims.Subject != "42" || claims.SessionID != "99" {
		t.Fatalf("claims = %+v", claims)
	}

	if _, err := NewTokenVerifier("", JWTIssuer); err == nil {
		t.Fatal("expected error for missing public key")
	}
	otherPub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate other key: %v", err)
	}
	other, err := NewTokenVerifier(base64.StdEncoding.EncodeToString(otherPub), JWTIssuer)
	if err != nil {
		t.Fatalf("NewTokenVerifier other: %v", err)
	}
	if _, err := other.Verify(token); err == nil {
		t.Fatal("accepted token signed by another key")
	}
	expired, err := tm.Issue(42, 99, time.Now().Add(-20*time.Minute))
	if err != nil {
		t.Fatalf("Issue expired: %v", err)
	}
	if _, err := verifier.Verify(expired); err == nil {
		t.Fatal("accepted expired token")
	}
}
