package auth

import (
	"testing"
	"time"
)

func TestRateLimiterTokenBucket(t *testing.T) {
	now := time.Unix(1000, 0)
	l := NewRateLimiter()
	l.SetClock(func() time.Time { return now })
	for i := 0; i < 3; i++ {
		if ok, _ := l.Allow("k", 3, 1); !ok {
			t.Fatalf("request %d denied unexpectedly", i+1)
		}
	}
	ok, retry := l.Allow("k", 3, 1)
	if ok {
		t.Fatal("4th request should be denied")
	}
	if retry < time.Second || retry > 2*time.Second {
		t.Fatalf("retry = %s, want ~1s", retry)
	}
	if ok, _ := l.Allow("other", 3, 1); !ok {
		t.Fatal("different key should have its own bucket")
	}
	now = now.Add(1 * time.Second)
	if ok, _ := l.Allow("k", 3, 1); !ok {
		t.Fatal("refilled token should be allowed")
	}
}
