package room

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// DestructionState returns the authoritative full destruction keyframe at the
// current tick.
func (r *Room) DestructionState() protocol.DestructionState {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.destructionStateLocked()
}

func (r *Room) destructionStateLocked() protocol.DestructionState {
	parts := r.destruction.Parts()
	states := make([]uint8, len(parts))
	hp := make([]uint32, len(parts))
	for i, p := range parts {
		states[i] = uint8(p.State)
		hp[i] = uint32(p.HP)
	}
	rubble := r.destruction.RubbleBoxes()
	outRubble := make([]protocol.RubbleBox, 0, len(rubble))
	for _, rb := range rubble {
		outRubble = append(outRubble, protocol.RubbleBox{
			ID: rb.ID, InstanceID: rb.InstanceID,
			MinX: rb.Min[0], MinY: rb.Min[1], MinZ: rb.Min[2],
			MaxX: rb.Max[0], MaxY: rb.Max[1], MaxZ: rb.Max[2],
		})
	}
	outPlaceableRubble := make([]protocol.RubbleBox, 0)
	for _, e := range r.sortedPlaceablesLocked() {
		if e.Category == "fort" && e.State == protocol.PlaceableStateDestroyed && e.RubbleBox != nil {
			outPlaceableRubble = append(outPlaceableRubble, *e.RubbleBox)
		}
	}
	return protocol.DestructionState{
		Tick:            r.tick,
		PartStates:      states,
		PartHP:          hp,
		Rubble:          outRubble,
		PlaceableRubble: outPlaceableRubble,
	}
}

func (r *Room) appendDestructionFramesLocked(frames []Outbound, real []*Player) []Outbound {
	if r.destruction == nil || len(real) == 0 {
		return frames
	}
	interval := r.cfg.Destruction.KeyframeIntervalTicks
	periodic := interval > 0 && r.tick%interval == 0
	force := r.destructionForceKeyframe
	if !periodic && !force && len(r.destructionPending) == 0 {
		return frames
	}
	data, err := protocol.EncodeDestructionState(r.destructionStateLocked())
	if err != nil {
		return frames
	}
	for _, p := range real {
		if !periodic && !force && !r.destructionPending[p.ID] {
			continue
		}
		frames = append(frames, Outbound{PlayerID: p.ID, Data: data, Reliable: true})
		delete(r.destructionPending, p.ID)
	}
	r.destructionForceKeyframe = false
	return frames
}

func (r *Room) emitDestructionChangesLocked(changes []destruction.Change) []protocol.Event {
	if len(changes) == 0 {
		return nil
	}
	events := make([]protocol.Event, 0, len(changes))
	for _, ch := range changes {
		var ev protocol.Event
		switch ch.Kind {
		case destruction.ChangePartDamaged:
			ev = protocol.Event{
				Kind: protocol.EventPartDamaged, Tick: ch.Tick, ActorID: ch.ActorID,
				Text: ch.PartID, Param1: ch.PartIndex, Param2: uint32(ch.HP),
				Value: float64(ch.Damage), PosX: ch.Pos[0], PosY: ch.Pos[1], PosZ: ch.Pos[2],
			}
		case destruction.ChangePartDestroyed:
			ev = protocol.Event{
				Kind: protocol.EventPartDestroyed, Tick: ch.Tick, ActorID: ch.ActorID,
				Text: ch.PartID, Param1: ch.PartIndex, Param2: 0,
				Value: float64(ch.Damage), PosX: ch.Pos[0], PosY: ch.Pos[1], PosZ: ch.Pos[2],
			}
		case destruction.ChangeStructureCollapsed:
			ev = protocol.Event{
				Kind: protocol.EventStructureCollapsed, Tick: ch.Tick, ActorID: ch.ActorID,
				Text: ch.InstanceID, Param1: uint32(ch.Reason), Param2: uint32(ch.RubbleCount),
				Value: ch.Value,
			}
			r.destructionForceKeyframe = true
		default:
			continue
		}
		events = append(events, ev)
		r.pendingEvents = append(r.pendingEvents, ev)
	}
	return events
}

// ApplyDamageToPart applies a direct hit (projectile, melee, tool, C4 etc.)
// to a stable part id. Damage uses the configured material/part table. Events
// are queued for the next aoi_snapshot flush and returned for callers/tests.
func (r *Room) ApplyDamageToPart(partID string, rawDamage float64, kind destruction.DamageKind, actorID uint32) []protocol.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.destruction == nil {
		return nil
	}
	changes := r.destruction.ApplyDamage(partID, rawDamage, kind, actorID, r.tick)
	return r.emitDestructionChangesLocked(changes)
}

// ApplyExplosion applies deterministic area damage to destructible parts and
// players around center. Parts use the destruction material table/falloff/LOS;
// players use the same distance falloff + LOS attenuation with armor-first
// damage. All generated events are queued and returned.
func (r *Room) ApplyExplosion(center mapbake.Vec3, params destruction.ExplosionParams, actorID uint32) []protocol.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.applyExplosionLocked(center, params, actorID)
}

func (r *Room) applyExplosionLocked(center mapbake.Vec3, params destruction.ExplosionParams, actorID uint32) []protocol.Event {
	return r.applyExplosionCoreLocked(center, params, nil, actorID)
}

