// Package aoi implements interest management (Area of Interest) for the
// authoritative room: a 64m spatial grid, 128m enter radius with 16m
// hysteresis, near/far snapshot rate tiers and an always-send set (self,
// squad, capture points, events) injected by the caller.
package aoi

import (
	"errors"
	"math"
	"sort"
)

// Vec3 is a world position in meters.
type Vec3 struct {
	X float64
	Y float64
	Z float64
}

// Entity is a point in the AOI world (players, capture points, events...).
type Entity struct {
	ID  uint32
	Pos Vec3
}

// Config configures the AOI manager. Zero values are replaced by defaults.
type Config struct {
	// CellSize is the spatial grid cell edge in meters (64m).
	CellSize float64
	// Radius is the AOI enter radius in meters (128m).
	Radius float64
	// Hysteresis is the extra exit distance beyond Radius (16m); entities
	// leave only when distance exceeds Radius+Hysteresis (144m).
	Hysteresis float64
	// NearRadius separates near (20Hz) from far (10Hz) snapshot tiers.
	NearRadius float64
	// NearHz is the snapshot rate for listeners with a non-self entity
	// within NearRadius.
	NearHz int
	// FarHz is the snapshot rate for all other listeners.
	FarHz int
	// TickRate is the room simulation tick rate (default 60).
	TickRate int
	// KeyframeInterval is the periodic full-keyframe period in ticks.
	KeyframeInterval uint32
	// AlwaysSend returns extra entity IDs that must always be sent to the
	// listener regardless of distance (squad, capture points, events...).
	// The listener's own entity is the Room's responsibility.
	AlwaysSend func(listenerID uint32) []uint32
}

// DefaultConfig returns the spec defaults: 64m grid, 128m AOI, 16m
// hysteresis, 64m near tier, 20Hz near / 10Hz far at 60Hz ticks and a 1s
// keyframe period.
func DefaultConfig() Config {
	return Config{
		CellSize:         64,
		Radius:           128,
		Hysteresis:       16,
		NearRadius:       64,
		NearHz:           20,
		FarHz:            10,
		TickRate:         60,
		KeyframeInterval: 60,
	}
}

// Normalize fills zero fields with defaults and validates the result.
func (c Config) Normalize() (Config, error) {
	d := DefaultConfig()
	if c.CellSize == 0 {
		c.CellSize = d.CellSize
	}
	if c.Radius == 0 {
		c.Radius = d.Radius
	}
	if c.Hysteresis == 0 {
		c.Hysteresis = d.Hysteresis
	}
	if c.NearRadius == 0 {
		c.NearRadius = d.NearRadius
	}
	if c.NearHz == 0 {
		c.NearHz = d.NearHz
	}
	if c.FarHz == 0 {
		c.FarHz = d.FarHz
	}
	if c.TickRate == 0 {
		c.TickRate = d.TickRate
	}
	if c.KeyframeInterval == 0 {
		c.KeyframeInterval = d.KeyframeInterval
	}
	if c.CellSize < 0 || c.Radius < 0 || c.Hysteresis < 0 || c.NearRadius < 0 {
		return c, errors.New("aoi: distances must not be negative")
	}
	if c.CellSize <= 0 || c.Radius <= 0 {
		return c, errors.New("aoi: cell size and radius must be positive")
	}
	if c.NearHz < 0 || c.FarHz < 0 || c.TickRate <= 0 {
		return c, errors.New("aoi: invalid rate/tick configuration")
	}
	if c.NearHz == 0 || c.FarHz == 0 {
		return c, errors.New("aoi: snapshot rates must be positive")
	}
	if c.NearHz > c.TickRate || c.FarHz > c.TickRate {
		return c, errors.New("aoi: snapshot rate cannot exceed tick rate")
	}
	return c, nil
}

type cellKey struct {
	x int32
	z int32
}

