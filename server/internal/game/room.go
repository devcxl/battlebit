package game

import (
	"sync"
	"time"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
)

// Room wraps the authoritative simulation with session membership, the fixed
// 60Hz tick goroutine and reliable event broadcasts, plus official room pool
// capacity/lifecycle metadata.
type Room struct {
	name       string
	mapName    string
	mode       string
	maxPlayers int

	sim *simroom.Room

	mu         sync.Mutex
	members    map[uint32]*Session
	joined     map[uint32]bool
	emptySince time.Time
	started    bool
	closed     bool
	stopCh     chan struct{}
	doneCh     chan struct{}
}

func newRoom(tmpl RoomTemplate, name, mapPath string, seed int64, placeholders int, inputLimits simroom.InputLimits, aoiCfg aoi.Config) (*Room, error) {
	sim, err := simroom.New(simroom.Config{
		Name:         name,
		Seed:         seed,
		MapPath:      mapPath,
		Placeholders: placeholders,
		Input:        inputLimits,
		AOI:          aoiCfg,
	})
	if err != nil {
		return nil, err
	}
	return &Room{
		name:       name,
		mapName:    tmpl.Map,
		mode:       tmpl.Mode,
		maxPlayers: tmpl.MaxPlayers,
		sim:        sim,
		members:    make(map[uint32]*Session),
		joined:     make(map[uint32]bool),
		emptySince: time.Now(),
		stopCh:     make(chan struct{}),
		doneCh:     make(chan struct{}),
	}, nil
}

// Name returns the room name.
func (r *Room) Name() string { return r.name }

func (r *Room) ensureStartedLocked() {
	if r.started {
		return
	}
	r.started = true
	go r.tickLoop()
}

func (r *Room) tickLoop() {
	defer close(r.doneCh)
	ticker := time.NewTicker(time.Second / 60)
	defer ticker.Stop()
	for {
		select {
		case <-r.stopCh:
			return
		case <-ticker.C:
			frames := r.sim.Step()
			r.dispatch(frames)
		}
	}
}

func (r *Room) dispatch(frames []simroom.Outbound) {
	if len(frames) == 0 {
		return
	}
	r.mu.Lock()
	targets := make(map[uint32]*Session, len(r.members))
	for id, s := range r.members {
		if r.joined[id] {
			targets[id] = s
		}
	}
	r.mu.Unlock()
	const sendTimeout = 100 * time.Millisecond
	for _, f := range frames {
		sess := targets[f.PlayerID]
		if sess == nil {
			continue
		}
		if f.Reliable {
			_ = sess.sendReliableTimeout(f.Data, sendTimeout)
		} else {
			_ = sess.sendDatagramTimeout(f.Data, sendTimeout)
		}
	}
}

// reserve adds a session if capacity allows: it allocates a stable entity slot
// from the simulation and reserves the room member without broadcasting
// PlayerJoined. Callers must hold the pool lock so capacity and queue decisions
// are atomic.
func (r *Room) reserve(s *Session) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed || len(r.members) >= r.maxPlayers {
		return false
	}
	id, err := r.sim.Join()
	if err != nil {
		return false
	}
	s.playerID.Store(id)
	r.members[id] = s
	r.joined[id] = false
	r.emptySince = time.Time{}
	r.ensureStartedLocked()
	return true
}

func (r *Room) hasSpace() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return !r.closed && len(r.members) < r.maxPlayers
}

// announceJoin marks a reserved member as joined and broadcasts PlayerJoined to
// all joined members. Members reserved before their HandshakeAck is written are
// not exposed to broadcasts until they are announced.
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

// removeMember removes a session, frees its simulation slot and returns the
// remaining joined members. The caller broadcasts PlayerLeft after releasing
// locks.
func (r *Room) removeMember(playerID uint32, now time.Time) ([]*Session, bool) {
	if playerID == 0 {
		return nil, false
	}
	r.mu.Lock()
	if _, ok := r.members[playerID]; !ok {
		r.mu.Unlock()
		return nil, false
	}
	delete(r.members, playerID)
	delete(r.joined, playerID)
	if len(r.members) == 0 {
		r.emptySince = now
	}
	members := make([]*Session, 0, len(r.members))
	for id, m := range r.members {
		if r.joined[id] {
			members = append(members, m)
		}
	}
	r.mu.Unlock()

	r.sim.Leave(playerID)
	return members, true
}

func (r *Room) recordInput(playerID uint32, in protocol.ClientInput) error {
	return r.sim.SubmitInput(playerID, in)
}

func (r *Room) ackSnapshot(playerID, tick uint32, keyframeRequest bool) {
	r.sim.AckSnapshot(playerID, tick, keyframeRequest)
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
	simStats := r.sim.Stats()
	r.mu.Lock()
	players := len(r.members)
	status := "open"
	switch {
	case players == 0:
		status = "empty"
	case players >= r.maxPlayers:
		status = "full"
	}
	r.mu.Unlock()
	return roomStats{
		ID:         r.name,
		Name:       r.name,
		Map:        r.mapName,
		Mode:       r.mode,
		Players:    players,
		MaxPlayers: r.maxPlayers,
		Status:     status,
		Inputs:     simStats.Inputs,
		Rejected:   simStats.Rejected,
		Tick:       simStats.Tick,
	}
}

// Simulation exposes the underlying room simulation (used by tests).
func (r *Room) Simulation() *simroom.Room { return r.sim }

func (r *Room) close() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.closed = true
	started := r.started
	r.mu.Unlock()
	if started {
		close(r.stopCh)
		<-r.doneCh
	}
}

type roomStats struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Map        string `json:"map"`
	Mode       string `json:"mode"`
	Players    int    `json:"players"`
	MaxPlayers int    `json:"maxPlayers"`
	Status     string `json:"status"`
	Queue      int    `json:"queue"`
	Inputs     uint64 `json:"inputs"`
	Rejected   uint64 `json:"rejected,omitempty"`
	Tick       uint32 `json:"tick,omitempty"`
}
