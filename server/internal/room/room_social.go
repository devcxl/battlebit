package room

import (
	"errors"
	"log"
	"math"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

// Chat validation errors (audited and answered with EventChatRejected; they
// never disconnect the client).
var (
	ErrChatInvalidChannel = errors.New("room: invalid chat channel")
	ErrChatEmpty          = errors.New("room: chat message empty")
	ErrChatTooLong        = errors.New("room: chat message too long")
	ErrChatControlChars   = errors.New("room: chat message contains control characters")
	ErrChatInvalidUTF8    = errors.New("room: chat message is not valid UTF-8")
	ErrChatRateLimited    = errors.New("room: chat rate limited")
	ErrChatNotInSquad     = errors.New("room: not in a squad")
	ErrChatNoTeam         = errors.New("room: player has no team")
)

// Marker validation errors (audited and answered with EventMarkerRejected).
var (
	ErrMarkerInvalidAction = errors.New("room: invalid marker action")
	ErrMarkerDead          = errors.New("room: dead player cannot place marker")
	ErrMarkerInvalidType   = errors.New("room: invalid marker type")
	ErrMarkerInvalidScope  = errors.New("room: invalid marker scope")
	ErrMarkerNotInSquad    = errors.New("room: not in a squad")
	ErrMarkerInvalidPos    = errors.New("room: invalid marker position")
	ErrMarkerOutOfRange    = errors.New("room: marker too far from player")
	ErrMarkerCooldown      = errors.New("room: marker cooldown active")
	ErrMarkerLimit         = errors.New("room: marker limit reached")
	ErrMarkerNotFound      = errors.New("room: marker not found")
	ErrMarkerNotOwner      = errors.New("room: marker owned by another player")
)

// ChatRejectRecord is one audited rejected chat send.
type ChatRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	Channel  uint32
	Reason   string
	Length   int
}

// MarkerRejectRecord is one audited rejected marker request.
type MarkerRejectRecord struct {
	Tick       uint32
	PlayerID   uint32
	Action     uint32
	MarkerType uint32
	MarkerID   uint32
	Reason     string
}

// Marker is the authoritative room-side marker state.
type Marker struct {
	ID          uint32
	OwnerID     uint32
	Team        uint8
	SquadID     string
	Type        uint32
	Scope       uint32
	Pos         [3]float64
	Yaw         float64
	CreatedTick uint32
	ExpireTick  uint32
	Bonus       bool
}

type directFrame struct {
	PlayerID uint32
	Data     []byte
}

func (m Marker) toProtocol() protocol.Marker {
	return protocol.Marker{
		ID: m.ID, OwnerID: m.OwnerID, Team: uint32(m.Team), SquadID: m.SquadID,
		Type: m.Type, Scope: m.Scope,
		PosX: m.Pos[0], PosY: m.Pos[1], PosZ: m.Pos[2], Yaw: m.Yaw,
		CreatedTick: m.CreatedTick, ExpireTick: m.ExpireTick, Bonus: m.Bonus,
	}
}

func chatReason(err error) string {
	switch {
	case errors.Is(err, ErrChatInvalidChannel):
		return "invalid_channel"
	case errors.Is(err, ErrChatEmpty):
		return "empty"
	case errors.Is(err, ErrChatTooLong):
		return "too_long"
	case errors.Is(err, ErrChatControlChars):
		return "control_chars"
	case errors.Is(err, ErrChatInvalidUTF8):
		return "invalid_utf8"
	case errors.Is(err, ErrChatRateLimited):
		return "rate_limited"
	case errors.Is(err, ErrChatNotInSquad):
		return "not_in_squad"
	case errors.Is(err, ErrChatNoTeam):
		return "no_team"
	default:
		return "invalid_message"
	}
}

func markerReason(err error) string {
	switch {
	case errors.Is(err, ErrMarkerInvalidAction):
		return "invalid_action"
	case errors.Is(err, ErrMarkerDead):
		return "dead"
	case errors.Is(err, ErrMarkerInvalidType):
		return "invalid_type"
	case errors.Is(err, ErrMarkerInvalidScope):
		return "invalid_scope"
	case errors.Is(err, ErrMarkerNotInSquad):
		return "not_in_squad"
	case errors.Is(err, ErrMarkerInvalidPos):
		return "invalid_position"
	case errors.Is(err, ErrMarkerOutOfRange):
		return "out_of_range"
	case errors.Is(err, ErrMarkerCooldown):
		return "cooldown"
	case errors.Is(err, ErrMarkerLimit):
		return "marker_limit"
	case errors.Is(err, ErrMarkerNotFound):
		return "not_found"
	case errors.Is(err, ErrMarkerNotOwner):
		return "not_owner"
	default:
		return "invalid_request"
	}
}

