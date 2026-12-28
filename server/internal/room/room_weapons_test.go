package room

import (
	"encoding/json"
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func approxNear(a, b, tol float64) bool {
	return math.Abs(a-b) <= tol
}

func TestRoomAll47WeaponsUsableByLegalClass(t *testing.T) {
	cat, err := classes.LoadCatalogFile(classes.DefaultClassesPath())
	if err != nil {
		t.Fatalf("LoadCatalogFile: %v", err)
	}
	reg, err := combat.LoadRegistryFile(combat.DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("LoadRegistryFile: %v", err)
	}
	world := syntheticWorld(t, 200, 2, nil, nil, flatSpawns())
	count := 0
	for i := range reg.Weapons {
		w := &reg.Weapons[i]
		if w.NumericID < 100 {
			continue
		}
		count++
		legalClass := w.AllowedClasses[0]
		def, ok := cat.ClassByID(legalClass)
		if !ok {
			t.Fatalf("weapon %s allowed class %s missing", w.ID, legalClass)
		}
		loadout := classes.Loadout{
			ClassID: legalClass,
			Primary: def.DefaultPrimary, Secondary: def.DefaultSecondary,
			Gadget: def.DefaultGadget, Armor: def.DefaultArmor,
		}
		if w.Slot == "primary" {
			loadout.Primary = w.ID
		} else {
			loadout.Secondary = w.ID
		}
		r := newTestRoom(t, world, 1, nil)
		id, err := r.JoinWithLoadout(loadout)
		if err != nil {
			t.Fatalf("legal join class=%s weapon=%s: %v", legalClass, w.ID, err)
		}
		p := r.players[id]
		found := false
		for _, inst := range p.Weapon.Weapons {
			if inst.ID == w.ID {
				found = true
			}
		}
		if !found {
			t.Fatalf("weapon %s not equipped in state: %+v", w.ID, p.Weapon.Weapons)
		}
	}
	if count != combat.OfficialWeaponCount {
		t.Fatalf("official weapons usable = %d, want %d", count, combat.OfficialWeaponCount)
	}
	// Illegal class/weapon pairs are still rejected through room join and request paths.
	r := newTestRoom(t, world, 1, nil)
	if _, err := r.JoinWithLoadout(classes.Loadout{ClassID: "support", Primary: "m4a1"}); err == nil {
		t.Fatal("expected support+m4a1 rejection")
	} else {
		var verr *classes.ValidationError
		if !errors.As(err, &verr) || verr.Reason != classes.ReasonWeaponNotAllowed {
			t.Fatalf("error = %v, want weapon_not_allowed", err)
		}
	}
	if r.PlayerCount() != 0 {
		t.Fatalf("rejected join leaked player: %d", r.PlayerCount())
	}
}

func TestRoomAttachmentsEffectiveParametersAndGameplay(t *testing.T) {
	reg, err := combat.LoadRegistryFile(combat.DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("LoadRegistryFile: %v", err)
	}
	world := syntheticWorld(t, 200, 2, nil, nil, flatSpawns())
	roomFor := func(t *testing.T) *Room {
		return newTestRoom(t, world, 7, func(c *Config) { c.Combat.Registry = reg })
	}

	r := roomFor(t)
	shooter, err := r.JoinWithLoadout(classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "primary=red_dot,primary=heavy_barrel,primary=extended_mag,primary=tactical_stock,primary=stubby_grip,primary=vertical_grip,primary=laser_sight",
	})
	if err != nil {
		t.Fatalf("join shooter: %v", err)
	}
	target, err := r.JoinWithLoadout(classes.Loadout{
		ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "repair_tool", Armor: "none",
	})
	if err != nil {
		t.Fatalf("join target: %v", err)
	}
	if !r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0) || !r.TeleportPlayer(target, mapbake.Vec3{0, 0, -10}, 0, 0) {
		t.Fatal("teleport failed")
	}
	r.SetPlayerVitals(target, 100, 50)

	p := r.players[shooter]
	w := p.Weapon.ActiveWeapon(reg)
	if w == nil || w.ID != "m4a1" {
		t.Fatalf("active weapon = %+v", w)
	}
	base, _ := reg.WeaponByID("m4a1")
	wantDamage := base.Damage * 1.08
	wantFireRate := base.FireRate * 0.93
	wantReload := base.ReloadTime * 1.08
	wantADS := base.ADSTime * 1.02 * 1.08 * 1.03 * 1.05 * 0.97
	wantPitch := base.Recoil.Pitch * 0.88 * 0.82
	wantYaw := base.Recoil.Yaw * 0.9
	wantHip := base.Spread.Hip * 0.88 * 0.82
	wantADSspread := base.Spread.ADS * 0.95
	if !approxNear(w.Damage, wantDamage, 1e-9) ||
		!approxNear(w.FireRate, wantFireRate, 1e-9) ||
		!approxNear(w.ReloadTime, wantReload, 1e-9) ||
		!approxNear(w.ADSTime, wantADS, 1e-9) ||
		w.MagazineSize != 40 || w.ReserveAmmo != 140 ||
		!approxNear(w.Recoil.Pitch, wantPitch, 1e-9) ||
		!approxNear(w.Recoil.Yaw, wantYaw, 1e-9) ||
		!approxNear(w.Spread.Hip, wantHip, 1e-9) ||
		!approxNear(w.Spread.ADS, wantADSspread, 1e-9) {
		t.Fatalf("effective m4a1 mismatch: %+v", w)
	}
	ammo, reserve, _ := p.Weapon.ActiveAmmo(reg)
	if ammo != 40 || reserve != 140 {
		t.Fatalf("initial ammo = %d/%d, want 40/140", ammo, reserve)
	}
	if p.Loadout.Attachments != "primary=extended_mag,primary=heavy_barrel,primary=laser_sight,primary=red_dot,primary=stubby_grip,primary=tactical_stock,primary=vertical_grip" {
		t.Fatalf("canonical loadout attachments = %q", p.Loadout.Attachments)
	}

	// Fire one shot: ammo decrements, fire cooldown is based on effective rate,
	// projectile damage uses the effective heavy-barrel damage.
	submit(t, r, shooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire})
	frames := r.Step()
	events := decodeEvents(t, frames)
	foundFire := false
	for _, ev := range events {
		if ev.Kind == protocol.EventShotFired && ev.ActorID == shooter {
			foundFire = true
			if !approxNear(ev.Value, base.MuzzleVelocity, 1e-9) {
				t.Fatalf("shot velocity = %v, want %v", ev.Value, base.MuzzleVelocity)
			}
		}
	}
	if !foundFire {
		t.Fatalf("missing ShotFired event: %+v", events)
	}
	if p.Weapon.FireTimer <= 0 || !approxNear(p.Weapon.FireTimer, 1.0/wantFireRate, 1e-9) {
		t.Fatalf("fire timer = %v, want %v", p.Weapon.FireTimer, 1.0/wantFireRate)
	}
	if p.Weapon.Weapons[0].Ammo != 39 {
		t.Fatalf("ammo after fire = %d, want 39", p.Weapon.Weapons[0].Ammo)
	}
	// Early re-press is rejected.
	submit(t, r, shooter, protocol.ClientInput{Seq: 2, ClientTick: 2, Yaw: 0, Buttons: 0})
	r.Step()
	submit(t, r, shooter, protocol.ClientInput{Seq: 3, ClientTick: 3, Yaw: 0, Buttons: protocol.ButtonFire})
	r.Step()
	if r.CombatRejectCounts()[combat.RejectFireCooldown] == 0 {
		t.Fatalf("expected fire_cooldown reject after early press, counts=%+v", r.CombatRejectCounts())
	}
	// Let projectile reach target at 10m (~10m / 700m/s = 0.015s; step a few ticks).
	for i := 0; i < 5; i++ {
		r.Step()
	}
	if targetPlayer := r.players[target]; targetPlayer.Health != 100 || targetPlayer.Armor != 18 {
		// Damage = round(30*1.08)=32, target started 50 armor -> 18 armor, health 100.
		t.Fatalf("target health/armor = %d/%d, want 100/18 (effective damage 32)", targetPlayer.Health, targetPlayer.Armor)
	}

	// Reload starts with effective reload time divided by Assault 1.25 passive.
	submit(t, r, shooter, protocol.ClientInput{Seq: 4, ClientTick: 4, Yaw: 0, Buttons: protocol.ButtonReload})
	frames = r.Step()
	reloadDuration := -1.0
	for _, ev := range decodeEvents(t, frames) {
		if ev.Kind == protocol.EventReloadStarted && ev.ActorID == shooter {
			reloadDuration = ev.Value
		}
	}
	wantReloadDuration := wantReload / 1.25
	if !approxNear(reloadDuration, wantReloadDuration, 1e-6) {
		t.Fatalf("reload duration = %v, want %v", reloadDuration, wantReloadDuration)
	}

	// ADS completes in the expected number of ticks with effective adsTime and
	// Assault 1.2 ADS passive.
	r2 := roomFor(t)
	adsShooter, err := r2.JoinWithLoadout(classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9",
		Attachments: "primary=red_dot,primary=heavy_barrel,primary=vertical_grip,primary=tactical_stock,primary=stubby_grip",
	})
	if err != nil {
		t.Fatalf("join ads shooter: %v", err)
	}
	adsTicks := 0
	for i := 1; i <= 60; i++ {
		submit(t, r2, adsShooter, protocol.ClientInput{Seq: uint32(i), ClientTick: uint32(i), Buttons: protocol.ButtonADS})
		r2.Step()
		if r2.players[adsShooter].Weapon.ADS {
			adsTicks = i
			break
		}
	}
	adsTime := base.ADSTime * 1.02 * 1.08 * 1.03 * 1.05 * 0.97
	wantADSTicks := int(math.Ceil(adsTime / (1.0 / 60.0 * 1.2)))
	if adsTicks != wantADSTicks {
		t.Fatalf("ADS ticks = %d, want %d (effective adsTime %v)", adsTicks, wantADSTicks, adsTime)
	}

	// Suppressor affects projectile velocity on the server.
	reg3, _ := combat.LoadRegistryFile(combat.DefaultWeaponsPath())
	r3 := newTestRoom(t, world, 9, func(c *Config) { c.Combat.Registry = reg3 })
	supShooter, err := r3.JoinWithLoadout(classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9", Attachments: "primary=suppressor",
	})
	if err != nil {
		t.Fatalf("join suppressor shooter: %v", err)
	}
	r3.TeleportPlayer(supShooter, mapbake.Vec3{0, 0, 0}, 0, 0)
	submit(t, r3, supShooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Buttons: protocol.ButtonFire})
	for _, ev := range decodeEvents(t, r3.Step()) {
		if ev.Kind == protocol.EventShotFired && ev.ActorID == supShooter {
			if !approxNear(ev.Value, 630, 1e-9) {
				t.Fatalf("suppressed shot velocity = %v, want 630", ev.Value)
			}
			return
		}
	}
	t.Fatal("missing suppressed ShotFired event")
}

