package servicetoken

import (
	"net/http"
	"net/http/httptest"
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
