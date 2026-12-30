package room

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func combatRegistry(t *testing.T, mutate func(*combat.Weapon)) *combat.Registry {
	t.Helper()
	reg, err := combat.LoadRegistryFile(combat.DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("load weapons: %v", err)
	}
	if mutate != nil {
		for _, w := range reg.Weapons {
			// Mutate all weapons for deterministic aiming in tests by default;
			// callers can tune individual fields afterwards.
			_ = w
		}
		rifle, _ := reg.WeaponByID("trial_rifle")
		pistol, _ := reg.WeaponByID("trial_pistol")
		mutate(rifle)
		mutate(pistol)
	}
	return reg
}

func zeroSpreadConfig(t *testing.T, mutate func(*combat.Weapon)) *combat.Registry {
	t.Helper()
	return combatRegistry(t, func(w *combat.Weapon) {
		w.Spread.Hip = 0
		w.Spread.ADS = 0
		if mutate != nil {
			mutate(w)
		}
	})
}

func newCombatRoom(t *testing.T, reg *combat.Registry, boxes []mapbake.StaticBox, mutate func(*Config)) *Room {
	t.Helper()
	world := syntheticWorld(t, 200, 2, nil, boxes, flatSpawns())
	return newTestRoom(t, world, 7, func(c *Config) {
		c.Combat.Registry = reg
		if mutate != nil {
			mutate(c)
		}
	})
}

func decodeEvents(t *testing.T, frames []Outbound) []protocol.Event {
	t.Helper()
	var out []protocol.Event
	for _, f := range frames {
		if protocol.MessageTypeOf(f.Data) != protocol.MessageEvent {
			continue
		}
		ev, err := protocol.DecodeEvent(f.Data)
		if err != nil {
			t.Fatalf("decode event: %v", err)
		}
		out = append(out, ev)
	}
	return out
}

func eventKinds(events []protocol.Event) map[protocol.EventKind]int {
	out := make(map[protocol.EventKind]int)
	for _, ev := range events {
		out[ev.Kind]++
	}
	return out
}

func submit(t *testing.T, r *Room, id uint32, in protocol.ClientInput) {
	t.Helper()
	if err := r.SubmitInput(id, in); err != nil {
		t.Fatalf("SubmitInput(%d, seq=%d): %v", id, in.Seq, err)
	}
}

func setupDuel(t *testing.T, reg *combat.Registry, targetPos mapbake.Vec3, mutate func(*Config)) (*Room, uint32, uint32) {
	t.Helper()
	r := newCombatRoom(t, reg, nil, mutate)
	shooter, err := r.Join()
	if err != nil {
		t.Fatalf("join shooter: %v", err)
	}
	target, err := r.Join()
	if err != nil {
		t.Fatalf("join target: %v", err)
	}
	if !r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0) {
		t.Fatal("teleport shooter failed")
	}
	if !r.TeleportPlayer(target, targetPos, 0, 0) {
		t.Fatal("teleport target failed")
	}
	return r, shooter, target
}

