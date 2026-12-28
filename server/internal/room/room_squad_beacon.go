package room

import (
	"errors"
	"fmt"
	"log"
	"math"
	"sort"

	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/squad"
)

// BeaconRejectRecord is one audited rejected squad beacon request.
type BeaconRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	Action   uint32
	Reason   string
}

// SquadBeacon is the authoritative T28 squad spawn beacon entity. It is owned
// by a squad (not a player) and can be destroyed by enemy fire/explosions.
type SquadBeacon struct {
	ID          string
	SquadID     string
	Team        uint8
	OwnerID     uint32
	Pos         mapbake.Vec3
	Yaw         float64
	Health      int
	MaxHealth   int
	CreatedTick uint32
	ExpireTick  uint32 // 0 = no natural expiry
}

func (r *Room) beaconCooldownTicks() uint32 {
	return medical.Ticks(r.medicalCfg.SquadBeaconCooldownSeconds, r.cfg.TickRate)
}

func (r *Room) beaconLifetimeTicks() uint32 {
	if r.medicalCfg.SquadBeaconLifetimeSeconds <= 0 {
		return 0
	}
	return medical.Ticks(r.medicalCfg.SquadBeaconLifetimeSeconds, r.cfg.TickRate)
}

func (r *Room) squadBeaconBySquadLocked(squadID string) (*SquadBeacon, int) {
	for i := range r.squadBeacons {
		if r.squadBeacons[i].SquadID == squadID {
			return &r.squadBeacons[i], i
		}
	}
	return nil, -1
}

func (r *Room) activeSquadBeaconIndexLocked(id string) int {
	for i := range r.squadBeacons {
		if r.squadBeacons[i].ID == id {
			return i
		}
	}
	return -1
}

// beaconCooldownRemainingLocked returns remaining cooldown ticks for a squad.
func (r *Room) beaconCooldownRemainingLocked(squadID string) uint32 {
	if squadID == "" {
		return 0
	}
	end := r.beaconCooldowns[squadID]
	if end <= r.tick {
		return 0
	}
	return end - r.tick
}

func (r *Room) markBeaconForceLocked() {
	r.beaconForceAll = true
	r.forceMatchState = true
}

func (r *Room) recordBeaconRejectLocked(playerID uint32, action uint32, reason string) error {
	r.beaconRejectCounts[reason]++
	r.beaconRejectLog = append(r.beaconRejectLog, BeaconRejectRecord{
		Tick:     r.tick,
		PlayerID: playerID,
		Action:   action,
		Reason:   reason,
	})
	const maxAudit = 256
	if len(r.beaconRejectLog) > maxAudit {
		copy(r.beaconRejectLog, r.beaconRejectLog[len(r.beaconRejectLog)-maxAudit:])
		r.beaconRejectLog = r.beaconRejectLog[:maxAudit]
	}
	log.Printf("beacon: rejected player=%d action=%d reason=%s tick=%d", playerID, action, reason, r.tick)
	var remainingMs uint32
	if sq, ok := r.squad.SquadOf(playerID); ok {
		if rem := r.beaconCooldownRemainingLocked(sq.ID); rem > 0 {
			remainingMs = ticksToMsCeil(rem, r.cfg.TickRate)
		}
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventBeaconDenied,
		Tick:    r.tick,
		ActorID: playerID,
		Text:    reason,
		Param1:  action,
		Param2:  remainingMs,
	})
	if r.beaconForceByPlayer == nil {
		r.beaconForceByPlayer = make(map[uint32]bool)
	}
	r.beaconForceByPlayer[playerID] = true
	return errors.New("beacon: " + reason)
}

