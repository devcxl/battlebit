package game

import (
	"context"
	"errors"
	"sync/atomic"
	"time"

	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/voice"
)

// VoiceMetrics exposes server-side voice routing counters (no payload data).
type VoiceMetrics struct {
	Forwarded          uint64 `json:"forwarded"`
	DroppedInvalid     uint64 `json:"droppedInvalid"`
	DroppedTooLarge    uint64 `json:"droppedTooLarge"`
	DroppedPayload     uint64 `json:"droppedPayload"`
	DroppedForged      uint64 `json:"droppedForged"`
	DroppedRateLimit   uint64 `json:"droppedRateLimit"`
	DroppedDead        uint64 `json:"droppedDead"`
	DroppedNotInSquad  uint64 `json:"droppedNotInSquad"`
	DroppedRange       uint64 `json:"droppedRange"`
	DroppedMaxSpeakers uint64 `json:"droppedMaxSpeakers"`
	DroppedQueueFull   uint64 `json:"droppedQueueFull"`
	DroppedCongested   uint64 `json:"droppedCongested"`
	DroppedNoRoom      uint64 `json:"droppedNoRoom"`
}

type voiceCounters struct {
	forwarded          atomic.Uint64
	invalid            atomic.Uint64
	tooLarge           atomic.Uint64
	payload            atomic.Uint64
	forged             atomic.Uint64
	rateLimit          atomic.Uint64
	dead               atomic.Uint64
	notInSquad         atomic.Uint64
	rangeDrop          atomic.Uint64
	maxSpeakers        atomic.Uint64
	queueFull          atomic.Uint64
	congested          atomic.Uint64
	noRoom             atomic.Uint64
}

func (v *voiceCounters) snapshot() VoiceMetrics {
	return VoiceMetrics{
		Forwarded:          v.forwarded.Load(),
		DroppedInvalid:     v.invalid.Load(),
		DroppedTooLarge:    v.tooLarge.Load(),
		DroppedPayload:     v.payload.Load(),
		DroppedForged:      v.forged.Load(),
		DroppedRateLimit:   v.rateLimit.Load(),
		DroppedDead:        v.dead.Load(),
		DroppedNotInSquad:  v.notInSquad.Load(),
		DroppedRange:       v.rangeDrop.Load(),
		DroppedMaxSpeakers: v.maxSpeakers.Load(),
		DroppedQueueFull:   v.queueFull.Load(),
		DroppedCongested:   v.congested.Load(),
		DroppedNoRoom:      v.noRoom.Load(),
	}
}

// VoiceMetrics returns the gateway's voice routing/drop counters.
func (s *Server) VoiceMetrics() VoiceMetrics { return s.voiceCounters.snapshot() }

// VoiceRouteResult is the authoritative room routing outcome for one frame.
type VoiceRouteResult struct {
	Sessions   []*Session
	Reason     string
	CapDropped int
}

// RouteVoice selects the sessions that should receive one validated voice
// frame. It only inspects headers/positions; payload bytes are never decoded,
// mixed or persisted. Active spatial speakers expire after ActiveWindow.
func (r *Room) RouteVoice(speakerID uint32, frame protocol.VoiceFrame, now time.Time) VoiceRouteResult {
	r.mu.Lock()
	_, member := r.members[speakerID]
	joined := member && r.joined[speakerID]
	members := make(map[uint32]*Session, len(r.members))
	for id, s := range r.members {
		if r.joined[id] {
			members[id] = s
		}
	}
	r.mu.Unlock()
	if !joined {
		return VoiceRouteResult{Reason: "no_room"}
	}
	players := r.sim.VoicePlayers()
	r.voiceMu.Lock()
	if r.voiceActive == nil {
		r.voiceActive = make(map[uint32]time.Time)
	}
	// Prune expired spatial speakers and record the current speaker for
	// spatial frames before selecting the nearest-eight set.
	window := r.voiceCfg.ActiveWindow
	for id, at := range r.voiceActive {
		if now.Sub(at) > 2*window {
			delete(r.voiceActive, id)
		}
	}
	active := make(map[uint32]time.Time, len(r.voiceActive))
	for id, at := range r.voiceActive {
		active[id] = at
	}
	if frame.Channel == protocol.VoiceChannelSpatial {
		active[speakerID] = now
		r.voiceActive[speakerID] = now
	}
	var speaker voice.Player
	found := false
	for _, p := range players {
		if p.ID == speakerID {
			speaker = p
			found = true
			break
		}
	}
	if !found {
		r.voiceMu.Unlock()
		return VoiceRouteResult{Reason: "no_player"}
	}
	res := voice.SelectTargets(r.voiceCfg, speaker, frame.Channel, players, active, now)
	r.voiceMu.Unlock()
	out := VoiceRouteResult{Reason: res.Reason, CapDropped: res.CapDropped}
	for _, id := range res.Targets {
		if sess := members[id]; sess != nil {
			out.Sessions = append(out.Sessions, sess)
		}
	}
	if len(out.Sessions) > 0 {
		out.Reason = ""
	}
	return out
}

