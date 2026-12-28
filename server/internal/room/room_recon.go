package room

import (
	"errors"
	"fmt"
	"log"
	"math"
	"sort"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/recon"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

// ErrReconRejected wraps every audited recon request rejection.
var ErrReconRejected = errors.New("room: recon request rejected")

// ReconRejectRecord is one audited rejected recon command.
type ReconRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	Action   uint32
	Reason   string
}

// PlayerDrone holds per-player Air Drone deployment state.
type PlayerDrone struct {
	Cooldown      float64
	UsesRemaining int
}

type droneEntry struct {
	ID              uint32
	OwnerID         uint32
	Team            uint8
	Pos             mapbake.Vec3
	Yaw             float64
	Health          int
	MaxHealth       int
	ExpireTick      uint32
	NextScanTick    uint32
	TargetYaw       float64
	ControlMoveX    float64
	ControlMoveZ    float64
	ControlVert     float64
	LastControlTick uint32
	Detected        []protocol.DroneDetectionState
}

// DroneView is a read-only snapshot for tests/debug.
type DroneView struct {
	ID         uint32
	OwnerID    uint32
	Team       uint8
	Pos        mapbake.Vec3
	Yaw        float64
	Health     int
	MaxHealth  int
	ExpireTick uint32
	Detected   []protocol.DroneDetectionState
}

// Drones returns read-only snapshots sorted by id.
func (r *Room) Drones() []DroneView {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]DroneView, 0, len(r.drones))
	for _, d := range r.sortedDronesLocked() {
		out = append(out, DroneView{
			ID: d.ID, OwnerID: d.OwnerID, Team: d.Team, Pos: d.Pos, Yaw: d.Yaw,
			Health: d.Health, MaxHealth: d.MaxHealth, ExpireTick: d.ExpireTick,
			Detected: append([]protocol.DroneDetectionState(nil), d.Detected...),
		})
	}
	return out
}

func (r *Room) sortedDronesLocked() []*droneEntry {
	out := append([]*droneEntry(nil), r.drones...)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (r *Room) findDroneByOwnerLocked(ownerID uint32) *droneEntry {
	for _, d := range r.drones {
		if d.OwnerID == ownerID {
			return d
		}
	}
	return nil
}

func (r *Room) initPlayerReconLocked(p *Player) {
	if p == nil {
		return
	}
	// Respawn/loadout re-init clears any active drone owned by this player.
	r.removeDronesOwnedByLocked(p.ID, "respawn")
	p.Drone.Cooldown = 0
	p.Drone.UsesRemaining = 0
	if r.reconCfg != nil {
		p.Drone.UsesRemaining = r.reconCfg.AirDrone.MaxDeployments
	}
	if r.reconDirty != nil {
		r.reconDirty[p.ID] = true
	}
}

func (r *Room) reconRejectLocked(p *Player, action uint32, reason string) error {
	if r.reconRejectCounts == nil {
		r.reconRejectCounts = make(map[string]uint64)
	}
	r.reconRejectCounts[reason]++
	r.reconRejectLog = append(r.reconRejectLog, ReconRejectRecord{
		Tick: r.tick, PlayerID: p.ID, Action: action, Reason: reason,
	})
	const maxAudit = 256
	if len(r.reconRejectLog) > maxAudit {
		copy(r.reconRejectLog, r.reconRejectLog[len(r.reconRejectLog)-maxAudit:])
		r.reconRejectLog = r.reconRejectLog[:maxAudit]
	}
	log.Printf("recon: rejected player=%d action=%d reason=%s tick=%d", p.ID, action, reason, r.tick)
	r.reconRejected[p.ID] = reason
	r.reconDirty[p.ID] = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventDroneDenied, Tick: r.tick, ActorID: p.ID,
		Text: reason, Param1: action,
	})
	return fmt.Errorf("%w: %s", ErrReconRejected, reason)
}

func (r *Room) acceptReconLocked(p *Player) {
	delete(r.reconRejected, p.ID)
	r.reconDirty[p.ID] = true
}