func (r *Room) queueDirectFrameLocked(playerID uint32, data []byte) {
	r.pendingDirect = append(r.pendingDirect, directFrame{PlayerID: playerID, Data: data})
}

func (r *Room) queueDirectEventLocked(playerID uint32, ev protocol.Event) {
	r.queueDirectFrameLocked(playerID, protocol.EncodeEvent(ev))
}

// ValidateChatText normalizes and validates a chat message body: trims
// surrounding whitespace, rejects empty bodies, control/format characters and
// messages longer than maxLen characters (runes, not bytes).
func ValidateChatText(text string, maxLen int) (string, error) {
	if !utf8.ValidString(text) {
		return "", ErrChatInvalidUTF8
	}
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return "", ErrChatEmpty
	}
	count := 0
	for _, ru := range trimmed {
		if unicode.IsControl(ru) || ru == 0x7f || unicode.Is(unicode.Cf, ru) {
			return "", ErrChatControlChars
		}
		count++
	}
	if maxLen > 0 && count > maxLen {
		return "", ErrChatTooLong
	}
	return trimmed, nil
}

func (r *Room) chatBucketAllowLocked(p *Player, channel uint32) bool {
	if !p.chatInit {
		for i := 0; i < 3; i++ {
			p.chatTokens[i] = r.cfg.Chat.RateBurst
			p.chatLastTick[i] = r.tick
		}
		p.chatInit = true
	}
	idx := int(channel)
	if r.tick > p.chatLastTick[idx] {
		elapsed := float64(r.tick - p.chatLastTick[idx])
		p.chatTokens[idx] = math.Min(r.cfg.Chat.RateBurst,
			p.chatTokens[idx]+elapsed*r.cfg.Chat.RatePerSecond/float64(r.cfg.TickRate))
		p.chatLastTick[idx] = r.tick
	}
	if p.chatTokens[idx] < 1 {
		return false
	}
	p.chatTokens[idx] -= 1
	return true
}

func (r *Room) recordChatRejectLocked(playerID, channel uint32, text string, err error) {
	reason := chatReason(err)
	r.chatRejectCounts[reason]++
	r.chatRejectLog = append(r.chatRejectLog, ChatRejectRecord{
		Tick: r.tick, PlayerID: playerID, Channel: channel, Reason: reason, Length: utf8.RuneCountInString(text),
	})
	const maxAudit = 256
	if len(r.chatRejectLog) > maxAudit {
		copy(r.chatRejectLog, r.chatRejectLog[len(r.chatRejectLog)-maxAudit:])
		r.chatRejectLog = r.chatRejectLog[:maxAudit]
	}
	log.Printf("chat: rejected player=%d channel=%d reason=%s tick=%d", playerID, channel, reason, r.tick)
	r.queueDirectEventLocked(playerID, protocol.Event{
		Kind:    protocol.EventChatRejected,
		Tick:    r.tick,
		ActorID: playerID,
		Text:    reason,
		Param1:  channel,
	})
}

// RequestChat validates and delivers a text chat message authoritatively.
// Channel isolation is enforced server-side: All reaches every player, Team
// only same-team players, Squad only members of the sender's squad. Rejections
// are audited and delivered to the sender as EventChatRejected; the connection
// stays open.
func (r *Room) RequestChat(playerID, channel uint32, text string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if channel > protocol.ChatChannelSquad {
		err := ErrChatInvalidChannel
		r.recordChatRejectLocked(playerID, channel, text, err)
		return err
	}
	if p.Team != TeamBlue && p.Team != TeamRed {
		err := ErrChatNoTeam
		r.recordChatRejectLocked(playerID, channel, text, err)
		return err
	}
	normalized, err := ValidateChatText(text, r.cfg.Chat.MaxLength)
	if err != nil {
		r.recordChatRejectLocked(playerID, channel, text, err)
		return err
	}
	var squadID string
	if channel == protocol.ChatChannelSquad {
		sq, ok := r.squad.SquadOf(playerID)
		if !ok {
			err := ErrChatNotInSquad
			r.recordChatRejectLocked(playerID, channel, text, err)
			return err
		}
		squadID = sq.ID
	} else if sq, ok := r.squad.SquadOf(playerID); ok {
		squadID = sq.ID
	}
	if !r.chatBucketAllowLocked(p, channel) {
		err := ErrChatRateLimited
		r.recordChatRejectLocked(playerID, channel, text, err)
		return err
	}
	msg := protocol.ChatMessage{
		Tick:        r.tick,
		Channel:     channel,
		SenderID:    playerID,
		Text:        normalized,
		Team:        uint32(p.Team),
		SquadID:     squadID,
		TimestampMs: uint64(time.Now().UnixMilli()),
	}
	frame := protocol.EncodeChatMessage(msg)
	r.chatTotal++
	for _, listener := range r.sortedOutboundPlayersLocked() {
		if !r.chatVisibleToLocked(channel, p, squadID, listener) {
			continue
		}
		r.queueDirectFrameLocked(listener.ID, frame)
	}
	return nil
}

