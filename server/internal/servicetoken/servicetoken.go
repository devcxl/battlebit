// Package servicetoken defines the shared secret used to authenticate
// service-to-service calls between the api and game services.
package servicetoken

import (
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

const (
	// Header is the HTTP header carrying the service token.
	Header = "X-Service-Token"
	// DefaultDevToken is used when SERVICE_TOKEN is not configured. It is for
	// local development only; production deployments must set SERVICE_TOKEN.
	DefaultDevToken = "battlebit-dev-service-token"
)

// Normalize returns the configured token or the development default when
// empty.
func Normalize(token string) string {
	if token = strings.TrimSpace(token); token != "" {
		return token
	}
	return DefaultDevToken
}

// MinProductionTokenLen is the minimum length accepted for a production
// service token.
const MinProductionTokenLen = 32

// ValidateForProduction rejects missing, development-default and short
// service tokens. Production services call this at startup.
func ValidateForProduction(token string) error {
	token = strings.TrimSpace(token)
	if token == "" {
		return errors.New("SERVICE_TOKEN is required in production")
	}
	if token == DefaultDevToken || strings.Contains(strings.ToLower(token), "battlebit-dev") {
		return errors.New("SERVICE_TOKEN must not use the development default in production")
	}
	if len(token) < MinProductionTokenLen {
		return fmt.Errorf("SERVICE_TOKEN must be at least %d characters in production", MinProductionTokenLen)
	}
	if strings.Contains(strings.ToLower(token), "changeme") {
		return errors.New("SERVICE_TOKEN must not be a placeholder value")
	}
	return nil
}

// Matches reports whether got equals want in constant time.
func Matches(got, want string) bool {
	if got == "" || want == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// CheckRequest validates the service token on an HTTP request. The token is
// read from X-Service-Token, or from an Authorization: Bearer header when the
// service header is absent.
func CheckRequest(r *http.Request, want string) bool {
	got := r.Header.Get(Header)
	if got == "" {
		authz := strings.TrimSpace(r.Header.Get("Authorization"))
		if parts := strings.SplitN(authz, " ", 2); len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
			got = strings.TrimSpace(parts[1])
		}
	}
	return Matches(got, want)
}