// RequestReconCommand adjudicates a reliable T26 Recon Air Drone request.
func (r *Room) RequestReconCommand(playerID uint32, cmd protocol.ReconCommand) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if r.reconCfg == nil {
		return r.reconRejectLocked(p, cmd.Action, "unavailable")
	}
	if err := protocol.ValidateReconCommand(cmd); err != nil {
		return r.reconRejectLocked(p, cmd.Action, "invalid_input")
	}
	if p.Dead || p.Downed {
		return r.reconRejectLocked(p, cmd.Action, "dead")
	}
	if p.RidingVehicle != 0 {
		return r.reconRejectLocked(p, cmd.Action, "riding")
	}
	switch cmd.Action {
	case protocol.ReconActionDeploy:
		return r.handleDroneDeployLocked(p)
	case protocol.ReconActionControl:
		return r.handleDroneControlLocked(p, cmd)
	case protocol.ReconActionDetonate:
		return r.handleDroneDetonateLocked(p)
	case protocol.ReconActionRecall:
		return r.handleDroneRecallLocked(p)
	default:
		return r.reconRejectLocked(p, cmd.Action, "invalid_action")
	}
}

func (r *Room) reconEquipmentAllowedLocked(p *Player, cfg *recon.AirDroneConfig) bool {
	return r.reconCfg != nil && recon.ClassAllowed(p.ClassID, r.reconCfg.Classes.AirDrone) &&
		p.Loadout.Gadget == cfg.GadgetID
}

func (r *Room) handleDroneDeployLocked(p *Player) error {
	cfg := &r.reconCfg.AirDrone
	if !r.reconEquipmentAllowedLocked(p, cfg) {
		return r.reconRejectLocked(p, protocol.ReconActionDeploy, "invalid_equipment")
	}
	if p.Drone.Cooldown > 1e-9 {
		return r.reconRejectLocked(p, protocol.ReconActionDeploy, "cooldown")
	}
	if p.Drone.UsesRemaining <= 0 {
		return r.reconRejectLocked(p, protocol.ReconActionDeploy, "no_uses")
	}
	active := 0
	for _, d := range r.drones {
		if d.OwnerID == p.ID {
			active++
		}
	}
	if active >= cfg.MaxActivePerPlayer {
		return r.reconRejectLocked(p, protocol.ReconActionDeploy, "limit_reached")
	}
	yaw := p.Move.Yaw
	fx, fz := -math.Sin(yaw), -math.Cos(yaw)
	x := p.Move.Pos[0] + fx*1.0
	z := p.Move.Pos[2] + fz*1.0
	limit := r.world.PlayableSize()/2 - cfg.CollisionRadius
	if math.Abs(x) > limit || math.Abs(z) > limit {
		return r.reconRejectLocked(p, protocol.ReconActionDeploy, "out_of_bounds")
	}
	ground := r.world.HeightAt(x, z)
	y := math.Max(ground+cfg.MinAltitude, p.Move.Pos[1]+0.5)
	if y > ground+cfg.MaxAltitude {
		y = ground + cfg.MaxAltitude
	}
	r.nextDroneID++
	if r.nextDroneID == 0 {
		r.nextDroneID = 1
	}
	scanTicks := uint32(math.Ceil(cfg.ScanIntervalSeconds * float64(r.cfg.TickRate)))
	if scanTicks < 1 {
		scanTicks = 1
	}
	lifeTicks := uint32(math.Ceil(cfg.LifetimeSeconds * float64(r.cfg.TickRate)))
	if lifeTicks < 1 {
		lifeTicks = 1
	}
	d := &droneEntry{
		ID: r.nextDroneID, OwnerID: p.ID, Team: p.Team,
		Pos: mapbake.Vec3{x, y, z}, Yaw: yaw, TargetYaw: yaw,
		Health: cfg.Health, MaxHealth: cfg.Health,
		ExpireTick: r.tick + lifeTicks, NextScanTick: r.tick + scanTicks,
	}
	r.drones = append(r.drones, d)
	p.Drone.UsesRemaining--
	p.Drone.Cooldown = cfg.CooldownSeconds
	r.acceptReconLocked(p)
	r.reconForceAll = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventDroneDeployed, Tick: r.tick, ActorID: p.ID, TargetID: d.ID,
		Text: d.Kind(), Param1: uint32(d.Health), Param2: uint32(d.Team),
		Value: cfg.LifetimeSeconds, PosX: d.Pos[0], PosY: d.Pos[1], PosZ: d.Pos[2],
	})
	return nil
}

func (d *droneEntry) Kind() string { return "air_drone" }

