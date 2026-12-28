// Package voice implements the server-side voice routing filter. The server
// never decodes Opus payloads, mixes audio or writes voice data to disk; it
// only selects which listeners receive a valid voice frame.
package voice

import (
	"sort"
	"time"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

// Config controls server-side voice routing and validation limits.
type Config struct {
	// MaxDistance is the spatial voice radius in meters (3D distance).
	MaxDistance float64
	// MaxSpeakersPerListener caps how many distinct active spatial speakers a
	// listener receives (nearest first).
	MaxSpeakersPerListener int
	// MaxPayloadBytes bounds a single Opus payload (server-side cap).
	MaxPayloadBytes int
	// MaxFrameBytes bounds a complete voice frame (header + payload).
	MaxFrameBytes int
	// RatePerSecond and RateBurst configure the per-client voice token bucket.
	RatePerSecond float64
	RateBurst     float64
	// ActiveWindow is how long a spatial speaker stays in the active set.
	ActiveWindow time.Duration
	// QueueSize bounds each session's outbound low-priority voice queue.
	QueueSize int
}

// DefaultConfig returns the T40 defaults from the specification.
func DefaultConfig() Config {
	return Config{
		MaxDistance:            25,
		MaxSpeakersPerListener: 8,
		MaxPayloadBytes:        200,
		MaxFrameBytes:          1024,
		RatePerSecond:          50,
		RateBurst:              50,
		ActiveWindow:           time.Second,
		QueueSize:              16,
	}
}

// NormalizeConfig fills zero/negative values with defaults.
func NormalizeConfig(c Config) Config {
	def := DefaultConfig()
	if c.MaxDistance <= 0 {
		c.MaxDistance = def.MaxDistance
	}
	if c.MaxSpeakersPerListener <= 0 {
		c.MaxSpeakersPerListener = def.MaxSpeakersPerListener
	}
	if c.MaxPayloadBytes <= 0 {
		c.MaxPayloadBytes = def.MaxPayloadBytes
	}
	if c.MaxFrameBytes <= 0 {
		c.MaxFrameBytes = def.MaxFrameBytes
	}
	if c.RatePerSecond <= 0 {
		c.RatePerSecond = def.RatePerSecond
	}
	if c.RateBurst <= 0 {
		c.RateBurst = def.RateBurst
	}
	if c.ActiveWindow <= 0 {
		c.ActiveWindow = def.ActiveWindow
	}
	if c.QueueSize <= 0 {
		c.QueueSize = def.QueueSize
	}
	return c
}

// Player is the minimal authoritative state needed for voice routing.
type Player struct {
	ID      uint32
	Team    uint8
	Pos     [3]float64
	Dead    bool
	Downed  bool
	SquadID string
}

// Result is the outcome of selecting voice targets for one frame.
type Result struct {
	Targets    []uint32
	Reason     string
	InRange    int
	CapDropped int
}

// Distance returns the 3D Euclidean distance between two players in meters.
func Distance(a, b [3]float64) float64 {
	dx := a[0] - b[0]
	dy := a[1] - b[1]
	dz := a[2] - b[2]
	return sqrt(dx*dx + dy*dy + dz*dz)
}

func sqrt(v float64) float64 {
	if v <= 0 {
		return 0
	}
	// Newton's method keeps the router dependency-free and deterministic.
	x := v
	if x > 1 {
		x = v / 2
	}
	for i := 0; i < 40; i++ {
		nx := 0.5 * (x + v/x)
		if nx == x {
			break
		}
		x = nx
	}
	return x
}

// SelectTargets computes the listener ids that should receive a frame from
// speaker. active maps active spatial speaker ids to their last valid frame.
// Dead speakers are muted; downed players can speak and listen. Spatial voice
// is audible to friend and foe alike within MaxDistance, capped to the nearest
// MaxSpeakersPerListener active speakers per listener. Squad voice reaches all
// other members of the speaker's squad regardless of distance (or team).
func SelectTargets(cfg Config, speaker Player, channel protocol.VoiceChannel, players []Player, active map[uint32]time.Time, now time.Time) Result {
	cfg = NormalizeConfig(cfg)
	if speaker.Dead {
		return Result{Reason: "dead"}
	}
	switch channel {
	case protocol.VoiceChannelSquad:
		if speaker.SquadID == "" {
			return Result{Reason: "not_in_squad"}
		}
		var targets []uint32
		for _, p := range players {
			if p.ID == speaker.ID || p.SquadID == "" || p.SquadID != speaker.SquadID {
				continue
			}
			targets = append(targets, p.ID)
		}
		sort.Slice(targets, func(i, j int) bool { return targets[i] < targets[j] })
		return Result{Targets: targets}
	case protocol.VoiceChannelSpatial:
		byID := make(map[uint32]Player, len(players))
		for _, p := range players {
			byID[p.ID] = p
		}
		activeIDs := make([]uint32, 0, len(active))
		for id, at := range active {
			if now.Sub(at) > cfg.ActiveWindow {
				continue
			}
			sp, ok := byID[id]
			if !ok || sp.Dead {
				continue
			}
			activeIDs = append(activeIDs, id)
		}
		// Ensure the speaker is in the active set even if the caller did not
		// record it yet.
		foundSpeaker := false
		for _, id := range activeIDs {
			if id == speaker.ID {
				foundSpeaker = true
				break
			}
		}
		if !foundSpeaker {
			activeIDs = append(activeIDs, speaker.ID)
			byID[speaker.ID] = speaker
		}
		result := Result{}
		for _, listener := range players {
			if listener.ID == speaker.ID {
				continue
			}
			if Distance(listener.Pos, speaker.Pos) > cfg.MaxDistance {
				continue
			}
			// Candidate active speakers within range of this listener.
			type cand struct {
				id   uint32
				dist float64
			}
			cands := make([]cand, 0, len(activeIDs))
			for _, id := range activeIDs {
				sp, ok := byID[id]
				if !ok || sp.Dead || id == listener.ID {
					continue
				}
				d := Distance(listener.Pos, sp.Pos)
				if d > cfg.MaxDistance {
					continue
				}
				cands = append(cands, cand{id: id, dist: d})
			}
			sort.Slice(cands, func(i, j int) bool {
				if cands[i].dist == cands[j].dist {
					return cands[i].id < cands[j].id
				}
				return cands[i].dist < cands[j].dist
			})
			inTop := false
			for i, c := range cands {
				if c.id != speaker.ID {
					continue
				}
				if i < cfg.MaxSpeakersPerListener {
					inTop = true
				}
				break
			}
			if inTop {
				result.Targets = append(result.Targets, listener.ID)
				result.InRange++
			} else if len(cands) > cfg.MaxSpeakersPerListener {
				result.CapDropped++
			}
		}
		sort.Slice(result.Targets, func(i, j int) bool { return result.Targets[i] < result.Targets[j] })
		if len(result.Targets) == 0 {
			if result.CapDropped > 0 {
				result.Reason = "max_speakers"
			} else {
				result.Reason = "range"
			}
		}
		return result
	default:
		return Result{Reason: "invalid_channel"}
	}
}
