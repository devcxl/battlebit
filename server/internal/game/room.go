package game

import (
	"sync"
	"time"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
)

// Room wraps the authoritative simulation with session membership, the fixed
// 60Hz tick goroutine and reliable event broadcasts.
type Room struct {
	name string
	sim  *simroom.Room

	mu      sync.Mutex
	members map[uint32]*Session
	started bool
	closed  bool
	stopCh  chan struct{}
	doneCh  chan struct{}
}

func newRoom(name, mapPath string, seed int64, placeholders int, inputLimits simroom.InputLimits, aoiCfg aoi.Config) (*Room, error) {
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
		name:    name,
		sim:     sim,
		members: make(map[uint32]*Session),
		stopCh:  make(chan struct{}),
		doneCh:  make(chan struct{}),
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
		targets[id] = s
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

// join allocates a stable entity slot, registers the session and broadcasts a
// PlayerJoined event to all members.
func (r *Room) join(s *Session) bool {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return false
	}
	if _, exists := r.members[s.PlayerID()]; s.PlayerID() != 0 && exists {
		r.mu.Unlock()
		return false
	}
	id, err := r.sim.Join()
	if err != nil {
		r.mu.Unlock()
		return false
	}
	s.playerID.Store(id)
	r.members[id] = s
	r.ensureStartedLocked()
	members := make([]*Session, 0, len(r.members))
	for _, m := range r.members {
		members = append(members, m)
	}
	r.mu.Unlock()

	frame := protocol.EncodeEvent(protocol.Event{
		Kind:    protocol.EventPlayerJoined,
		ActorID: id,
	})
	for _, m := range members {
		_ = m.sendReliable(frame)
	}
	return true
}

// leave removes a session, frees its slot and broadcasts a PlayerLeft event.
func (r *Room) leave(playerID uint32) {
	if playerID == 0 {
		return
	}
	r.mu.Lock()
	if _, ok := r.members[playerID]; !ok {
		r.mu.Unlock()
		return
	}
	delete(r.members, playerID)
	members := make([]*Session, 0, len(r.members))
	for _, m := range r.members {
		members = append(members, m)
	}
	r.mu.Unlock()

	r.sim.Leave(playerID)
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

func (r *Room) stats() roomStats {
	simStats := r.sim.Stats()
	r.mu.Lock()
	players := len(r.members)
	r.mu.Unlock()
	return roomStats{
		Name:     r.name,
		Players:  players,
		Inputs:   simStats.Inputs,
		Rejected: simStats.Rejected,
		Tick:     simStats.Tick,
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
	Name     string `json:"name"`
	Players  int    `json:"players"`
	Inputs   uint64 `json:"inputs"`
	Rejected uint64 `json:"rejected,omitempty"`
	Tick     uint32 `json:"tick,omitempty"`
}
