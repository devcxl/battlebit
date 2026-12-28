package servicetoken

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNormalizeAndMatches(t *testing.T) {
	if got := Normalize(""); got != DefaultDevToken {
		t.Fatalf("Normalize(empty) = %q, want %q", got, DefaultDevToken)
	}
	if got := Normalize(" secret "); got != "secret" {
		t.Fatalf("Normalize(secret) = %q", got)
	}
	if !Matches("secret", "secret") || Matches("secret", "other") || Matches("", "") {
		t.Fatal("Matches mismatch behavior")
	}
	req := httptest.NewRequest(http.MethodGet, "/internal/rooms", nil)
	if CheckRequest(req, "secret") {
		t.Fatal("missing header must not match")
	}
	req.Header.Set(Header, "secret")
	if !CheckRequest(req, "secret") {
		t.Fatal("matching header rejected")
	}
}

func TestValidateForProduction(t *testing.T) {
	weak := []string{"", DefaultDevToken, "short-token", "changeme-012345678901234567890123456789", "battlebit-dev-service-token-1234567890"}
	for _, tok := range weak {
		if err := ValidateForProduction(tok); err == nil {
			t.Fatalf("ValidateForProduction(%q) = nil, want error", tok)
		}
	}
	strong := strings.Repeat("a", 48)
	if err := ValidateForProduction(strong); err != nil {
		t.Fatalf("ValidateForProduction(strong) = %v", err)
	}
}
