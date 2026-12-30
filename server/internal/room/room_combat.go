package room

import (
	"log"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// RejectRecord is one audited rejected combat action.
type RejectRecord struct {
	Tick     uint32
	PlayerID uint32
	WeaponID string
	Reason   string
}

// CombatPlayerState is a read-only snapshot of a player's authoritative
// combat state (useful for HUD/tests/debug).
type CombatPlayerState struct {
	PlayerID        uint32
	WeaponID        string
	WeaponNumeric   uint32
	ActiveSlot      int
	Ammo            int
	Reserve         int
	Health          uint8
	Armor           uint8
	Dead            bool
	ADS             bool
	Reloading       bool
	Switching       bool
	FireTimer       float64
	ReloadRemaining float64
	SwitchRemaining float64
}

type projectileAudit struct {
	ID        uint64
	OwnerID   uint32
	WeaponID  string
	Pos       mapbake.Vec3
	Vel       mapbake.Vec3
	Life      float64
	Traveled  float64
	MaxRange  float64
	Gravity   float64
	TargetIDs []uint32
}

func combatFlagsLocked(p *Player) uint16 {
	flags := uint16(0)
	if p.Move.Grounded {
		flags |= protocol.AuthorityFlagGrounded
	}
	if p.Move.Sprinting {
		flags |= protocol.AuthorityFlagSprinting
	}
	if p.Dead {
		flags |= protocol.AuthorityFlagDead
	}
	if p.Downed {
		flags |= protocol.AuthorityFlagDowned
	}
	if p.Weapon.ADS {
		flags |= protocol.AuthorityFlagADS
	}
	if p.Weapon.Reloading {
		flags |= protocol.AuthorityFlagReloading
	}
	if p.Weapon.Switching {
		flags |= protocol.AuthorityFlagSwitching
	}
	if p.RidingVehicle != 0 {
		flags |= protocol.AuthorityFlagRiding
	}
	if p.ShieldActive {
		flags |= protocol.AuthorityFlagShield
	}
	if p.Grapple.Active {
		flags |= protocol.AuthorityFlagGrapple
	}
	return flags
}

func (r *Room) recordCombatRejectLocked(playerID uint32, rej combat.Reject) {
	r.totalCombatRejects++
	r.combatRejectCounts[rej.Reason]++
	r.combatRejectLog = append(r.combatRejectLog, RejectRecord{
		Tick:     r.tick,
		PlayerID: playerID,
		WeaponID: rej.WeaponID,
		Reason:   rej.Reason,
	})
	const maxAudit = 256
	if len(r.combatRejectLog) > maxAudit {
		copy(r.combatRejectLog, r.combatRejectLog[len(r.combatRejectLog)-maxAudit:])
		r.combatRejectLog = r.combatRejectLog[:maxAudit]
	}
	log.Printf("combat: rejected player=%d reason=%s weapon=%s tick=%d", playerID, rej.Reason, rej.WeaponID, r.tick)
}

func (r *Room) stageCombatLocked() {
	reg := r.combatCfg.Registry
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder || p.RidingVehicle != 0 {
			// Vehicle occupants use mounted guns (handled in the vehicle stage)
			// and do not fire their personal weapon while seated.
			continue
		}
		alive := !p.Dead && !p.Downed
		buttons := r.stepEngineerToolLocked(p, p.currentInput.Buttons, r.dt, alive)
		if p.ShieldActive && r.specialCfg != nil && r.specialCfg.RiotShield.WeaponsDisabled {
			buttons &^= protocol.ButtonFire | protocol.ButtonReload | protocol.ButtonSwitchWeapon |
				protocol.ButtonWeaponSlot1 | protocol.ButtonWeaponSlot2 | protocol.ButtonADS
		}
		actions, rejects := combat.StepWeapon(reg, r.combatCfg, &p.Weapon, buttons, r.dt, alive)
		for _, rej := range rejects {
			if p.Downed && rej.Reason == combat.RejectDead {
				rej.Reason = combat.RejectDowned
			}
			r.recordCombatRejectLocked(p.ID, rej)
		}
		for _, act := range actions {
			switch act.Kind {
			case combat.ActionFire:
				// Firing ends spawn protection immediately (no free shots).
				p.SpawnProtectUntilTick = 0
				r.markFireAnimLocked(p)
				r.spawnProjectileLocked(p, act)
			case combat.ActionReloadStart:
				r.pendingEvents = append(r.pendingEvents, protocol.Event{
					Kind:    protocol.EventReloadStarted,
					Tick:    r.tick,
					ActorID: p.ID,
					Param1:  act.Weapon.NumericID,
					Param2:  uint32(act.AmmoRemaining),
					Value:   act.ReloadDuration,
				})
			case combat.ActionReloadFinished:
				r.pendingEvents = append(r.pendingEvents, protocol.Event{
					Kind:    protocol.EventReloadFinished,
					Tick:    r.tick,
					ActorID: p.ID,
					Param1:  act.Weapon.NumericID,
					Param2:  uint32(act.AmmoRemaining),
					Value:   float64(act.ReserveRemain),
				})
			case combat.ActionWeaponSwitched:
				r.pendingEvents = append(r.pendingEvents, protocol.Event{
					Kind:    protocol.EventWeaponSwitched,
					Tick:    r.tick,
					ActorID: p.ID,
					Param1:  act.Weapon.NumericID,
					Param2:  uint32(act.AmmoRemaining),
					Value:   float64(act.ReserveRemain),
				})
			}
		}
	}
}

