package game

import (
	"sync"
	"time"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

// Room is a single official room. T8 will extend it with the authoritative
// 60Hz simulation and snapshot pipeline; for now it tracks membership,
// capacity and accepts client inputs.
type Room struct {
	name       string
	mapName    string
	mode       string
	maxPlayers int

	mu         sync.Mutex
	members    map[uint32]*Session
	joined     map[uint32]bool
	inputs     uint64
	lastSeq    map[uint32]uint32
	emptySince time.Time
}

func newRoom(tmpl RoomTemplate, name string) *Room {
	return &Room{
		name:       name,
		mapName:    tmpl.Map,
		mode:       tmpl.Mode,
		maxPlayers: tmpl.MaxPlayers,
		members:    make(map[uint32]*Session),
		joined:     make(map[uint32]bool),
		lastSeq:    make(map[uint32]uint32),
		emptySince: time.Now(),
	}
}

// Name returns the room name.
func (r *Room) Name() string { return r.name }

// reserve adds a session to the room if capacity allows. It does not broadcast
// PlayerJoined; call announceJoin after the handshake ack has been written.
// Callers must hold the pool lock to keep room creation/queue decisions atomic.
func (r *Room) reserve(s *Session) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.members) >= r.maxPlayers {
		return false
	}
	if _, exists := r.members[s.playerID]; exists {
		return false
	}
	r.members[s.playerID] = s
	r.joined[s.playerID] = false
	r.emptySince = time.Time{}
	return true
}

func (r *Room) hasSpace() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.members) < r.maxPlayers
}

// announceJoin marks the reserved member as joined and broadcasts PlayerJoined
// to all joined members. Members reserved before their HandshakeAck is written
// are not exposed to broadcasts until they are announced.
func (r *Room) announceJoin(playerID uint32) {
	r.mu.Lock()
	if _, ok := r.members[playerID]; !ok {
		r.mu.Unlock()
		return
	}
	r.joined[playerID] = true
	members := make([]*Session, 0, len(r.members))
	for id, m := range r.members {
		if r.joined[id] {
			members = append(members, m)
		}
	}
	r.mu.Unlock()

	frame := protocol.EncodeEvent(protocol.Event{
		Kind:    protocol.EventPlayerJoined,
		ActorID: playerID,
	})
	for _, m := range members {
		_ = m.sendReliable(frame)
	}
}

// removeMember removes a session from the room and returns the remaining
// members plus whether the session was actually present. The caller broadcasts
// PlayerLeft after releasing locks.
func (r *Room) removeMember(playerID uint32, now time.Time) ([]*Session, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.members[playerID]; !ok {
		return nil, false
	}
	delete(r.members, playerID)
	delete(r.joined, playerID)
	delete(r.lastSeq, playerID)
	if len(r.members) == 0 {
		r.emptySince = now
	}
	members := make([]*Session, 0, len(r.members))
	for id, m := range r.members {
		if r.joined[id] {
			members = append(members, m)
		}
	}
	return members, true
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

func (r *Room) emptySinceTime() time.Time {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.emptySince
}

func (r *Room) stats() roomStats {
	r.mu.Lock()
	defer r.mu.Unlock()
	status := "open"
	switch {
	case len(r.members) == 0:
		status = "empty"
	case len(r.members) >= r.maxPlayers:
		status = "full"
	}
	return roomStats{
		ID:         r.name,
		Map:        r.mapName,
		Mode:       r.mode,
		Players:    len(r.members),
		MaxPlayers: r.maxPlayers,
		Status:     status,
		Inputs:     r.inputs,
	}
}

type roomStats struct {
	ID         string `json:"id"`
	Map        string `json:"map"`
	Mode       string `json:"mode"`
	Players    int    `json:"players"`
	MaxPlayers int    `json:"maxPlayers"`
	Status     string `json:"status"`
	Queue      int    `json:"queue"`
	Inputs     uint64 `json:"inputs,omitempty"`
}
