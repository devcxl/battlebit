package room

import "github.com/devcxl/battlebit/server/internal/voice"

// VoicePlayers returns a lightweight authoritative snapshot for voice routing:
// player id, team, position, dead/downed state and squad id. No audio data is
// read or stored.
func (r *Room) VoicePlayers() []voice.Player {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]voice.Player, 0, len(r.players))
	for _, p := range r.players {
		if p.placeholder {
			continue
		}
		squadID := ""
		if r.squad != nil {
			if sq, ok := r.squad.SquadOf(p.ID); ok {
				squadID = sq.ID
			}
		}
		out = append(out, voice.Player{
			ID:      p.ID,
			Team:    p.Team,
			Pos:     [3]float64{p.Move.Pos[0], p.Move.Pos[1], p.Move.Pos[2]},
			Dead:    p.Dead,
			Downed:  p.Downed,
			SquadID: squadID,
		})
	}
	return out
}
