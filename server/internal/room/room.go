package room

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

const (
	TeamBlue uint8 = 1
	TeamRed  uint8 = 2
)

// Input validation errors. ErrStaleInput is a duplicate/out-of-order input;
// callers usually ignore it, while invalid or rate-limited inputs are rejected.
var (
	ErrUnknownPlayer    = errors.New("room: unknown player")
	ErrInvalidInput     = errors.New("room: invalid input")
	ErrStaleInput       = errors.New("room: stale input sequence")
	ErrInputRateLimited = errors.New("room: input rate limited")
)

// Stage identifies one fixed simulation stage executed in every tick.
type Stage string

// Fixed stage order required by the authoritative simulation spec.
const (
	StageInput               Stage = "input"
	StageMovement            Stage = "movement_collision"
	StageCombat              Stage = "weapons_damage"
	StageProjectilesVehicles Stage = "projectiles_vehicles"
	StageCaptureRules        Stage = "capture_rules"
	StageAOISnapshot         Stage = "aoi_snapshot"
)

var stageOrder = []Stage{
	StageInput,
	StageMovement,
	StageCombat,
	StageProjectilesVehicles,
	StageCaptureRules,
	StageAOISnapshot,
}

// StageOrder returns the fixed per-tick stage order.
func StageOrder() []Stage {
	return append([]Stage(nil), stageOrder...)
}

// Outbound is one encoded frame produced by a tick for a specific player.
type Outbound struct {
	PlayerID uint32
	Data     []byte
	Reliable bool
}

// Stats is a point-in-time snapshot of room counters.
type Stats struct {
	Name     string
	Players  int
	Inputs   uint64
	Rejected uint64
	Tick     uint32
}

// Player holds authoritative state and input queues for one entity slot.
type Player struct {
	ID     uint32
	Team   uint8
	Move   MoveState
	Health uint8
	Armor  uint8

	pending []protocol.ClientInput
	// currentInput is the input selected for the current/next movement stage.
	currentInput     protocol.ClientInput
	hasAcceptedSeq   bool
	LastAcceptedSeq  uint32
	LastProcessedSeq uint32
	lastClientTick   uint32
	hasClientTick    bool
	tokens           float64
}

// Room is a deterministic authoritative simulation instance. Every public
// method is safe for concurrent use by the network layer, while Step executes
// one complete fixed tick serially under the room lock.
type Room struct {
	cfg    Config
	world  *mapcollision.World
	dt     float64
	rng    *rng
	spawns map[uint8][]SpawnZone

	mu      sync.Mutex
	players map[uint32]*Player
	slots   map[uint32]bool
	tick    uint32

	accepted uint64
	rejected uint64

	hooks      map[Stage][]*stageHook
	nextHook   uint64
	lastStages []Stage
}

type stageHook struct {
	id uint64
	fn func(*Room)
}

// New validates configuration, loads the collision package when needed and
// creates a room ready for Join/SubmitInput/Step.
func New(cfg Config) (*Room, error) {
	normalized, err := cfg.normalize()
	if err != nil {
		return nil, err
	}
	r := &Room{
		cfg:     normalized,
		world:   normalized.World,
		dt:      1.0 / float64(normalized.TickRate),
		rng:     newRNG(normalized.Seed),
		spawns:  make(map[uint8][]SpawnZone),
		players: make(map[uint32]*Player),
		slots:   make(map[uint32]bool),
		hooks:   make(map[Stage][]*stageHook),
	}
	r.loadSpawns()
	return r, nil
}

func (r *Room) loadSpawns() {
	for _, z := range r.world.SpawnZones() {
		var team uint8
		switch z.Team {
		case "blue":
			team = TeamBlue
		case "red":
			team = TeamRed
		default:
			continue
		}
		zone := SpawnZone{
			Team:   team,
			Min:    z.Min,
			Max:    z.Max,
			Points: append([]mapbake.Vec3(nil), z.Points...),
		}
		r.spawns[team] = append(r.spawns[team], zone)
	}
}

// Name returns the room name.
func (r *Room) Name() string { return r.cfg.Name }

// World exposes the collision world used by the room.
func (r *Room) World() *mapcollision.World { return r.world }

// AddHook registers a deterministic per-tick hook invoked after the built-in
// logic of the given stage. Hooks run under the room lock and must not call
// Room methods that acquire the same lock. The returned function unregisters it.
func (r *Room) AddHook(stage Stage, fn func(*Room)) func() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nextHook++
	h := &stageHook{id: r.nextHook, fn: fn}
	r.hooks[stage] = append(r.hooks[stage], h)
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		list := r.hooks[stage]
		for i, item := range list {
			if item.id == h.id {
				r.hooks[stage] = append(list[:i], list[i+1:]...)
				break
			}
		}
	}
}