// applyExplosionCoreLocked is applyExplosionLocked with an optional separate
// attenuation profile for vehicles (C4/anti-vehicle mines supply their own
// vehicleDamage while players/parts use the regular explosion damage).
func (r *Room) applyExplosionCoreLocked(center mapbake.Vec3, params destruction.ExplosionParams, vehicleParams *destruction.ExplosionParams, actorID uint32) []protocol.Event {
	return r.applyExplosionCoreTypedLocked(center, params, vehicleParams, "explosive", actorID)
}

// applyExplosionCoreTypedLocked is applyExplosionCoreLocked with an explicit
// vehicle ammo type for the L/H-Armor damage table (T31 25mm shells).
func (r *Room) applyExplosionCoreTypedLocked(center mapbake.Vec3, params destruction.ExplosionParams, vehicleParams *destruction.ExplosionParams, vehicleAmmoType string, actorID uint32) []protocol.Event {
	if r.destruction == nil {
		return nil
	}
	changes := r.destruction.Explosion(center, params, actorID, r.tick)
	events := r.emitDestructionChangesLocked(changes)
	// T24: placeables share the destruction material/LOS explosion system.
	if r.destruction != nil {
		for _, e := range r.activePlaceablesLocked() {
			if r.placeableByIDLocked(e.ID) == nil || e.State != protocol.PlaceableStateActive {
				continue
			}
			target := e.Pos
			if e.Category == "fort" {
				target = mapbake.Vec3{e.Pos[0], e.Pos[1] + e.Def.Height/2, e.Pos[2]}
			}
			raw, _ := r.destruction.ExplosionAttenuationIgnoring(center, target, params, e.BoxID)
			if raw < 1 {
				continue
			}
			events = append(events, r.applyDamageToPlaceableLocked(e, raw, destruction.DamageExplosion, actorID, "explosion")...)
		}
	}
	halfH := r.cfg.Move.Height * 0.5
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder || p.Dead || p.Downed {
			continue
		}
		target := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + halfH, p.Move.Pos[2]}
		raw, _ := r.destruction.ExplosionAttenuation(center, target, params)
		total := int(math.Round(raw))
		if total <= 0 {
			continue
		}
		if scale, blocked := r.shieldDamageScaleLocked(p, center); blocked {
			baseTotal := total
			total = int(math.Round(float64(total) * scale))
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind: protocol.EventShieldBlocked, Tick: r.tick, ActorID: actorID, TargetID: p.ID,
				Text: "explosion", Value: float64(baseTotal),
				PosX: center[0], PosY: center[1], PosZ: center[2],
			})
			if total <= 0 {
				continue
			}
		}
		health := int(p.Health)
		armor := int(p.Armor)
		absorbed := total
		if absorbed > armor {
			absorbed = armor
		}
		armor -= absorbed
		remaining := total - absorbed
		health -= remaining
		if health < 0 {
			health = 0
		}
		p.Health = uint8(health)
		p.Armor = uint8(armor)
		if total > 0 {
			r.markHitAnimLocked(p)
		}
		ev := protocol.Event{
			Kind: protocol.EventCombatDamage, Tick: r.tick, ActorID: actorID,
			TargetID: p.ID, Param2: 2, // bit1 marks explosion damage
			Value: float64(total),
			PosX:  target[0], PosY: target[1], PosZ: target[2],
		}
		events = append(events, ev)
		r.pendingEvents = append(r.pendingEvents, ev)
		if health == 0 && !p.Dead && !p.Downed {
			before := len(r.pendingEvents)
			r.enterDownedLocked(p, actorID, 0, false, float64(total))
			events = append(events, r.pendingEvents[before:]...)
		}
	}
	// T32: anti-vehicle explosions damage vehicles in radius with the same
	// deterministic falloff/LOS attenuation (RPG/C4/mine integration point).
	vp := params
	if vehicleParams != nil {
		vp = *vehicleParams
	}
	for _, v := range r.sortedVehiclesLocked() {
		if !v.Alive || v.Team == 0 {
			continue
		}
		target := mapbake.Vec3{v.State.Pos[0], v.State.Pos[1] + v.Def.Physics.CollisionHeight*0.5, v.State.Pos[2]}
		raw, _ := r.destruction.ExplosionAttenuation(center, target, vp)
		if raw <= 0 {
			continue
		}
		before := len(r.pendingEvents)
		_, _ = r.applyVehicleDamageLocked(v, actorID, raw, vehicleAmmoType, "explosion")
		events = append(events, r.pendingEvents[before:]...)
	}
	// T28: explosions damage deployable spawn beacons with distance falloff/LOS.
	events = append(events, r.damageBeaconsExplosionLocked(center, params, actorID)...)
	return events
}

// ResetDestruction restores all parts/collision boxes to the initial map
// state (used when restarting a new match in the same Room instance).
func (r *Room) ResetDestruction() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.destruction == nil {
		return
	}
	r.destruction.Reset()
	r.resetPlaceablesLocked(false)
	r.resetSpecialEquipmentLocked()
	r.destructionForceKeyframe = true
}

// DestructionDigest returns the destruction sub-state digest (Room.Digest
// already includes it).
func (r *Room) DestructionDigest() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.destruction == nil {
		return ""
	}
	return r.destruction.Digest()
}