func TestRoomIllegalAttachmentsRejectedAuditedAndPending(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 3, nil)
	illegalJoin := []struct {
		name        string
		attachments string
		reason      string
	}{
		{"unknown", "primary=nope", classes.ReasonUnknownAttachment},
		{"duplicate_slot", "primary=red_dot,primary=holo_sight", classes.ReasonDuplicateAttachmentSlot},
		{"incompatible", "primary=sniper_scope", classes.ReasonAttachmentNotCompatible},
		{"malformed", "primary", classes.ReasonInvalidAttachmentSelection},
		{"pistol_underbarrel", "secondary=vertical_grip", classes.ReasonAttachmentNotCompatible},
	}
	for _, tc := range illegalJoin {
		t.Run(tc.name, func(t *testing.T) {
			_, err := r.JoinWithLoadout(classes.Loadout{
				ClassID: "assault", Primary: "m4a1", Secondary: "m9", Attachments: tc.attachments,
			})
			if err == nil {
				t.Fatal("expected rejection")
			}
			var verr *classes.ValidationError
			if !errors.As(err, &verr) || verr.Reason != tc.reason {
				t.Fatalf("error = %v, want reason %s", err, tc.reason)
			}
		})
	}
	if r.PlayerCount() != 0 {
		t.Fatalf("rejected attachments leaked players: %d", r.PlayerCount())
	}

	id, err := r.JoinWithLoadout(classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9",
	})
	if err != nil {
		t.Fatalf("join: %v", err)
	}
	// Illegal runtime request rejected, audited, acknowledged with reason.
	err = r.RequestLoadout(id, classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9",
		Attachments: "primary=red_dot,primary=holo_sight",
	})
	if err == nil {
		t.Fatal("expected duplicate slot rejection")
	}
	frames := r.Step()
	states := decodeLoadoutStates(t, frames)
	rej, ok := states[id]
	if !ok || rej.Accepted || rej.Reason != classes.ReasonDuplicateAttachmentSlot || rej.ClassID != "assault" {
		t.Fatalf("rejected state = %+v ok=%v", rej, ok)
	}
	if r.LoadoutRejectCounts()[classes.ReasonDuplicateAttachmentSlot] != 1 {
		t.Fatalf("reject counts = %+v", r.LoadoutRejectCounts())
	}
	if len(r.LoadoutRejectLog()) == 0 || r.LoadoutRejectLog()[len(r.LoadoutRejectLog())-1].Reason != classes.ReasonDuplicateAttachmentSlot {
		t.Fatalf("reject log = %+v", r.LoadoutRejectLog())
	}

	// Valid attachment request is pending and applied on respawn.
	if err := r.RequestLoadout(id, classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9",
		Attachments: "secondary=laser_sight,primary=suppressor,primary=extended_mag",
	}); err != nil {
		t.Fatalf("RequestLoadout valid attachments: %v", err)
	}
	frames = r.Step()
	states = decodeLoadoutStates(t, frames)
	pending, ok := states[id]
	if !ok || !pending.Accepted || pending.Applied ||
		pending.Attachments != "primary=extended_mag,primary=suppressor,secondary=laser_sight" {
		t.Fatalf("pending state = %+v ok=%v", pending, ok)
	}
	r.SetPlayerVitals(id, 0, 0)
	if err := r.RequestMedicalAction(id, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}
	for i := 0; i < 310; i++ {
		r.Step()
	}
	if err := r.RequestRespawn(id, "base"); err != nil {
		t.Fatalf("RequestRespawn: %v", err)
	}
	frames = r.Step()
	states = decodeLoadoutStates(t, frames)
	applied, ok := states[id]
	if !ok || !applied.Accepted || !applied.Applied ||
		applied.Attachments != "primary=extended_mag,primary=suppressor,secondary=laser_sight" {
		t.Fatalf("applied state = %+v ok=%v", applied, ok)
	}
	p := r.players[id]
	w := p.Weapon.ActiveWeapon(r.combatCfg.Registry)
	if w == nil || w.MagazineSize != 40 || w.ReserveAmmo != 140 || !approxNear(w.MuzzleVelocity, 630, 1e-9) {
		t.Fatalf("applied effective weapon = %+v", w)
	}
	ammo, reserve, _ := p.Weapon.ActiveAmmo(r.combatCfg.Registry)
	if ammo != 40 || reserve != 140 {
		t.Fatalf("respawned ammo = %d/%d, want 40/140", ammo, reserve)
	}
}

