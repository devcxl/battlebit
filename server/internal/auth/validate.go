package auth

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9_]{3,24}$`)

// NormalizeUsername trims and lowercases a local username.
func NormalizeUsername(username string) string {
	return strings.ToLower(strings.TrimSpace(username))
}

// ValidUsername reports whether the normalized username satisfies the format
// rules.
func ValidUsername(username string) bool {
	return usernamePattern.MatchString(username)
}

// ValidPassword enforces the local password strength baseline.
func ValidPassword(password string) bool {
	if len(password) < 8 || len(password) > 128 {
		return false
	}
	var letter, digit bool
	for _, r := range password {
		if unicode.IsLetter(r) {
			letter = true
		}
		if unicode.IsDigit(r) {
			digit = true
		}
	}
	return letter && digit
}

// NormalizeNickname trims surrounding whitespace from a nickname.
func NormalizeNickname(nickname string) string {
	return strings.TrimSpace(nickname)
}

// ValidNickname restricts nicknames to 2-20 letters, numbers, underscores or
// hyphens. Uniqueness is enforced by the database collation.
func ValidNickname(nickname string) bool {
	if !utf8.ValidString(nickname) {
		return false
	}
	count := utf8.RuneCountInString(nickname)
	if count < 2 || count > 20 {
		return false
	}
	for _, r := range nickname {
		if !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '_' && r != '-' {
			return false
		}
	}
	return true
}

// HashIdentifier returns the SHA-256 hex digest of a normalized local username.
func HashIdentifier(normalizedUsername string) string {
	sum := sha256.Sum256([]byte(normalizedUsername))
	return hex.EncodeToString(sum[:])
}

// HashToken returns the SHA-256 hex digest stored for a refresh token.
func HashToken(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}