type listenerState struct {
	subs        map[uint32]struct{}
	always      map[uint32]struct{}
	sorted      []uint32
	sortedDirty bool
	near        bool
	seenTick    uint64
}

// Manager maintains the spatial grid and per-listener subscriptions.
type Manager struct {
	cfg        Config
	entities   map[uint32]Entity
	grid       map[cellKey][]uint32
	listeners  map[uint32]*listenerState
	enterR2    float64
	exitR2     float64
	nearR2     float64
	updateSeq  uint64
	gridKeys   []cellKey
	candidates []uint32
}

// New creates an AOI manager with normalized configuration.
func New(cfg Config) (*Manager, error) {
	normalized, err := cfg.Normalize()
	if err != nil {
		return nil, err
	}
	return &Manager{
		cfg:       normalized,
		entities:  make(map[uint32]Entity),
		grid:      make(map[cellKey][]uint32),
		listeners: make(map[uint32]*listenerState),
		enterR2:   normalized.Radius * normalized.Radius,
		exitR2:    (normalized.Radius + normalized.Hysteresis) * (normalized.Radius + normalized.Hysteresis),
		nearR2:    normalized.NearRadius * normalized.NearRadius,
	}, nil
}

// Config returns the normalized configuration.
func (m *Manager) Config() Config { return m.cfg }

func (m *Manager) cellCoord(v float64) int32 {
	return int32(math.Floor(v / m.cfg.CellSize))
}

func (m *Manager) rebuildGrid(entities []Entity) {
	if m.entities == nil {
		m.entities = make(map[uint32]Entity, len(entities))
	} else {
		clear(m.entities)
	}
	if m.grid == nil {
		m.grid = make(map[cellKey][]uint32)
	}
	// Reuse the per-cell slices from the previous update to avoid per-tick
	// map/slice allocations in 256-player rooms.
	for _, k := range m.gridKeys {
		m.grid[k] = m.grid[k][:0]
	}
	m.gridKeys = m.gridKeys[:0]
	for _, e := range entities {
		m.entities[e.ID] = e
		k := cellKey{x: m.cellCoord(e.Pos.X), z: m.cellCoord(e.Pos.Z)}
		ids := m.grid[k]
		if len(ids) == 0 {
			m.gridKeys = append(m.gridKeys, k)
		}
		ids = append(ids, e.ID)
		m.grid[k] = ids
	}
}

func dist2(a, b Vec3) float64 {
	dx := a.X - b.X
	dy := a.Y - b.Y
	dz := a.Z - b.Z
	return dx*dx + dy*dy + dz*dz
}