func TestRoomLoadoutStateCarriesServerEffectiveStats(t *testing.T) {
	reg, err := combat.LoadRegistryFile(combat.DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("LoadRegistryFile: %v", err)
	}
	world := syntheticWorld(t, 200, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 7, func(c *Config) { c.Combat.Registry = reg })
	id, err := r.JoinWithLoadout(classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "primary=red_dot,primary=extended_mag,secondary=laser_sight",
	})
	if err != nil {
		t.Fatalf("join: %v", err)
	}
	initial, ok := r.LoadoutForPlayer(id)
	if !ok || !initial.Accepted || !initial.Applied {
		t.Fatalf("initial loadout state = %+v ok=%v", initial, ok)
	}
	var payload combat.EffectiveStats
	if err := json.Unmarshal([]byte(initial.EffectiveStats), &payload); err != nil {
		t.Fatalf("unmarshal effectiveStats %q: %v", initial.EffectiveStats, err)
	}
	if payload.Primary == nil || payload.Secondary == nil {
		t.Fatalf("effectiveStats missing primary/secondary: %+v", payload)
	}
	m4a1, _ := reg.WeaponByID("m4a1")
	m9, _ := reg.WeaponByID("m9")
	if payload.Primary.ID != "m4a1" || payload.Primary.MagazineSize != 40 || payload.Primary.ReserveAmmo != 140 {
		t.Fatalf("primary effective stats = %+v", payload.Primary)
	}
	if !approxNear(payload.Primary.ADSTime, m4a1.ADSTime*1.02, 1e-9) {
		t.Fatalf("primary adsTime = %v, want %v", payload.Primary.ADSTime, m4a1.ADSTime*1.02)
	}
	if !approxNear(payload.Primary.Spread.ADS, m4a1.Spread.ADS*0.95, 1e-9) {
		t.Fatalf("primary spread ads = %v, want %v", payload.Primary.Spread.ADS, m4a1.Spread.ADS*0.95)
	}
	if !approxNear(payload.Secondary.Spread.Hip, m9.Spread.Hip*0.82, 1e-9) {
		t.Fatalf("secondary hip = %v, want %v", payload.Secondary.Spread.Hip, m9.Spread.Hip*0.82)
	}

	// Pending accepted attachment change updates effectiveStats to the pending loadout.
	if err := r.RequestLoadout(id, classes.Loadout{
		ClassID: "assault", Primary: "ak74", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "primary=suppressor",
	}); err != nil {
		t.Fatalf("RequestLoadout: %v", err)
	}
	pending, _ := r.LoadoutForPlayer(id)
	if pending.Applied || pending.Primary != "ak74" {
		t.Fatalf("pending state = %+v", pending)
	}
	var pendingStats combat.EffectiveStats
	if err := json.Unmarshal([]byte(pending.EffectiveStats), &pendingStats); err != nil {
		t.Fatalf("unmarshal pending effectiveStats: %v", err)
	}
	ak74, _ := reg.WeaponByID("ak74")
	if pendingStats.Primary == nil || pendingStats.Primary.ID != "ak74" ||
		!approxNear(pendingStats.Primary.MuzzleVelocity, ak74.MuzzleVelocity*0.9, 1e-9) {
		t.Fatalf("pending primary effective stats = %+v", pendingStats.Primary)
	}

	// Rejected request keeps current applied stats and reports reason.
	if err := r.RequestLoadout(id, classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "primary=red_dot,primary=holo_sight",
	}); err == nil {
		t.Fatal("expected duplicate slot rejection")
	}
	rejected, _ := r.LoadoutForPlayer(id)
	if rejected.Accepted || rejected.Reason != classes.ReasonDuplicateAttachmentSlot {
		t.Fatalf("rejected state = %+v", rejected)
	}
	if rejected.EffectiveStats == "" {
		t.Fatal("rejected state should retain current effectiveStats")
	}
}
