package combat

import "github.com/devcxl/battlebit/server/internal/mapbake"

// Pose is one player's feet position at a tick (orientation is tracked by
// the room separately when needed).
type Pose struct {
	Tick uint32
	Pos  mapbake.Vec3
}

// PoseHistory is a bounded per-player ring buffer of recent authoritative
// positions used for lag compensation. At 60Hz a 200ms window needs ~12
// samples; the capacity is derived from tick rate and MaxRewindMs.
type PoseHistory struct {
	samples []Pose
	cap     int
}

// NewPoseHistory creates a history buffer holding at least maxRewindMs at
// tickRate plus one interpolated neighbor.
func NewPoseHistory(tickRate, maxRewindMs float64) *PoseHistory {
	if tickRate <= 0 {
		tickRate = 60
	}
	if maxRewindMs <= 0 {
		maxRewindMs = 200
	}
	n := int(tickRate*maxRewindMs/1000.0) + 3
	if n < 3 {
		n = 3
	}
	return &PoseHistory{cap: n}
}

// Record appends the pose for tick, replacing stale entries beyond capacity.
func (h *PoseHistory) Record(tick uint32, pos mapbake.Vec3) {
	if h == nil {
		return
	}
	if n := len(h.samples); n > 0 && h.samples[n-1].Tick == tick {
		h.samples[n-1].Pos = pos
		return
	}
	if h.cap <= 0 {
		h.cap = 15
	}
	h.samples = append(h.samples, Pose{Tick: tick, Pos: pos})
	if len(h.samples) > h.cap {
		copy(h.samples, h.samples[len(h.samples)-h.cap:])
		h.samples = h.samples[:h.cap]
	}
}

// Len returns the number of buffered ticks.
func (h *PoseHistory) Len() int {
	if h == nil {
		return 0
	}
	return len(h.samples)
}

// Samples returns a copy of buffered poses (oldest first).
func (h *PoseHistory) Samples() []Pose {
	if h == nil {
		return nil
	}
	return append([]Pose(nil), h.samples...)
}

// AtTick returns the interpolated pose at targetTick. Positions are linearly
// interpolated between the surrounding samples; targets older than history
// clamp to the oldest sample and newer than the latest clamp to the latest.
func (h *PoseHistory) AtTick(targetTick uint32) (mapbake.Vec3, bool) {
	if h == nil || len(h.samples) == 0 {
		return mapbake.Vec3{}, false
	}
	s := h.samples
	if targetTick <= s[0].Tick {
		return s[0].Pos, true
	}
	last := s[len(s)-1]
	if targetTick >= last.Tick {
		return last.Pos, true
	}
	for i := 1; i < len(s); i++ {
		a, b := s[i-1], s[i]
		if targetTick <= b.Tick {
			if b.Tick == a.Tick {
				return b.Pos, true
			}
			t := float64(targetTick-a.Tick) / float64(b.Tick-a.Tick)
			var out mapbake.Vec3
			for k := 0; k < 3; k++ {
				out[k] = a.Pos[k] + (b.Pos[k]-a.Pos[k])*t
			}
			return out, true
		}
	}
	return last.Pos, true
}

// RewindTicks converts an RTT in milliseconds and a tick rate into a rewind
// tick count. Full RTT is rewound (per spec: "按 RTT 回溯"), capped at
// maxRewindMs.
func RewindTicks(rttMs, maxRewindMs, tickRate float64) uint32 {
	if rttMs <= 0 || tickRate <= 0 {
		return 0
	}
	if maxRewindMs > 0 && rttMs > maxRewindMs {
		rttMs = maxRewindMs
	}
	ticks := rttMs / 1000.0 * tickRate
	if ticks <= 0 {
		return 0
	}
	return uint32(ticks + 0.5)
}
