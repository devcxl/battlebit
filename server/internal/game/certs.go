package game

import (
	"crypto/tls"
	"errors"
	"sync"
	"time"
)

// ReloadingCert provides a tls.Config.GetCertificate callback that loads a
// certificate/key pair from disk and periodically re-reads it (and on SIGHUP
// via Reload), so the game service can follow Caddy's ACME certificate
// rotation when sharing Caddy's data volume read-only.
type ReloadingCert struct {
	certFile string
	keyFile  string
	interval time.Duration

	mu        sync.Mutex
	cert      *tls.Certificate
	lastCheck time.Time
}

// NewReloadingCert creates a reloading certificate source. Missing files are
// tolerated at construction so the game service can start before Caddy has
// obtained its first certificate.
func NewReloadingCert(certFile, keyFile string, interval time.Duration) *ReloadingCert {
	if interval <= 0 {
		interval = 30 * time.Second
	}
	return &ReloadingCert{certFile: certFile, keyFile: keyFile, interval: interval}
}

// GetCertificate implements tls.Config.GetCertificate.
func (r *ReloadingCert) GetCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cert != nil && time.Since(r.lastCheck) < r.interval {
		return r.cert, nil
	}
	r.lastCheck = time.Now()
	cert, err := tls.LoadX509KeyPair(r.certFile, r.keyFile)
	if err != nil {
		if r.cert != nil {
			return r.cert, nil
		}
		return nil, err
	}
	r.cert = &cert
	return r.cert, nil
}

// Reload forces an immediate re-read of the certificate files (e.g. SIGHUP).
func (r *ReloadingCert) Reload() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lastCheck = time.Time{}
	cert, err := tls.LoadX509KeyPair(r.certFile, r.keyFile)
	if err != nil {
		return err
	}
	r.cert = &cert
	return nil
}

// HasCertificate reports whether a certificate has been loaded successfully.
func (r *ReloadingCert) HasCertificate() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.cert != nil
}

// ErrNoCertificate is returned when callers need an explicit check.
var ErrNoCertificate = errors.New("no TLS certificate loaded yet")

// EnsureLoaded attempts an initial load and returns ErrNoCertificate when the
// files are not present yet.
func (r *ReloadingCert) EnsureLoaded() error {
	_, err := r.GetCertificate(nil)
	if err != nil {
		return err
	}
	if !r.HasCertificate() {
		return ErrNoCertificate
	}
	return nil
}

// CertFileAndKeyFile returns the configured paths.
func (r *ReloadingCert) CertFileAndKeyFile() (string, string) {
	return r.certFile, r.keyFile
}
