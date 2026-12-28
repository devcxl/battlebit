package auth

import (
	"sync"
	"time"
)

const (
	snowflakeEpochMs    = int64(1704067200000) // 2024-01-01T00:00:00Z
	snowflakeWorkerBits = 10
	snowflakeSeqBits    = 12
	snowflakeMaxSeq     = int64(1<<snowflakeSeqBits) - 1
	snowflakeMaxWorker  = int64(1<<snowflakeWorkerBits) - 1
)

// Snowflake generates monotonically increasing 64-bit IDs.
type Snowflake struct {
	mu     sync.Mutex
	worker int64
	lastMs int64
	seq    int64
}

// NewSnowflake creates a generator with a bounded worker ID.
func NewSnowflake(worker int64) *Snowflake {
	if worker < 0 {
		worker = 0
	}
	if worker > snowflakeMaxWorker {
		worker &= snowflakeMaxWorker
	}
	return &Snowflake{worker: worker}
}

// Next returns the next unique snowflake ID.
func (g *Snowflake) Next() int64 {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now().UnixMilli()
	if now < g.lastMs {
		now = g.lastMs
	}
	if now == g.lastMs {
		g.seq++
		if g.seq > snowflakeMaxSeq {
			for now <= g.lastMs {
				now = time.Now().UnixMilli()
			}
			g.seq = 0
		}
	} else {
		g.seq = 0
	}
	g.lastMs = now
	return ((now - snowflakeEpochMs) << (snowflakeWorkerBits + snowflakeSeqBits)) |
		(g.worker << snowflakeSeqBits) | g.seq
}
