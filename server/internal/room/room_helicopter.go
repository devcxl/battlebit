package room

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

// gunRuntime is the authoritative runtime state of one mounted vehicle gun.
type gunRuntime struct {
	Slot            vehicles.WeaponSlot
	Ammo            int
	Reserve         int
	Heat            float64
	Overheated      bool
	Reloading       bool
	ReloadRemaining float64
	Cooldown        float64
	// T31 turret replicated aim (relative yaw / absolute pitch, radians).
	AimYaw   float64
	AimPitch float64
}

// VehicleGunView is a read-only snapshot of one mounted gun for tests/UI.
type VehicleGunView struct {
	Seat       uint32
	Slot       string
	Ammo       int
	Reserve    int
	Heat       float64
	Overheated bool
	Reloading  bool
	Cooldown   float64
	AimYaw     float64
	AimPitch   float64
}

// VehicleRepairResult reports the outcome of a direct/engineer repair call.
type VehicleRepairResult struct {
	VehicleID uint32
	Health    int
	MaxHealth int
	Repaired  int
	Source    string
}

func (e *vehicleEntry) initGuns() {
	e.Guns = make([]gunRuntime, 0, len(e.Def.WeaponSlots))
	for _, slot := range e.Def.WeaponSlots {
		e.Guns = append(e.Guns, gunRuntime{
			Slot:    slot,
			Ammo:    slot.Gun.MagazineSize,
			Reserve: slot.Gun.ReserveAmmo,
		})
	}
}

func (e *vehicleEntry) resetGuns() {
	for i := range e.Guns {
		e.Guns[i].Ammo = e.Guns[i].Slot.Gun.MagazineSize
		e.Guns[i].Reserve = e.Guns[i].Slot.Gun.ReserveAmmo
		e.Guns[i].Heat = 0
		e.Guns[i].Overheated = false
		e.Guns[i].Reloading = false
		e.Guns[i].ReloadRemaining = 0
		e.Guns[i].Cooldown = 0
	}
	e.RepairAccum = 0
	e.ResupplyAccum = 0
}

func (v *vehicleEntry) gunBySeat(seat int) *gunRuntime {
	for i := range v.Guns {
		if v.Guns[i].Slot.Seat == seat {
			return &v.Guns[i]
		}
	}
	return nil
}

func (v *vehicleEntry) gunViewList() []VehicleGunView {
	out := make([]VehicleGunView, 0, len(v.Guns))
	for _, g := range v.Guns {
		out = append(out, VehicleGunView{
			Seat:       uint32(g.Slot.Seat),
			Slot:       g.Slot.Name,
			Ammo:       g.Ammo,
			Reserve:    g.Reserve,
			Heat:       g.Heat,
			Overheated: g.Overheated,
			Reloading:  g.Reloading,
			Cooldown:   g.Cooldown,
			AimYaw:     g.AimYaw,
			AimPitch:   g.AimPitch,
		})
	}
	return out
}

func (v *vehicleEntry) protocolWeaponStates() []protocol.VehicleWeaponState {
	out := make([]protocol.VehicleWeaponState, 0, len(v.Guns))
	for _, g := range v.Guns {
		out = append(out, protocol.VehicleWeaponState{
			Seat:       uint32(g.Slot.Seat),
			Slot:       g.Slot.Name,
			Ammo:       uint32(maxInt(g.Ammo, 0)),
			Reserve:    uint32(maxInt(g.Reserve, 0)),
			Heat:       g.Heat,
			Overheated: g.Overheated,
			Reloading:  g.Reloading,
			Cooldown:   g.Cooldown,
			AimYaw:     g.AimYaw,
			AimPitch:   g.AimPitch,
		})
	}
	return out
}

// controlInputFor returns the recent real control input within the hold
// window, or the current input if a fresh one arrived.
func (r *Room) controlInputFor(p *Player) protocol.ClientInput {
	hold := r.cfg.Vehicles.InputHoldTicks
	if p.lastControlTick != 0 && r.tick-p.lastControlTick <= hold {
		return p.lastControlInput
	}
	return p.currentInput
}

