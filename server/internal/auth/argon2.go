package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"

	"golang.org/x/crypto/argon2"
)

// PasswordHasher hashes passwords with Argon2id in PHC string format.
type PasswordHasher struct {
	Memory  uint32
	Time    uint32
	Threads uint8
	SaltLen uint32
	KeyLen  uint32
}

// DefaultPasswordHasher returns the production Argon2id parameters.
func DefaultPasswordHasher() PasswordHasher {
	threads := uint8(runtime.NumCPU())
	if threads < 1 {
		threads = 1
	}
	if threads > 4 {
		threads = 4
	}
	return PasswordHasher{
		Memory:  64 * 1024,
		Time:    3,
		Threads: threads,
		SaltLen: 16,
		KeyLen:  32,
	}
}

// TestPasswordHasher returns low-cost parameters for unit tests.
func TestPasswordHasher() PasswordHasher {
	return PasswordHasher{Memory: 8 * 1024, Time: 1, Threads: 1, SaltLen: 16, KeyLen: 32}
}

// Hash returns a PHC-encoded Argon2id hash.
func (h PasswordHasher) Hash(password string) (string, error) {
	if h.Memory == 0 || h.Time == 0 || h.Threads == 0 || h.SaltLen == 0 || h.KeyLen == 0 {
		h = DefaultPasswordHasher()
	}
	salt := make([]byte, h.SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}
	sum := argon2.IDKey([]byte(password), salt, h.Time, h.Memory, h.Threads, h.KeyLen)
	enc := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, h.Memory, h.Time, h.Threads,
		enc.EncodeToString(salt), enc.EncodeToString(sum)), nil
}

// Verify checks a password against a PHC-encoded Argon2id hash.
func (h PasswordHasher) Verify(password, encoded string) (bool, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" {
		return false, errors.New("invalid argon2id hash format")
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false, errors.New("unsupported argon2id version")
	}
	var memory, timeCost uint32
	var threads uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &memory, &timeCost, &threads); err != nil {
		return false, errors.New("invalid argon2id parameters")
	}
	if memory == 0 || memory > 1<<20 || timeCost == 0 || timeCost > 16 || threads == 0 || threads > 32 {
		return false, errors.New("argon2id parameters out of range")
	}
	enc := base64.RawStdEncoding
	salt, err := enc.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return false, errors.New("invalid argon2id salt")
	}
	want, err := enc.DecodeString(parts[5])
	if err != nil || len(want) == 0 {
		return false, errors.New("invalid argon2id digest")
	}
	got := argon2.IDKey([]byte(password), salt, timeCost, memory, threads, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1, nil
}
