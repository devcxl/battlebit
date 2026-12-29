package room

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// T31 APC + anti-vehicle loop helpers: 25mm explosive shell resolution,
// non-amphibious water blocking and deterministic infantry crushing.

// explodeVehicleShellLocked resolves an explosive shell impact using the
// parameterized L/H-Armor damage table and T21 destruction/explosion curve.
func (r *Room) explodeVehicleShellLocked(proj *combat.Projectile, hit combat.HitResult) {
	if proj == nil {
		return
	}
	center := hit.Point
	if center[0] == 0 && center[1] == 0 && center[2] == 0 {
		center = proj.Pos
	}
	radius := proj.ExplosionRadius
	playerParams := destruction.ExplosionParams{Radius: radius, Damage: proj.ExplosionDamage}
	vehicleParams := destruction.ExplosionParams{Radius: radius, Damage: proj.VehicleDamage}
	ammoType := proj.VehicleAmmoType
	if ammoType == "" {
		ammoType = "default"
	}
	source := proj.SourceSlot
	if source == "" {
		source = proj.WeaponID
	}
	r.applyExplosionCoreTypedLocked(center, playerParams, &vehicleParams, ammoType, proj.OwnerID)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventVehicleShellExploded,
		Tick:     r.tick,
		ActorID:  proj.OwnerID,
		TargetID: proj.SourceVehicleID,
		Text:     source,
		Param1:   proj.SourceSeat,
		Value:    radius,
		PosX:     center[0],
		PosY:     center[1],
		PosZ:     center[2],
	})
}

// waterBlockedLocked reports whether a non-amphibious vehicle at pos would be
// in water below the configured WaterLevel (WaterLevel=0 disables the check;
// current maps have no water volumes).
func (r *Room) waterBlockedLocked(v *vehicleEntry) bool {
	if v == nil || v.Def.Physics.Amphibious {
		return false
	}
	level := r.cfg.Vehicles.WaterLevel
	if level <= 0 {
		return false
	}
	ground := r.world.HeightAt(v.State.Pos[0], v.State.Pos[2])
	return ground < level
}

// stageVehicleCrushLocked applies deterministic roadkill damage to on-foot
// infantry overlapped by a moving ground vehicle (per-victim cooldown).
func (r *Room) stageVehicleCrushLocked(v *vehicleEntry) {
	if v == nil || !v.Alive || v.Def.Physics.Flight {
		return
	}
	vc := r.cfg.Vehicles
	speed := math.Abs(v.State.Speed)
	if speed < vc.CrushMinSpeed {
		return
	}
	playerRadius := r.cfg.Move.Radius
	if playerRadius <= 0 {
		playerRadius = 0.4
	}
	halfWidth := v.Def.Physics.CollisionHalfWidth + vc.CrushPadding + playerRadius
	halfLength := vc.CrushHalfLength + playerRadius
	height := v.Def.Physics.CollisionHeight + 0.5
	cooldownTicks := uint32(math.Round(vc.CrushCooldownSeconds * float64(r.cfg.TickRate)))
	if cooldownTicks < 1 {
		cooldownTicks = 1
	}
	if r.crushCooldowns == nil {
		r.crushCooldowns = make(map[uint32]uint32)
	}
	attackerID := uint32(0)
	if driverSeat := v.Def.DriverSeat(); driverSeat >= 0 && driverSeat < len(v.Seats) {
		attackerID = v.Seats[driverSeat]
	}
	fx, fz := -math.Sin(v.State.Yaw), -math.Cos(v.State.Yaw)
	rx, rz := math.Cos(v.State.Yaw), -math.Sin(v.State.Yaw)
	damage := int(math.Round(vc.CrushBaseDamage + (speed-vc.CrushMinSpeed)*vc.CrushSpeedDamage))
	if damage < 1 {
		damage = 1
	}
	for _, p := range r.sortedRealPlayersLocked() {
		if p.Dead || p.Downed || p.RidingVehicle != 0 || p.ID == attackerID {
			continue
		}
		if p.Team == v.Team && !vc.CrushFriendlyFire {
			continue
		}
		if last, ok := r.crushCooldowns[p.ID]; ok && last != 0 && r.tick-last < cooldownTicks {
			continue
		}
		dx := p.Move.Pos[0] - v.State.Pos[0]
		dz := p.Move.Pos[2] - v.State.Pos[2]
		if math.Abs(p.Move.Pos[1]-v.State.Pos[1]) > height {
			continue
		}
		// Project onto vehicle forward/right axes (local frame).
		localFwd := dx*fx + dz*fz
		localRight := dx*rx + dz*rz
		if math.Abs(localFwd) > halfLength || math.Abs(localRight) > halfWidth {
			continue
		}
		r.crushCooldowns[p.ID] = r.tick
		armor := int(p.Armor)
		absorbed := damage
		if absorbed > armor {
			absorbed = armor
		}
		armor -= absorbed
		total := damage
		health := int(p.Health) - (damage - absorbed)
		if health < 0 {
			health = 0
		}
		p.Armor = uint8(armor)
		p.Health = uint8(health)
		if total > 0 {
			r.markHitAnimLocked(p)
		}
		p.LastCombatTick = r.tick
		if attackerID != 0 {
			if a, ok := r.players[attackerID]; ok {
				a.LastCombatTick = r.tick
			}
		}
		target := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.cfg.Move.Height*0.5, p.Move.Pos[2]}
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventCombatDamage,
			Tick:     r.tick,
			ActorID:  attackerID,
			TargetID: p.ID,
			Param2:   8, // bit3 marks vehicle crush damage
			Value:    float64(total),
			PosX:     target[0],
			PosY:     target[1],
			PosZ:     target[2],
		})
		if health == 0 && !p.Dead && !p.Downed {
			r.enterDownedLocked(p, attackerID, 0, false, float64(total))
		}
	}
}

func wrapAngle(a float64) float64 {
	for a > math.Pi {
		a -= 2 * math.Pi
	}
	for a < -math.Pi {
		a += 2 * math.Pi
	}
	return a
}