// enqueueVoice puts a wire frame on the session's bounded low-priority queue.
// It never blocks: when the queue is full the voice frame is dropped.
func (s *Session) enqueueVoice(raw []byte) bool {
	frame := append([]byte(nil), raw...)
	select {
	case s.voiceOut <- frame:
		return true
	default:
		return false
	}
}

func (s *Session) voiceSender() {
	defer s.voiceWg.Done()
	for {
		select {
		case <-s.ctx.Done():
			return
		case frame := <-s.voiceOut:
			if err := s.sendVoiceLowPriority(frame); err != nil {
				if errors.Is(err, errVoiceCongested) {
					s.server.voiceCounters.congested.Add(1)
				}
			}
		}
	}
}

func (s *Session) sendVoiceLowPriority(frame []byte) error {
	ctx, cancel := context.WithTimeout(s.ctx, 50*time.Millisecond)
	defer cancel()
	if lp, ok := s.transport.(interface {
		SendVoice(ctx context.Context, frame []byte) error
	}); ok {
		if err := lp.SendVoice(ctx, frame); err != nil {
			return err
		}
	} else if err := s.transport.SendDatagram(ctx, frame); err != nil {
		return err
	}
	s.server.countTx(frame)
	return nil
}

// handleVoice validates a voice frame header/ownership and routes it. It
// returns true so malformed/over-limit voice traffic never tears down the
// session; only valid frames are forwarded with the original bytes intact.
func (s *Session) handleVoice(data []byte) bool {
	cfg := s.server.cfg.Voice
	vc := &s.server.voiceCounters
	if len(data) > cfg.MaxFrameBytes {
		vc.tooLarge.Add(1)
		return true
	}
	frame, err := protocol.DecodeVoiceFrame(data)
	if err != nil {
		vc.invalid.Add(1)
		return true
	}
	if len(frame.Payload) > cfg.MaxPayloadBytes {
		vc.payload.Add(1)
		return true
	}
	playerID := s.playerID.Load()
	if playerID == 0 || uint32(frame.SpeakerID) != playerID {
		vc.forged.Add(1)
		return true
	}
	now := time.Now()
	if !s.voiceLimiter.allow(now) {
		vc.rateLimit.Add(1)
		return true
	}
	room := s.getRoom()
	if room == nil {
		vc.noRoom.Add(1)
		return true
	}
	res := room.RouteVoice(playerID, frame, now)
	if res.CapDropped > 0 {
		vc.maxSpeakers.Add(uint64(res.CapDropped))
	}
	switch res.Reason {
	case "":
	case "dead", "no_player":
		vc.dead.Add(1)
		return true
	case "not_in_squad":
		vc.notInSquad.Add(1)
		return true
	case "range":
		vc.rangeDrop.Add(1)
		return true
	case "max_speakers":
		vc.maxSpeakers.Add(1)
		return true
	case "no_room":
		vc.noRoom.Add(1)
		return true
	default:
		vc.invalid.Add(1)
		return true
	}
	for _, target := range res.Sessions {
		if target.enqueueVoice(data) {
			vc.forwarded.Add(1)
		} else {
			vc.queueFull.Add(1)
		}
	}
	return true
}