func (r *Room) spawnProjectileLocked(p *Player, act combat.Action) {
	w := act.Weapon
	if w == nil {
		return
	}
	spread := w.Spread.Hip
	if p.Weapon.ADS {
		spread = w.Spread.ADS
	}
	// Always consume the same RNG draws for deterministic replay.
	yawJitter := (r.rng.float64()*2 - 1) * spread
	pitchJitter := (r.rng.float64()*2 - 1) * spread
	yaw := p.Move.Yaw + yawJitter
	pitch := p.Move.Pitch + pitchJitter
	const maxPitch = 89.0 * math.Pi / 180.0
	pitch = clamp(pitch, -maxPitch, maxPitch)
	origin := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.combatCfg.EyeHeight, p.Move.Pos[2]}
	dir := combat.AimDirection(yaw, pitch)
	r.nextProjectileID++
	proj := combat.NewProjectile(r.nextProjectileID, p.ID, p.Team, w, origin, dir)
	if proj == nil {
		return
	}
	rtt := r.combatCfg.DefaultRTTMs
	if p.rttSet {
		rtt = p.rttMs
	}
	rewind := combat.RewindTicks(rtt, r.combatCfg.MaxRewindMs, float64(r.cfg.TickRate))
	targetTick := uint32(0)
	if r.tick > rewind {
		targetTick = r.tick - rewind
	}
	players := r.sortedPlayersLocked()
	for _, other := range players {
		if other.placeholder || other.ID == p.ID || other.Team == p.Team || other.Dead || other.Downed {
			continue
		}
		pos := other.Move.Pos
		if sample, ok := other.history.AtTick(targetTick); ok {
			pos = sample
		}
		proj.TargetPoses[other.ID] = combat.TargetPose{
			ID:     other.ID,
			Team:   other.Team,
			Pos:    pos,
			Radius: r.cfg.Move.Radius,
			Height: r.cfg.Move.Height,
		}
	}
	// T26: capture enemy vehicle AABBs at fire time so player bullets
	// (including Recon sniper/DMR) can hit vehicles through the shared
	// combat projectile path.
	proj.VehicleTargets = make(map[uint32]combat.TargetPose)
	for _, ov := range r.sortedVehiclesLocked() {
		if !ov.Alive || ov.Team == p.Team || ov.Team == 0 {
			continue
		}
		proj.VehicleTargets[ov.ID] = combat.TargetPose{
			ID: ov.ID, Team: ov.Team,
			Pos:    mapbake.Vec3{ov.State.Pos[0], ov.State.Pos[1], ov.State.Pos[2]},
			Radius: ov.Def.Physics.CollisionHalfWidth, Height: ov.Def.Physics.CollisionHeight,
		}
	}
	r.projectiles = append(r.projectiles, proj)
	r.totalShots++
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventShotFired,
		Tick:    r.tick,
		ActorID: p.ID,
		Param1:  w.NumericID,
		Param2:  uint32(act.AmmoRemaining),
		Value:   w.MuzzleVelocity,
		PosX:    origin[0],
		PosY:    origin[1],
		PosZ:    origin[2],
		DirX:    dir[0],
		DirY:    dir[1],
		DirZ:    dir[2],
	})
}

