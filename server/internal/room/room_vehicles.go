package room

import (
	"errors"
	"fmt"
	"log"
	"math"
	"sort"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

// ErrVehicleRejected wraps every audited vehicle command rejection.
var ErrVehicleRejected = errors.New("room: vehicle command rejected")

// VehicleRejectRecord is one audited rejected vehicle command.
type VehicleRejectRecord struct {
	Tick      uint32
	PlayerID  uint32
	VehicleID uint32
	Action    uint32
	Seat      uint32
	Reason    string
}

// VehicleRuntime is the authoritative runtime state of one vehicle.
type VehicleRuntime struct {
	ID            uint32
	SpawnID       string
	Def           vehicles.Def
	Team          uint8
	State         vehicles.State
	Health        int
	MaxHealth     int
	Alive         bool
	Seats         []uint32 // seat index -> occupant player id (0 empty)
	RespawnTick   uint32
	CooldownTicks uint32
}

// VehicleView is a read-only snapshot of vehicle state for tests/debug/UI.
type VehicleView struct {
	ID            uint32
	SpawnID       string
	Type          string
	DisplayName   string
	ArmorClass    vehicles.ArmorClass
	Team          uint8
	Pos           mapbake.Vec3
	Yaw           float64
	Speed         float64
	Health        int
	MaxHealth     int
	Alive         bool
	Seats         []uint32
	WeaponSlots   []vehicles.WeaponSlot
	VerticalSpeed float64
	Pitch         float64
	Roll          float64
	Guns          []VehicleGunView
	RespawnTick   uint32
	CooldownTicks uint32
}

// VehicleDamageResult reports the outcome of ApplyVehicleDamage.
type VehicleDamageResult struct {
	VehicleID   uint32
	RawDamage   float64
	FinalDamage int
	Health      int
	MaxHealth   int
	Destroyed   bool
	ArmorClass  vehicles.ArmorClass
	OccupantIDs []uint32
	RespawnTick uint32
}

type vehicleEntry struct {
	ID             uint32
	SpawnID        string
	Def            vehicles.Def
	Team           uint8
	State          vehicles.State
	Health         int
	MaxHealth      int
	Alive          bool
	Seats          []uint32
	RespawnTick    uint32
	CooldownTicks  uint32
	SpawnPos       mapbake.Vec3
	SpawnYaw       float64
	LastDamageTick uint32
	Damaged        bool
	Guns           []gunRuntime
	RepairAccum    float64
	ResupplyAccum  float64
}

func parseVehicleTeam(team string) uint8 {
	switch team {
	case "blue":
		return TeamBlue
	case "red":
		return TeamRed
	default:
		return 0
	}
}

// initVehiclesLocked creates deterministic vehicle instances from the baked
// map vehicleSpawns. Only types marked Implemented spawn in T30 (truck);
// reserved apc/helicopter layouts stay defined for T31/T32.
func (r *Room) initVehiclesLocked() {
	r.vehicleEntries = make([]*vehicleEntry, 0)
	r.vehicleByID = make(map[uint32]*vehicleEntry)
	defs := r.cfg.Vehicles.Definitions()
	spawns := append([]mapbake.VehicleSpawn(nil), r.world.VehicleSpawns()...)
	sort.SliceStable(spawns, func(i, j int) bool { return spawns[i].ID < spawns[j].ID })
	var nextID uint32 = 1
	for _, sp := range spawns {
		def, ok := defs[sp.Vehicle]
		if !ok || !def.Implemented || len(def.Seats) == 0 || def.MaxHealth <= 0 {
			continue
		}
		cooldownSec := sp.CooldownSeconds
		if cooldownSec <= 0 {
			cooldownSec = r.cfg.Vehicles.DefaultCooldownSeconds
		}
		cooldownTicks := uint32(math.Round(float64(cooldownSec) * float64(r.cfg.TickRate)))
		if cooldownTicks < 1 && cooldownSec > 0 {
			cooldownTicks = 1
		}
		pos := mapbake.Vec3{sp.Position[0], r.world.HeightAt(sp.Position[0], sp.Position[2]), sp.Position[2]}
		yaw := sp.YawDeg * math.Pi / 180
		entry := &vehicleEntry{
			ID:            nextID,
			SpawnID:       sp.ID,
			Def:           def,
			Team:          parseVehicleTeam(sp.Team),
			State:         vehicles.State{Pos: pos, Yaw: yaw, Speed: 0},
			Health:        def.MaxHealth,
			MaxHealth:     def.MaxHealth,
			Alive:         true,
			Seats:         make([]uint32, len(def.Seats)),
			CooldownTicks: cooldownTicks,
			SpawnPos:      pos,
			SpawnYaw:      yaw,
		}
		entry.initGuns()
		r.vehicleEntries = append(r.vehicleEntries, entry)
		r.vehicleByID[entry.ID] = entry
		nextID++
	}
	r.vehicleEntries = sortVehicles(r.vehicleEntries)
	if len(r.vehicleEntries) > 0 {
		r.forceVehiclesState = true
	}
}

func sortVehicles(in []*vehicleEntry) []*vehicleEntry {
	sort.Slice(in, func(i, j int) bool { return in[i].ID < in[j].ID })
	return in
}

func (r *Room) sortedVehiclesLocked() []*vehicleEntry {
	out := make([]*vehicleEntry, len(r.vehicleEntries))
	copy(out, r.vehicleEntries)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (r *Room) vehicleStateMessageLocked() protocol.VehiclesState {
	out := protocol.VehiclesState{Tick: r.tick, Vehicles: make([]protocol.VehicleState, 0, len(r.vehicleEntries))}
	for _, v := range r.sortedVehiclesLocked() {
		seats := make([]protocol.VehicleSeat, 0, len(v.Seats))
		for i, playerID := range v.Seats {
			if playerID != 0 {
				seats = append(seats, protocol.VehicleSeat{Seat: uint32(i), PlayerID: playerID})
			}
		}
		out.Vehicles = append(out.Vehicles, protocol.VehicleState{
			ID:            v.ID,
			Type:          v.Def.Type,
			Team:          uint32(v.Team),
			PosX:          v.State.Pos[0],
			PosY:          v.State.Pos[1],
			PosZ:          v.State.Pos[2],
			Yaw:           v.State.Yaw,
			Speed:         v.State.Speed,
			Health:        uint32(maxInt(v.Health, 0)),
			MaxHealth:     uint32(maxInt(v.MaxHealth, 0)),
			Alive:         v.Alive,
			Seats:         seats,
			SeatCount:     uint32(len(v.Seats)),
			VerticalSpeed: v.State.VerticalSpeed,
			Pitch:         v.State.Pitch,
			Roll:          v.State.Roll,
			Weapons:       v.protocolWeaponStates(),
		})
	}
	return out
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func (r *Room) stageVehiclesLocked() {
	for _, v := range r.sortedVehiclesLocked() {
		if !v.Alive {
			if v.RespawnTick != 0 && r.tick >= v.RespawnTick {
				r.respawnVehicleLocked(v)
			}
			continue
		}
		driverSeat := v.Def.DriverSeat()
		var in vehicles.Input
		if driverSeat >= 0 && driverSeat < len(v.Seats) {
			if id := v.Seats[driverSeat]; id != 0 {
				if p, ok := r.players[id]; ok && !p.Dead && p.RidingVehicle == v.ID {
					ctrl := r.controlInputFor(p)
					in.Throttle = -ctrl.MoveZ
					in.Steer = ctrl.MoveX
					in.Brake = ctrl.Buttons&protocol.ButtonJump != 0
					in.Ascend = ctrl.Buttons&protocol.ButtonJump != 0
					in.Descend = ctrl.Buttons&protocol.ButtonCrouch != 0
				} else {
					in.Brake = true
				}
			} else {
				// Unattended vehicles keep their parking brake applied so
				// slope gravity does not make them roll away deterministically.
				in.Brake = true
			}
		}
		vehicles.Step(r.world, &v.Def, &v.State, in, r.dt)
		// Keep occupants glued to their authoritative seats.
		for seat, id := range v.Seats {
			if id == 0 {
				continue
			}
			p, ok := r.players[id]
			if !ok || p.Dead || p.RidingVehicle != v.ID {
				v.Seats[seat] = 0
				r.forceVehiclesState = true
				continue
			}
			r.syncOccupantPoseLocked(p, v, seat)
		}
		r.stageVehicleGunsLocked(v)
		r.stageVehicleRepairLocked(v)
	}
}

func (r *Room) respawnVehicleLocked(v *vehicleEntry) {
	v.Alive = true
	v.Health = v.MaxHealth
	v.State = vehicles.State{Pos: v.SpawnPos, Yaw: v.SpawnYaw, Speed: 0}
	v.LastDamageTick = 0
	v.Damaged = false
	v.resetGuns()
	for i := range v.Seats {
		v.Seats[i] = 0
	}
	v.RespawnTick = 0
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleSpawned,
		Tick:     r.tick,
		TargetID: v.ID,
		Text:     v.SpawnID,
		Param1:   uint32(len(v.Def.Seats)),
		Param2:   uint32(v.Team),
	})
	r.forceVehiclesState = true
}

func (r *Room) syncOccupantPoseLocked(p *Player, v *vehicleEntry, seat int) {
	seatPos, ok := vehicles.SeatWorldPos(&v.Def, seat, v.State.Pos, v.State.Yaw)
	if !ok {
		seatPos = v.State.Pos
	}
	p.Move.Pos = seatPos
	p.Move.Vel = vehicles.VelocityVector(v.State.Yaw, v.State.Speed)
	p.Move.Vel[1] = v.State.VerticalSpeed
	p.Move.Yaw = v.State.Yaw
	p.Move.Pitch = clamp(p.currentInput.Pitch, -89*math.Pi/180, 89*math.Pi/180)
	if g := v.gunBySeat(seat); g != nil {
		aimYaw, aimPitch := r.gunAim(v, g, r.controlInputFor(p))
		p.Move.Yaw = aimYaw
		p.Move.Pitch = aimPitch
	}
	p.Move.Grounded = true
	p.Move.Sprinting = false
	p.RidingVehicle = v.ID
	p.VehicleSeat = uint32(seat)
	if p.history != nil {
		p.history.Record(r.tick, p.Move.Pos)
	}
}

// safeExitPosLocked picks a standable exit position beside the vehicle using
// the configured map world and collision query.
func (r *Room) safeExitPosLocked(v *vehicleEntry) mapbake.Vec3 {
	rightX, rightZ := vehicles.RightVector(v.State.Yaw)
	fwdX, fwdZ := vehicles.ForwardVector(v.State.Yaw)
	backX, backZ := -fwdX, -fwdZ
	limit := r.world.PlayableSize()/2 - r.cfg.Move.Radius
	candidates := [][2]float64{
		{v.State.Pos[0] + rightX*2.0, v.State.Pos[2] + rightZ*2.0},
		{v.State.Pos[0] - rightX*2.0, v.State.Pos[2] - rightZ*2.0},
		{v.State.Pos[0] + backX*2.8, v.State.Pos[2] + backZ*2.8},
	}
	for _, c := range candidates {
		x := clamp(c[0], -limit, limit)
		z := clamp(c[1], -limit, limit)
		y := r.world.HeightAt(x, z)
		min := mapbake.Vec3{x - r.cfg.Move.Radius, y, z - r.cfg.Move.Radius}
		max := mapbake.Vec3{x + r.cfg.Move.Radius, y + r.cfg.Move.Height, z + r.cfg.Move.Radius}
		if len(r.world.QueryBoxes(min, max)) == 0 {
			return mapbake.Vec3{x, y, z}
		}
	}
	limitPos := clamp(v.State.Pos[0], -limit, limit)
	limitZ := clamp(v.State.Pos[2], -limit, limit)
	return mapbake.Vec3{limitPos, r.world.HeightAt(limitPos, limitZ), limitZ}
}

func (r *Room) removeOccupantLocked(v *vehicleEntry, p *Player, reason string) {
	if p == nil || v == nil {
		return
	}
	seat := p.VehicleSeat
	if int(seat) < len(v.Seats) && v.Seats[seat] == p.ID {
		v.Seats[seat] = 0
	}
	p.RidingVehicle = 0
	p.VehicleSeat = 0
	if reason == "exit" {
		pos := r.safeExitPosLocked(v)
		p.Move.Pos = pos
		p.Move.Vel = mapbake.Vec3{}
		p.Move.Pitch = 0
		p.Move.Grounded = true
		if p.history != nil {
			p.history.Record(r.tick, pos)
		}
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleExited,
		Tick:     r.tick,
		ActorID:  p.ID,
		TargetID: v.ID,
		Param1:   seat,
		Text:     reason,
	})
	r.forceVehiclesState = true
}

