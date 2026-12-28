package room

import (
	"log"

	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/squad"
)

// SquadRejectRecord is one audited rejected squad operation.
type SquadRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	Action   uint32
	SquadID  string
	Reason   string
}

func (r *Room) queueSquadJoinedEventLocked(change squad.Change, team uint8) {
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventSquadJoined,
		Tick:    r.tick,
		ActorID: change.PlayerID,
		Text:    change.SquadID,
		Param1:  uint32(team),
		Param2:  change.LeaderID,
	})
}

func (r *Room) queueSquadLeaveEventsLocked(change squad.Change) {
	disbanded := uint32(0)
	if change.Disbanded {
		disbanded = 1
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventSquadLeft,
		Tick:    r.tick,
		ActorID: change.PlayerID,
		Text:    change.SquadID,
		Param1:  change.LeaderID,
		Param2:  disbanded,
	})
	if change.Action == "leader_changed" && change.LeaderID != 0 {
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventSquadLeaderChanged,
			Tick:     r.tick,
			ActorID:  change.LeaderID,
			TargetID: change.OldLeaderID,
			Text:     change.SquadID,
		})
	}
}

func (r *Room) recordSquadRejectLocked(playerID uint32, action uint32, squadID, reason string) {
	r.squadRejectCounts[reason]++
	r.squadRejectLog = append(r.squadRejectLog, SquadRejectRecord{
		Tick:     r.tick,
		PlayerID: playerID,
		Action:   action,
		SquadID:  squadID,
		Reason:   reason,
	})
	const maxAudit = 256
	if len(r.squadRejectLog) > maxAudit {
		copy(r.squadRejectLog, r.squadRejectLog[len(r.squadRejectLog)-maxAudit:])
		r.squadRejectLog = r.squadRejectLog[:maxAudit]
	}
	log.Printf("squad: rejected player=%d action=%d squad=%q reason=%s tick=%d", playerID, action, squadID, reason, r.tick)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventSquadRequestDenied,
		Tick:    r.tick,
		ActorID: playerID,
		Text:    reason,
		Param1:  action,
	})
	if r.squadForceByPlayer == nil {
		r.squadForceByPlayer = make(map[uint32]bool)
	}
	r.squadForceByPlayer[playerID] = true
}

// RequestSquad applies a player squad operation (create/join/auto/leave). All
// rules are enforced authoritatively; invalid requests are audited, answered
// with EventSquadRequestDenied and never disconnect the client.
func (r *Room) RequestSquad(playerID uint32, action uint32, squadID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	var (
		change  squad.Change
		created bool
		err     error
	)
	switch action {
	case protocol.SquadActionAutoJoin:
		change, created, err = r.squad.AutoJoin(playerID, p.Team)
	case protocol.SquadActionCreate:
		change, err = r.squad.CreateSquad(playerID, p.Team)
		created = true
	case protocol.SquadActionJoin:
		change, err = r.squad.JoinSquad(playerID, p.Team, squadID)
	case protocol.SquadActionLeave:
		change, err = r.squad.LeaveSquad(playerID)
	default:
		err = squad.ErrInvalidAction
	}
	if err != nil {
		r.recordSquadRejectLocked(playerID, action, squadID, squad.Reason(err))
		return err
	}
	_ = created
	if action == protocol.SquadActionLeave {
		r.removeSquadMarkersForPlayerLocked(playerID)
		r.cleanupSquadBeaconOnChangeLocked(change)
		r.queueSquadLeaveEventsLocked(change)
	} else {
		r.queueSquadJoinedEventLocked(change, p.Team)
	}
	r.squadForceAll = true
	return nil
}

// cleanupSquadOnRemovalLocked removes a departing player from their squad,
// emits membership/leader change events and forces a state refresh.
func (r *Room) cleanupSquadOnRemovalLocked(playerID uint32) {
	if r.squad == nil {
		return
	}
	change := r.squad.RemovePlayer(playerID)
	if change != nil {
		r.cleanupSquadBeaconOnChangeLocked(*change)
		r.queueSquadLeaveEventsLocked(*change)
	}
	r.removeSquadMarkersForPlayerLocked(playerID)
	r.squadForceAll = true
}

