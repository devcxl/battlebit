package loadtest

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"

	"github.com/devcxl/battlebit/server/internal/auth"
)

// TokenProvider yields an access token for a virtual client index. It is
// called on initial connect and again on reconnect so tokens can be refreshed.
type TokenProvider interface {
	Token(ctx context.Context, index int) (string, error)
}

// KeyTokenProvider signs EdDSA access tokens locally with the same Ed25519
// key whose public part the game gateway verifies. This keeps the real
// handshake/verification path while allowing fully automated load tests.
type KeyTokenProvider struct {
	manager *auth.TokenManager
	baseID  int64
}

// NewKeyTokenProvider builds a token signer from JWT_PRIVATE_KEY-compatible
// material. ttl should cover the whole test duration (tokens are also
// reissued on reconnect).
func NewKeyTokenProvider(privateKeyMaterial, issuer string, ttl time.Duration) (*KeyTokenProvider, error) {
	if ttl <= 0 {
		ttl = 24 * time.Hour
	}
	tm, err := auth.NewTokenManager(privateKeyMaterial, "", issuer, ttl)
	if err != nil {
		return nil, err
	}
	return &KeyTokenProvider{manager: tm, baseID: 1_000_000}, nil
}

func (p *KeyTokenProvider) Token(_ context.Context, index int) (string, error) {
	userID := p.baseID + int64(index)
	return p.manager.Issue(userID, userID, time.Now())
}

// APITokenProvider exercises the real REST auth flow: register (idempotent)
// and login each virtual client, returning the JWT access token. It is
// optional; note API auth rate limits may require tuning for large runs.
type APITokenProvider struct {
	BaseURL  string
	Client   *http.Client
	Prefix   string
	Password string
	Nickname string

	mu         sync.Mutex
	registered map[int]bool
}

// NewAPITokenProvider creates a REST-backed token provider.
func NewAPITokenProvider(baseURL, prefix, password string, tlsConfig *tls.Config) *APITokenProvider {
	if prefix == "" {
		prefix = "loadtest"
	}
	if password == "" {
		password = "Loadtest-pass-123!"
	}
	return &APITokenProvider{
		BaseURL:    strings.TrimRight(baseURL, "/"),
		Client:     &http.Client{Transport: &http.Transport{TLSClientConfig: tlsConfig}, Timeout: 10 * time.Second},
		Prefix:     prefix,
		Password:   password,
		Nickname:   prefix,
		registered: make(map[int]bool),
	}
}

func (p *APITokenProvider) Token(ctx context.Context, index int) (string, error) {
	username := fmt.Sprintf("%s_%d", p.Prefix, index)
	if err := p.ensureRegistered(ctx, index, username); err != nil {
		return "", err
	}
	payload, _ := json.Marshal(map[string]string{"username": username, "password": p.Password})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.BaseURL+"/api/auth/login", bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := p.Client.Do(req)
	if err != nil {
		return "", fmt.Errorf("login %s: %w", username, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("login %s: status %d: %s", username, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var out struct {
		AccessToken string `json:"accessToken"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return "", fmt.Errorf("decode login response: %w", err)
	}
	if out.AccessToken == "" {
		return "", fmt.Errorf("login %s: empty access token", username)
	}
	return out.AccessToken, nil
}

func (p *APITokenProvider) ensureRegistered(ctx context.Context, index int, username string) error {
	p.mu.Lock()
	done := p.registered[index]
	p.mu.Unlock()
	if done {
		return nil
	}
	payload, _ := json.Marshal(map[string]string{
		"username": username,
		"password": p.Password,
		"nickname": fmt.Sprintf("%s_%d", p.Nickname, index),
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.BaseURL+"/api/auth/register", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := p.Client.Do(req)
	if err != nil {
		return fmt.Errorf("register %s: %w", username, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusConflict {
		return fmt.Errorf("register %s: status %d: %s", username, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	p.mu.Lock()
	p.registered[index] = true
	p.mu.Unlock()
	return nil
}

// GenerateKeyPair generates an Ed25519 keypair encoded as base64 of PKCS8 /
// PKIX PEM, matching the format accepted by JWT_PRIVATE_KEY/JWT_PUBLIC_KEY.
func GenerateKeyPair() (privMaterial, pubMaterial string, err error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", "", err
	}
	privDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return "", "", err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return "", "", err
	}
	privPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privDER})
	pubPEM := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER})
	return base64.StdEncoding.EncodeToString(privPEM), base64.StdEncoding.EncodeToString(pubPEM), nil
}