func (r *Room) chatVisibleToLocked(channel uint32, sender *Player, squadID string, listener *Player) bool {
	switch channel {
	case protocol.ChatChannelAll:
		return true
	case protocol.ChatChannelTeam:
		return listener.Team == sender.Team
	case protocol.ChatChannelSquad:
		sq, ok := r.squad.SquadOf(listener.ID)
		return ok && sq.ID == squadID
	default:
		return false
	}
}

func (r *Room) recordMarkerRejectLocked(playerID uint32, req protocol.MarkerRequest, err error) {
	reason := markerReason(err)
	r.markerRejectCounts[reason]++
	r.markerRejectLog = append(r.markerRejectLog, MarkerRejectRecord{
		Tick: r.tick, PlayerID: playerID, Action: req.Action, MarkerType: req.MarkerType,
		MarkerID: req.MarkerID, Reason: reason,
	})
	const maxAudit = 256
	if len(r.markerRejectLog) > maxAudit {
		copy(r.markerRejectLog, r.markerRejectLog[len(r.markerRejectLog)-maxAudit:])
		r.markerRejectLog = r.markerRejectLog[:maxAudit]
	}
	log.Printf("marker: rejected player=%d action=%d type=%d reason=%s tick=%d", playerID, req.Action, req.MarkerType, reason, r.tick)
	r.queueDirectEventLocked(playerID, protocol.Event{
		Kind:     protocol.EventMarkerRejected,
		Tick:     r.tick,
		ActorID:  playerID,
		TargetID: req.MarkerID,
		Text:     reason,
		Param1:   req.Action,
		Param2:   req.MarkerType,
	})
}

func (r *Room) markerTTLTicks() uint32 {
	ticks := r.cfg.Marker.TTLSeconds * float64(r.cfg.TickRate)
	if ticks < 1 {
		return 1
	}
	return uint32(math.Ceil(ticks))
}

func (r *Room) expireMarkersLocked() {
	if len(r.markers) == 0 {
		return
	}
	kept := r.markers[:0]
	changed := false
	for _, m := range r.markers {
		if r.tick >= m.ExpireTick {
			changed = true
			continue
		}
		kept = append(kept, m)
	}
	r.markers = kept
	if changed {
		r.markerDirty = true
	}
}

func (r *Room) removeMarkersOwnedByLocked(playerID uint32, squadOnly bool) {
	if len(r.markers) == 0 {
		return
	}
	kept := r.markers[:0]
	changed := false
	for _, m := range r.markers {
		if m.OwnerID == playerID && (!squadOnly || m.Scope == protocol.MarkerScopeSquad) {
			changed = true
			continue
		}
		kept = append(kept, m)
	}
	r.markers = kept
	if changed {
		r.markerDirty = true
	}
}

func (r *Room) removeSquadMarkersForPlayerLocked(playerID uint32) {
	r.removeMarkersOwnedByLocked(playerID, true)
}

func (r *Room) findMarkerLocked(id uint32) int {
	for i, m := range r.markers {
		if m.ID == id {
			return i
		}
	}
	return -1
}