func (r *Room) mountOriginLocked(v *vehicleEntry, g *gunRuntime) mapbake.Vec3 {
	seat, ok := v.Def.SeatByIndex(g.Slot.Seat)
	if !ok {
		return v.State.Pos
	}
	off := seat.Offset
	if g.Slot.Mounted == "turret" {
		// T31 turret muzzle sits on the vehicle centerline above the hull.
		off = [3]float64{0, seat.Offset[1] + 0.5, seat.Offset[2]}
		return vehicles.LocalPointToWorld(off, v.State.Pos, v.State.Yaw)
	}
	// Outward muzzle offset from the door seat (left mount -X, right mount +X).
	if g.Slot.MountYawOffset > 0 {
		off[0] -= 0.6
	} else if g.Slot.MountYawOffset < 0 {
		off[0] += 0.6
	}
	off[1] += 0.4
	return vehicles.LocalPointToWorld(off, v.State.Pos, v.State.Yaw)
}

func (r *Room) gunAim(v *vehicleEntry, g *gunRuntime, ctrl protocol.ClientInput) (float64, float64) {
	aimYaw, _ := vehicles.ClampAimYaw(ctrl.Yaw, v.State.Yaw, g.Slot.MountYawOffset, g.Slot.Gun.AimArc)
	aimPitch := vehicles.ClampAimPitch(ctrl.Pitch, g.Slot.Gun.PitchMin, g.Slot.Gun.PitchMax)
	return aimYaw, aimPitch
}

func gunCombatWeapon(slot vehicles.WeaponSlot) *combat.Weapon {
	g := slot.Gun
	falloff := make([]combat.FalloffPoint, 0, len(g.Falloff))
	for _, pt := range g.Falloff {
		falloff = append(falloff, combat.FalloffPoint{Distance: pt.Distance, Multiplier: pt.Multiplier})
	}
	return &combat.Weapon{
		ID:                    slot.Name,
		NumericID:             g.NumericID,
		Name:                  slot.Name,
		Category:              "lmg",
		Slot:                  "vehicle",
		AudioSlot:             "vehicle_weapon",
		Damage:                g.Damage,
		FireRate:              g.FireRate,
		MagazineSize:          g.MagazineSize,
		ReserveAmmo:           g.ReserveAmmo,
		ReloadTime:            g.ReloadTime,
		MuzzleVelocity:        g.MuzzleVelocity,
		Lifetime:              g.Lifetime,
		MaxRange:              g.MaxRange,
		Gravity:               g.Gravity,
		Spread:                combat.Spread{Hip: g.Spread, ADS: g.Spread},
		ArmorDamageMultiplier: g.ArmorDamageMultiplier,
		HeadshotMultiplier:    g.HeadshotMultiplier,
		SoundSpread:           1,
		Falloff:               falloff,
	}
}

// stageVehicleGunsLocked updates M134 cooldowns/heat/reloads and processes
// gunner input (ButtonFire held for automatic fire, ButtonReload edge).
func (r *Room) stageVehicleGunsLocked(v *vehicleEntry) {
	for i := range v.Guns {
		g := &v.Guns[i]
		cfg := g.Slot.Gun
		if g.Cooldown > 0 {
			g.Cooldown = math.Max(0, g.Cooldown-r.dt)
		}
		if g.Heat > 0 {
			g.Heat = math.Max(0, g.Heat-cfg.CoolRate*r.dt)
		}
		if g.Overheated && g.Heat <= cfg.OverheatRecover {
			g.Overheated = false
			r.forceVehiclesState = true
		}
		if g.Reloading {
			g.ReloadRemaining -= r.dt
			if g.ReloadRemaining <= 0 {
				r.finishReloadGunLocked(v, g)
			}
		}
		if g.Slot.Seat < 0 || g.Slot.Seat >= len(v.Seats) {
			continue
		}
		gunnerID := v.Seats[g.Slot.Seat]
		if gunnerID == 0 {
			continue
		}
		p, ok := r.players[gunnerID]
		if !ok || p.Dead || p.RidingVehicle != v.ID {
			continue
		}
		ctrl := r.controlInputFor(p)
		aimYaw, aimPitch := r.gunAim(v, g, ctrl)
		g.AimYaw = wrapAngle(aimYaw - v.State.Yaw)
		g.AimPitch = aimPitch
		prev := p.lastGunButtons
		p.lastGunButtons = ctrl.Buttons
		if ctrl.Buttons&protocol.ButtonReload != 0 && prev&protocol.ButtonReload == 0 {
			if reason := r.startReloadGunLocked(v, g, p); reason != "" {
				r.auditGunRejectLocked(p.ID, v, g, protocol.VehicleActionGunReload, reason)
			}
		}
		if ctrl.Buttons&protocol.ButtonFire != 0 {
			_, reason := r.fireGunAttemptLocked(v, g, p, ctrl, true)
			if reason != "" && prev&protocol.ButtonFire == 0 {
				r.auditGunRejectLocked(p.ID, v, g, protocol.VehicleActionGunFire, reason)
			}
		}
	}
}

