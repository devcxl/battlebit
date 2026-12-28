package loadtest_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/loadtest"
)

func TestKeyTokenProviderTokensVerify(t *testing.T) {
	priv, pub, err := loadtest.GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair: %v", err)
	}
	provider, err := loadtest.NewKeyTokenProvider(priv, auth.JWTIssuer, time.Hour)
	if err != nil {
		t.Fatalf("NewKeyTokenProvider: %v", err)
	}
	verifier, err := auth.NewTokenVerifier(pub, auth.JWTIssuer)
	if err != nil {
		t.Fatalf("NewTokenVerifier: %v", err)
	}
	tok, err := provider.Token(context.Background(), 7)
	if err != nil {
		t.Fatalf("Token: %v", err)
	}
	claims, err := verifier.Verify(tok)
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if claims.Subject != "1000007" {
		t.Fatalf("subject = %q, want 1000007", claims.Subject)
	}
}

func TestAPITokenProviderRegisterLogin(t *testing.T) {
	var registers, logins atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch r.URL.Path {
		case "/api/auth/register":
			registers.Add(1)
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"user":{"id":"1"}}`))
		case "/api/auth/login":
			logins.Add(1)
			if !strings.HasPrefix(body["username"], "lt_") || body["password"] == "" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"accessToken": "tok-" + body["username"]})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	provider := loadtest.NewAPITokenProvider(srv.URL, "lt", "Passw0rd-123!", nil)
	tok, err := provider.Token(context.Background(), 3)
	if err != nil {
		t.Fatalf("Token: %v", err)
	}
	if tok != "tok-lt_3" {
		t.Fatalf("token = %q, want tok-lt_3", tok)
	}
	// Reconnect path logs in again without re-registering.
	if _, err := provider.Token(context.Background(), 3); err != nil {
		t.Fatalf("second Token: %v", err)
	}
	if registers.Load() != 1 || logins.Load() != 2 {
		t.Fatalf("registers=%d logins=%d, want 1/2", registers.Load(), logins.Load())
	}
}
