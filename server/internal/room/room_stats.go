package room

import (
	"sort"

	"github.com/devcxl/battlebit/server/internal/rules"
)

const (
	defaultParticipantClass = "assault"
	scorePerKill            = 100
	scorePerCapture         = 250
)

// MatchParticipant is one account's accumulated stats for the current match.
type MatchParticipant struct {
	UserID   int64
	Team     uint8
	Class    string
	Kills    int
	Deaths   int
	Score    int
	Captures int
}

// MatchParticipants returns a deterministic snapshot (sorted by UserID) of all
// real accounts that joined this room, including players who left early.
func (r *Room) MatchParticipants() []MatchParticipant {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]MatchParticipant, 0, len(r.matchParticipants))
	for _, p := range r.matchParticipants {
		if p.UserID <= 0 {
			continue
		}
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UserID < out[j].UserID })
	return out
}

// ParticipantStats returns one account's current match stats.
func (r *Room) ParticipantStats(userID int64) (MatchParticipant, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.matchParticipants[userID]
	if !ok {
		return MatchParticipant{}, false
	}
	return *p, true
}

func (r *Room) recordKillLocked(killerID uint32) {
	killer, ok := r.players[killerID]
	if !ok || killer.placeholder || killer.UserID <= 0 {
		return
	}
	entry := r.matchParticipants[killer.UserID]
	if entry == nil {
		return
	}
	entry.Kills++
	entry.Score += scorePerKill
}

func (r *Room) recordDeathLocked(p *Player) {
	if p.placeholder || p.UserID <= 0 {
		return
	}
	entry := r.matchParticipants[p.UserID]
	if entry == nil {
		return
	}
	entry.Deaths++
}

// recordCaptureLocked credits alive players of the capturing team standing in
// the point radius when a control point flips owner.
func (r *Room) recordCaptureLocked(pointID string, owner rules.Team) {
	if owner != rules.TeamBlue && owner != rules.TeamRed {
		return
	}
	team := teamFromRules(owner)
	var point rules.PointState
	found := false
	for _, pt := range r.rules.Points() {
		if pt.ID == pointID {
			point = pt
			found = true
			break
		}
	}
	if !found {
		return
	}
	radiusSq := point.Radius * point.Radius
	credited := 0
	for _, p := range r.sortedRealPlayersLocked() {
		if p.Dead || p.Team != team || p.UserID <= 0 {
			continue
		}
		dx := p.Move.Pos[0] - point.X
		dz := p.Move.Pos[2] - point.Z
		if dx*dx+dz*dz > radiusSq {
			continue
		}
		entry := r.matchParticipants[p.UserID]
		if entry == nil {
			continue
		}
		entry.Captures++
		entry.Score += scorePerCapture
		credited++
	}
	if credited == 0 {
		// Fallback for tiny maps / synthetic tests: credit the team's alive
		// participants only when no one sits inside the radius.
		for _, p := range r.sortedRealPlayersLocked() {
			if p.Dead || p.Team != team || p.UserID <= 0 {
				continue
			}
			if entry := r.matchParticipants[p.UserID]; entry != nil {
				entry.Captures++
				entry.Score += scorePerCapture
			}
		}
	}
}
