package game

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeSelfSignedPair(t *testing.T, dir string, serial int64) (string, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(serial),
		Subject:      pkix.Name{CommonName: "localhost"},
		NotBefore:    time.Now().Add(-time.Minute),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"localhost"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	certFile := filepath.Join(dir, "cert.pem")
	keyFile := filepath.Join(dir, "key.pem")
	if err := os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	return certFile, keyFile
}

func TestReloadingCertFollowsFileRotation(t *testing.T) {
	dir := t.TempDir()
	certFile, keyFile := writeSelfSignedPair(t, dir, 101)
	rc := NewReloadingCert(certFile, keyFile, time.Hour)
	if err := rc.EnsureLoaded(); err != nil {
		t.Fatalf("initial load: %v", err)
	}
	first, err := rc.GetCertificate(nil)
	if err != nil {
		t.Fatalf("GetCertificate initial: %v", err)
	}
	firstSerial := first.Leaf
	if firstSerial == nil {
		parsed, err := x509.ParseCertificate(first.Certificate[0])
		if err != nil {
			t.Fatal(err)
		}
		firstSerial = parsed
	}
	if firstSerial.SerialNumber.Int64() != 101 {
		t.Fatalf("initial serial = %d", firstSerial.SerialNumber.Int64())
	}

	writeSelfSignedPair(t, dir, 202)
	if err := rc.Reload(); err != nil {
		t.Fatalf("reload: %v", err)
	}
	second, err := rc.GetCertificate(nil)
	if err != nil {
		t.Fatalf("GetCertificate after reload: %v", err)
	}
	parsed, err := x509.ParseCertificate(second.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	if parsed.SerialNumber.Int64() != 202 {
		t.Fatalf("reloaded serial = %d, want 202", parsed.SerialNumber.Int64())
	}
}

func TestReloadingCertToleratesMissingInitialFiles(t *testing.T) {
	dir := t.TempDir()
	rc := NewReloadingCert(filepath.Join(dir, "missing.crt"), filepath.Join(dir, "missing.key"), time.Millisecond)
	if err := rc.EnsureLoaded(); err == nil {
		t.Fatal("expected error for missing cert files")
	}
	certFile, keyFile := writeSelfSignedPair(t, dir, 303)
	rc = NewReloadingCert(certFile, keyFile, time.Millisecond)
	if err := rc.EnsureLoaded(); err != nil {
		t.Fatalf("load after files appear: %v", err)
	}
}