func (r *Room) auditGunRejectLocked(playerID uint32, v *vehicleEntry, g *gunRuntime, action uint32, reason string) {
	_ = r.recordVehicleRejectLocked(playerID, protocol.VehicleCommand{
		Action:    action,
		VehicleID: v.ID,
		Seat:      uint32(g.Slot.Seat),
	}, reason)
}

// fireGunAttemptLocked validates and fires one mounted gun shot. When
// silentCooldown is true (held trigger input) a fire-rate cooldown returns
// false with an empty reason so it is not audited every tick.
func (r *Room) fireGunAttemptLocked(v *vehicleEntry, g *gunRuntime, p *Player, ctrl protocol.ClientInput, silentCooldown bool) (bool, string) {
	if v == nil || !v.Alive {
		return false, "destroyed"
	}
	if p == nil || p.Dead {
		return false, "dead"
	}
	if p.RidingVehicle != v.ID || int(p.VehicleSeat) != g.Slot.Seat {
		return false, "not_gunner"
	}
	if g.Reloading {
		return false, "gun_reloading"
	}
	if g.Overheated {
		return false, "gun_overheated"
	}
	if g.Cooldown > 0 {
		if silentCooldown {
			return false, ""
		}
		return false, "gun_cooldown"
	}
	if g.Ammo <= 0 {
		return false, "gun_no_ammo"
	}
	cfg := g.Slot.Gun
	aimYaw, aimPitch := r.gunAim(v, g, ctrl)
	// Always consume the same RNG draws for deterministic replay.
	yawJitter := (r.rng.float64()*2 - 1) * cfg.Spread
	pitchJitter := (r.rng.float64()*2 - 1) * cfg.Spread
	dir := combat.AimDirection(aimYaw+yawJitter, vehicles.ClampAimPitch(aimPitch+pitchJitter, cfg.PitchMin, cfg.PitchMax))
	origin := r.mountOriginLocked(v, g)
	w := gunCombatWeapon(g.Slot)
	r.nextProjectileID++
	proj := combat.NewProjectile(r.nextProjectileID, p.ID, p.Team, w, origin, dir)
	if proj == nil {
		return false, "gun_failed"
	}
	if cfg.ExplosionRadius > 0 {
		proj.ExplosionRadius = cfg.ExplosionRadius
		proj.ExplosionDamage = cfg.ExplosionDamage
		proj.VehicleDamage = cfg.VehicleDamage
		proj.VehicleAmmoType = cfg.VehicleAmmoType
		proj.SourceVehicleID = v.ID
		proj.SourceSeat = uint32(g.Slot.Seat)
		proj.SourceSlot = g.Slot.Name
	}
	// Capture enemy player poses (lag-compensated) and enemy vehicle AABBs.
	rtt := r.combatCfg.DefaultRTTMs
	if p.rttSet {
		rtt = p.rttMs
	}
	rewind := combat.RewindTicks(rtt, r.combatCfg.MaxRewindMs, float64(r.cfg.TickRate))
	targetTick := uint32(0)
	if r.tick > rewind {
		targetTick = r.tick - rewind
	}
	for _, other := range r.sortedPlayersLocked() {
		if other.placeholder || other.ID == p.ID || other.Team == p.Team || other.Dead {
			continue
		}
		pos := other.Move.Pos
		if sample, ok := other.history.AtTick(targetTick); ok {
			pos = sample
		}
		proj.TargetPoses[other.ID] = combat.TargetPose{
			ID: other.ID, Team: other.Team, Pos: pos,
			Radius: r.cfg.Move.Radius, Height: r.cfg.Move.Height,
		}
	}
	proj.VehicleTargets = make(map[uint32]combat.TargetPose)
	for _, ov := range r.sortedVehiclesLocked() {
		if !ov.Alive || ov.ID == v.ID || ov.Team == p.Team {
			continue
		}
		halfW := ov.Def.Physics.CollisionHalfWidth
		h := ov.Def.Physics.CollisionHeight
		proj.VehicleTargets[ov.ID] = combat.TargetPose{
			ID: ov.ID, Team: ov.Team,
			Pos:    mapbake.Vec3{ov.State.Pos[0], ov.State.Pos[1], ov.State.Pos[2]},
			Radius: halfW, Height: h,
		}
	}
	r.projectiles = append(r.projectiles, proj)
	r.totalShots++
	g.Ammo--
	g.Cooldown = 1 / cfg.FireRate
	if cfg.HeatPerShot > 0 {
		g.Heat += cfg.HeatPerShot
		if cfg.MaxHeat > 0 && g.Heat >= cfg.MaxHeat {
			g.Heat = cfg.MaxHeat
			if !g.Overheated {
				g.Overheated = true
				r.forceVehiclesState = true
			}
		}
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleGunFired,
		Tick:     r.tick,
		ActorID:  p.ID,
		TargetID: v.ID,
		Text:     g.Slot.Name,
		Param1:   uint32(g.Slot.Seat),
		Param2:   uint32(g.Ammo),
		Value:    cfg.MuzzleVelocity,
		PosX:     origin[0],
		PosY:     origin[1],
		PosZ:     origin[2],
		DirX:     dir[0],
		DirY:     dir[1],
		DirZ:     dir[2],
	})
	return true, ""
}

