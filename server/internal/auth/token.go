package auth

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	JWTIssuer   = "battlebit-api"
	JWTAudience = "battlebit"
)

// Claims are the EdDSA access token claims. SessionID identifies the refresh
// token family (device session) so logout can invalidate access tokens too.
type Claims struct {
	SessionID string `json:"sid"`
	jwt.RegisteredClaims
}

// TokenManager signs and verifies Ed25519 JWT access tokens.
type TokenManager struct {
	priv      ed25519.PrivateKey
	pub       ed25519.PublicKey
	issuer    string
	accessTTL time.Duration
}

// NewTokenManager parses key material from environment strings. The private
// key is required for signing; publicKey may be empty to derive it from the
// private key.
func NewTokenManager(privateKeyMaterial, publicKeyMaterial, issuer string, accessTTL time.Duration) (*TokenManager, error) {
	if strings.TrimSpace(privateKeyMaterial) == "" {
		return nil, errors.New("JWT_PRIVATE_KEY is required")
	}
	if issuer == "" {
		issuer = JWTIssuer
	}
	if accessTTL <= 0 {
		accessTTL = 15 * time.Minute
	}
	priv, err := ParsePrivateKey(privateKeyMaterial)
	if err != nil {
		return nil, fmt.Errorf("parse JWT private key: %w", err)
	}
	pub := priv.Public().(ed25519.PublicKey)
	if strings.TrimSpace(publicKeyMaterial) != "" {
		explicitPub, err := ParsePublicKey(publicKeyMaterial)
		if err != nil {
			return nil, fmt.Errorf("parse JWT public key: %w", err)
		}
		if !explicitPub.Equal(pub) {
			return nil, errors.New("JWT public key does not match private key")
		}
	}
	return &TokenManager{priv: priv, pub: pub, issuer: issuer, accessTTL: accessTTL}, nil
}

// AccessTTL returns the configured access token lifetime.
func (m *TokenManager) AccessTTL() time.Duration { return m.accessTTL }

// Issue creates a signed EdDSA access token for a user and session family.
func (m *TokenManager) Issue(userID, familyID int64, now time.Time) (string, error) {
	claims := Claims{
		SessionID: strconv.FormatInt(familyID, 10),
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    m.issuer,
			Subject:   strconv.FormatInt(userID, 10),
			Audience:  jwt.ClaimStrings{JWTAudience},
			IssuedAt:  jwt.NewNumericDate(now),
			NotBefore: jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(m.accessTTL)),
			ID:        strconv.FormatInt(now.UnixNano(), 10),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodEdDSA, claims).SignedString(m.priv)
}

// Verify validates signature, algorithm, issuer, audience and expiry.
func (m *TokenManager) Verify(raw string) (*Claims, error) {
	return verifyAccessToken(raw, m.pub, m.issuer, time.Now)
}

// TokenVerifier validates EdDSA access tokens using only an Ed25519 public
// key. It is used by the game gateway, which never holds the signing key.
type TokenVerifier struct {
	pub    ed25519.PublicKey
	issuer string
	now    func() time.Time
}

// NewTokenVerifier builds a verifier from public key material accepted by
// ParsePublicKey (base64/hex raw 32-byte key, PKIX PEM, or base64 PKIX PEM).
func NewTokenVerifier(publicKeyMaterial, issuer string) (*TokenVerifier, error) {
	if strings.TrimSpace(publicKeyMaterial) == "" {
		return nil, errors.New("JWT_PUBLIC_KEY is required")
	}
	pub, err := ParsePublicKey(publicKeyMaterial)
	if err != nil {
		return nil, fmt.Errorf("parse JWT public key: %w", err)
	}
	if issuer == "" {
		issuer = JWTIssuer
	}
	return &TokenVerifier{pub: pub, issuer: issuer, now: time.Now}, nil
}

// Verify validates signature, EdDSA algorithm/type, issuer, audience, expiry
// and required subject/session claims.
func (v *TokenVerifier) Verify(raw string) (*Claims, error) {
	now := v.now
	if now == nil {
		now = time.Now
	}
	return verifyAccessToken(raw, v.pub, v.issuer, now)
}

