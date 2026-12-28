package combat

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func defaultRegistry(t *testing.T) *Registry {
	t.Helper()
	reg, err := LoadRegistryFile(DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("LoadRegistryFile: %v", err)
	}
	return reg
}

func TestWeaponConfigLoadsAndFalloff(t *testing.T) {
	reg := defaultRegistry(t)
	rifle, ok := reg.WeaponByID("trial_rifle")
	if !ok {
		t.Fatal("trial_rifle missing")
	}
	if rifle.MagazineSize != 30 || rifle.FireRate != 10 || rifle.MuzzleVelocity <= 0 {
		t.Fatalf("unexpected rifle config: %+v", rifle)
	}
	if got := FalloffMultiplier(rifle, 10); got != 1 {
		t.Fatalf("falloff(10) = %v, want 1", got)
	}
	if got := FalloffMultiplier(rifle, 40); got != 1 {
		t.Fatalf("falloff(40) = %v, want 1", got)
	}
	if got := FalloffMultiplier(rifle, 80); math.Abs(got-0.8) > 1e-9 {
		t.Fatalf("falloff(80) = %v, want 0.8", got)
	}
	if got := FalloffMultiplier(rifle, 1000); got != rifle.Falloff[len(rifle.Falloff)-1].Multiplier {
		t.Fatalf("falloff(1000) = %v, want clamp %v", got, rifle.Falloff[len(rifle.Falloff)-1].Multiplier)
	}
}

func TestDamageArmorHeadshotAndFalloff(t *testing.T) {
	reg := defaultRegistry(t)
	rifle, _ := reg.WeaponByID("trial_rifle")

	// 10m body: 34 raw -> armor first then health.
	res := ApplyDamage(rifle, 10, false, 100, 50)
	if res.Damage != 34 || res.ArmorDamage != 34 || res.HealthDamage != 0 ||
		res.NewArmor != 16 || res.NewHealth != 100 || res.Killed {
		t.Fatalf("10m body armor result = %+v", res)
	}
	// Armor depleted, overflow goes to health.
	res = ApplyDamage(rifle, 10, false, 100, 20)
	if res.ArmorDamage != 20 || res.HealthDamage != 14 || res.NewArmor != 0 || res.NewHealth != 86 {
		t.Fatalf("overflow result = %+v", res)
	}
	// Headshot at 10m: 34*1.5 = 51.
	res = ApplyDamage(rifle, 10, true, 100, 50)
	if !res.Headshot || res.Damage != 51 || res.NewArmor != 0 || res.NewHealth != 99 {
		t.Fatalf("headshot result = %+v", res)
	}
	// 80m falloff 0.8 => round(34*0.8)=27.
	res = ApplyDamage(rifle, 80, false, 100, 0)
	if res.Damage != 27 || res.NewHealth != 73 {
		t.Fatalf("falloff damage result = %+v", res)
	}
	// Lethal.
	res = ApplyDamage(rifle, 10, false, 20, 0)
	if !res.Killed || res.NewHealth != 0 {
		t.Fatalf("lethal result = %+v", res)
	}
}

func stepWeaponUntil(t *testing.T, reg *Registry, cfg Config, st *WeaponState, buttons uint16, seconds float64) []Action {
	t.Helper()
	var out []Action
	ticks := int(math.Ceil(seconds * 60))
	for i := 0; i < ticks; i++ {
		acts, _ := StepWeapon(reg, cfg, st, buttons, 1.0/60.0, true)
		out = append(out, acts...)
	}
	return out
}

func hasAction(actions []Action, kind ActionKind) bool {
	for _, a := range actions {
		if a.Kind == kind {
			return true
		}
	}
	return false
}

func hasReject(rejects []Reject, reason string) bool {
	for _, r := range rejects {
		if r.Reason == reason {
			return true
		}
	}
	return false
}