// dismountOnDeathLocked clears a dead player's seat and emits an exit event.
func (r *Room) dismountOnDeathLocked(p *Player) {
	if p == nil || p.RidingVehicle == 0 {
		return
	}
	v := r.vehicleByID[p.RidingVehicle]
	seat := p.VehicleSeat
	if v == nil {
		p.RidingVehicle = 0
		p.VehicleSeat = 0
		return
	}
	if int(seat) < len(v.Seats) && v.Seats[seat] == p.ID {
		v.Seats[seat] = 0
	}
	p.RidingVehicle = 0
	p.VehicleSeat = 0
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleExited,
		Tick:     r.tick,
		ActorID:  p.ID,
		TargetID: v.ID,
		Param1:   seat,
		Text:     "dead",
	})
	r.forceVehiclesState = true
}

func (r *Room) recordVehicleRejectLocked(playerID uint32, cmd protocol.VehicleCommand, reason string) error {
	r.vehicleRejectCounts[reason]++
	r.vehicleRejectLog = append(r.vehicleRejectLog, VehicleRejectRecord{
		Tick:      r.tick,
		PlayerID:  playerID,
		VehicleID: cmd.VehicleID,
		Action:    cmd.Action,
		Seat:      cmd.Seat,
		Reason:    reason,
	})
	const maxAudit = 256
	if len(r.vehicleRejectLog) > maxAudit {
		copy(r.vehicleRejectLog, r.vehicleRejectLog[len(r.vehicleRejectLog)-maxAudit:])
		r.vehicleRejectLog = r.vehicleRejectLog[:maxAudit]
	}
	log.Printf("vehicle: rejected player=%d vehicle=%d action=%d seat=%d reason=%s tick=%d",
		playerID, cmd.VehicleID, cmd.Action, cmd.Seat, reason, r.tick)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleDenied,
		Tick:     r.tick,
		ActorID:  playerID,
		TargetID: cmd.VehicleID,
		Text:     reason,
		Param1:   cmd.Seat,
		Param2:   cmd.Action,
	})
	return fmt.Errorf("%w: %s", ErrVehicleRejected, reason)
}

