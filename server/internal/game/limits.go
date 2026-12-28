package game

import (
	"sync"
	"time"
)

// tokenBucket is a mutex-protected per-connection message rate limiter.
type tokenBucket struct {
	mu     sync.Mutex
	tokens float64
	burst  float64
	rate   float64
	last   time.Time
}

func newTokenBucket(burst, rate float64, now time.Time) *tokenBucket {
	return &tokenBucket{tokens: burst, burst: burst, rate: rate, last: now}
}

// allow consumes one token if available, refilling based on elapsed time.
func (b *tokenBucket) allow(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if now.After(b.last) {
		elapsed := now.Sub(b.last).Seconds()
		b.tokens += elapsed * b.rate
		if b.tokens > b.burst {
			b.tokens = b.burst
		}
		b.last = now
	}
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}