func TestRoomCombatProjectileArmorHeadshotDeath(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r, shooter, target := setupDuel(t, reg, mapbake.Vec3{0, 0, -10}, nil)
	r.SetPlayerVitals(target, 100, 50)

	seq := uint32(0)
	shoot := func(yaw, pitch float64) []protocol.Event {
		seq++
		submit(t, r, shooter, protocol.ClientInput{
			Seq: seq, ClientTick: seq, Yaw: yaw, Pitch: pitch, Buttons: protocol.ButtonFire,
		})
		frames := r.Step()
		events := decodeEvents(t, frames)
		// Release trigger and wait out fire cooldown (~0.1s = 6 ticks).
		for i := 0; i < 7; i++ {
			r.Step()
		}
		return events
	}

	events := shoot(0, 0)
	kinds := eventKinds(events)
	if kinds[protocol.EventShotFired] == 0 || kinds[protocol.EventCombatDamage] == 0 || kinds[protocol.EventBulletImpact] == 0 {
		t.Fatalf("first shot events = %+v kinds=%+v", events, kinds)
	}
	var dmg protocol.Event
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage {
			dmg = ev
		}
	}
	if dmg.Value != 34 || dmg.ActorID != shooter || dmg.TargetID != target || dmg.Param2&1 != 0 {
		t.Fatalf("first damage event = %+v, want 34 body", dmg)
	}
	st, _ := r.CombatPlayerState(target)
	if st.Armor != 16 || st.Health != 100 || st.Dead {
		t.Fatalf("after first shot target state = %+v, want armor 16 health 100", st)
	}

	// Second shot rounds: overflow to health.
	shoot(0, 0)
	st, _ = r.CombatPlayerState(target)
	if st.Armor != 0 || st.Health != 82 {
		t.Fatalf("after second shot target = %+v, want armor 0 health 82", st)
	}

	// Headshot: aim at y=1.6 at 10m (eye 1.4 -> delta pitch atan(0.2/10)).
	headPitch := math.Atan2(0.2, 10)
	events = shoot(0, headPitch)
	foundHead := false
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage && ev.Param2&1 != 0 && ev.Value == 51 {
			foundHead = true
		}
	}
	if !foundHead {
		t.Fatalf("headshot event missing/wrong damage in %+v", events)
	}
	st, _ = r.CombatPlayerState(target)
	if st.Health != 31 {
		t.Fatalf("after headshot health = %d, want 31", st.Health)
	}

	// Lethal damage downs the target instead of directly killing (T20).
	events = shoot(0, 0)
	kinds = eventKinds(events)
	if kinds[protocol.EventPlayerDowned] == 0 {
		t.Fatalf("downed event missing: %+v", events)
	}
	st, _ = r.CombatPlayerState(target)
	ms, _ := r.MedicalStateForPlayer(target)
	if st.Dead || !ms.Downed || st.Health != 0 {
		t.Fatalf("target not downed: combat=%+v medical=%+v", st, ms)
	}
	if r.Stats().Kills != 1 {
		t.Fatalf("kills = %d, want 1", r.Stats().Kills)
	}

	// Downed target firing is rejected with the downed reason and audited.
	submit(t, r, target, protocol.ClientInput{Seq: 1, ClientTick: 1, Buttons: protocol.ButtonFire})
	r.Step()
	counts := r.CombatRejectCounts()
	if counts[combat.RejectDowned] == 0 {
		t.Fatalf("downed reject not audited: %+v", counts)
	}
	log := r.CombatRejectLog()
	foundDowned := false
	for _, rec := range log {
		if rec.PlayerID == target && rec.Reason == combat.RejectDowned {
			foundDowned = true
		}
	}
	if !foundDowned {
		t.Fatalf("audit log missing downed reject: %+v", log)
	}
}

func TestRoomCombatDistanceFalloffConfigDrivenAndWallCollision(t *testing.T) {
	reg := zeroSpreadConfig(t, func(w *combat.Weapon) {
		w.Damage = 100
		w.HeadshotMultiplier = 2.0
		w.Falloff = []combat.FalloffPoint{
			{Distance: 0, Multiplier: 1},
			{Distance: 20, Multiplier: 1},
			{Distance: 40, Multiplier: 0.5},
		}
	})
	r, shooter, target := setupDuel(t, reg, mapbake.Vec3{0, 0, -50}, nil)
	r.SetPlayerVitals(target, 100, 0)
	submit(t, r, shooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire})
	r.Step()
	// 50m is past the last falloff point -> multiplier 0.5 -> 50 damage.
	for i := 0; i < 8; i++ {
		r.Step()
	}
	st, _ := r.CombatPlayerState(target)
	if st.Health != 50 {
		t.Fatalf("50m falloff health = %d, want 50", st.Health)
	}

	// Wall between shooter and target blocks the bullet.
	wall := testBox("wall", mapbake.Vec3{-5, 0, -6}, mapbake.Vec3{5, 5, -5})
	r2world := syntheticWorld(t, 200, 2, nil, []mapbake.StaticBox{wall}, flatSpawns())
	r2 := newTestRoom(t, r2world, 7, func(c *Config) { c.Combat.Registry = reg })
	s1, _ := r2.Join()
	s2, _ := r2.Join()
	r2.TeleportPlayer(s1, mapbake.Vec3{0, 0, 0}, 0, 0)
	r2.TeleportPlayer(s2, mapbake.Vec3{0, 0, -10}, 0, 0)
	submit(t, r2, s1, protocol.ClientInput{Seq: 1, ClientTick: 1, Buttons: protocol.ButtonFire})
	events := decodeEvents(t, r2.Step())
	for i := 0; i < 8; i++ {
		events = append(events, decodeEvents(t, r2.Step())...)
	}
	if eventKinds(events)[protocol.EventCombatDamage] != 0 {
		t.Fatalf("wall should block bullet, events=%+v", events)
	}
	blocked := false
	for _, ev := range events {
		if ev.Kind == protocol.EventBulletImpact && ev.Param1 == 0 && ev.Text == "box" {
			blocked = true
		}
	}
	if !blocked {
		t.Fatalf("expected box impact event, got %+v", events)
	}
	st2, _ := r2.CombatPlayerState(s2)
	if st2.Health != 100 {
		t.Fatalf("target behind wall took damage: %+v", st2)
	}
}