// RequestSquadBeacon handles a squad leader's beacon placement request
// (append-only BeaconRequest type 27). All rules are enforced authoritatively;
// rejections are audited and returned as EventBeaconDenied without
// disconnecting the client.
func (r *Room) RequestSquadBeacon(playerID uint32, req protocol.BeaconRequest) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if req.Action != protocol.BeaconActionPlace {
		return r.recordBeaconRejectLocked(playerID, req.Action, "invalid_action")
	}
	if p.Dead {
		return r.recordBeaconRejectLocked(playerID, req.Action, "dead")
	}
	if p.Downed {
		return r.recordBeaconRejectLocked(playerID, req.Action, "downed")
	}
	if r.squad == nil {
		return r.recordBeaconRejectLocked(playerID, req.Action, "not_in_squad")
	}
	sq, ok := r.squad.SquadOf(playerID)
	if !ok {
		return r.recordBeaconRejectLocked(playerID, req.Action, "not_in_squad")
	}
	if sq.LeaderID != playerID {
		return r.recordBeaconRejectLocked(playerID, req.Action, "not_leader")
	}
	if b, _ := r.squadBeaconBySquadLocked(sq.ID); b != nil {
		return r.recordBeaconRejectLocked(playerID, req.Action, "beacon_exists")
	}
	if r.beaconCooldownRemainingLocked(sq.ID) > 0 {
		return r.recordBeaconRejectLocked(playerID, req.Action, "cooldown")
	}
	// Resolve requested position (leader's authoritative position when HasPos
	// is false). Validate finiteness, range, map bounds, ground and collision.
	x, z := p.Move.Pos[0], p.Move.Pos[2]
	if req.HasPos {
		if !finite(req.PosX) || !finite(req.PosY) || !finite(req.PosZ) {
			return r.recordBeaconRejectLocked(playerID, req.Action, "invalid_position")
		}
		if dist2D(p.Move.Pos, mapbake.Vec3{req.PosX, p.Move.Pos[1], req.PosZ}) > r.medicalCfg.SquadBeaconPlaceRange+1e-9 {
			return r.recordBeaconRejectLocked(playerID, req.Action, "out_of_range")
		}
		x, z = req.PosX, req.PosZ
	}
	limit := r.world.PlayableSize()/2 - r.cfg.Move.Radius
	if math.Abs(x) > limit+1e-9 || math.Abs(z) > limit+1e-9 {
		return r.recordBeaconRejectLocked(playerID, req.Action, "out_of_bounds")
	}
	ground := r.world.HeightAt(x, z)
	radius := r.medicalCfg.SquadBeaconRadius
	height := r.medicalCfg.SquadBeaconHeight
	boxes := r.world.QueryBoxes(
		mapbake.Vec3{x - radius, ground + 0.05, z - radius},
		mapbake.Vec3{x + radius, ground + height, z + radius},
	)
	if len(boxes) > 0 {
		return r.recordBeaconRejectLocked(playerID, req.Action, "blocked")
	}
	if p.RidingVehicle != 0 {
		return r.recordBeaconRejectLocked(playerID, req.Action, "in_vehicle")
	}
	r.nextBeaconSeq++
	id := fmt.Sprintf("%s-%d", sq.ID, r.nextBeaconSeq)
	expireTick := uint32(0)
	if lt := r.beaconLifetimeTicks(); lt > 0 {
		expireTick = r.tick + lt
	}
	health := r.medicalCfg.SquadBeaconHealth
	if health <= 0 {
		health = medical.DefaultConfig().SquadBeaconHealth
	}
	r.squadBeacons = append(r.squadBeacons, SquadBeacon{
		ID:          id,
		SquadID:     sq.ID,
		Team:        p.Team,
		OwnerID:     playerID,
		Pos:         mapbake.Vec3{x, ground, z},
		Yaw:         p.Move.Yaw,
		Health:      health,
		MaxHealth:   health,
		CreatedTick: r.tick,
		ExpireTick:  expireTick,
	})
	r.beaconCooldowns[sq.ID] = r.tick + r.beaconCooldownTicks()
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventBeaconPlaced,
		Tick:    r.tick,
		ActorID: playerID,
		Text:    id,
		Param1:  uint32(p.Team),
		Param2:  uint32(health),
		PosX:    x,
		PosY:    ground,
		PosZ:    z,
	})
	r.markBeaconForceLocked()
	return nil
}