// RequestVehicleCommand adjudicates a reliable enter/exit/switch-seat request.
// Rejections are audited (counts/log/EventVehicleDenied) and never disconnect
// the client.
func (r *Room) RequestVehicleCommand(playerID uint32, cmd protocol.VehicleCommand) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if err := protocol.ValidateVehicleCommand(cmd); err != nil {
		return r.recordVehicleRejectLocked(playerID, cmd, "invalid_action")
	}
	switch cmd.Action {
	case protocol.VehicleActionEnter:
		if p.Dead {
			return r.recordVehicleRejectLocked(playerID, cmd, "dead")
		}
		if p.RidingVehicle != 0 {
			return r.recordVehicleRejectLocked(playerID, cmd, "already_riding")
		}
		v := r.vehicleByID[cmd.VehicleID]
		if v == nil {
			return r.recordVehicleRejectLocked(playerID, cmd, "invalid_vehicle")
		}
		if !v.Alive {
			return r.recordVehicleRejectLocked(playerID, cmd, "destroyed")
		}
		dx := p.Move.Pos[0] - v.State.Pos[0]
		dz := p.Move.Pos[2] - v.State.Pos[2]
		if math.Hypot(dx, dz) > r.cfg.Vehicles.EnterRange {
			return r.recordVehicleRejectLocked(playerID, cmd, "too_far")
		}
		if math.Abs(p.Move.Pos[1]-v.State.Pos[1]) > r.cfg.Vehicles.EnterHeightRange {
			return r.recordVehicleRejectLocked(playerID, cmd, "height_mismatch")
		}
		if r.vehicleAirborneLocked(v) {
			return r.recordVehicleRejectLocked(playerID, cmd, "vehicle_airborne")
		}
		seat, reason := chooseEnterSeat(v, cmd.Seat)
		if reason != "" {
			return r.recordVehicleRejectLocked(playerID, cmd, reason)
		}
		v.Seats[seat] = p.ID
		p.RidingVehicle = v.ID
		p.VehicleSeat = uint32(seat)
		r.syncOccupantPoseLocked(p, v, seat)
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventVehicleEntered,
			Tick:     r.tick,
			ActorID:  p.ID,
			TargetID: v.ID,
			Text:     v.Def.Type,
			Param1:   uint32(seat),
		})
		r.forceVehiclesState = true
		return nil
	case protocol.VehicleActionExit:
		if p.RidingVehicle == 0 {
			return r.recordVehicleRejectLocked(playerID, cmd, "not_in_vehicle")
		}
		v := r.vehicleByID[p.RidingVehicle]
		if v == nil {
			p.RidingVehicle = 0
			p.VehicleSeat = 0
			return r.recordVehicleRejectLocked(playerID, cmd, "invalid_vehicle")
		}
		if r.vehicleAirborneLocked(v) {
			return r.recordVehicleRejectLocked(playerID, cmd, "vehicle_airborne")
		}
		r.removeOccupantLocked(v, p, "exit")
		return nil
	case protocol.VehicleActionSwitchSeat:
		if p.Dead {
			return r.recordVehicleRejectLocked(playerID, cmd, "dead")
		}
		if p.RidingVehicle == 0 {
			return r.recordVehicleRejectLocked(playerID, cmd, "not_in_vehicle")
		}
		if cmd.VehicleID != 0 && cmd.VehicleID != p.RidingVehicle {
			return r.recordVehicleRejectLocked(playerID, cmd, "not_in_vehicle")
		}
		v := r.vehicleByID[p.RidingVehicle]
		if v == nil {
			return r.recordVehicleRejectLocked(playerID, cmd, "invalid_vehicle")
		}
		if !v.Alive {
			return r.recordVehicleRejectLocked(playerID, cmd, "destroyed")
		}
		from := int(p.VehicleSeat)
		target := cmd.Seat
		if target == protocol.SeatAuto {
			next := -1
			for i := range v.Seats {
				if i != from && v.Seats[i] == 0 {
					next = i
					break
				}
			}
			if next < 0 {
				return r.recordVehicleRejectLocked(playerID, cmd, "no_free_seat")
			}
			target = uint32(next)
		}
		if int(target) >= len(v.Seats) {
			return r.recordVehicleRejectLocked(playerID, cmd, "invalid_seat")
		}
		if int(target) == from {
			return r.recordVehicleRejectLocked(playerID, cmd, "same_seat")
		}
		if v.Seats[target] != 0 {
			return r.recordVehicleRejectLocked(playerID, cmd, "seat_occupied")
		}
		if from >= 0 && from < len(v.Seats) {
			v.Seats[from] = 0
		}
		v.Seats[target] = p.ID
		p.VehicleSeat = target
		r.syncOccupantPoseLocked(p, v, int(target))
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventVehicleSeatChanged,
			Tick:     r.tick,
			ActorID:  p.ID,
			TargetID: v.ID,
			Text:     v.Def.Type,
			Param1:   uint32(from),
			Param2:   target,
		})
		r.forceVehiclesState = true
		return nil
	case protocol.VehicleActionGunFire, protocol.VehicleActionGunReload:
		return r.RequestVehicleGunAction(playerID, cmd)
	default:
		return r.recordVehicleRejectLocked(playerID, cmd, "invalid_action")
	}
}