func TestRoomSpawnProtectionGuardsSpawnAndClearsOnFire(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r := newCombatRoom(t, reg, nil, func(c *Config) {
		c.BotTuning.SpawnProtectionSeconds = 2
	})
	shooter, err := r.Join()
	if err != nil {
		t.Fatalf("join shooter: %v", err)
	}
	target, err := r.Join()
	if err != nil {
		t.Fatalf("join target: %v", err)
	}
	r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(target, mapbake.Vec3{0, 0, -10}, 0, 0)

	// Freshly spawned target is immune to the first shot.
	submit(t, r, shooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire})
	var events []protocol.Event
	for i := 0; i < 10; i++ {
		events = append(events, decodeEvents(t, r.Step())...)
	}
	if eventKinds(events)[protocol.EventCombatDamage] != 0 {
		t.Fatalf("spawn-protected target took damage: %+v", events)
	}
	st, _ := r.CombatPlayerState(target)
	if st.Health != 100 {
		t.Fatalf("spawn-protected target health = %d, want 100", st.Health)
	}
	// Firing clears the shooter's own protection.
	if r.players[shooter].SpawnProtectUntilTick != 0 {
		t.Fatalf("shooter protection not cleared on fire: %d", r.players[shooter].SpawnProtectUntilTick)
	}

	// Once the 2s window passes, the same shot damages the target.
	for i := 0; i < 130; i++ {
		r.Step()
	}
	submit(t, r, shooter, protocol.ClientInput{Seq: 2, ClientTick: 200, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire})
	events = nil
	for i := 0; i < 10; i++ {
		events = append(events, decodeEvents(t, r.Step())...)
	}
	if eventKinds(events)[protocol.EventCombatDamage] == 0 {
		t.Fatalf("target should take damage after protection expires: %+v", events)
	}
	st, _ = r.CombatPlayerState(target)
	if st.Health >= 100 {
		t.Fatalf("target health after unprotected shot = %d, want <100", st.Health)
	}

	// Target firing cancels its own protection immediately.
	r.players[target].SpawnProtectUntilTick = r.tick + 60
	submit(t, r, target, protocol.ClientInput{Seq: 3, ClientTick: 220, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire})
	r.Step()
	if r.players[target].SpawnProtectUntilTick != 0 {
		t.Fatalf("target protection not cleared on fire: %d", r.players[target].SpawnProtectUntilTick)
	}
}

func TestRoomSpawnSafeZoneExcludesOwnSpawnForBots(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r := newCombatRoom(t, reg, nil, nil)
	r.botTuning.SpawnSafeRadius = 12
	r.spawns[TeamBlue] = []SpawnZone{{
		Team: TeamBlue,
		Min:  mapbake.Vec3{-45, 0, -12},
		Max:  mapbake.Vec3{-39, 12, 12},
	}}
	inside := &Player{Team: TeamBlue, Move: MoveState{Pos: mapbake.Vec3{-49, 3.6, 10}}}
	if !r.isInSpawnSafeZoneLocked(inside) {
		t.Fatalf("point inside expanded blue spawn should be protected")
	}
	outside := &Player{Team: TeamBlue, Move: MoveState{Pos: mapbake.Vec3{0, 3.6, 0}}}
	if r.isInSpawnSafeZoneLocked(outside) {
		t.Fatalf("point at central point should not be spawn-protected")
	}
	enemyInBlueSpawn := &Player{Team: TeamRed, Move: MoveState{Pos: mapbake.Vec3{-43, 3.6, 0}}}
	if r.isInSpawnSafeZoneLocked(enemyInBlueSpawn) {
		t.Fatalf("red player inside blue spawn is not in its own safe zone")
	}
	// Legacy rooms without SpawnSafeRadius keep the original behaviour.
	r.botTuning.SpawnSafeRadius = 0
	if r.isInSpawnSafeZoneLocked(inside) {
		t.Fatalf("zero safe radius should disable spawn safe zone")
	}
}