func TestWeaponStateFireRateAmmoAndReload(t *testing.T) {
	reg := defaultRegistry(t)
	cfg := DefaultConfig()
	st := NewWeaponState(reg, nil)

	acts, rejects := StepWeapon(reg, cfg, &st, protocol.ButtonFire, 1.0/60.0, true)
	if len(rejects) != 0 || !hasAction(acts, ActionFire) {
		t.Fatalf("first fire acts=%+v rejects=%+v", acts, rejects)
	}
	ammo, reserve, _ := st.ActiveAmmo(reg)
	if ammo != 29 || reserve != 120 {
		t.Fatalf("ammo after shot = %d/%d", ammo, reserve)
	}

	// Release, then attempt an illegal rapid re-press before cooldown elapsed.
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonFire, 1.0/60.0, true)
	if !hasReject(rejects, RejectFireCooldown) {
		t.Fatalf("rapid fire rejects = %+v, want fire_cooldown", rejects)
	}
	ammo, _, _ = st.ActiveAmmo(reg)
	if ammo != 29 {
		t.Fatalf("rapid fire changed ammo to %d", ammo)
	}

	// Wait out cooldown and fire again.
	stepWeaponUntil(t, reg, cfg, &st, 0, 0.25)
	acts, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonFire, 1.0/60.0, true)
	if len(rejects) != 0 || !hasAction(acts, ActionFire) {
		t.Fatalf("second legal shot acts=%+v rejects=%+v", acts, rejects)
	}

	// Reload starts, duplicate reload rejected, firing while reloading rejected.
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	acts, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonReload, 1.0/60.0, true)
	if len(rejects) != 0 || !hasAction(acts, ActionReloadStart) || !st.Reloading {
		t.Fatalf("reload start acts=%+v rejects=%+v state=%+v", acts, rejects, st)
	}
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonReload, 1.0/60.0, true)
	if !hasReject(rejects, RejectReloadInProg) {
		t.Fatalf("duplicate reload rejects = %+v", rejects)
	}
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonFire, 1.0/60.0, true)
	if !hasReject(rejects, RejectReloading) {
		t.Fatalf("fire while reloading rejects = %+v", rejects)
	}
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonADS, 1.0/60.0, true)
	if !hasReject(rejects, RejectADSReloading) {
		t.Fatalf("ADS while reloading rejects = %+v", rejects)
	}
	// Finish reload after 2.2s.
	actions := stepWeaponUntil(t, reg, cfg, &st, 0, 2.3)
	if !hasAction(actions, ActionReloadFinished) {
		t.Fatalf("reload did not finish: %+v", actions)
	}
	ammo, reserve, _ = st.ActiveAmmo(reg)
	if ammo != 30 || reserve != 118 {
		t.Fatalf("ammo after reload = %d/%d, want 30/118", ammo, reserve)
	}
	// Reload full magazine rejected.
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonReload, 1.0/60.0, true)
	if !hasReject(rejects, RejectReloadFull) {
		t.Fatalf("full reload rejects = %+v", rejects)
	}
	// Empty magazine rejects fire.
	st.SetAmmo(0, 0)
	st.FireTimer = 0
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonFire, 1.0/60.0, true)
	if !hasReject(rejects, RejectNoAmmo) {
		t.Fatalf("empty fire rejects = %+v", rejects)
	}
	// Reload with no reserve rejected.
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonReload, 1.0/60.0, true)
	if !hasReject(rejects, RejectReloadNoReserve) {
		t.Fatalf("no-reserve reload rejects = %+v", rejects)
	}
}