// vehicleAirborneLocked reports whether a flying vehicle is currently above
// the boarding/exit altitude limit (ground vehicles are never airborne).
func (r *Room) vehicleAirborneLocked(v *vehicleEntry) bool {
	if v == nil || !v.Def.Physics.Flight {
		return false
	}
	ground := r.world.HeightAt(v.State.Pos[0], v.State.Pos[2])
	return v.State.Pos[1]-ground > r.cfg.Vehicles.BoardMaxAltitude
}

func chooseEnterSeat(v *vehicleEntry, requested uint32) (int, string) {
	if requested == protocol.SeatAuto {
		for i, occupant := range v.Seats {
			if occupant == 0 {
				return i, ""
			}
		}
		return 0, "vehicle_full"
	}
	if int(requested) >= len(v.Seats) {
		return 0, "invalid_seat"
	}
	if v.Seats[requested] != 0 {
		return 0, "seat_occupied"
	}
	return int(requested), ""
}

// ApplyVehicleDamage is the T30 vehicle damage interface integrated with the
// armor-class model (L-Armor/H-Armor). It uses the "default" ammo type from
// the configured vehicles-damage table, preserving T30 behavior.
func (r *Room) ApplyVehicleDamage(vehicleID, attackerID uint32, rawDamage float64, source string) (VehicleDamageResult, bool) {
	return r.ApplyVehicleDamageTyped(vehicleID, attackerID, rawDamage, "default", source)
}