func verifyAccessToken(raw string, pub ed25519.PublicKey, issuer string, now func() time.Time) (*Claims, error) {
	claims := &Claims{}
	token, err := jwt.ParseWithClaims(raw, claims, func(t *jwt.Token) (any, error) {
		if t.Method.Alg() != jwt.SigningMethodEdDSA.Alg() {
			return nil, fmt.Errorf("unexpected signing method %q", t.Method.Alg())
		}
		if typ := tokenHeaderString(t, jwt.HeaderType); typ != "" && !strings.EqualFold(typ, "JWT") {
			return nil, fmt.Errorf("unexpected token type %q", typ)
		}
		return pub, nil
	}, jwt.WithValidMethods([]string{jwt.SigningMethodEdDSA.Alg()}),
		jwt.WithIssuer(issuer),
		jwt.WithAudience(JWTAudience),
		jwt.WithExpirationRequired(),
		jwt.WithTimeFunc(now),
	)
	if err != nil || !token.Valid {
		if err == nil {
			err = errors.New("invalid token")
		}
		return nil, err
	}
	if claims.Subject == "" || claims.SessionID == "" {
		return nil, errors.New("missing subject or session")
	}
	return claims, nil
}

func tokenHeaderString(t *jwt.Token, key string) string {
	v, ok := t.Header[key]
	if !ok {
		return ""
	}
	s, _ := v.(string)
	return s
}

// ParsePrivateKey accepts a base64-encoded PKCS8 PEM, a PEM string (literal
// "\n" escapes allowed), a base64 32-byte Ed25519 seed, or hex seed/key.
func ParsePrivateKey(raw string) (ed25519.PrivateKey, error) {
	material, err := decodeKeyMaterial(raw)
	if err != nil {
		return nil, err
	}
	if block, _ := pem.Decode(material); block != nil {
		parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("parse PKCS8 private key: %w", err)
		}
		priv, ok := parsed.(ed25519.PrivateKey)
		if !ok {
			return nil, errors.New("private key is not Ed25519")
		}
		return priv, nil
	}
	switch len(material) {
	case ed25519.SeedSize:
		return ed25519.NewKeyFromSeed(material), nil
	case ed25519.PrivateKeySize:
		return ed25519.PrivateKey(material), nil
	default:
		return nil, fmt.Errorf("unsupported Ed25519 private key length %d", len(material))
	}
}

// ParsePublicKey accepts a base64-encoded PKIX PEM, a PEM string, or base64/hex
// raw 32-byte Ed25519 public key.
func ParsePublicKey(raw string) (ed25519.PublicKey, error) {
	material, err := decodeKeyMaterial(raw)
	if err != nil {
		return nil, err
	}
	if block, _ := pem.Decode(material); block != nil {
		parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("parse PKIX public key: %w", err)
		}
		pub, ok := parsed.(ed25519.PublicKey)
		if !ok {
			return nil, errors.New("public key is not Ed25519")
		}
		return pub, nil
	}
	if len(material) == ed25519.PublicKeySize {
		return ed25519.PublicKey(material), nil
	}
	return nil, fmt.Errorf("unsupported Ed25519 public key length %d", len(material))
}

func decodeKeyMaterial(raw string) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, errors.New("empty key material")
	}
	s = strings.ReplaceAll(s, `\n`, "\n")
	if strings.Contains(s, "-----BEGIN") {
		return []byte(s), nil
	}
	compact := strings.Join(strings.Fields(s), "")
	// Try hex first only when the string is unambiguous hex.
	if len(compact) == 64 || len(compact) == 128 {
		if b, err := hex.DecodeString(compact); err == nil {
			return b, nil
		}
	}
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding,
	} {
		if b, err := enc.DecodeString(compact); err == nil {
			return b, nil
		}
	}
	return nil, errors.New("invalid key encoding")
}