func TestWeaponStateADSAndSwitchValidation(t *testing.T) {
	reg := defaultRegistry(t)
	cfg := DefaultConfig()
	st := NewWeaponState(reg, nil)
	acts, _ := StepWeapon(reg, cfg, &st, protocol.ButtonADS, 1.0/60.0, true)
	if st.ADS || hasAction(acts, ActionADSChanged) {
		t.Fatalf("ADS should require adsTime before activating: state=%+v acts=%+v", st, acts)
	}
	acts = stepWeaponUntil(t, reg, cfg, &st, protocol.ButtonADS, 0.25)
	if !st.ADS || !hasAction(acts, ActionADSChanged) {
		t.Fatalf("ADS did not activate after adsTime: state=%+v acts=%+v", st, acts)
	}
	acts, _ = StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	if st.ADS || !hasAction(acts, ActionADSChanged) {
		t.Fatalf("ADS did not release: state=%+v acts=%+v", st, acts)
	}

	// Switch starts but takes switchTime; fire/reload/switch during the
	// transition are rejected.
	_, rejects := StepWeapon(reg, cfg, &st, protocol.ButtonSwitchWeapon, 1.0/60.0, true)
	if len(rejects) != 0 || !st.Switching {
		t.Fatalf("switch start rejects=%+v state=%+v", rejects, st)
	}
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonSwitchWeapon, 1.0/60.0, true)
	// Held button is not a new edge; release then press for second attempt.
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonSwitchWeapon, 1.0/60.0, true)
	if !hasReject(rejects, RejectSwitchInProg) {
		t.Fatalf("switch during switch rejects = %+v", rejects)
	}
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonFire, 1.0/60.0, true)
	if !hasReject(rejects, RejectSwitching) {
		t.Fatalf("fire during switch rejects = %+v", rejects)
	}
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonReload, 1.0/60.0, true)
	if !hasReject(rejects, RejectSwitchInProg) {
		t.Fatalf("reload during switch rejects = %+v", rejects)
	}
	actions := stepWeaponUntil(t, reg, cfg, &st, 0, 0.4)
	if !hasAction(actions, ActionWeaponSwitched) || st.Active != 1 {
		t.Fatalf("switch did not finish active=%d actions=%+v", st.Active, actions)
	}
	if w := st.ActiveWeapon(reg); w == nil || w.ID != "trial_pistol" {
		t.Fatalf("active weapon after switch = %+v", w)
	}
	// Slot 2 direct switch back to slot index 1 is already active -> reject.
	StepWeapon(reg, cfg, &st, 0, 1.0/60.0, true)
	_, rejects = StepWeapon(reg, cfg, &st, protocol.ButtonWeaponSlot2, 1.0/60.0, true)
	if !hasReject(rejects, RejectInvalidSlot) {
		t.Fatalf("same slot rejects = %+v", rejects)
	}
	// One-slot loadout: selecting slot 2 or cycling is invalid.
	single := NewWeaponState(reg, []string{"trial_rifle"})
	_, rejects = StepWeapon(reg, cfg, &single, protocol.ButtonWeaponSlot2, 1.0/60.0, true)
	if !hasReject(rejects, RejectInvalidSlot) {
		t.Fatalf("invalid slot rejects = %+v", rejects)
	}
	// Dead players cannot fire/reload/switch.
	dead := NewWeaponState(reg, nil)
	acts, rejects = StepWeapon(reg, cfg, &dead, protocol.ButtonFire, 1.0/60.0, false)
	if len(acts) != 0 || !hasReject(rejects, RejectDead) {
		t.Fatalf("dead fire acts=%+v rejects=%+v", acts, rejects)
	}
}

type fakeWorld struct {
	hit mapcollision.RayHit
	ok  bool
}

func (f fakeWorld) Raycast(origin, dir mapbake.Vec3, maxDist float64) (mapcollision.RayHit, bool) {
	if !f.ok || f.hit.T > maxDist {
		return mapcollision.RayHit{}, false
	}
	return f.hit, true
}

func TestProjectileSpeedLifetimeGravityAndCollision(t *testing.T) {
	w := &Weapon{
		ID: "test", NumericID: 9, Damage: 10, FireRate: 10,
		MagazineSize: 10, ReserveAmmo: 10, ReloadTime: 1, SwitchTime: 0.1,
		MuzzleVelocity: 100, Lifetime: 0.5, MaxRange: 60,
		Gravity: 0, ArmorDamageMultiplier: 1, HeadshotMultiplier: 1.5,
		Falloff: []FalloffPoint{{Distance: 0, Multiplier: 1}},
	}
	cfg := DefaultConfig()
	cfg.GravityAcceleration = 9.81
	origin := mapbake.Vec3{0, 0, 0}
	dir := mapbake.Vec3{0, 0, -1}

	p := NewProjectile(1, 1, 1, w, origin, dir)
	hit, alive := StepProjectile(nil, p, nil, cfg, 0.1)
	if !alive || hit.Kind != "" {
		t.Fatalf("0.1s straight projectile hit=%+v alive=%v", hit, alive)
	}
	if math.Abs(p.Pos[2]-(-10)) > 1e-6 || p.Pos[1] != 0 {
		t.Fatalf("position after 0.1s = %v, want (0,0,-10)", p.Pos)
	}
	// Advance past lifetime (0.5s total); should expire.
	hit, alive = StepProjectile(nil, p, nil, cfg, 0.5)
	if alive || hit.Kind != "expired" {
		t.Fatalf("expected expiration hit=%+v alive=%v", hit, alive)
	}

	// Gravity drop: after 0.5s free fall ~1.2m downward.
	wg := *w
	wg.Lifetime = 5
	wg.MaxRange = 1000
	wg.Gravity = 1
	pg := NewProjectile(2, 1, 1, &wg, origin, dir)
	hit, alive = StepProjectile(nil, pg, nil, cfg, 0.5)
	if !alive || hit.Kind != "" {
		t.Fatalf("gravity projectile ended early hit=%+v alive=%v", hit, alive)
	}
	wantDrop := 0.5 * cfg.GravityAcceleration * 0.5 * 0.5
	if math.Abs(-pg.Pos[1]-wantDrop) > 0.15 {
		t.Fatalf("gravity drop = %v m, want ~%v", -pg.Pos[1], wantDrop)
	}
	if math.Abs(pg.Pos[2]-(-50)) > 0.2 {
		t.Fatalf("gravity projectile z = %v, want ~-50", pg.Pos[2])
	}

	// Upward aim raises the projectile (pitch up configurable).
	wUp := wg
	wUp.Gravity = 0
	upDir := AimDirection(0, 0.5)
	pu := NewProjectile(3, 1, 1, &wUp, origin, upDir)
	StepProjectile(nil, pu, nil, cfg, 0.2)
	if pu.Pos[1] <= 1.0 || pu.Pos[2] >= 0 {
		t.Fatalf("upward projectile pos = %v", pu.Pos)
	}

	// Max range truncation.
	wr := *w
	wr.Lifetime = 10
	wr.MaxRange = 30
	pr := NewProjectile(4, 1, 1, &wr, origin, dir)
	hit, alive = StepProjectile(nil, pr, nil, cfg, 0.5)
	if alive || hit.Kind != "expired" || math.Abs(pr.Traveled-30) > 0.01 {
		t.Fatalf("max range hit=%+v traveled=%v", hit, pr.Traveled)
	}

	// World collision uses mapcollision.Raycast.
	pw := NewProjectile(5, 1, 1, &wr, origin, dir)
	world := fakeWorld{ok: true, hit: mapcollision.RayHit{T: 0.5, Kind: "box", BoxID: "wall"}}
	hit, alive = StepProjectile(world, pw, nil, cfg, 0.2)
	if alive || hit.Kind != "world" || hit.Surface != "box" || hit.WorldBoxID != "wall" {
		t.Fatalf("world hit = %+v alive=%v", hit, alive)
	}
}