// damageBeaconLocked applies damage to an explicit or squad spawn beacon.
// Squad beacons are removed at 0 HP and the squad cooldown is restarted.
func (r *Room) damageBeaconLocked(id string, damage int, actorID uint32) bool {
	if damage < 1 {
		damage = 1
	}
	if idx := r.activeSquadBeaconIndexLocked(id); idx >= 0 {
		b := &r.squadBeacons[idx]
		b.Health -= damage
		if b.Health <= 0 {
			removed := *b
			r.squadBeacons = append(r.squadBeacons[:idx], r.squadBeacons[idx+1:]...)
			// Destruction restarts the squad cooldown from the destruction tick.
			r.beaconCooldowns[removed.SquadID] = r.tick + r.beaconCooldownTicks()
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventBeaconDestroyed,
				Tick:    r.tick,
				ActorID: actorID,
				Text:    removed.ID,
				Param1:  uint32(removed.Team),
				Param2:  uint32(removed.MaxHealth),
				PosX:    removed.Pos[0],
				PosY:    removed.Pos[1],
				PosZ:    removed.Pos[2],
			})
		} else {
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventBeaconDamaged,
				Tick:    r.tick,
				ActorID: actorID,
				Text:    b.ID,
				Param1:  uint32(b.Health),
				Param2:  uint32(b.MaxHealth),
				PosX:    b.Pos[0],
				PosY:    b.Pos[1],
				PosZ:    b.Pos[2],
			})
		}
		r.markBeaconForceLocked()
		return true
	}
	for i := range r.beacons {
		if r.beacons[i].ID != id {
			continue
		}
		if r.beacons[i].Destroyed {
			return true
		}
		r.beacons[i].Health -= damage
		if r.beacons[i].Health <= 0 {
			r.beacons[i].Health = 0
			r.beacons[i].Destroyed = true
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventBeaconDestroyed,
				Tick:    r.tick,
				ActorID: actorID,
				Text:    id,
				Param1:  uint32(r.beacons[i].Team),
				Param2:  uint32(r.beacons[i].MaxHealth),
				PosX:    r.beacons[i].Pos[0],
				PosY:    r.beacons[i].Pos[1],
				PosZ:    r.beacons[i].Pos[2],
			})
		} else {
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventBeaconDamaged,
				Tick:    r.tick,
				ActorID: actorID,
				Text:    id,
				Param1:  uint32(r.beacons[i].Health),
				Param2:  uint32(r.beacons[i].MaxHealth),
				PosX:    r.beacons[i].Pos[0],
				PosY:    r.beacons[i].Pos[1],
				PosZ:    r.beacons[i].Pos[2],
			})
		}
		r.markBeaconForceLocked()
		return true
	}
	return false
}

func (r *Room) removeSquadBeaconLocked(idx int, reason string, actorID uint32) {
	b := r.squadBeacons[idx]
	r.squadBeacons = append(r.squadBeacons[:idx], r.squadBeacons[idx+1:]...)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventBeaconRemoved,
		Tick:    r.tick,
		ActorID: actorID,
		Text:    b.ID,
		Param1:  uint32(b.Team),
		Param2:  beaconRemoveReasonCode(reason),
		PosX:    b.Pos[0],
		PosY:    b.Pos[1],
		PosZ:    b.Pos[2],
	})
	r.markBeaconForceLocked()
}

func beaconRemoveReasonCode(reason string) uint32 {
	switch reason {
	case "expired":
		return 1
	case "squad_disbanded":
		return 2
	default:
		return 0
	}
}

// stageSquadBeaconsLocked expires natural-lifetime beacons and defensively
// clears beacons whose squad no longer exists (deterministic tick logic).
func (r *Room) stageSquadBeaconsLocked() {
	if len(r.squadBeacons) == 0 {
		return
	}
	for i := len(r.squadBeacons) - 1; i >= 0; i-- {
		b := r.squadBeacons[i]
		if b.ExpireTick != 0 && r.tick >= b.ExpireTick {
			r.removeSquadBeaconLocked(i, "expired", b.OwnerID)
			continue
		}
		if r.squad != nil {
			if _, ok := r.squad.Get(b.SquadID); !ok {
				r.removeSquadBeaconLocked(i, "squad_disbanded", 0)
			}
		}
	}
}

