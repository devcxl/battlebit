package game

import (
	"sync"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

// Room is the minimal session room for T6. T8 will extend it with the
// authoritative 60Hz simulation and snapshot pipeline; for now it tracks
// membership and accepts client inputs.
type Room struct {
	name string

	mu      sync.Mutex
	members map[uint32]*Session
	inputs  uint64
	lastSeq map[uint32]uint32
}

func newRoom(name string) *Room {
	return &Room{
		name:    name,
		members: make(map[uint32]*Session),
		lastSeq: make(map[uint32]uint32),
	}
}

// Name returns the room name.
func (r *Room) Name() string { return r.name }

// join adds a session and broadcasts a PlayerJoined event to all members.
func (r *Room) join(s *Session) bool {
	r.mu.Lock()
	if _, exists := r.members[s.playerID]; exists {
		r.mu.Unlock()
		return false
	}
	r.members[s.playerID] = s
	members := make([]*Session, 0, len(r.members))
	for _, m := range r.members {
		members = append(members, m)
	}
	r.mu.Unlock()

	frame := protocol.EncodeEvent(protocol.Event{
		Kind:    protocol.EventPlayerJoined,
		ActorID: s.playerID,
	})
	for _, m := range members {
		_ = m.sendReliable(frame)
	}
	return true
}

// leave removes a session and broadcasts a PlayerLeft event to the rest.
func (r *Room) leave(playerID uint32) {
	r.mu.Lock()
	if _, ok := r.members[playerID]; !ok {
		r.mu.Unlock()
		return
	}
	delete(r.members, playerID)
	delete(r.lastSeq, playerID)
	members := make([]*Session, 0, len(r.members))
	for _, m := range r.members {
		members = append(members, m)
	}
	r.mu.Unlock()

	if len(members) == 0 {
		return
	}
	frame := protocol.EncodeEvent(protocol.Event{
		Kind:    protocol.EventPlayerLeft,
		ActorID: playerID,
	})
	for _, m := range members {
		_ = m.sendReliable(frame)
	}
}

func (r *Room) recordInput(playerID uint32, in protocol.ClientInput) {
	r.mu.Lock()
	r.inputs++
	r.lastSeq[playerID] = in.Seq
	r.mu.Unlock()
}

func (r *Room) memberCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.members)
}

func (r *Room) stats() roomStats {
	r.mu.Lock()
	defer r.mu.Unlock()
	return roomStats{Name: r.name, Players: len(r.members), Inputs: r.inputs}
}

type roomStats struct {
	Name    string `json:"name"`
	Players int    `json:"players"`
	Inputs  uint64 `json:"inputs"`
}