// Join allocates the lowest free stable uint32 slot, spawns the player in its
// deterministic team spawn zone and returns the entity id.
func (r *Room) Join() (uint32, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	slot := uint32(1)
	for r.slots[slot] {
		slot++
		if slot == 0 {
			return 0, errors.New("room: entity slots exhausted")
		}
	}
	team := TeamBlue
	if slot%2 == 0 {
		team = TeamRed
	}
	pos := r.spawnPositionLocked(team, slot)
	p := &Player{
		ID:     slot,
		Team:   team,
		Health: 100,
		Armor:  0,
		Move: MoveState{
			Pos:      pos,
			Grounded: true,
			Stamina:  r.cfg.Move.StaminaMax,
		},
		tokens: r.cfg.Input.Burst,
	}
	r.slots[slot] = true
	r.players[slot] = p
	return slot, nil
}

func (r *Room) spawnPositionLocked(team uint8, slot uint32) mapbake.Vec3 {
	playable := r.world.PlayableSize()
	limit := playable/2 - r.cfg.Move.Radius
	var point mapbake.Vec3
	zones := r.spawns[team]
	var points []mapbake.Vec3
	for _, z := range zones {
		points = append(points, z.Points...)
	}
	switch {
	case len(points) > 0:
		point = points[r.rng.intn(len(points))]
	case len(zones) > 0:
		z := zones[0]
		point = mapbake.Vec3{
			z.Min[0] + (z.Max[0]-z.Min[0])*r.rng.float64(),
			0,
			z.Min[2] + (z.Max[2]-z.Min[2])*r.rng.float64(),
		}
	default:
		// Parameterized fallback based on playable size, never a hardcoded
		// 400m map constant.
		sign := -1.0
		if team == TeamRed {
			sign = 1.0
		}
		point = mapbake.Vec3{sign * playable * 0.4, 0, sign * playable * 0.4}
	}
	x := clamp(point[0]+(r.rng.float64()-0.5), -limit, limit)
	z := clamp(point[2]+(r.rng.float64()-0.5), -limit, limit)
	y := r.world.HeightAt(x, z)
	return mapbake.Vec3{x, y, z}
}

// Leave removes the player occupying the given slot and releases it for reuse.
func (r *Room) Leave(playerID uint32) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.players[playerID]; !ok {
		return
	}
	delete(r.players, playerID)
	delete(r.slots, playerID)
}

func (r *Room) sortedPlayersLocked() []*Player {
	out := make([]*Player, 0, len(r.players))
	for _, p := range r.players {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// SubmitInput validates and queues a client input. Inputs never carry a
// position or velocity; sequence/rate/parameter checks reject tampering and
// spam deterministically in tick time.
func (r *Room) SubmitInput(playerID uint32, in protocol.ClientInput) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return ErrUnknownPlayer
	}
	if p.tokens < 1 {
		r.rejected++
		return ErrInputRateLimited
	}
	p.tokens -= 1
	if err := validateInput(in); err != nil {
		r.rejected++
		return err
	}
	if p.hasAcceptedSeq {
		if in.Seq <= p.LastAcceptedSeq {
			r.rejected++
			return ErrStaleInput
		}
		if in.Seq-p.LastAcceptedSeq > r.cfg.Input.MaxSeqJump {
			r.rejected++
			return ErrInvalidInput
		}
	}
	if p.hasClientTick {
		if in.ClientTick < p.lastClientTick && p.lastClientTick-in.ClientTick > r.cfg.Input.MaxClientTickBack {
			r.rejected++
			return ErrInvalidInput
		}
		if in.ClientTick > p.lastClientTick && in.ClientTick-p.lastClientTick > r.cfg.Input.MaxClientTickLead {
			r.rejected++
			return ErrInvalidInput
		}
	}
	if len(p.pending) >= r.cfg.Input.QueueCap {
		r.rejected++
		return ErrInputRateLimited
	}
	p.pending = append(p.pending, in)
	p.hasAcceptedSeq = true
	p.LastAcceptedSeq = in.Seq
	p.lastClientTick = in.ClientTick
	p.hasClientTick = true
	r.accepted++
	return nil
}