func (r *Room) startReloadGunLocked(v *vehicleEntry, g *gunRuntime, p *Player) string {
	if v == nil || !v.Alive {
		return "destroyed"
	}
	if p == nil || p.Dead {
		return "dead"
	}
	if p.RidingVehicle != v.ID || int(p.VehicleSeat) != g.Slot.Seat {
		return "not_gunner"
	}
	if g.Reloading {
		return "gun_reloading"
	}
	if g.Ammo >= g.Slot.Gun.MagazineSize {
		return "reload_full_mag"
	}
	if g.Reserve <= 0 {
		return "reload_no_reserve"
	}
	g.Reloading = true
	g.ReloadRemaining = g.Slot.Gun.ReloadTime
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleGunReloadStarted,
		Tick:     r.tick,
		ActorID:  p.ID,
		TargetID: v.ID,
		Text:     g.Slot.Name,
		Param1:   uint32(g.Slot.Seat),
		Param2:   uint32(g.Ammo),
		Value:    g.Slot.Gun.ReloadTime,
	})
	r.forceVehiclesState = true
	return ""
}

func (r *Room) finishReloadGunLocked(v *vehicleEntry, g *gunRuntime) {
	need := g.Slot.Gun.MagazineSize - g.Ammo
	take := need
	if take > g.Reserve {
		take = g.Reserve
	}
	if take < 0 {
		take = 0
	}
	g.Ammo += take
	g.Reserve -= take
	g.Reloading = false
	g.ReloadRemaining = 0
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleGunReloadFinished,
		Tick:     r.tick,
		TargetID: v.ID,
		Text:     g.Slot.Name,
		Param1:   uint32(g.Slot.Seat),
		Param2:   uint32(g.Ammo),
		Value:    float64(g.Reserve),
	})
	r.forceVehiclesState = true
}

// RequestVehicleGunAction adjudicates an explicit reliable M134 fire/reload
// request (VehicleActionGunFire / VehicleActionGunReload). Rejections are
// audited and never disconnect.
func (r *Room) RequestVehicleGunAction(playerID uint32, cmd protocol.VehicleCommand) error {
	// Caller holds r.mu.
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	vehicleID := cmd.VehicleID
	if vehicleID == 0 {
		vehicleID = p.RidingVehicle
	}
	if p.RidingVehicle == 0 || vehicleID != p.RidingVehicle {
		return r.recordVehicleRejectLocked(playerID, cmd, "not_in_vehicle")
	}
	v := r.vehicleByID[p.RidingVehicle]
	if v == nil {
		return r.recordVehicleRejectLocked(playerID, cmd, "invalid_vehicle")
	}
	if !v.Alive {
		return r.recordVehicleRejectLocked(playerID, cmd, "destroyed")
	}
	if p.Dead {
		return r.recordVehicleRejectLocked(playerID, cmd, "dead")
	}
	g := v.gunBySeat(int(p.VehicleSeat))
	if g == nil {
		return r.recordVehicleRejectLocked(playerID, cmd, "not_gunner")
	}
	switch cmd.Action {
	case protocol.VehicleActionGunFire:
		ctrl := r.controlInputFor(p)
		if ok, reason := r.fireGunAttemptLocked(v, g, p, ctrl, false); !ok {
			if reason == "" {
				reason = "gun_cooldown"
			}
			return r.recordVehicleRejectLocked(playerID, cmd, reason)
		}
		return nil
	case protocol.VehicleActionGunReload:
		if reason := r.startReloadGunLocked(v, g, p); reason != "" {
			return r.recordVehicleRejectLocked(playerID, cmd, reason)
		}
		return nil
	default:
		return r.recordVehicleRejectLocked(playerID, cmd, "invalid_action")
	}
}