// cleanupSquadBeaconOnChangeLocked removes the squad beacon when a squad is
// disbanded (last member leaves/disconnects/team switches). Leader changes and
// individual member departures keep the squad-owned beacon and its cooldown.
func (r *Room) cleanupSquadBeaconOnChangeLocked(change squad.Change) {
	if change.SquadID == "" || !change.Disbanded {
		return
	}
	if r.squadBeaconBySquad(change.SquadID) != nil {
		for i := len(r.squadBeacons) - 1; i >= 0; i-- {
			if r.squadBeacons[i].SquadID == change.SquadID {
				r.removeSquadBeaconLocked(i, "squad_disbanded", 0)
			}
		}
	}
	delete(r.beaconCooldowns, change.SquadID)
}

func (r *Room) squadBeaconBySquad(squadID string) *SquadBeacon {
	for i := range r.squadBeacons {
		if r.squadBeacons[i].SquadID == squadID {
			return &r.squadBeacons[i]
		}
	}
	return nil
}

// SquadBeacons returns a deterministic copy of active squad beacons.
func (r *Room) SquadBeacons() []SquadBeacon {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := append([]SquadBeacon(nil), r.squadBeacons...)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// BeaconStateForPlayer returns the personalized authoritative beacon state
// (all active beacons + own squad cooldown/placement capability).
func (r *Room) BeaconStateForPlayer(playerID uint32) (protocol.BeaconState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.BeaconState{}, false
	}
	return r.beaconStateLocked(p), true
}

func (r *Room) beaconStateLocked(p *Player) protocol.BeaconState {
	out := protocol.BeaconState{Tick: r.tick, Beacons: []protocol.BeaconInfo{}}
	// All active beacons (explicit/demo + squad beacons), sorted by ID.
	all := make([]SpawnBeacon, 0, len(r.beacons)+len(r.squadBeacons))
	for _, b := range r.beacons {
		if b.Destroyed || b.Health <= 0 {
			continue
		}
		all = append(all, b)
	}
	for _, b := range r.squadBeacons {
		all = append(all, SpawnBeacon{
			ID: b.ID, Team: b.Team, SquadID: b.SquadID, Pos: b.Pos, Yaw: b.Yaw,
			Health: b.Health, MaxHealth: b.MaxHealth, ExpireTick: b.ExpireTick,
		})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].ID < all[j].ID })
	for _, b := range all {
		remaining := uint32(0)
		if b.ExpireTick != 0 && b.ExpireTick > r.tick {
			remaining = ticksToMsCeil(b.ExpireTick-r.tick, r.cfg.TickRate)
		}
		out.Beacons = append(out.Beacons, protocol.BeaconInfo{
			ID:          b.ID,
			SquadID:     b.SquadID,
			Team:        uint32(b.Team),
			OwnerID:     0,
			PosX:        b.Pos[0],
			PosY:        b.Pos[1],
			PosZ:        b.Pos[2],
			Yaw:         b.Yaw,
			Health:      uint32(b.Health),
			MaxHealth:   uint32(b.MaxHealth),
			RemainingMs: remaining,
		})
	}
	// Squad beacons keep their owner id in BeaconInfo for UI clarity.
	for i := range out.Beacons {
		for _, b := range r.squadBeacons {
			if b.ID == out.Beacons[i].ID {
				out.Beacons[i].OwnerID = b.OwnerID
				break
			}
		}
	}
	cooldownTicks := r.beaconCooldownTicks()
	out.CooldownTotalMs = ticksToMsCeil(cooldownTicks, r.cfg.TickRate)
	canPlace := !p.Dead && !p.Downed && p.RidingVehicle == 0
	if sq, ok := r.squad.SquadOf(p.ID); ok {
		out.CooldownRemainingMs = ticksToMsCeil(r.beaconCooldownRemainingLocked(sq.ID), r.cfg.TickRate)
		if b, _ := r.squadBeaconBySquadLocked(sq.ID); b != nil {
			out.HasActiveBeacon = true
			out.ActiveBeaconID = b.ID
			canPlace = false
		}
		if sq.LeaderID != p.ID {
			canPlace = false
		}
	} else {
		canPlace = false
	}
	if out.CooldownRemainingMs > 0 {
		canPlace = false
	}
	if r.rules != nil && r.rules.Status() == 2 { // finished
		canPlace = false
	}
	out.CanPlace = canPlace
	return out
}