func validateInput(in protocol.ClientInput) error {
	if in.Seq == 0 {
		return ErrInvalidInput
	}
	if !finite(in.MoveX) || !finite(in.MoveZ) || !finite(in.Yaw) || !finite(in.Pitch) {
		return ErrInvalidInput
	}
	if in.MoveX < -1-1e-6 || in.MoveX > 1+1e-6 || in.MoveZ < -1-1e-6 || in.MoveZ > 1+1e-6 {
		return ErrInvalidInput
	}
	const allowedButtons = uint16(0x03ff)
	if in.Buttons&^allowedButtons != 0 {
		return ErrInvalidInput
	}
	maxPitch := 89.0*math.Pi/180.0 + 1e-4
	if in.Pitch < -maxPitch || in.Pitch > maxPitch {
		return ErrInvalidInput
	}
	return nil
}

func finite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

// Step executes exactly one fixed tick in the canonical stage order:
// input -> movement/collision -> weapons/damage -> projectiles/vehicles ->
// capture/rules -> AOI/snapshot. It returns encoded outbound frames.
func (r *Room) Step() []Outbound {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.tick++
	r.lastStages = r.lastStages[:0]
	var frames []Outbound

	r.runStageLocked(StageInput, func() {
		refill := r.cfg.Input.PerSecond / float64(r.cfg.TickRate)
		for _, p := range r.sortedPlayersLocked() {
			p.tokens = math.Min(r.cfg.Input.Burst, p.tokens+refill)
			if len(p.pending) > 0 {
				in := p.pending[0]
				p.pending = p.pending[1:]
				p.currentInput = in
				p.LastProcessedSeq = in.Seq
			} else {
				p.currentInput = protocol.ClientInput{
					Seq:        p.LastProcessedSeq,
					ClientTick: p.currentInput.ClientTick,
					Yaw:        p.currentInput.Yaw,
					Pitch:      p.currentInput.Pitch,
				}
			}
		}
	})
	r.runStageLocked(StageMovement, func() {
		for _, p := range r.sortedPlayersLocked() {
			StepMovement(r.world, r.cfg.Move, &p.Move, p.currentInput, r.dt)
		}
	})
	// Placeholder stages keep the fixed order extensible for combat/vehicles/rules.
	r.runStageLocked(StageCombat, nil)
	r.runStageLocked(StageProjectilesVehicles, nil)
	r.runStageLocked(StageCaptureRules, nil)
	r.runStageLocked(StageAOISnapshot, func() {
		frames = r.buildOutboundLocked()
	})
	return frames
}

func (r *Room) runStageLocked(stage Stage, base func()) {
	r.lastStages = append(r.lastStages, stage)
	if base != nil {
		base()
	}
	for _, h := range r.hooks[stage] {
		h.fn(r)
	}
}

func (r *Room) buildOutboundLocked() []Outbound {
	players := r.sortedPlayersLocked()
	if len(players) == 0 {
		return nil
	}
	var frames []Outbound
	if r.tick%r.cfg.SnapshotInterval == 0 {
		snap := protocol.EncodeSnapshot(r.snapshotLocked(players))
		for _, p := range players {
			frames = append(frames, Outbound{PlayerID: p.ID, Data: snap, Reliable: true})
		}
	}
	if r.tick%r.cfg.StateAckInterval == 0 {
		for _, p := range players {
			state := encodeAuthorityStateLocked(p, r.tick)
			frames = append(frames, Outbound{PlayerID: p.ID, Data: state, Reliable: false})
		}
	}
	return frames
}

func encodeAuthorityStateLocked(p *Player, tick uint32) []byte {
	flags := uint16(0)
	if p.Move.Grounded {
		flags |= protocol.AuthorityFlagGrounded
	}
	if p.Move.Sprinting {
		flags |= protocol.AuthorityFlagSprinting
	}
	stamina := uint8(math.Max(0, math.Min(255, math.Floor(p.Move.Stamina+0.5))))
	return protocol.EncodeAuthorityState(protocol.AuthorityState{
		Tick:             tick,
		PlayerID:         p.ID,
		LastProcessedSeq: p.LastProcessedSeq,
		Pos:              protocol.Vec3{X: p.Move.Pos[0], Y: p.Move.Pos[1], Z: p.Move.Pos[2]},
		Vel:              protocol.Vec3{X: p.Move.Vel[0], Y: p.Move.Vel[1], Z: p.Move.Vel[2]},
		Yaw:              p.Move.Yaw,
		Pitch:            p.Move.Pitch,
		Flags:            flags,
		Stamina:          stamina,
	})
}