// ApplyVehicleDamageTyped is the generic T23 L-Armor/H-Armor vehicle damage
// entry point. RPGs, C4, anti-vehicle mines and mounted weapons supply their
// ammo type for the parameterized armor/penetration damage table.
func (r *Room) ApplyVehicleDamageTyped(vehicleID, attackerID uint32, rawDamage float64, ammoType, source string) (VehicleDamageResult, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v := r.vehicleByID[vehicleID]
	if v == nil {
		return VehicleDamageResult{}, false
	}
	return r.applyVehicleDamageLocked(v, attackerID, rawDamage, ammoType, source)
}

func (r *Room) vehicleFinalDamage(rawDamage float64, class vehicles.ArmorClass, ammoType string) int {
	if r.vehicleDamage != nil {
		return r.vehicleDamage.ApplyDamage(vehicles.DamageInput{
			RawDamage: rawDamage, ArmorClass: class, AmmoType: ammoType,
		})
	}
	return vehicles.ApplyArmor(rawDamage, class)
}

func (r *Room) applyVehicleDamageLocked(v *vehicleEntry, attackerID uint32, rawDamage float64, ammoType, source string) (VehicleDamageResult, bool) {
	if v == nil {
		return VehicleDamageResult{}, false
	}
	res := VehicleDamageResult{
		VehicleID:  v.ID,
		RawDamage:  rawDamage,
		Health:     v.Health,
		MaxHealth:  v.MaxHealth,
		ArmorClass: v.Def.ArmorClass,
	}
	if !v.Alive {
		res.Destroyed = true
		res.RespawnTick = v.RespawnTick
		return res, true
	}
	v.LastDamageTick = r.tick
	v.Damaged = true
	final := r.vehicleFinalDamage(rawDamage, v.Def.ArmorClass, ammoType)
	if final > 0 {
		v.Health -= final
		if v.Health < 0 {
			v.Health = 0
		}
	}
	res.FinalDamage = final
	res.Health = v.Health
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleDamaged,
		Tick:     r.tick,
		ActorID:  attackerID,
		TargetID: v.ID,
		Text:     source,
		Value:    float64(final),
		Param1:   uint32(final),
	})
	if v.Health == 0 {
		v.Alive = false
		v.State.Speed = 0
		v.State.VerticalSpeed = 0
		res.Destroyed = true
		ground := r.world.HeightAt(v.State.Pos[0], v.State.Pos[2])
		altitude := v.State.Pos[1] - ground
		occupants := make([]uint32, 0, len(v.Seats))
		for seat, id := range v.Seats {
			if id == 0 {
				continue
			}
			occupants = append(occupants, id)
			if p, ok := r.players[id]; ok {
				if int(p.VehicleSeat) < len(v.Seats) && v.Seats[p.VehicleSeat] == p.ID {
					v.Seats[p.VehicleSeat] = 0
				}
				p.RidingVehicle = 0
				p.VehicleSeat = 0
				r.pendingEvents = append(r.pendingEvents, protocol.Event{
					Kind:     protocol.EventVehicleExited,
					Tick:     r.tick,
					ActorID:  p.ID,
					TargetID: v.ID,
					Param1:   uint32(seat),
					Text:     "destroyed",
				})
				if altitude > 0.5 {
					// Downed airborne occupants fall to the ground below and
					// take deterministic fall damage above the threshold.
					pos := r.safeExitPosLocked(v)
					p.Move.Pos = pos
					p.Move.Vel = mapbake.Vec3{}
					p.Move.Pitch = 0
					p.Move.Grounded = true
					if p.history != nil {
						p.history.Record(r.tick, pos)
					}
					if altitude > r.cfg.Vehicles.FallDamageThreshold && !p.Dead {
						dmg := int(math.Ceil((altitude - r.cfg.Vehicles.FallDamageThreshold) * r.cfg.Vehicles.FallDamagePerMeter))
						if dmg > 0 {
							h := int(p.Health) - dmg
							if h < 0 {
								h = 0
							}
							p.Health = uint8(h)
							r.pendingEvents = append(r.pendingEvents, protocol.Event{
								Kind:     protocol.EventCombatDamage,
								Tick:     r.tick,
								ActorID:  attackerID,
								TargetID: p.ID,
								Param2:   4, // bit2 marks fall damage
								Value:    float64(dmg),
							})
							if h == 0 && !p.Dead {
								p.Dead = true
								p.Weapon.Reloading = false
								p.Weapon.Switching = false
								p.Weapon.ADS = false
								p.Weapon.FireTimer = 0
								r.pendingEvents = append(r.pendingEvents, protocol.Event{
									Kind:     protocol.EventPlayerDied,
									Tick:     r.tick,
									ActorID:  attackerID,
									TargetID: p.ID,
									Param2:   4,
									Value:    float64(dmg),
								})
							}
						}
					}
				}
			}
		}
		sort.Slice(occupants, func(i, j int) bool { return occupants[i] < occupants[j] })
		res.OccupantIDs = occupants
		if v.CooldownTicks > 0 {
			v.RespawnTick = r.tick + v.CooldownTicks
		}
		res.RespawnTick = v.RespawnTick
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventVehicleDestroyed,
			Tick:     r.tick,
			ActorID:  attackerID,
			TargetID: v.ID,
			Text:     source,
			Param1:   uint32(v.MaxHealth),
			Value:    rawDamage,
		})
	}
	r.forceVehiclesState = true
	return res, true
}