func TestRoomCombatRejectsAndAuditCounters(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r, shooter, _ := setupDuel(t, reg, mapbake.Vec3{0, 0, -50}, nil)
	seq := uint32(0)
	step := func(buttons uint16) []protocol.Event {
		seq++
		submit(t, r, shooter, protocol.ClientInput{
			Seq: seq, ClientTick: seq, Yaw: 0, Pitch: 0, Buttons: buttons,
		})
		return decodeEvents(t, r.Step())
	}
	advance := func(n int) []protocol.Event {
		var events []protocol.Event
		for i := 0; i < n; i++ {
			events = append(events, step(0)...)
		}
		return events
	}

	// Reloading a full magazine is rejected and audited.
	step(protocol.ButtonReload)
	if r.CombatRejectCounts()[combat.RejectReloadFull] == 0 {
		t.Fatalf("reload_full_mag not recorded: %+v", r.CombatRejectCounts())
	}

	// First legal shot then an illegal rapid re-press before cooldown.
	step(protocol.ButtonFire)
	step(0)
	step(protocol.ButtonFire)
	if r.CombatRejectCounts()[combat.RejectFireCooldown] == 0 {
		t.Fatalf("fire_cooldown not recorded: %+v", r.CombatRejectCounts())
	}
	if r.Stats().Shots != 1 {
		t.Fatalf("shots = %d, want 1 (rapid fire rejected)", r.Stats().Shots)
	}

	// Wait out cooldown, fire again, then reload and reject fire/duplicate reload.
	advance(7)
	step(protocol.ButtonFire)
	advance(7)
	step(protocol.ButtonReload)
	st, _ := r.CombatPlayerState(shooter)
	if !st.Reloading {
		t.Fatalf("reload did not start: %+v", st)
	}
	step(protocol.ButtonFire)
	step(0)
	step(protocol.ButtonReload)
	if r.CombatRejectCounts()[combat.RejectReloading] == 0 || r.CombatRejectCounts()[combat.RejectReloadInProg] == 0 {
		t.Fatalf("reload rejects missing: %+v", r.CombatRejectCounts())
	}
	// Advance reload time (2.2s); ammo tops back up and ReloadFinished event emits.
	events := advance(140)
	if eventKinds(events)[protocol.EventReloadFinished] == 0 {
		t.Fatalf("ReloadFinished event missing")
	}
	st, _ = r.CombatPlayerState(shooter)
	if st.Ammo != 30 || st.Reloading {
		t.Fatalf("after reload state = %+v", st)
	}

	// Empty ammo and no reserve rejections.
	r.players[shooter].Weapon.SetAmmo(0, 0)
	step(protocol.ButtonFire)
	step(protocol.ButtonReload)
	counts := r.CombatRejectCounts()
	if counts[combat.RejectNoAmmo] == 0 || counts[combat.RejectReloadNoReserve] == 0 {
		t.Fatalf("ammo/no-reserve rejects missing: %+v", counts)
	}

	// Switch + ADS validation and switch completion.
	step(protocol.ButtonSwitchWeapon)
	st, _ = r.CombatPlayerState(shooter)
	if !st.Switching {
		t.Fatalf("switch did not start: %+v", st)
	}
	step(protocol.ButtonSwitchWeapon)
	step(0)
	step(protocol.ButtonSwitchWeapon)
	step(protocol.ButtonFire)
	if r.CombatRejectCounts()[combat.RejectSwitchInProg] == 0 || r.CombatRejectCounts()[combat.RejectSwitching] == 0 {
		t.Fatalf("switch rejects missing: %+v", r.CombatRejectCounts())
	}
	advance(30)
	st, _ = r.CombatPlayerState(shooter)
	if st.Switching || st.ActiveSlot != 1 || st.WeaponID != "trial_pistol" {
		t.Fatalf("switch did not complete: %+v", st)
	}
	// ADS takes Weapon.ADSTime (0.2s for rifle-shaped weapon = 12 ticks).
	for i := 0; i < 14; i++ {
		step(protocol.ButtonADS)
	}
	st, _ = r.CombatPlayerState(shooter)
	if !st.ADS {
		t.Fatalf("ADS not active: %+v", st)
	}
	step(0)
	st, _ = r.CombatPlayerState(shooter)
	if st.ADS {
		t.Fatalf("ADS not released: %+v", st)
	}
	// Invalid slot with single-weapon loadout.
	reg1 := zeroSpreadConfig(t, nil)
	reg1.DefaultLoadout = []string{"trial_rifle"}
	r1 := newCombatRoom(t, reg1, nil, nil)
	id1, _ := r1.Join()
	submit(t, r1, id1, protocol.ClientInput{Seq: 1, ClientTick: 1, Buttons: protocol.ButtonWeaponSlot2})
	r1.Step()
	if r1.CombatRejectCounts()[combat.RejectInvalidSlot] == 0 {
		t.Fatalf("invalid_slot not recorded: %+v", r1.CombatRejectCounts())
	}
	if len(r.CombatRejectLog()) == 0 {
		t.Fatal("audit log empty")
	}
}

