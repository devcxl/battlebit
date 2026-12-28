package auth

import (
	"sync"
	"time"
)

// RateLimitConfig configures token buckets for auth endpoints.
type RateLimitConfig struct {
	IPBurst          float64
	IPRefillPerSec   float64
	AcctBurst        float64
	AcctRefillPerSec float64
}

// DefaultRateLimitConfig keeps brute-force attempts slow while allowing normal
// login/registration flows.
func DefaultRateLimitConfig() RateLimitConfig {
	return RateLimitConfig{
		IPBurst:          100,
		IPRefillPerSec:   1,
		AcctBurst:        5,
		AcctRefillPerSec: 1.0 / 30.0,
	}
}

type tokenBucket struct {
	tokens float64
	last   time.Time
}

// RateLimiter is an in-memory token-bucket limiter keyed by IP/account.
type RateLimiter struct {
	mu      sync.Mutex
	now     func() time.Time
	buckets map[string]*tokenBucket
}

func NewRateLimiter() *RateLimiter {
	return &RateLimiter{now: time.Now, buckets: map[string]*tokenBucket{}}
}

// SetClock replaces the time source (for tests).
func (l *RateLimiter) SetClock(now func() time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.now = now
}

// Allow consumes one token from key's bucket. It returns whether the request
// is allowed and, when denied, a suggested retry delay.
func (l *RateLimiter) Allow(key string, burst, refillPerSec float64) (bool, time.Duration) {
	if burst <= 0 {
		burst = 1
	}
	if refillPerSec <= 0 {
		refillPerSec = 1
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.buckets) > 10000 {
		for k, b := range l.buckets {
			if now.Sub(b.last) > time.Hour {
				delete(l.buckets, k)
			}
		}
	}
	b, ok := l.buckets[key]
	if !ok {
		b = &tokenBucket{tokens: burst, last: now}
		l.buckets[key] = b
	}
	elapsed := now.Sub(b.last).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * refillPerSec
		if b.tokens > burst {
			b.tokens = burst
		}
		b.last = now
	}
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	wait := time.Duration((1 - b.tokens) / refillPerSec * float64(time.Second))
	if wait < time.Second {
		wait = time.Second
	}
	return false, wait
}
