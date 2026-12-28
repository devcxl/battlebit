package auth

import (
	"strings"
	"testing"
)

func TestPasswordHasherArgon2id(t *testing.T) {
	h := TestPasswordHasher()
	hash, err := h.Hash("Passw0rd123")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$") {
		t.Fatalf("hash = %q, want argon2id PHC prefix", hash)
	}
	ok, err := h.Verify("Passw0rd123", hash)
	if err != nil || !ok {
		t.Fatalf("verify valid: ok=%v err=%v", ok, err)
	}
	ok, err = h.Verify("WrongPass123", hash)
	if err != nil {
		t.Fatalf("verify wrong: %v", err)
	}
	if ok {
		t.Fatal("verify accepted wrong password")
	}
	hash2, err := h.Hash("Passw0rd123")
	if err != nil {
		t.Fatalf("hash2: %v", err)
	}
	if hash == hash2 {
		t.Fatal("expected random salt to produce different hashes")
	}
}

func TestPasswordHasherRejectsMalformed(t *testing.T) {
	h := TestPasswordHasher()
	for _, encoded := range []string{
		"",
		"plain",
		"$argon2i$v=19$m=8,t=1,p=1$c2FsdA$aGFzaA",
		"$argon2id$v=19$m=0,t=1,p=1$c2FsdA$aGFzaA",
		"$argon2id$v=19$m=8,t=1,p=1$!!!$aGFzaA",
	} {
		if ok, err := h.Verify("Passw0rd123", encoded); err == nil || ok {
			t.Fatalf("Verify(%q) = ok:%v err:%v, want error", encoded, ok, err)
		}
	}
}

func TestDefaultPasswordHasherParameters(t *testing.T) {
	h := DefaultPasswordHasher()
	if h.Memory < 64*1024 || h.Time < 2 || h.Threads < 1 {
		t.Fatalf("weak default parameters: %+v", h)
	}
}