func (r *Room) handleDroneControlLocked(p *Player, cmd protocol.ReconCommand) error {
	if !r.reconEquipmentAllowedLocked(p, &r.reconCfg.AirDrone) {
		return r.reconRejectLocked(p, cmd.Action, "invalid_equipment")
	}
	d := r.findDroneByOwnerLocked(p.ID)
	if d == nil {
		return r.reconRejectLocked(p, cmd.Action, "no_drone")
	}
	d.ControlMoveX = cmd.MoveX
	d.ControlMoveZ = cmd.MoveZ
	d.ControlVert = cmd.Vertical
	d.TargetYaw = cmd.Yaw
	d.LastControlTick = r.tick
	r.acceptReconLocked(p)
	return nil
}

func (r *Room) handleDroneDetonateLocked(p *Player) error {
	cfg := &r.reconCfg.AirDrone
	if !r.reconEquipmentAllowedLocked(p, cfg) {
		return r.reconRejectLocked(p, protocol.ReconActionDetonate, "invalid_equipment")
	}
	if !cfg.DetonateEnabled {
		return r.reconRejectLocked(p, protocol.ReconActionDetonate, "disabled")
	}
	d := r.findDroneByOwnerLocked(p.ID)
	if d == nil {
		return r.reconRejectLocked(p, protocol.ReconActionDetonate, "no_drone")
	}
	r.detonateDroneLocked(d, "detonate")
	r.acceptReconLocked(p)
	return nil
}

func (r *Room) handleDroneRecallLocked(p *Player) error {
	if !r.reconEquipmentAllowedLocked(p, &r.reconCfg.AirDrone) {
		return r.reconRejectLocked(p, protocol.ReconActionRecall, "invalid_equipment")
	}
	d := r.findDroneByOwnerLocked(p.ID)
	if d == nil {
		return r.reconRejectLocked(p, protocol.ReconActionRecall, "no_drone")
	}
	r.removeDroneLocked(d, "recalled")
	r.acceptReconLocked(p)
	return nil
}

func (r *Room) detonateDroneLocked(d *droneEntry, reason string) {
	if d == nil {
		return
	}
	cfg := &r.reconCfg.AirDrone
	center := d.Pos
	r.removeDroneLocked(d, reason)
	playerParams := destruction.ExplosionParams{Radius: cfg.DetonateRadius, Damage: cfg.DetonateDamage}
	vehicleParams := destruction.ExplosionParams{Radius: cfg.DetonateRadius, Damage: cfg.DetonateVehicleDamage}
	if r.destruction != nil {
		r.applyExplosionCoreLocked(center, playerParams, &vehicleParams, d.OwnerID)
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventDroneDetonated, Tick: r.tick, ActorID: d.OwnerID, TargetID: d.ID,
		Text: reason, Param1: uint32(math.Round(cfg.DetonateRadius)), Value: cfg.DetonateDamage,
		PosX: center[0], PosY: center[1], PosZ: center[2],
	})
	r.reconForceAll = true
}

func (r *Room) removeDroneLocked(d *droneEntry, reason string) {
	if d == nil {
		return
	}
	idx := -1
	for i, cur := range r.drones {
		if cur == d {
			idx = i
			break
		}
	}
	if idx < 0 {
		return
	}
	r.drones = append(r.drones[:idx], r.drones[idx+1:]...)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventDroneRemoved, Tick: r.tick, ActorID: d.OwnerID, TargetID: d.ID,
		Text: reason, PosX: d.Pos[0], PosY: d.Pos[1], PosZ: d.Pos[2],
	})
	r.reconForceAll = true
	r.reconDirty[d.OwnerID] = true
}

func (r *Room) removeDronesOwnedByLocked(ownerID uint32, reason string) {
	for _, d := range r.sortedDronesLocked() {
		if d.OwnerID == ownerID {
			r.removeDroneLocked(d, reason)
		}
	}
}

func (r *Room) resetReconLocked() {
	for _, d := range r.sortedDronesLocked() {
		r.removeDroneLocked(d, "reset")
	}
	r.drones = nil
	r.nextDroneID = 0
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder {
			continue
		}
		r.initPlayerReconLocked(p)
	}
	r.reconForceAll = true
}

