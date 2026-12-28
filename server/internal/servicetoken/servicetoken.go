// Package servicetoken defines the shared secret used to authenticate
// service-to-service calls between the api and game services.
package servicetoken

import (
	"crypto/subtle"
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

// Matches reports whether got equals want in constant time.
func Matches(got, want string) bool {
	if got == "" || want == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// CheckRequest validates the service token header on an HTTP request.
func CheckRequest(r *http.Request, want string) bool {
	return Matches(r.Header.Get(Header), want)
}