// SetPlayerTeam switches a player's team and cleans any squad membership so
// there is no cross-team residual state. Returns false for unknown/placeholder
// players.
func (r *Room) SetPlayerTeam(playerID uint32, team uint8) bool {
	if team != TeamBlue && team != TeamRed {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return false
	}
	if p.Team == team {
		return true
	}
	r.cleanupSquadOnRemovalLocked(playerID)
	r.removeMarkersOwnedByLocked(playerID, false)
	p.Team = team
	r.forceMatchStateByPlayer[playerID] = true
	r.squadForceByPlayer[playerID] = true
	return true
}

// SquadStateForPlayer returns the personalized authoritative squad state for a
// player (own squad members' live status + same-team squad list).
func (r *Room) SquadStateForPlayer(playerID uint32) (protocol.SquadState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.SquadState{}, false
	}
	return r.squadStateLocked(p), true
}

func (r *Room) squadStateLocked(p *Player) protocol.SquadState {
	out := protocol.SquadState{
		Tick: r.tick,
		Team: uint32(p.Team),
	}
	if sq, ok := r.squad.SquadOf(p.ID); ok {
		out.SquadID = sq.ID
		out.LeaderID = sq.LeaderID
		for _, id := range sq.Members {
			member := r.players[id]
			if member == nil {
				continue
			}
			out.Members = append(out.Members, protocol.SquadMember{
				PlayerID: id,
				Team:     uint32(member.Team),
				Leader:   id == sq.LeaderID,
				Alive:    !member.Dead && !member.Downed,
				Downed:   member.Downed,
				Health:   uint32(member.Health),
				PosX:     member.Move.Pos[0],
				PosY:     member.Move.Pos[1],
				PosZ:     member.Move.Pos[2],
				Yaw:      member.Move.Yaw,
				ClassID:  member.ClassID,
			})
		}
	}
	maxMembers := uint32(r.squad.MaxMembers())
	for _, ts := range r.squad.TeamSquads(p.Team) {
		count := uint32(len(ts.Members))
		out.Squads = append(out.Squads, protocol.SquadSummary{
			ID:          ts.ID,
			Team:        uint32(ts.Team),
			LeaderID:    ts.LeaderID,
			MemberCount: count,
			MaxMembers:  maxMembers,
			Full:        int(count) >= r.squad.MaxMembers(),
		})
	}
	return out
}

func (r *Room) appendSquadFramesLocked(frames []Outbound, real []*Player) []Outbound {
	if r.squad == nil {
		return frames
	}
	dueAll := r.squadForceAll || r.tick%r.cfg.SquadStateInterval == 0
	for _, p := range real {
		if !dueAll && !r.squadForceByPlayer[p.ID] {
			continue
		}
		state := r.squadStateLocked(p)
		frames = append(frames, Outbound{
			PlayerID: p.ID,
			Data:     protocol.EncodeSquadState(state),
			Reliable: true,
		})
	}
	if dueAll || len(r.squadForceByPlayer) > 0 {
		r.squadForceAll = false
		r.squadForceByPlayer = make(map[uint32]bool)
	}
	return frames
}

// SquadRejectCounts returns audited squad rejection counters by reason.
func (r *Room) SquadRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.squadRejectCounts))
	for k, v := range r.squadRejectCounts {
		out[k] = v
	}
	return out
}

// SquadRejectLog returns the bounded recent squad rejection audit log.
func (r *Room) SquadRejectLog() []SquadRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]SquadRejectRecord(nil), r.squadRejectLog...)
}

// SquadOf exposes the player's authoritative squad (id, team, leader, sorted
// member ids) for downstream rules/respawn-beacon/marker modules (T28/T29).
func (r *Room) SquadOf(playerID uint32) (squad.Squad, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.squad == nil {
		return squad.Squad{}, false
	}
	return r.squad.SquadOf(playerID)
}

// SquadMembers returns the sorted member ids of the player's squad (nil when
// not in a squad).
func (r *Room) SquadMembers(playerID uint32) []uint32 {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.squad == nil {
		return nil
	}
	return r.squad.MemberIDs(playerID)
}

// TeamSquads returns a copy of all squads for a team (for T28/T29/diagnostics).
func (r *Room) TeamSquads(team uint8) []squad.Squad {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.squad == nil {
		return nil
	}
	return r.squad.TeamSquads(team)
}
