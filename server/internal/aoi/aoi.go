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
	subs map[uint32]struct{}
	near bool
}

// Manager maintains the spatial grid and per-listener subscriptions.
type Manager struct {
	cfg       Config
	entities  map[uint32]Entity
	grid      map[cellKey][]uint32
	listeners map[uint32]*listenerState
	enterR2   float64
	exitR2    float64
	nearR2    float64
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
	m.entities = make(map[uint32]Entity, len(entities))
	m.grid = make(map[cellKey][]uint32)
	for _, e := range entities {
		m.entities[e.ID] = e
		k := cellKey{x: m.cellCoord(e.Pos.X), z: m.cellCoord(e.Pos.Z)}
		m.grid[k] = append(m.grid[k], e.ID)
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

	active := make(map[uint32]bool, len(listeners))
	for _, id := range listeners {
		active[id] = true
	}
	for id := range m.listeners {
		if !active[id] {
			delete(m.listeners, id)
		}
	}

	for _, lid := range listeners {
		lEntity, ok := m.entities[lid]
		if !ok {
			delete(m.listeners, lid)
			continue
		}
		st := m.listeners[lid]
		if st == nil {
			st = &listenerState{subs: make(map[uint32]struct{})}
			m.listeners[lid] = st
		}

		always := make(map[uint32]struct{})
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
			}
		}
		for id := range always {
			st.subs[id] = struct{}{}
		}

		exitR := m.cfg.Radius + m.cfg.Hysteresis
		minX := m.cellCoord(lEntity.Pos.X - exitR)
		maxX := m.cellCoord(lEntity.Pos.X + exitR)
		minZ := m.cellCoord(lEntity.Pos.Z - exitR)
		maxZ := m.cellCoord(lEntity.Pos.Z + exitR)
		candidates := make(map[uint32]struct{})
		for cx := minX; cx <= maxX; cx++ {
			for cz := minZ; cz <= maxZ; cz++ {
				for _, id := range m.grid[cellKey{x: cx, z: cz}] {
					candidates[id] = struct{}{}
				}
			}
		}

		// Remove subscriptions beyond the exit radius (hysteresis keeps
		// entities between Radius and Radius+Hysteresis subscribed).
		for id := range st.subs {
			if _, isAlways := always[id]; isAlways {
				continue
			}
			e, exists := m.entities[id]
			if !exists {
				delete(st.subs, id)
				continue
			}
			if dist2(e.Pos, lEntity.Pos) > m.exitR2 {
				delete(st.subs, id)
			}
		}
		// New entries require entering inside Radius.
		for id := range candidates {
			if _, already := st.subs[id]; already {
				continue
			}
			e := m.entities[id]
			if dist2(e.Pos, lEntity.Pos) <= m.enterR2 {
				st.subs[id] = struct{}{}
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
	out := make([]uint32, 0, len(st.subs))
	for id := range st.subs {
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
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