func (r *Room) stageProjectilesLocked() {
	if len(r.projectiles) == 0 {
		return
	}
	kept := r.projectiles[:0]
	for _, proj := range r.projectiles {
		targetIDs := make([]uint32, 0, len(proj.TargetPoses))
		for id := range proj.TargetPoses {
			targetIDs = append(targetIDs, id)
		}
		sort.Slice(targetIDs, func(i, j int) bool { return targetIDs[i] < targetIDs[j] })
		targets := make([]combat.Target, 0, len(targetIDs))
		for _, id := range targetIDs {
			pose := proj.TargetPoses[id]
			other, ok := r.players[id]
			if !ok || other.Dead {
				continue
			}
			targets = append(targets, combat.Target{
				ID:     pose.ID,
				Team:   pose.Team,
				Pos:    pose.Pos,
				Radius: pose.Radius,
				Height: pose.Height,
				Alive:  true,
			})
		}
		// T28 active beacon AABB targets (only enemies can hit due to team check
		// inside StepProjectile; friendly bullets pass through).
		for _, b := range r.activeBeaconsLocked() {
			if b.Destroyed || b.Health <= 0 || b.Team == 0 {
				continue
			}
			radius := r.medicalCfg.SquadBeaconRadius
			height := r.medicalCfg.SquadBeaconHeight
			if radius <= 0 {
				radius = 0.5
			}
			if height <= 0 {
				height = 1.5
			}
			targets = append(targets, combat.Target{
				Team:     b.Team,
				Pos:      mapbake.Vec3{b.Pos[0], r.world.HeightAt(b.Pos[0], b.Pos[2]), b.Pos[2]},
				Radius:   radius,
				Height:   height,
				Alive:    true,
				BeaconID: b.ID,
			})
		}
		if len(proj.VehicleTargets) > 0 {
			vids := make([]uint32, 0, len(proj.VehicleTargets))
			for vid := range proj.VehicleTargets {
				vids = append(vids, vid)
			}
			sort.Slice(vids, func(i, j int) bool { return vids[i] < vids[j] })
			for _, vid := range vids {
				pose := proj.VehicleTargets[vid]
				ov, ok := r.vehicleByID[vid]
				if !ok || !ov.Alive {
					continue
				}
				targets = append(targets, combat.Target{
					ID:        vid,
					Team:      pose.Team,
					Pos:       pose.Pos,
					Radius:    pose.Radius,
					Height:    pose.Height,
					Alive:     true,
					VehicleID: vid,
				})
			}
		}
		hit, alive := combat.StepProjectile(r.world, proj, targets, r.combatCfg, r.dt)
		if alive {
			kept = append(kept, proj)
			continue
		}
		r.applyProjectileHitLocked(proj, hit)
	}
	r.projectiles = kept
}

