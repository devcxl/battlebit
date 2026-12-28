package engineer

import (
	"math"
	"strings"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

func loadTestConfig(t *testing.T) *Config {
	t.Helper()
	path := DefaultEngineerPath()
	if path == "" {
		t.Fatal("engineer.json not found")
	}
	cfg, err := LoadConfigFile(path)
	if err != nil {
		t.Fatalf("LoadConfigFile: %v", err)
	}
	return cfg
}

func TestEngineerConfigLoadsVariantsAndRepairTool(t *testing.T) {
	cfg := loadTestConfig(t)
	if cfg.RPG7.ID != "rpg7" || cfg.RPG7.NumericID != 200 || cfg.RPG7.RequiredClass != "engineer" {
		t.Fatalf("rpg7 identity = %+v", cfg.RPG7)
	}
	if len(cfg.RPG7.Variants) != 3 || cfg.RPG7.DefaultVariant != "heat" {
		t.Fatalf("variants = %+v default=%s", cfg.RPG7.Variants, cfg.RPG7.DefaultVariant)
	}
	order := cfg.RPG7.VariantOrder
	if strings.Join(order, ",") != "heat,frag,tandem" {
		t.Fatalf("variantOrder = %v", order)
	}
	for _, id := range []string{"heat", "frag", "tandem"} {
		v, ok := cfg.RPG7.VariantByID(id)
		if !ok || v.AmmoType == "" || v.MagazineSize <= 0 || v.MuzzleVelocity <= 0 || v.ExplosionRadius <= 0 {
			t.Fatalf("variant %s invalid: %+v ok=%v", id, v, ok)
		}
		if v.PlayerDamage <= 0 || v.StructureDamage <= 0 || v.VehicleDamage <= 0 {
			t.Fatalf("variant %s damage matrix incomplete", id)
		}
	}
	heat, _ := cfg.RPG7.VariantByID("heat")
	frag, _ := cfg.RPG7.VariantByID("frag")
	tandem, _ := cfg.RPG7.VariantByID("tandem")
	if frag.PlayerDamage <= heat.PlayerDamage || frag.ExplosionRadius <= heat.ExplosionRadius {
		t.Fatalf("FRAG should outclass HEAT anti-infantry: frag=%+v heat=%+v", frag, heat)
	}
	if heat.VehicleDamage <= frag.VehicleDamage || tandem.VehicleDamage <= heat.VehicleDamage {
		t.Fatalf("anti-vehicle ordering wrong: heat=%v frag=%v tandem=%v", heat.VehicleDamage, frag.VehicleDamage, tandem.VehicleDamage)
	}
	if tandem.ReserveAmmo >= heat.ReserveAmmo {
		t.Fatalf("TANDEM reserve %d should be lower than HEAT %d", tandem.ReserveAmmo, heat.ReserveAmmo)
	}
	if cfg.RepairTool.ID != "repair_tool" || cfg.RepairTool.RequiredClass != "engineer" ||
		cfg.RepairTool.Range <= 0 || cfg.RepairTool.RatePerSecond <= 0 || cfg.RepairTool.IntervalSeconds <= 0 {
		t.Fatalf("repairTool = %+v", cfg.RepairTool)
	}
	if len(cfg.DesignParameters) == 0 || cfg.Source == "" {
		t.Fatal("source/designParameters annotations missing")
	}
}

func TestEngineerConfigRejectsUnknownFieldsAndInvalidValues(t *testing.T) {
	valid := `{
		"formatVersion":1,"source":"x","designParameters":["a"],
		"rpg7":{"id":"rpg7","name":"RPG-7","numericId":200,"requiredClass":"engineer","slot":"gadget","audioSlot":"x","fireRate":0.5,"reloadTime":3,"switchTime":0.5,"spread":0,"defaultVariant":"heat","variantOrder":["heat"],"variants":[{"id":"heat","name":"HEAT","ammoType":"rpg_heat","magazineSize":1,"reserveAmmo":2,"muzzleVelocity":100,"gravity":0.3,"lifetime":3,"maxRange":400,"explosionRadius":5,"explosionFalloff":[{"fraction":0,"multiplier":1},{"fraction":1,"multiplier":0.2}],"playerDamage":50,"structureDamage":100,"vehicleDamage":100}]},
		"repairTool":{"id":"repair_tool","name":"r","requiredClass":"engineer","slot":"gadget","range":5,"ratePerSecond":50,"intervalSeconds":0.25,"targets":["vehicle"],"audioSlot":"x"}
	}`
	if _, err := LoadConfig([]byte(valid)); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
	cases := map[string]string{
		"unknown_top_field":     strings.Replace(valid, `"formatVersion":1`, `"formatVersion":1,"unlockLevel":3`, 1),
		"unknown_variant_field": strings.Replace(valid, `"vehicleDamage":100`, `"vehicleDamage":100,"unexpected":true`, 1),
		"bad_version":           strings.Replace(valid, `"formatVersion":1`, `"formatVersion":2`, 1),
		"no_variants":           strings.Replace(valid, `"variants":[{"id":"heat","name":"HEAT","ammoType":"rpg_heat","magazineSize":1,"reserveAmmo":2,"muzzleVelocity":100,"gravity":0.3,"lifetime":3,"maxRange":400,"explosionRadius":5,"explosionFalloff":[{"fraction":0,"multiplier":1},{"fraction":1,"multiplier":0.2}],"playerDamage":50,"structureDamage":100,"vehicleDamage":100}]`, `"variants":[]`, 1),
		"bad_falloff":           strings.Replace(valid, `{"fraction":0,"multiplier":1},{"fraction":1,"multiplier":0.2}`, `{"fraction":0.9,"multiplier":1},{"fraction":0.2,"multiplier":0.2}`, 1),
		"unknown_default":       strings.Replace(valid, `"defaultVariant":"heat"`, `"defaultVariant":"nope"`, 1),
		"bad_repair_target":     strings.Replace(valid, `"targets":["vehicle"]`, `"targets":["aircraft"]`, 1),
		"negative_reload":       strings.Replace(valid, `"reloadTime":3`, `"reloadTime":-1`, 1),
	}
	for name, raw := range cases {
		if _, err := LoadConfig([]byte(raw)); err == nil {
			t.Errorf("%s: expected config rejection", name)
		}
	}
}

func TestVariantFalloffAndExplosionDamage(t *testing.T) {
	cfg := loadTestConfig(t)
	heat, _ := cfg.RPG7.VariantByID("heat")
	if got := heat.ExplosionFactor(0); math.Abs(got-1) > 1e-9 {
		t.Fatalf("factor at 0 = %v, want 1", got)
	}
	if got := heat.ExplosionFactor(heat.ExplosionRadius + 0.1); got != 0 {
		t.Fatalf("factor beyond radius = %v, want 0", got)
	}
	mid := heat.ExplosionFactor(heat.ExplosionRadius * 0.5)
	if math.Abs(mid-0.55) > 1e-9 {
		t.Fatalf("mid factor = %v, want 0.55", mid)
	}
	if got := heat.PlayerExplosionDamage(0); math.Abs(got-heat.PlayerDamage) > 1e-9 {
		t.Fatalf("player damage at center = %v, want %v", got, heat.PlayerDamage)
	}
	if got := heat.StructureExplosionDamage(); got != heat.StructureDamage {
		t.Fatalf("structure damage = %v, want %v", got, heat.StructureDamage)
	}
	// Clamp out-of-range falloff t.
	if got, want := FalloffMultiplier(heat.ExplosionFalloff, 5), heat.ExplosionFalloff[len(heat.ExplosionFalloff)-1].Multiplier; math.Abs(got-want) > 1e-9 {
		t.Fatalf("clamped falloff = %v", got)
	}
	if got := FalloffMultiplier(nil, 0.5); got != 1 {
		t.Fatalf("empty curve = %v", got)
	}
}

func TestProjectileGravityAndCollision(t *testing.T) {
	cfg := loadTestConfig(t)
	heat, _ := cfg.RPG7.VariantByID("heat")
	p := NewProjectile(1, 7, 1, heat, mapbake.Vec3{0, 1.4, 0}, mapbake.Vec3{0, 0, -1})
	if p == nil || math.Abs(p.Vel[2]+heat.MuzzleVelocity) > 1e-9 {
		t.Fatalf("projectile init = %+v", p)
	}
	// Step with no world / targets: gravity makes vy negative and z decreases.
	startZ := p.Pos[2]
	hit, alive := StepProjectile(nil, p, nil, 0.5, 0.01, 9.81)
	if !alive || hit.Kind != "" {
		t.Fatalf("projectile should still be flying: hit=%+v alive=%v", hit, alive)
	}
	if p.Pos[2] >= startZ {
		t.Fatalf("projectile did not move forward: z=%v start=%v", p.Pos[2], startZ)
	}
	if p.Vel[1] >= 0 {
		t.Fatalf("gravity did not pull projectile down: vy=%v", p.Vel[1])
	}
	// Target box in path stops the projectile.
	p2 := NewProjectile(2, 7, 1, heat, mapbake.Vec3{0, 1.4, 0}, mapbake.Vec3{0, 0, -1})
	boxes := []TargetBox{{ID: 9, Kind: "vehicle", Min: mapbake.Vec3{-2, 0, -12}, Max: mapbake.Vec3{2, 3, -10}}}
	var hit2 HitResult
	var alive2 bool
	for i := 0; i < 200 && alive2 || i == 0; i++ {
		hit2, alive2 = StepProjectile(nil, p2, boxes, 0.01, 0.01, 9.81)
		if !alive2 {
			break
		}
	}
	if hit2.Kind != "vehicle" || hit2.TargetID != 9 {
		t.Fatalf("expected vehicle hit, got %+v", hit2)
	}
	// Expiry returns expired hit so the room detonates it.
	p3 := NewProjectile(3, 7, 1, heat, mapbake.Vec3{0, 1.4, 0}, mapbake.Vec3{0, 1, 0})
	p3.Life = 0.05
	hit3, alive3 := StepProjectile(nil, p3, nil, 0.1, 0.01, 9.81)
	if alive3 || hit3.Kind != "expired" {
		t.Fatalf("expected expiry, got hit=%+v alive=%v", hit3, alive3)
	}
	// Invalid inputs return nil.
	if NewProjectile(4, 7, 1, nil, mapbake.Vec3{}, mapbake.Vec3{0, 0, -1}) != nil {
		t.Fatal("nil variant should return nil projectile")
	}
	if NewProjectile(5, 7, 1, heat, mapbake.Vec3{}, mapbake.Vec3{}) != nil {
		t.Fatal("zero direction should return nil projectile")
	}
}