// Update refreshes the entity positions/listeners and recomputes each
// listener's subscription set with hysteresis.
func (m *Manager) Update(entities []Entity, listeners []uint32) {
	m.rebuildGrid(entities)
	m.updateSeq++
	seq := m.updateSeq

	for _, lid := range listeners {
		lEntity, ok := m.entities[lid]
		if !ok {
			delete(m.listeners, lid)
			continue
		}
		st := m.listeners[lid]
		if st == nil {
			st = &listenerState{subs: make(map[uint32]struct{}), always: make(map[uint32]struct{}), sortedDirty: true}
			m.listeners[lid] = st
		}
		st.seenTick = seq

		always := st.always
		clear(always)
		if m.cfg.AlwaysSend != nil {
			for _, id := range m.cfg.AlwaysSend(lid) {
				if _, exists := m.entities[id]; exists {
					always[id] = struct{}{}
				}
			}
		}
		for id := range st.subs {
			if _, exists := m.entities[id]; !exists {
				delete(st.subs, id)
				st.sortedDirty = true
			}
		}
		for id := range always {
			if _, ok := st.subs[id]; !ok {
				st.subs[id] = struct{}{}
				st.sortedDirty = true
			}
		}

		exitR := m.cfg.Radius + m.cfg.Hysteresis
		minX := m.cellCoord(lEntity.Pos.X - exitR)
		maxX := m.cellCoord(lEntity.Pos.X + exitR)
		minZ := m.cellCoord(lEntity.Pos.Z - exitR)
		maxZ := m.cellCoord(lEntity.Pos.Z + exitR)
		candidates := m.candidates[:0]
		for cx := minX; cx <= maxX; cx++ {
			for cz := minZ; cz <= maxZ; cz++ {
				candidates = append(candidates, m.grid[cellKey{x: cx, z: cz}]...)
			}
		}
		m.candidates = candidates

		// Remove subscriptions beyond the exit radius (hysteresis keeps
		// entities between Radius and Radius+Hysteresis subscribed).
		for id := range st.subs {
			if _, isAlways := always[id]; isAlways {
				continue
			}
			e, exists := m.entities[id]
			if !exists {
				delete(st.subs, id)
				st.sortedDirty = true
				continue
			}
			if dist2(e.Pos, lEntity.Pos) > m.exitR2 {
				delete(st.subs, id)
				st.sortedDirty = true
			}
		}
		// New entries require entering inside Radius. Grid cells are disjoint,
		// so candidate IDs are already unique.
		for _, id := range candidates {
			if _, already := st.subs[id]; already {
				continue
			}
			e := m.entities[id]
			if dist2(e.Pos, lEntity.Pos) <= m.enterR2 {
				st.subs[id] = struct{}{}
				st.sortedDirty = true
			}
		}

		near := false
		for id := range st.subs {
			if id == lid {
				continue
			}
			e := m.entities[id]
			if dist2(e.Pos, lEntity.Pos) <= m.nearR2 {
				near = true
				break
			}
		}
		st.near = near
	}
	for id, st := range m.listeners {
		if st.seenTick != seq {
			delete(m.listeners, id)
		}
	}
}

// RemoveListener drops all state for a disconnected listener.
func (m *Manager) RemoveListener(listenerID uint32) {
	delete(m.listeners, listenerID)
}

// Subscriptions returns the sorted entity IDs currently visible to listener.
func (m *Manager) Subscriptions(listenerID uint32) []uint32 {
	st := m.listeners[listenerID]
	if st == nil {
		return nil
	}
	if st.sortedDirty || len(st.sorted) != len(st.subs) {
		st.sorted = st.sorted[:0]
		for id := range st.subs {
			st.sorted = append(st.sorted, id)
		}
		sort.Slice(st.sorted, func(i, j int) bool { return st.sorted[i] < st.sorted[j] })
		st.sortedDirty = false
	}
	out := make([]uint32, len(st.sorted))
	copy(out, st.sorted)
	return out
}

// Contains reports whether entityID is currently in listener's AOI set.
func (m *Manager) Contains(listenerID, entityID uint32) bool {
	st := m.listeners[listenerID]
	if st == nil {
		return false
	}
	_, ok := st.subs[entityID]
	return ok
}

// IsNear reports whether the listener is in the near (20Hz) tier.
func (m *Manager) IsNear(listenerID uint32) bool {
	st := m.listeners[listenerID]
	return st != nil && st.near
}

// SnapshotInterval returns the listener's snapshot period in ticks based on
// its near/far tier.
func (m *Manager) SnapshotInterval(listenerID uint32) uint32 {
	hz := m.cfg.FarHz
	if m.IsNear(listenerID) {
		hz = m.cfg.NearHz
	}
	interval := m.cfg.TickRate / hz
	if interval < 1 {
		interval = 1
	}
	return uint32(interval)
}

// ShouldSend reports whether the listener should receive a snapshot on tick.
func (m *Manager) ShouldSend(listenerID uint32, tick uint32) bool {
	if tick == 0 {
		return false
	}
	interval := m.SnapshotInterval(listenerID)
	return interval > 0 && tick%interval == 0
}

// Distance returns the 3D distance between two points.
func Distance(a, b Vec3) float64 {
	return math.Sqrt(dist2(a, b))
}