// AuthorityState returns the authoritative movement state for a player.
func (r *Room) AuthorityState(playerID uint32) (protocol.AuthorityState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return protocol.AuthorityState{}, false
	}
	flags := uint16(0)
	if p.Move.Grounded {
		flags |= protocol.AuthorityFlagGrounded
	}
	if p.Move.Sprinting {
		flags |= protocol.AuthorityFlagSprinting
	}
	return protocol.AuthorityState{
		Tick:             r.tick,
		PlayerID:         p.ID,
		LastProcessedSeq: p.LastProcessedSeq,
		Pos:              protocol.Vec3{X: p.Move.Pos[0], Y: p.Move.Pos[1], Z: p.Move.Pos[2]},
		Vel:              protocol.Vec3{X: p.Move.Vel[0], Y: p.Move.Vel[1], Z: p.Move.Vel[2]},
		Yaw:              p.Move.Yaw,
		Pitch:            p.Move.Pitch,
		Flags:            flags,
		Stamina:          uint8(math.Max(0, math.Min(255, math.Floor(p.Move.Stamina+0.5)))),
	}, true
}

// Position returns a player's authoritative feet position.
func (r *Room) Position(playerID uint32) (mapbake.Vec3, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return mapbake.Vec3{}, false
	}
	return p.Move.Pos, true
}

// Snapshot returns the current full keyframe snapshot of all entities.
func (r *Room) Snapshot() protocol.Snapshot {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.snapshotLocked(r.sortedPlayersLocked())
}

func (r *Room) snapshotLocked(players []*Player) protocol.Snapshot {
	entities := make([]protocol.EntityState, 0, len(players))
	for _, p := range players {
		flags := uint16(0)
		if p.Move.Grounded {
			flags |= protocol.AuthorityFlagGrounded
		}
		if p.Move.Sprinting {
			flags |= protocol.AuthorityFlagSprinting
		}
		entities = append(entities, protocol.EntityState{
			ID:     p.ID,
			Pos:    protocol.Vec3{X: p.Move.Pos[0], Y: p.Move.Pos[1], Z: p.Move.Pos[2]},
			Yaw:    p.Move.Yaw,
			Pitch:  p.Move.Pitch,
			Vel:    protocol.Vec3{X: p.Move.Vel[0], Y: p.Move.Vel[1], Z: p.Move.Vel[2]},
			Health: p.Health,
			Armor:  p.Armor,
			Team:   p.Team,
			Anim:   0,
			Flags:  flags,
		})
	}
	sort.Slice(entities, func(i, j int) bool { return entities[i].ID < entities[j].ID })
	return protocol.Snapshot{Tick: r.tick, Entities: entities, Removed: []uint32{}}
}

// Tick returns the number of ticks stepped so far.
func (r *Room) Tick() uint32 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.tick
}

// PlayerCount returns the number of connected entities.
func (r *Room) PlayerCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.players)
}

// Stats returns room counters.
func (r *Room) Stats() Stats {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Stats{
		Name:     r.cfg.Name,
		Players:  len(r.players),
		Inputs:   r.accepted,
		Rejected: r.rejected,
		Tick:     r.tick,
	}
}

// LastStages returns the stages executed during the most recent tick.
func (r *Room) LastStages() []Stage {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Stage(nil), r.lastStages...)
}

// Digest returns a SHA-256 digest of the complete deterministic room state
// (tick, RNG state, counters and all player state) for replay tests.
func (r *Room) Digest() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	h := sha256.New()
	writeU32 := func(v uint32) {
		var buf [4]byte
		binary.LittleEndian.PutUint32(buf[:], v)
		h.Write(buf[:])
	}
	writeU64 := func(v uint64) {
		var buf [8]byte
		binary.LittleEndian.PutUint64(buf[:], v)
		h.Write(buf[:])
	}
	writeF64 := func(v float64) { writeU64(math.Float64bits(v)) }

	writeU32(r.tick)
	writeU64(r.rng.state)
	writeU64(r.accepted)
	writeU64(r.rejected)
	players := r.sortedPlayersLocked()
	writeU32(uint32(len(players)))
	for _, p := range players {
		writeU32(p.ID)
		h.Write([]byte{p.Team})
		for i := 0; i < 3; i++ {
			writeF64(p.Move.Pos[i])
			writeF64(p.Move.Vel[i])
		}
		writeF64(p.Move.Yaw)
		writeF64(p.Move.Pitch)
		writeF64(p.Move.Stamina)
		if p.Move.Grounded {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		if p.Move.Sprinting {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeU32(p.LastAcceptedSeq)
		writeU32(p.LastProcessedSeq)
		writeU32(uint32(len(p.pending)))
	}
	return hex.EncodeToString(h.Sum(nil))
}

// String implements fmt.Stringer for debugging/logging.
func (r *Room) String() string {
	st := r.Stats()
	return fmt.Sprintf("room.Room{name=%s tick=%d players=%d}", st.Name, st.Tick, st.Players)
}