func (r *Room) applyProjectileHitLocked(proj *combat.Projectile, hit combat.HitResult) {
	if proj.ExplosionRadius > 0 {
		r.explodeVehicleShellLocked(proj, hit)
		return
	}
	surfaceCode := uint32(0)
	if hit.Kind == "expired" {
		surfaceCode = 2
	} else if hit.Kind == "player" {
		surfaceCode = 1
	} else if hit.Kind == "vehicle" {
		surfaceCode = 3
	}
	impactFlags := uint32(0)
	if hit.Headshot {
		impactFlags |= 1
	}
	if hit.Kind == "vehicle" {
		ov := r.vehicleByID[hit.VehicleID]
		if ov != nil && ov.Alive {
			weapon := proj.Weapon
			if weapon == nil {
				weapon, _ = r.combatCfg.Registry.WeaponByID(proj.WeaponID)
			}
			if raw, ammoType, reconRule := r.sniperVehicleDamageLocked(weapon, ov, hit.Distance); reconRule {
				if raw > 0 {
					_, _ = r.applyVehicleDamageLocked(ov, proj.OwnerID, raw, ammoType, proj.WeaponID)
				}
			} else {
				raw := combat.RawDamage(weapon, hit.Distance, false)
				_, _ = r.applyVehicleDamageLocked(ov, proj.OwnerID, raw, "small_arms", proj.WeaponID)
			}
		}
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventBulletImpact,
			Tick:     r.tick,
			ActorID:  proj.OwnerID,
			TargetID: hit.VehicleID,
			Text:     "vehicle",
			Param1:   3,
			Value:    hit.Distance,
			PosX:     hit.Point[0],
			PosY:     hit.Point[1],
			PosZ:     hit.Point[2],
		})
		return
	}
	if hit.Kind == "beacon" {
		weapon := proj.Weapon
		if weapon == nil {
			weapon, _ = r.combatCfg.Registry.WeaponByID(proj.WeaponID)
		}
		if weapon != nil && hit.BeaconID != "" {
			raw := combat.RawDamage(weapon, hit.Distance, false)
			damage := int(math.Round(raw))
			if damage > 0 {
				r.damageBeaconLocked(hit.BeaconID, damage, proj.OwnerID)
			}
		}
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:    protocol.EventBulletImpact,
			Tick:    r.tick,
			ActorID: proj.OwnerID,
			Text:    "beacon",
			Param1:  4,
			Value:   hit.Distance,
			PosX:    hit.Point[0],
			PosY:    hit.Point[1],
			PosZ:    hit.Point[2],
		})
		return
	}
	if hit.Kind == "player" {
		victim, ok := r.players[hit.TargetID]
		if !ok || victim.Dead || victim.Downed {
			return
		}
		if r.isSpawnProtectedLocked(victim) {
			return
		}
		weapon := proj.Weapon
		if weapon == nil {
			weapon, _ = r.combatCfg.Registry.WeaponByID(proj.WeaponID)
		}
		scale, shieldBlocked := r.shieldDamageScaleLocked(victim, r.attackerPosLocked(proj))
		var res combat.DamageResult
		if shieldBlocked {
			baseRes := combat.ApplyDamageWithReduction(weapon, hit.Distance, hit.Headshot, victim.Health, victim.Armor, victim.ArmorReduction)
			res = combat.ApplyDamageWithReductionScaled(weapon, hit.Distance, hit.Headshot, victim.Health, victim.Armor, victim.ArmorReduction, scale)
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind: protocol.EventShieldBlocked, Tick: r.tick, ActorID: proj.OwnerID, TargetID: victim.ID,
				Text: "front", Param1: proj.WeaponNumeric, Value: float64(baseRes.Damage),
				PosX: hit.Point[0], PosY: hit.Point[1], PosZ: hit.Point[2],
			})
		} else {
			res = combat.ApplyDamageWithReduction(weapon, hit.Distance, hit.Headshot, victim.Health, victim.Armor, victim.ArmorReduction)
		}
		victim.Health = res.NewHealth
		victim.Armor = res.NewArmor
		if res.Damage > 0 {
			r.markHitAnimLocked(victim)
		}
		if attacker, ok := r.players[proj.OwnerID]; ok && attacker != nil {
			attacker.LastCombatTick = r.tick
		}
		victim.LastCombatTick = r.tick
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventCombatDamage,
			Tick:     r.tick,
			ActorID:  proj.OwnerID,
			TargetID: victim.ID,
			Param1:   proj.WeaponNumeric,
			Param2:   impactFlags,
			Value:    float64(res.Damage),
			PosX:     hit.Point[0],
			PosY:     hit.Point[1],
			PosZ:     hit.Point[2],
		})
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventBulletImpact,
			Tick:     r.tick,
			ActorID:  proj.OwnerID,
			TargetID: victim.ID,
			Text:     "player",
			Param1:   1,
			Param2:   impactFlags,
			Value:    hit.Distance,
			PosX:     hit.Point[0],
			PosY:     hit.Point[1],
			PosZ:     hit.Point[2],
		})
		if res.NewHealth == 0 && !victim.Dead && !victim.Downed {
			r.enterDownedLocked(victim, proj.OwnerID, proj.WeaponNumeric, hit.Headshot, float64(res.Damage))
		}
		return
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventBulletImpact,
		Tick:    r.tick,
		ActorID: proj.OwnerID,
		Text:    hit.Surface,
		Param1:  surfaceCode,
		Param2:  impactFlags,
		Value:   hit.Distance,
		PosX:    hit.Point[0],
		PosY:    hit.Point[1],
		PosZ:    hit.Point[2],
	})
	if hit.Kind == "world" && hit.Surface == "box" && hit.WorldBoxID != "" && r.destruction != nil {
		w := proj.Weapon
		if w == nil {
			w, _ = r.combatCfg.Registry.WeaponByID(proj.WeaponID)
		}
		if w != nil {
			raw := combat.RawDamage(w, hit.Distance, false)
			if strings.HasPrefix(hit.WorldBoxID, "placeable/") {
				if id, parseErr := strconv.ParseUint(strings.TrimPrefix(hit.WorldBoxID, "placeable/"), 10, 32); parseErr == nil {
					r.applyDamageToPlaceableLocked(r.placeableByIDLocked(uint32(id)), raw, destruction.DamageProjectile, proj.OwnerID, "projectile")
				}
			} else if !strings.HasPrefix(hit.WorldBoxID, "rubble/") {
				changes := r.destruction.ApplyDamage(hit.WorldBoxID, raw, destruction.DamageProjectile, proj.OwnerID, r.tick)
				r.emitDestructionChangesLocked(changes)
			}
		}
	}
}