func TestProjectilePlayerHeadBodyHit(t *testing.T) {
	w := &Weapon{
		ID: "test", NumericID: 9, Damage: 10, FireRate: 10,
		MagazineSize: 10, ReloadTime: 1, SwitchTime: 0.1,
		MuzzleVelocity: 100, Lifetime: 2, MaxRange: 100,
		Gravity: 0, ArmorDamageMultiplier: 1, HeadshotMultiplier: 1.5,
		Falloff: []FalloffPoint{{Distance: 0, Multiplier: 1}},
	}
	cfg := DefaultConfig()
	cfg.HeadHeight = 0.3
	cfg.HeadRadiusScale = 0.65
	// Target feet at (0,0,-10), height 1.7, radius 0.35. Aim at head vs chest.
	target := []Target{{ID: 2, Team: 2, Pos: mapbake.Vec3{0, 0, -10}, Radius: 0.35, Height: 1.7, Alive: true}}

	headOrigin := mapbake.Vec3{0, 1.6, 0}
	ph := NewProjectile(1, 1, 1, w, headOrigin, mapbake.Vec3{0, 0, -1})
	hit, alive := StepProjectile(nil, ph, target, cfg, 0.2)
	if alive || hit.Kind != "player" || hit.TargetID != 2 || !hit.Headshot {
		t.Fatalf("head hit = %+v alive=%v", hit, alive)
	}
	bodyOrigin := mapbake.Vec3{0, 1.0, 0}
	pb := NewProjectile(2, 1, 1, w, bodyOrigin, mapbake.Vec3{0, 0, -1})
	hit, alive = StepProjectile(nil, pb, target, cfg, 0.2)
	if alive || hit.Kind != "player" || hit.TargetID != 2 || hit.Headshot {
		t.Fatalf("body hit = %+v alive=%v", hit, alive)
	}
}

func TestPoseHistoryAndRewind(t *testing.T) {
	h := NewPoseHistory(60, 200)
	for tick := 0; tick <= 20; tick++ {
		h.Record(uint32(tick), mapbake.Vec3{float64(tick), 0, 0})
	}
	if h.Len() > 16 {
		t.Fatalf("history len = %d, expected bounded ~15", h.Len())
	}
	if got, _ := h.AtTick(20); got[0] != 20 {
		t.Fatalf("AtTick(20) = %v", got)
	}
	if got, _ := h.AtTick(12); math.Abs(got[0]-12) > 1e-9 {
		t.Fatalf("AtTick(12) = %v", got)
	}
	if got := RewindTicks(200, 200, 60); got != 12 {
		t.Fatalf("RewindTicks(200,200,60) = %d, want 12", got)
	}
	if got := RewindTicks(400, 200, 60); got != 12 {
		t.Fatalf("RewindTicks cap = %d, want 12", got)
	}
	if got := RewindTicks(0, 200, 60); got != 0 {
		t.Fatalf("RewindTicks(0) = %d", got)
	}
}