// stageReconLocked advances Air Drone cooldowns, movement, scanning and lifecycle.
func (r *Room) stageReconLocked() {
	if r.reconCfg == nil {
		return
	}
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder {
			continue
		}
		if p.Drone.Cooldown > 0 {
			p.Drone.Cooldown = math.Max(0, p.Drone.Cooldown-r.dt)
		}
		if r.findDroneByOwnerLocked(p.ID) != nil && (p.Dead || p.Downed || p.RidingVehicle != 0) {
			r.removeDronesOwnedByLocked(p.ID, "owner_death")
		}
	}
	cfg := &r.reconCfg.AirDrone
	for _, d := range r.sortedDronesLocked() {
		if r.tick >= d.ExpireTick {
			if cfg.DetonateOnExpire && cfg.DetonateEnabled {
				r.detonateDroneLocked(d, "expired")
			} else {
				r.removeDroneLocked(d, "expired")
			}
			continue
		}
		owner := r.players[d.OwnerID]
		if owner == nil || owner.Dead || owner.Downed || owner.RidingVehicle != 0 {
			r.removeDroneLocked(d, "owner_death")
			continue
		}
		r.stepDroneMovementLocked(d, owner, cfg)
		if cfg.ScanEnabled && r.tick >= d.NextScanTick {
			interval := uint32(math.Ceil(cfg.ScanIntervalSeconds * float64(r.cfg.TickRate)))
			if interval < 1 {
				interval = 1
			}
			d.NextScanTick = r.tick + interval
			r.scanDroneLocked(d, cfg)
		}
	}
}

func (r *Room) stepDroneMovementLocked(d *droneEntry, owner *Player, cfg *recon.AirDroneConfig) {
	// Turn toward desired yaw at bounded rate.
	diff := math.Mod(d.TargetYaw-d.Yaw+math.Pi, 2*math.Pi)
	if diff < 0 {
		diff += 2 * math.Pi
	}
	diff -= math.Pi
	maxTurn := cfg.TurnRateRadPerSec * r.dt
	d.Yaw += clamp(diff, -maxTurn, maxTurn)
	fwd := -d.ControlMoveZ
	fx, fz := -math.Sin(d.Yaw), -math.Cos(d.Yaw)
	rx, rz := math.Cos(d.Yaw), -math.Sin(d.Yaw)
	vx := (fx*fwd + rx*d.ControlMoveX) * cfg.Speed
	vz := (fz*fwd + rz*d.ControlMoveX) * cfg.Speed
	vy := d.ControlVert * cfg.VerticalSpeed
	dx, dy, dz := vx*r.dt, vy*r.dt, vz*r.dt
	playable := r.world.PlayableSize()
	limit := playable/2 - cfg.CollisionRadius
	cand := mapbake.Vec3{
		clamp(d.Pos[0]+dx, -limit, limit),
		d.Pos[1] + dy,
		clamp(d.Pos[2]+dz, -limit, limit),
	}
	// Distance constraint from owner (horizontal).
	ox := cand[0] - owner.Move.Pos[0]
	oz := cand[2] - owner.Move.Pos[2]
	if math.Hypot(ox, oz) > cfg.MaxDistanceFromOwner {
		cand[0] = d.Pos[0]
		cand[2] = d.Pos[2]
	}
	// Collision constrained movement (capsule-like AABB).
	if r.world != nil {
		delta := mapbake.Vec3{cand[0] - d.Pos[0], cand[1] - d.Pos[1], cand[2] - d.Pos[2]}
		if delta[0] != 0 || delta[1] != 0 || delta[2] != 0 {
			// MoveBox has no vertical collision helper; use small step box sweep
			// for horizontal + terrain clamp for vertical.
			hres := r.world.MoveBox(d.Pos, cfg.CollisionRadius, cfg.CollisionHeight,
				mapbake.Vec3{delta[0], 0, delta[2]}, 0.05)
			cand[0] = hres.Position[0]
			cand[2] = hres.Position[2]
		}
		ground := r.world.HeightAt(cand[0], cand[2])
		minY := ground + cfg.MinAltitude
		maxY := ground + cfg.MaxAltitude
		if cand[1] < minY {
			cand[1] = minY
		}
		if cand[1] > maxY {
			cand[1] = maxY
		}
	}
	if cand != d.Pos {
		d.Pos = cand
		r.reconDirty[d.OwnerID] = true
	}
}