func (r *Room) attackerPosLocked(proj *combat.Projectile) mapbake.Vec3 {
	if proj == nil {
		return mapbake.Vec3{}
	}
	if attacker, ok := r.players[proj.OwnerID]; ok && attacker != nil {
		return attacker.Move.Pos
	}
	return proj.Pos
}

func (r *Room) flushEventFramesLocked() []Outbound {
	if len(r.pendingEvents) == 0 {
		return nil
	}
	players := r.sortedOutboundPlayersLocked()
	if len(players) == 0 {
		r.pendingEvents = r.pendingEvents[:0]
		return nil
	}
	var frames []Outbound
	events := make([][]byte, 0, len(r.pendingEvents))
	for _, ev := range r.pendingEvents {
		events = append(events, protocol.EncodeEvent(ev))
	}
	for _, p := range players {
		for _, frame := range events {
			frames = append(frames, Outbound{PlayerID: p.ID, Data: frame, Reliable: true})
		}
	}
	r.pendingEvents = r.pendingEvents[:0]
	return frames
}

// SetPlayerRTT injects/estimates a shooter's RTT in milliseconds for lag
// compensation (0 disables rewind for that shooter).
func (r *Room) SetPlayerRTT(playerID uint32, rttMs float64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || math.IsNaN(rttMs) || math.IsInf(rttMs, 0) || rttMs < 0 {
		return false
	}
	p.rttMs = rttMs
	p.rttSet = true
	return true
}