func TestRoomLagCompensationFairness(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	run := func(rttMs float64) uint8 {
		r, shooter, target := setupDuel(t, reg, mapbake.Vec3{-3, 0, -20}, nil)
		r.SetPlayerRTT(shooter, rttMs)
		const fireTick = 61
		// Move the target +X at 4.5m/s for 60 ticks.
		for tick := uint32(1); tick < fireTick; tick++ {
			submit(t, r, target, protocol.ClientInput{
				Seq: tick, ClientTick: tick, MoveX: 1, Yaw: 0,
			})
			r.Step()
		}
		// Target will be at tick-12 position when rewind is active (200ms @60Hz).
		// Compute exact interpolated historical aim from target history.
		historyPos, _ := r.players[target].history.AtTick(fireTick - 12)
		dx := historyPos[0] - 0
		dz := historyPos[2] - 0
		yaw := math.Atan2(-dx, -dz)
		submit(t, r, target, protocol.ClientInput{Seq: fireTick, ClientTick: fireTick, MoveX: 1, Yaw: 0})
		submit(t, r, shooter, protocol.ClientInput{
			Seq: 1, ClientTick: 1, Yaw: yaw, Pitch: 0, Buttons: protocol.ButtonFire,
		})
		r.Step()
		// Bullet needs ~2-3 ticks to cross 20m; run a few more with target still moving.
		for i := 0; i < 6; i++ {
			r.Step()
		}
		st, _ := r.CombatPlayerState(target)
		return st.Health
	}
	hitHealth := run(200)
	if hitHealth >= 100 {
		t.Fatalf("lag-compensated 200ms RTT shot should hit moving target, health=%d", hitHealth)
	}
	missHealth := run(0)
	if missHealth != 100 {
		t.Fatalf("no-rewind control shot should miss current moving target, health=%d", missHealth)
	}
}

func TestRoomCombatDeterministicReplay(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	run := func(fire bool) string {
		r := newCombatRoom(t, reg, nil, nil)
		a, _ := r.Join()
		b, _ := r.Join()
		r.TeleportPlayer(a, mapbake.Vec3{0, 0, 0}, 0, 0)
		r.TeleportPlayer(b, mapbake.Vec3{0, 0, -12}, 0, 0)
		r.SetPlayerVitals(b, 100, 50)
		for tick := uint32(1); tick <= 150; tick++ {
			seq := tick
			in := protocol.ClientInput{Seq: seq, ClientTick: tick, Yaw: 0}
			if fire && tick%12 == 1 {
				in.Buttons |= protocol.ButtonFire
			}
			if tick == 30 {
				in.Buttons |= protocol.ButtonReload
			}
			if tick == 70 {
				in.Buttons |= protocol.ButtonSwitchWeapon
			}
			if err := r.SubmitInput(a, in); err != nil {
				t.Fatalf("submit a: %v", err)
			}
			// Target strafes to exercise target pose history too.
			inB := protocol.ClientInput{Seq: tick, ClientTick: tick, MoveX: 0.5, Yaw: 0}
			if err := r.SubmitInput(b, inB); err != nil {
				t.Fatalf("submit b: %v", err)
			}
			r.Step()
		}
		return r.Digest()
	}
	d1 := run(true)
	d2 := run(true)
	if d1 != d2 {
		t.Fatalf("combat replay not deterministic: %s vs %s", d1, d2)
	}
	d3 := run(false)
	if d1 == d3 {
		t.Fatal("different combat input produced identical digest")
	}
}