func (r *Room) scanDroneLocked(d *droneEntry, cfg *recon.AirDroneConfig) {
	owner := r.players[d.OwnerID]
	if owner == nil {
		return
	}
	type found struct {
		id   uint32
		pos  mapbake.Vec3
		team uint8
		dist float64
	}
	var hits []found
	for _, other := range r.sortedPlayersLocked() {
		if other.placeholder || other.Team == d.Team || other.Dead || other.Downed {
			continue
		}
		center := mapbake.Vec3{other.Move.Pos[0], other.Move.Pos[1] + r.cfg.Move.Height*0.5, other.Move.Pos[2]}
		dist := distance3(center, d.Pos)
		if dist <= cfg.ScanRadius+1e-9 {
			hits = append(hits, found{id: other.ID, pos: other.Move.Pos, team: other.Team, dist: dist})
		}
	}
	sort.Slice(hits, func(i, j int) bool {
		if hits[i].dist == hits[j].dist {
			return hits[i].id < hits[j].id
		}
		return hits[i].dist < hits[j].dist
	})
	if len(hits) > cfg.ScanMaxTargets {
		hits = hits[:cfg.ScanMaxTargets]
	}
	det := make([]protocol.DroneDetectionState, 0, len(hits))
	for _, h := range hits {
		st := protocol.DroneDetectionState{
			PlayerID: h.id, Team: uint32(h.team),
			PosX: h.pos[0], PosY: h.pos[1], PosZ: h.pos[2],
			Distance: h.dist, LastSeenTick: r.tick,
		}
		det = append(det, st)
		if cfg.AutoMark {
			r.autoMarkDroneTargetLocked(owner, h.pos)
		}
		ev := protocol.Event{
			Kind: protocol.EventDroneDetected, Tick: r.tick, ActorID: d.OwnerID, TargetID: h.id,
			Text: "air_drone", Param1: uint32(d.ID), Value: h.dist,
			PosX: h.pos[0], PosY: h.pos[1], PosZ: h.pos[2],
		}
		// Reporting is team-only: owner and teammates receive the detection,
		// enemies never receive recon intel (and never see auto markers).
		for _, listener := range r.sortedOutboundPlayersLocked() {
			if listener.Team == d.Team {
				r.queueDirectEventLocked(listener.ID, ev)
			}
		}
	}
	if len(det) > 0 || len(d.Detected) != len(det) {
		d.Detected = det
		r.reconForceAll = true
		r.reconDirty[d.OwnerID] = true
		for _, p := range r.sortedOutboundPlayersLocked() {
			if p.Team == d.Team {
				r.reconDirty[p.ID] = true
			}
		}
	}
}

// autoMarkDroneTargetLocked creates or refreshes a Recon-enhanced team marker
// at the detected enemy position.
func (r *Room) autoMarkDroneTargetLocked(owner *Player, pos mapbake.Vec3) {
	if owner == nil {
		return
	}
	bonusCfg, isRecon := r.reconMarkerBonusLocked(owner)
	ttl := r.markerTTLTicksForLocked(owner)
	bonus := isRecon && bonusCfg.TTLMultiplier > 0
	// Refresh a nearby existing auto marker owned by this Recon (avoid marker spam).
	for _, m := range r.markers {
		if m.OwnerID != owner.ID || m.Team != owner.Team || m.Type != protocol.MarkerTypeEnemy {
			continue
		}
		dx, dz := m.Pos[0]-pos[0], m.Pos[2]-pos[2]
		if math.Hypot(dx, dz) <= 1.5 {
			m.Pos = [3]float64{pos[0], pos[1], pos[2]}
			m.ExpireTick = r.tick + ttl
			m.Bonus = bonus
			r.markerDirty = true
			return
		}
	}
	// Respect per-player cap; never overwrite the player's manual markers.
	owned := 0
	for _, m := range r.markers {
		if m.OwnerID == owner.ID {
			owned++
		}
	}
	maxPer := r.cfg.Marker.MaxPerPlayer
	if isRecon && bonusCfg.MaxPerPlayer > 0 {
		maxPer = bonusCfg.MaxPerPlayer
	}
	if owned >= maxPer {
		return
	}
	if len(r.markers) >= r.cfg.Marker.MaxActive {
		return
	}
	var squadID string
	if sq, ok := r.squad.SquadOf(owner.ID); ok {
		squadID = sq.ID
	}
	r.nextMarkerID++
	if r.nextMarkerID == 0 {
		r.nextMarkerID = 1
	}
	r.markers = append(r.markers, &Marker{
		ID: r.nextMarkerID, OwnerID: owner.ID, Team: owner.Team, SquadID: squadID,
		Type: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam,
		Pos: [3]float64{pos[0], pos[1], pos[2]}, Yaw: 0,
		CreatedTick: r.tick, ExpireTick: r.tick + ttl, Bonus: bonus,
	})
	r.markerDirty = true
}