// RequestMarker authoritatively places or deletes a world marker. Visibility
// scopes are Team (all same-team players) and Squad (same-squad members only).
// Invalid requests are audited and answered with EventMarkerRejected without
// disconnecting the session.
func (r *Room) RequestMarker(playerID uint32, req protocol.MarkerRequest) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	r.expireMarkersLocked()
	switch req.Action {
	case protocol.MarkerActionPlace:
		err := r.placeMarkerLocked(p, req)
		if err != nil {
			r.recordMarkerRejectLocked(playerID, req, err)
			return err
		}
		return nil
	case protocol.MarkerActionDelete:
		idx := r.findMarkerLocked(req.MarkerID)
		if idx < 0 {
			err := ErrMarkerNotFound
			r.recordMarkerRejectLocked(playerID, req, err)
			return err
		}
		if r.markers[idx].OwnerID != playerID {
			err := ErrMarkerNotOwner
			r.recordMarkerRejectLocked(playerID, req, err)
			return err
		}
		r.markers = append(r.markers[:idx], r.markers[idx+1:]...)
		r.markerDirty = true
		return nil
	default:
		err := ErrMarkerInvalidAction
		r.recordMarkerRejectLocked(playerID, req, err)
		return err
	}
}

func (r *Room) placeMarkerLocked(p *Player, req protocol.MarkerRequest) error {
	if p.Dead || p.Downed {
		return ErrMarkerDead
	}
	if req.MarkerType < protocol.MarkerTypeEnemy || req.MarkerType > protocol.MarkerTypeDefend {
		return ErrMarkerInvalidType
	}
	if req.Scope != protocol.MarkerScopeTeam && req.Scope != protocol.MarkerScopeSquad {
		return ErrMarkerInvalidScope
	}
	if p.Team != TeamBlue && p.Team != TeamRed {
		return ErrMarkerInvalidScope
	}
	var squadID string
	if sq, ok := r.squad.SquadOf(p.ID); ok {
		squadID = sq.ID
	}
	if req.Scope == protocol.MarkerScopeSquad && squadID == "" {
		return ErrMarkerNotInSquad
	}
	if !finite(req.PosX) || !finite(req.PosY) || !finite(req.PosZ) || !finite(req.Yaw) {
		return ErrMarkerInvalidPos
	}
	playable := r.world.PlayableSize()
	half := playable / 2
	if math.Abs(req.PosX) > half+0.001 || math.Abs(req.PosZ) > half+0.001 || req.PosY < -100 || req.PosY > 1000 {
		return ErrMarkerInvalidPos
	}
	bonusCfg, isRecon := r.reconMarkerBonusLocked(p)
	maxRange := r.cfg.Marker.MaxRange
	if isRecon && bonusCfg.RangeMultiplier > 0 && maxRange > 0 {
		maxRange *= bonusCfg.RangeMultiplier
	}
	if maxRange > 0 {
		dx := req.PosX - p.Move.Pos[0]
		dy := req.PosY - p.Move.Pos[1]
		dz := req.PosZ - p.Move.Pos[2]
		if math.Sqrt(dx*dx+dy*dy+dz*dz) > maxRange {
			return ErrMarkerOutOfRange
		}
	}
	cooldownTicks := r.cfg.Marker.CooldownTicks
	if isRecon && bonusCfg.CooldownMultiplier > 0 {
		cooldownTicks = uint32(math.Max(1, math.Ceil(float64(cooldownTicks)*bonusCfg.CooldownMultiplier)))
	}
	if p.hasMarkerTick && r.tick < p.lastMarkerTick+cooldownTicks {
		return ErrMarkerCooldown
	}
	maxPerPlayer := r.cfg.Marker.MaxPerPlayer
	if isRecon && bonusCfg.MaxPerPlayer > 0 {
		maxPerPlayer = bonusCfg.MaxPerPlayer
	}
	// Overwrite the oldest owned marker when the per-player cap is reached.
	owned := 0
	oldestIdx := -1
	for i, m := range r.markers {
		if m.OwnerID != p.ID {
			continue
		}
		owned++
		if oldestIdx < 0 || m.ID < r.markers[oldestIdx].ID {
			oldestIdx = i
		}
	}
	removeCount := 0
	if owned >= maxPerPlayer {
		removeCount = owned - maxPerPlayer + 1
	}
	if len(r.markers)-removeCount >= r.cfg.Marker.MaxActive {
		return ErrMarkerLimit
	}
	if removeCount > 0 {
		toRemove := removeCount
		kept := r.markers[:0]
		for _, m := range r.markers {
			if m.OwnerID == p.ID && toRemove > 0 {
				toRemove--
				continue
			}
			kept = append(kept, m)
		}
		r.markers = kept
		r.markerDirty = true
	}
	r.nextMarkerID++
	if r.nextMarkerID == 0 {
		r.nextMarkerID = 1
	}
	m := &Marker{
		ID:          r.nextMarkerID,
		OwnerID:     p.ID,
		Team:        p.Team,
		SquadID:     squadID,
		Type:        req.MarkerType,
		Scope:       req.Scope,
		Pos:         [3]float64{req.PosX, req.PosY, req.PosZ},
		Yaw:         req.Yaw,
		CreatedTick: r.tick,
		ExpireTick:  r.tick + r.markerTTLTicksForLocked(p),
		Bonus:       isRecon,
	}
	r.markers = append(r.markers, m)
	p.lastMarkerTick = r.tick
	p.hasMarkerTick = true
	r.markerDirty = true
	return nil
}