// SetPlayerVitals overrides health/armor for tests/debug or respawn rules.
// Setting health to 0 enters the downed/bleeding state (not final death);
// use RequestMedicalAction(GiveUp) or let the bleed timer expire to die.
func (r *Room) SetPlayerVitals(playerID uint32, health, armor uint8) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return false
	}
	p.Health = health
	p.Armor = armor
	if health == 0 {
		if !p.Downed && !p.Dead {
			r.enterDownedLocked(p, 0, 0, false, 0)
		}
	} else {
		p.Downed = false
		p.BleedEndTick = 0
		p.Dead = false
		p.DeathProcessed = false
		p.RespawnReadyTick = 0
		r.markMedicalDirtyLocked(p.ID)
	}
	return true
}

// TeleportPlayer sets a player's authoritative pose (tests/debug/T14 spawn
// integration). Movement history restarts at the current tick.
func (r *Room) TeleportPlayer(playerID uint32, pos mapbake.Vec3, yaw, pitch float64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return false
	}
	p.Move.Pos = pos
	p.Move.Vel = mapbake.Vec3{}
	p.AnimSpeed = 0
	p.Move.Yaw = yaw
	p.Move.Pitch = pitch
	p.Move.Grounded = true
	p.currentInput.Yaw = yaw
	p.currentInput.Pitch = pitch
	p.history.Record(r.tick, pos)
	return true
}

// RespawnPlayer is the legacy T13 respawn helper. T14 routes it through the
// rules-aware RequestRespawn at the base spawn (respecting delay/match state).
func (r *Room) RespawnPlayer(playerID uint32) bool {
	return r.RequestRespawn(playerID, "base") == nil
}

// CombatRejectCounts returns a copy of combat rejection counters by reason.
func (r *Room) CombatRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.combatRejectCounts))
	for k, v := range r.combatRejectCounts {
		out[k] = v
	}
	return out
}

// CombatRejectLog returns audited rejection records (bounded recent history).
func (r *Room) CombatRejectLog() []RejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]RejectRecord(nil), r.combatRejectLog...)
}

// CombatPlayerState returns a player's authoritative combat state.
func (r *Room) CombatPlayerState(playerID uint32) (CombatPlayerState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return CombatPlayerState{}, false
	}
	w := p.Weapon.ActiveWeapon(r.combatCfg.Registry)
	st := CombatPlayerState{
		PlayerID:        p.ID,
		ActiveSlot:      p.Weapon.Active,
		Ammo:            p.Weapon.Weapons[p.Weapon.Active].Ammo,
		Reserve:         p.Weapon.Weapons[p.Weapon.Active].Reserve,
		Health:          p.Health,
		Armor:           p.Armor,
		Dead:            p.Dead,
		ADS:             p.Weapon.ADS,
		Reloading:       p.Weapon.Reloading,
		Switching:       p.Weapon.Switching,
		FireTimer:       p.Weapon.FireTimer,
		ReloadRemaining: p.Weapon.ReloadTime,
		SwitchRemaining: p.Weapon.SwitchTime,
	}
	if w != nil {
		st.WeaponID = w.ID
		st.WeaponNumeric = w.NumericID
	}
	return st, true
}

// ProjectileAudit returns a deterministic snapshot of active projectiles for
// tests/diagnostics.
func (r *Room) ProjectileAudit() []projectileAudit {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]projectileAudit, 0, len(r.projectiles))
	for _, p := range r.projectiles {
		ids := make([]uint32, 0, len(p.TargetPoses))
		for id := range p.TargetPoses {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		out = append(out, projectileAudit{
			ID: p.ID, OwnerID: p.OwnerID, WeaponID: p.WeaponID,
			Pos: p.Pos, Vel: p.Vel, Life: p.Life, Traveled: p.Traveled,
			MaxRange: p.MaxRange, Gravity: p.Gravity, TargetIDs: ids,
		})
	}
	return out
}