func (r *Room) reconMarkerBonusLocked(p *Player) (recon.MarkerBonusConfig, bool) {
	if r.reconCfg == nil || p == nil {
		return recon.MarkerBonusConfig{}, false
	}
	if !recon.ClassAllowed(p.ClassID, r.reconCfg.Classes.MarkerBonus) {
		return recon.MarkerBonusConfig{}, false
	}
	return r.reconCfg.MarkerBonus, true
}

func (r *Room) markerTTLTicksForLocked(p *Player) uint32 {
	mult := 1.0
	if bonus, ok := r.reconMarkerBonusLocked(p); ok && bonus.TTLMultiplier > 0 {
		mult = bonus.TTLMultiplier
	}
	ticks := r.cfg.Marker.TTLSeconds * mult * float64(r.cfg.TickRate)
	if ticks < 1 {
		return 1
	}
	return uint32(math.Ceil(ticks))
}

func (r *Room) droneStateLocked(d *droneEntry) protocol.DroneState {
	state := protocol.DroneState{
		ID: d.ID, OwnerID: d.OwnerID, Team: uint32(d.Team),
		PosX: d.Pos[0], PosY: d.Pos[1], PosZ: d.Pos[2], Yaw: d.Yaw,
		Health: uint32(maxInt(d.Health, 0)), MaxHealth: uint32(maxInt(d.MaxHealth, 0)),
	}
	if d.ExpireTick > r.tick && r.cfg.TickRate > 0 {
		state.ExpireMs = uint32(math.Ceil(float64(d.ExpireTick-r.tick) / float64(r.cfg.TickRate) * 1000))
	}
	state.Detected = append([]protocol.DroneDetectionState(nil), d.Detected...)
	if state.Detected == nil {
		state.Detected = []protocol.DroneDetectionState{}
	}
	return state
}

func (r *Room) reconStateLocked(p *Player) protocol.ReconState {
	st := protocol.ReconState{
		Accepted: true,
		ClassID:  p.ClassID,
		Detected: []protocol.DroneDetectionState{},
		Drones:   []protocol.DroneState{},
	}
	if r.reconCfg != nil {
		cfg := &r.reconCfg.AirDrone
		st.DroneCooldown = math.Max(0, p.Drone.Cooldown)
		st.DroneUses = uint32(maxInt(p.Drone.UsesRemaining, 0))
		st.DroneMaxUses = uint32(maxInt(cfg.MaxDeployments, 0))
		st.DroneMaxActive = uint32(maxInt(cfg.MaxActivePerPlayer, 0))
		st.DroneScanRadius = cfg.ScanRadius
		st.DroneScanEnabled = cfg.ScanEnabled
		st.DroneDetonateEnabled = cfg.DetonateEnabled
		st.DroneAutoMark = cfg.AutoMark
		if own := r.findDroneByOwnerLocked(p.ID); own != nil {
			st.DroneActive = true
			st.DroneID = own.ID
			st.DroneX, st.DroneY, st.DroneZ = own.Pos[0], own.Pos[1], own.Pos[2]
			st.DroneYaw = own.Yaw
			st.DroneHealth = uint32(maxInt(own.Health, 0))
			st.DroneMaxHealth = uint32(maxInt(own.MaxHealth, 0))
			if own.ExpireTick > r.tick && r.cfg.TickRate > 0 {
				st.DroneExpireMs = uint32(math.Ceil(float64(own.ExpireTick-r.tick) / float64(r.cfg.TickRate) * 1000))
			}
			st.Detected = append([]protocol.DroneDetectionState(nil), own.Detected...)
			if st.Detected == nil {
				st.Detected = []protocol.DroneDetectionState{}
			}
		}
		for _, d := range r.sortedDronesLocked() {
			if d.Team == p.Team {
				st.Drones = append(st.Drones, r.droneStateLocked(d))
			}
		}
		if bonus, ok := r.reconMarkerBonusLocked(p); ok {
			st.MarkerBonus = true
			st.MarkerTTLMultiplier = bonus.TTLMultiplier
			st.MarkerCooldownMultiplier = bonus.CooldownMultiplier
			st.MarkerMaxPerPlayer = uint32(maxInt(bonus.MaxPerPlayer, 0))
			st.MarkerRangeMultiplier = bonus.RangeMultiplier
		}
	}
	if reason, rejected := r.reconRejected[p.ID]; rejected {
		st.Accepted = false
		st.Reason = reason
	}
	return st
}