// stageVehicleRepairLocked repairs/resupplies a landed vehicle inside a team
// spawn repair zone after the post-damage delay.
func (r *Room) stageVehicleRepairLocked(v *vehicleEntry) {
	if !v.Alive {
		return
	}
	vc := r.cfg.Vehicles
	delayTicks := uint32(math.Round(vc.RepairDelaySeconds * float64(r.cfg.TickRate)))
	if v.Damaged && r.tick < v.LastDamageTick+delayTicks {
		return
	}
	ground := r.world.HeightAt(v.State.Pos[0], v.State.Pos[2])
	if v.State.Pos[1]-ground > vc.RepairMaxAltitude {
		return
	}
	inZone := false
	margin := vc.RepairStationMargin
	for _, z := range r.world.SpawnZones() {
		if parseVehicleTeam(z.Team) != v.Team {
			continue
		}
		if v.State.Pos[0] >= z.Min[0]-margin && v.State.Pos[0] <= z.Max[0]+margin &&
			v.State.Pos[2] >= z.Min[2]-margin && v.State.Pos[2] <= z.Max[2]+margin {
			inZone = true
			break
		}
	}
	if !inZone {
		return
	}
	changed := false
	if v.Health < v.MaxHealth {
		v.RepairAccum += vc.RepairRate * r.dt
		if v.RepairAccum >= 1 {
			heal := int(v.RepairAccum)
			v.RepairAccum -= float64(heal)
			if v.Health+heal > v.MaxHealth {
				heal = v.MaxHealth - v.Health
			}
			v.Health += heal
			changed = true
		}
	}
	if len(v.Guns) > 0 {
		v.ResupplyAccum += vc.ResupplyRate * r.dt
		rounds := int(v.ResupplyAccum)
		if rounds > 0 {
			v.ResupplyAccum -= float64(rounds)
			for i := range v.Guns {
				if rounds <= 0 {
					break
				}
				g := &v.Guns[i]
				capReserve := g.Slot.Gun.ReserveAmmo
				if g.Reserve < capReserve {
					add := capReserve - g.Reserve
					if add > rounds {
						add = rounds
					}
					g.Reserve += add
					rounds -= add
					changed = true
				}
				if rounds > 0 && g.Ammo < g.Slot.Gun.MagazineSize {
					add := g.Slot.Gun.MagazineSize - g.Ammo
					if add > rounds {
						add = rounds
					}
					g.Ammo += add
					rounds -= add
					changed = true
				}
			}
			if rounds > 0 {
				v.ResupplyAccum += float64(rounds)
				if v.ResupplyAccum > 1e9 {
					v.ResupplyAccum = 1e9
				}
			}
		}
	} else {
		v.ResupplyAccum = 0
	}
	if changed {
		r.forceVehiclesState = true
	}
}

// ApplyVehicleRepair is the generic engineer repair-tool compatible hook:
// repairs an alive vehicle up to MaxHealth, scaling by the engineer class
// passive (1.5x) when the actor has an engineer loadout.
func (r *Room) ApplyVehicleRepair(vehicleID, actorID uint32, rawAmount float64, source string) (VehicleRepairResult, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v := r.vehicleByID[vehicleID]
	if v == nil {
		return VehicleRepairResult{}, false
	}
	res := VehicleRepairResult{VehicleID: v.ID, Health: v.Health, MaxHealth: v.MaxHealth, Source: source}
	if !v.Alive || rawAmount <= 0 || math.IsNaN(rawAmount) || math.IsInf(rawAmount, 0) {
		return res, true
	}
	amount := rawAmount
	if p, ok := r.players[actorID]; ok && p.ClassID == "engineer" {
		amount *= 1.5
	}
	heal := int(math.Round(amount))
	if heal < 1 {
		heal = 1
	}
	if v.Health+heal > v.MaxHealth {
		heal = v.MaxHealth - v.Health
	}
	v.Health += heal
	res.Health = v.Health
	res.Repaired = heal
	r.forceVehiclesState = true
	return res, true
}