func (r *Room) appendBeaconFramesLocked(frames []Outbound, real []*Player) []Outbound {
	if r.squad == nil {
		return frames
	}
	dueAll := r.beaconForceAll || r.tick%r.cfg.MedicalStateInterval == 0
	for _, p := range real {
		if !dueAll && !r.beaconForceByPlayer[p.ID] {
			continue
		}
		frames = append(frames, Outbound{
			PlayerID: p.ID,
			Data:     protocol.EncodeBeaconState(r.beaconStateLocked(p)),
			Reliable: true,
		})
	}
	if dueAll || len(r.beaconForceByPlayer) > 0 {
		r.beaconForceAll = false
		r.beaconForceByPlayer = make(map[uint32]bool)
	}
	return frames
}

// BeaconRejectCounts returns audited beacon rejection counters by reason.
func (r *Room) BeaconRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.beaconRejectCounts))
	for k, v := range r.beaconRejectCounts {
		out[k] = v
	}
	return out
}

// BeaconRejectLog returns the bounded recent beacon rejection audit log.
func (r *Room) BeaconRejectLog() []BeaconRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]BeaconRejectRecord(nil), r.beaconRejectLog...)
}

// damageBeaconsExplosionLocked applies T21 distance falloff + LOS attenuation
// to all active beacons (enemy fire can destroy them).
func (r *Room) damageBeaconsExplosionLocked(center mapbake.Vec3, params destruction.ExplosionParams, actorID uint32) []protocol.Event {
	if r.destruction == nil {
		return nil
	}
	before := len(r.pendingEvents)
	halfH := r.medicalCfg.SquadBeaconHeight * 0.5
	explicit := make([]SpawnBeacon, 0, len(r.beacons))
	for _, b := range r.beacons {
		if b.Destroyed || b.Health <= 0 {
			continue
		}
		explicit = append(explicit, b)
	}
	for _, b := range explicit {
		target := mapbake.Vec3{b.Pos[0], b.Pos[1] + halfH, b.Pos[2]}
		raw, _ := r.destruction.ExplosionAttenuation(center, target, params)
		total := int(math.Round(raw))
		if total > 0 {
			r.damageBeaconLocked(b.ID, total, actorID)
		}
	}
	squadBeacons := append([]SquadBeacon(nil), r.squadBeacons...)
	for _, b := range squadBeacons {
		target := mapbake.Vec3{b.Pos[0], b.Pos[1] + halfH, b.Pos[2]}
		raw, _ := r.destruction.ExplosionAttenuation(center, target, params)
		total := int(math.Round(raw))
		if total > 0 {
			r.damageBeaconLocked(b.ID, total, actorID)
		}
	}
	if len(r.pendingEvents) == before {
		return nil
	}
	return append([]protocol.Event(nil), r.pendingEvents[before:]...)
}

// beaconSquadMatchesLocked reports whether the player may use a beacon owned
// by squadID (empty squadID = team-wide beacon). Enemy/other-squad never match.
func (r *Room) beaconSquadMatchesLocked(p *Player, squadID string) bool {
	if squadID == "" {
		return true
	}
	if r.squad == nil {
		return false
	}
	sq, ok := r.squad.SquadOf(p.ID)
	return ok && sq.ID == squadID
}
