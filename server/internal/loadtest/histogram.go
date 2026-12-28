package loadtest

import (
	"math"
	"sort"
)

// LatencyStats summarizes a latency or interval distribution in milliseconds.
type LatencyStats struct {
	Count uint64  `json:"count"`
	AvgMs float64 `json:"avgMs"`
	MinMs float64 `json:"minMs"`
	P50Ms float64 `json:"p50Ms"`
	P95Ms float64 `json:"p95Ms"`
	P99Ms float64 `json:"p99Ms"`
	MaxMs float64 `json:"maxMs"`
}

const workerRingSize = 2048
const mergedRingSize = 65536

// tracker is a bounded sample ring plus streaming aggregates. It is confined
// to a single goroutine per worker, so no locking is required.
type tracker struct {
	samples []float64
	idx     int
	count   uint64
	sum     float64
	min     float64
	max     float64
}

func (t *tracker) observe(v float64) {
	if v < 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return
	}
	if t.count == 0 {
		t.min = v
		t.max = v
	} else {
		if v < t.min {
			t.min = v
		}
		if v > t.max {
			t.max = v
		}
	}
	t.count++
	t.sum += v
	if len(t.samples) < workerRingSize {
		t.samples = append(t.samples, v)
		t.idx = len(t.samples)
		if t.idx >= workerRingSize {
			t.idx = 0
		}
		return
	}
	t.samples[t.idx] = v
	t.idx++
	if t.idx >= len(t.samples) {
		t.idx = 0
	}
}

func (t *tracker) snapshot() LatencyStats {
	if t.count == 0 {
		return LatencyStats{}
	}
	vals := append([]float64(nil), t.samples...)
	sort.Float64s(vals)
	out := LatencyStats{
		Count: t.count,
		AvgMs: t.sum / float64(t.count),
		MinMs: t.min,
		MaxMs: t.max,
	}
	out.P50Ms = percentile(vals, 0.50)
	out.P95Ms = percentile(vals, 0.95)
	out.P99Ms = percentile(vals, 0.99)
	return out
}

// mergeTrackers combines per-worker trackers into one bounded-ring tracker so
// the final report has accurate counts and a representative percentile sample.
func mergeTrackers(list []*tracker) LatencyStats {
	var merged tracker
	merged.samples = make([]float64, 0, mergedRingSize)
	for _, t := range list {
		if t == nil || t.count == 0 {
			continue
		}
		if merged.count == 0 {
			merged.min = t.min
			merged.max = t.max
		} else {
			if t.min < merged.min {
				merged.min = t.min
			}
			if t.max > merged.max {
				merged.max = t.max
			}
		}
		merged.count += t.count
		merged.sum += t.sum
		for _, v := range t.samples {
			if len(merged.samples) < mergedRingSize {
				merged.samples = append(merged.samples, v)
			} else {
				merged.samples[merged.idx] = v
				merged.idx++
				if merged.idx >= len(merged.samples) {
					merged.idx = 0
				}
			}
		}
	}
	return merged.snapshot()
}

func percentile(sorted []float64, q float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(q*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}