// VehicleRejectCounts returns in-memory vehicle failure counts for audits.
func (r *Room) VehicleRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.vehicleRejectCounts))
	for k, v := range r.vehicleRejectCounts {
		out[k] = v
	}
	return out
}

// VehicleRejectLog returns audited rejected vehicle commands.
func (r *Room) VehicleRejectLog() []VehicleRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]VehicleRejectRecord(nil), r.vehicleRejectLog...)
}

// Vehicles returns deterministic read-only views of all room vehicles.
func (r *Room) Vehicles() []VehicleView {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]VehicleView, 0, len(r.vehicleEntries))
	for _, v := range r.sortedVehiclesLocked() {
		out = append(out, VehicleView{
			ID:            v.ID,
			SpawnID:       v.SpawnID,
			Type:          v.Def.Type,
			DisplayName:   v.Def.DisplayName,
			ArmorClass:    v.Def.ArmorClass,
			Team:          v.Team,
			Pos:           v.State.Pos,
			Yaw:           v.State.Yaw,
			Speed:         v.State.Speed,
			Health:        v.Health,
			MaxHealth:     v.MaxHealth,
			Alive:         v.Alive,
			Seats:         append([]uint32(nil), v.Seats...),
			WeaponSlots:   append([]vehicles.WeaponSlot(nil), v.Def.WeaponSlots...),
			VerticalSpeed: v.State.VerticalSpeed,
			Pitch:         v.State.Pitch,
			Roll:          v.State.Roll,
			Guns:          v.gunViewList(),
			RespawnTick:   v.RespawnTick,
			CooldownTicks: v.CooldownTicks,
		})
	}
	return out
}

// VehicleStates returns the encoded-back VehiclesState snapshot for tests.
func (r *Room) VehicleStates() protocol.VehiclesState {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.vehicleStateMessageLocked()
}

// VehicleByID returns one vehicle view.
func (r *Room) VehicleByID(id uint32) (VehicleView, bool) {
	views := r.Vehicles()
	for _, v := range views {
		if v.ID == id {
			return v, true
		}
	}
	return VehicleView{}, false
}

// WorldCheck helper used by vehicle tests to inspect collision safety.
func vehicleOverlapsWorld(world *mapcollision.World, pos mapbake.Vec3, halfWidth, height float64) bool {
	min := mapbake.Vec3{pos[0] - halfWidth, pos[1], pos[2] - halfWidth}
	max := mapbake.Vec3{pos[0] + halfWidth, pos[1] + height, pos[2] + halfWidth}
	return len(world.QueryBoxes(min, max)) > 0
}