func (r *Room) markerVisibleToLocked(m *Marker, viewer *Player) bool {
	if viewer.Team != m.Team {
		return false
	}
	if m.Scope == protocol.MarkerScopeTeam {
		return true
	}
	if m.Scope == protocol.MarkerScopeSquad {
		if m.SquadID == "" {
			return false
		}
		sq, ok := r.squad.SquadOf(viewer.ID)
		return ok && sq.ID == m.SquadID
	}
	return false
}

func (r *Room) markerStateLocked(p *Player) protocol.MarkerState {
	out := protocol.MarkerState{Tick: r.tick}
	for _, m := range r.markers {
		if r.markerVisibleToLocked(m, p) {
			out.Markers = append(out.Markers, m.toProtocol())
		}
	}
	return out
}

func (r *Room) appendMarkerFramesLocked(frames []Outbound, real []*Player) []Outbound {
	if len(real) == 0 {
		return frames
	}
	periodic := r.tick%r.cfg.Marker.StateInterval == 0
	sendAll := r.markerDirty || periodic
	if !sendAll && len(r.markerForceByPlayer) == 0 {
		return frames
	}
	for _, p := range real {
		if !sendAll && !r.markerForceByPlayer[p.ID] {
			continue
		}
		state := r.markerStateLocked(p)
		frames = append(frames, Outbound{PlayerID: p.ID, Data: protocol.EncodeMarkerState(state), Reliable: true})
	}
	r.markerDirty = false
	if len(r.markerForceByPlayer) > 0 {
		r.markerForceByPlayer = make(map[uint32]bool)
	}
	return frames
}

func (r *Room) flushDirectFramesLocked() []Outbound {
	if len(r.pendingDirect) == 0 {
		return nil
	}
	out := make([]Outbound, 0, len(r.pendingDirect))
	for _, d := range r.pendingDirect {
		p, ok := r.players[d.PlayerID]
		if !ok || p.placeholder {
			continue
		}
		out = append(out, Outbound{PlayerID: d.PlayerID, Data: d.Data, Reliable: true})
	}
	r.pendingDirect = r.pendingDirect[:0]
	return out
}

// ChatRejectCounts returns audited chat rejection counters by reason.
func (r *Room) ChatRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.chatRejectCounts))
	for k, v := range r.chatRejectCounts {
		out[k] = v
	}
	return out
}

// ChatRejectLog returns the bounded recent chat rejection audit log.
func (r *Room) ChatRejectLog() []ChatRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ChatRejectRecord(nil), r.chatRejectLog...)
}

// ChatMessageCount returns the total accepted chat messages since room creation.
func (r *Room) ChatMessageCount() uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.chatTotal
}

// MarkerRejectCounts returns audited marker rejection counters by reason.
func (r *Room) MarkerRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.markerRejectCounts))
	for k, v := range r.markerRejectCounts {
		out[k] = v
	}
	return out
}

// MarkerRejectLog returns the bounded recent marker rejection audit log.
func (r *Room) MarkerRejectLog() []MarkerRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]MarkerRejectRecord(nil), r.markerRejectLog...)
}

// ActiveMarkers returns a copy of all active (non-expired) markers.
func (r *Room) ActiveMarkers() []Marker {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.expireMarkersLocked()
	out := make([]Marker, 0, len(r.markers))
	for _, m := range r.markers {
		out = append(out, *m)
	}
	return out
}

// MarkerStateForPlayer returns the personalized visible MarkerState for a player.
func (r *Room) MarkerStateForPlayer(playerID uint32) (protocol.MarkerState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.MarkerState{}, false
	}
	r.expireMarkersLocked()
	return r.markerStateLocked(p), true
}