// ReconStateForPlayer returns the personalized T26 recon state.
func (r *Room) ReconStateForPlayer(playerID uint32) (protocol.ReconState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.ReconState{}, false
	}
	return r.reconStateLocked(p), true
}

// ReconRejectCounts returns audited recon rejection counters by reason.
func (r *Room) ReconRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.reconRejectCounts))
	for k, v := range r.reconRejectCounts {
		out[k] = v
	}
	return out
}

// ReconRejectLog returns the bounded recent recon rejection audit log.
func (r *Room) ReconRejectLog() []ReconRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ReconRejectRecord(nil), r.reconRejectLog...)
}

func (r *Room) appendReconFramesLocked(frames []Outbound, real []*Player) []Outbound {
	if r.reconCfg == nil || len(real) == 0 {
		return frames
	}
	const interval uint32 = 6
	periodic := r.tick%interval == 0
	force := r.reconForceAll
	for _, p := range real {
		if !periodic && !force && !r.reconDirty[p.ID] {
			continue
		}
		frames = append(frames, Outbound{
			PlayerID: p.ID,
			Data:     protocol.EncodeReconState(r.reconStateLocked(p)),
			Reliable: true,
		})
		delete(r.reconDirty, p.ID)
	}
	r.reconForceAll = false
	return frames
}

func (r *Room) reconDigestLocked(h interface{ Write([]byte) (int, error) },
	writeU32 func(uint32), writeF64 func(float64)) {
	writeU32(uint32(len(r.drones)))
	for _, d := range r.sortedDronesLocked() {
		writeU32(d.ID)
		writeU32(d.OwnerID)
		h.Write([]byte{d.Team})
		for k := 0; k < 3; k++ {
			writeF64(d.Pos[k])
		}
		writeF64(d.Yaw)
		writeU32(uint32(d.Health))
		writeU32(uint32(d.MaxHealth))
		writeU32(d.ExpireTick)
		writeU32(d.NextScanTick)
		writeF64(d.TargetYaw)
		writeF64(d.ControlMoveX)
		writeF64(d.ControlMoveZ)
		writeF64(d.ControlVert)
		writeU32(d.LastControlTick)
		writeU32(uint32(len(d.Detected)))
		for _, det := range d.Detected {
			writeU32(det.PlayerID)
			writeU32(det.Team)
			writeF64(det.PosX)
			writeF64(det.PosY)
			writeF64(det.PosZ)
			writeF64(det.Distance)
			writeU32(det.LastSeenTick)
		}
	}
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder {
			continue
		}
		writeU32(p.ID)
		writeF64(p.Drone.Cooldown)
		writeU32(uint32(p.Drone.UsesRemaining))
	}
	writeU32(r.nextDroneID)
}

// sniperVehicleDamageLocked implements the T26 Recon sniper/DMR vs L-Armor/
// H-Armor vehicle rule. Sniper damage comes from the weapon's configured
// lightArmorDamage/heavyArmorDamage with optional distance falloff (which
// includes the sniper long-range bonus); DMR uses recon.json overrides
// (default 0). Headshots never apply to vehicles. Final armor/ammo multipliers
// are applied by vehicles.DamageTable through applyVehicleDamageLocked.
func (r *Room) sniperVehicleDamageLocked(weapon *combat.Weapon, v *vehicleEntry, distance float64) (raw float64, ammoType string, matched bool) {
	if weapon == nil || r.reconCfg == nil || v == nil {
		return 0, "", false
	}
	cfg := &r.reconCfg.SniperVehicle
	switch weapon.Category {
	case "sniper":
		raw = weapon.LightArmorDamage
		if v.Def.ArmorClass == vehicles.ArmorHeavy {
			raw = weapon.HeavyArmorDamage
		}
	case "dmr":
		raw = cfg.DMRLightArmorDamage
		if v.Def.ArmorClass == vehicles.ArmorHeavy {
			raw = cfg.DMRHeavyArmorDamage
		}
	default:
		return 0, "", false
	}
	if raw <= 0 {
		return 0, cfg.AmmoType, true
	}
	if cfg.UseFalloff {
		raw *= combat.FalloffMultiplier(weapon, distance)
	}
	return raw, cfg.AmmoType, true
}
