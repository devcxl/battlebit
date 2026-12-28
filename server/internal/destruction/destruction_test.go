package destruction

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
)

func testWorld(t *testing.T, boxes []mapbake.StaticBox) *mapcollision.World {
	t.Helper()
	const size, resolution = 200.0, 2.0
	samples := int(size/resolution) + 1
	pkg := mapbake.CollisionPackage{
		FormatVersion: mapbake.FormatVersion,
		MapID:         "destruction-test",
		Terrain: mapbake.BakedTerrain{
			Size: size, Resolution: resolution, SamplesPerSide: samples,
			Heights: make([]float64, samples*samples),
		},
		Bounds:       mapbake.Box3{Min: mapbake.Vec3{-size / 2, -10, -size / 2}, Max: mapbake.Vec3{size / 2, 50, size / 2}},
		PlayableSize: size,
		SpatialHash:  mapbake.SpatialHashInfo{CellSize: 8},
		StaticBoxes:  boxes,
	}
	pkg.ContentHash = mapbake.ContentHashOfCollisionPackage(pkg)
	w, err := mapcollision.NewWorld(pkg)
	if err != nil {
		t.Fatalf("NewWorld: %v", err)
	}
	return w
}

func partBox(instance, part, material string, min, max mapbake.Vec3, hp int, destructible, critical bool) mapbake.StaticBox {
	return mapbake.StaticBox{
		ID: instance + "/" + part, InstanceID: instance, PrefabID: "test", PartID: part,
		Min: min, Max: max, Destructible: destructible, HP: hp, Material: material,
		PartType: "wall", Weight: 1, DamageMultiplier: 1, Critical: critical,
	}
}

func newState(t *testing.T, cfg Config, boxes []mapbake.StaticBox) (*State, *mapcollision.World) {
	t.Helper()
	w := testWorld(t, boxes)
	st, err := New(cfg, w)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return st, w
}

func TestPartHPAndMaterialDamageTable(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Materials["armored"] = MaterialConfig{ProjectileMultiplier: 1.0, ExplosionMultiplier: 0.5, FlatResistance: 10}
	boxes := []mapbake.StaticBox{
		partBox("wood", "body", "wood", mapbake.Vec3{-20, 0, -2}, mapbake.Vec3{-18, 2, 2}, 150, true, false),
		partBox("concrete", "body", "concrete", mapbake.Vec3{-16, 0, -2}, mapbake.Vec3{-14, 2, 2}, 400, true, false),
		partBox("metal", "body", "metal", mapbake.Vec3{-12, 0, -2}, mapbake.Vec3{-10, 2, 2}, 320, true, false),
		partBox("armored", "body", "armored", mapbake.Vec3{-8, 0, -2}, mapbake.Vec3{-6, 2, 2}, 200, true, false),
		partBox("plated", "body", "concrete", mapbake.Vec3{-4, 0, -2}, mapbake.Vec3{-2, 2, 2}, 200, true, false),
		partBox("solid", "body", "concrete", mapbake.Vec3{0, 0, -2}, mapbake.Vec3{2, 2, 2}, 0, false, false),
	}
	boxes[4].DamageMultiplier = 0.5
	st, _ := newState(t, cfg, boxes)

	// Raw 34 projectile: wood x1.5=51; concrete=34; metal x0.7=24 (round 23.8);
	// armored 34-10=24; plated concrete x0.5=17; non-destructible untouched.
	cases := []struct {
		id         string
		wantDamage int
		wantHP     int
		wantChange ChangeKind
	}{
		{"wood/body", 51, 99, ChangePartDamaged},
		{"concrete/body", 34, 366, ChangePartDamaged},
		{"metal/body", 24, 296, ChangePartDamaged},
		{"armored/body", 24, 176, ChangePartDamaged},
		{"plated/body", 17, 183, ChangePartDamaged},
	}
	for _, tc := range cases {
		changes := st.ApplyDamage(tc.id, 34, DamageProjectile, 7, 10)
		if len(changes) != 1 || changes[0].Kind != tc.wantChange || changes[0].Damage != tc.wantDamage {
			t.Fatalf("%s changes = %+v, want damage %d", tc.id, changes, tc.wantDamage)
		}
		part, _ := st.Part(tc.id)
		if part.HP != tc.wantHP || part.State != PartDamaged {
			t.Fatalf("%s after hit = hp %d state %d, want hp %d damaged", tc.id, part.HP, part.State, tc.wantHP)
		}
	}
	// Explosion uses the explosion multiplier column: armored 100*0.5-10=40.
	changes := st.ApplyDamage("armored/body", 100, DamageExplosion, 8, 11)
	if len(changes) != 1 || changes[0].Damage != 40 {
		t.Fatalf("armored explosion = %+v, want 40", changes)
	}
	// Non-destructible part cannot be damaged directly.
	if got := st.ApplyDamage("solid/body", 999, DamageProjectile, 7, 12); len(got) != 0 {
		t.Fatalf("non-destructible damage = %+v, want none", got)
	}
	if p, _ := st.Part("solid/body"); p.State != PartIntact {
		t.Fatalf("non-destructible state = %d", p.State)
	}
	// Zero/negative/unknown hits are no-ops.
	for _, raw := range []float64{0, -5, math.NaN()} {
		if got := st.ApplyDamage("wood/body", raw, DamageProjectile, 7, 13); len(got) != 0 {
			t.Fatalf("raw %v damage = %+v, want none", raw, got)
		}
	}
	if got := st.ApplyDamage("missing/part", 50, DamageProjectile, 7, 13); len(got) != 0 {
		t.Fatalf("unknown part damage = %+v", got)
	}
}

func TestExplosionFalloffAndLOSOcclusion(t *testing.T) {
	cfg := DefaultConfig()
	makeBoxes := func(withWall bool) []mapbake.StaticBox {
		boxes := []mapbake.StaticBox{
			partBox("target", "body", "concrete", mapbake.Vec3{5, 0, -1}, mapbake.Vec3{6, 2, 1}, 500, true, false),
		}
		if withWall {
			boxes = append([]mapbake.StaticBox{
				partBox("shield", "body", "concrete", mapbake.Vec3{1, 0, -3}, mapbake.Vec3{2, 4, 3}, 0, false, false),
			}, boxes...)
		}
		return boxes
	}
	center := mapbake.Vec3{0, 1, 0}
	// Closest point on target is (5,1,0): distance 5, t=5/8=0.625.
	// Falloff curve 0.5->0.55, 1.0->0.15 => 0.55 + (0.15-0.55)*0.25 = 0.45.
	// Base 160 => 72 damage; blocked wall => 72*0.35 = 25.2 => round 25.
	open, _ := newState(t, cfg, makeBoxes(false))
	changes := open.Explosion(center, ExplosionParams{Radius: 8, Damage: 160}, 3, 20)
	if len(changes) != 1 || changes[0].PartID != "target/body" || changes[0].Damage != 72 {
		t.Fatalf("open explosion changes = %+v, want 72 to target/body", changes)
	}
	if p, _ := open.Part("target/body"); p.HP != 428 {
		t.Fatalf("open target hp = %d, want 428", p.HP)
	}
	if raw, occ := open.ExplosionAttenuation(center, mapbake.Vec3{5, 1, 0}, ExplosionParams{Radius: 8, Damage: 160}); occ || math.Abs(raw-72) > 1e-9 {
		t.Fatalf("open attenuation = %v occluded=%v, want 72 false", raw, occ)
	}

	blocked, _ := newState(t, cfg, makeBoxes(true))
	changes = blocked.Explosion(center, ExplosionParams{Radius: 8, Damage: 160}, 3, 20)
	if len(changes) != 1 || changes[0].PartID != "target/body" || changes[0].Damage != 25 {
		t.Fatalf("blocked explosion changes = %+v, want 25 to target/body", changes)
	}
	if p, _ := blocked.Part("target/body"); p.HP != 475 {
		t.Fatalf("blocked target hp = %d, want 475", p.HP)
	}
	if raw, occ := blocked.ExplosionAttenuation(center, mapbake.Vec3{5, 1, 0}, ExplosionParams{Radius: 8, Damage: 160}); !occ || math.Abs(raw-72*0.35) > 1e-9 {
		t.Fatalf("blocked attenuation = %v occluded=%v, want 25.2 true", raw, occ)
	}

	// Out of radius: no damage at all.
	far, _ := newState(t, cfg, makeBoxes(false))
	if got := far.Explosion(mapbake.Vec3{-20, 1, 0}, ExplosionParams{Radius: 8, Damage: 160}, 3, 20); len(got) != 0 {
		t.Fatalf("out-of-radius explosion = %+v, want none", got)
	}
	if raw, _ := far.ExplosionAttenuation(mapbake.Vec3{-20, 1, 0}, mapbake.Vec3{5, 1, 0}, ExplosionParams{Radius: 8, Damage: 160}); raw != 0 {
		t.Fatalf("out-of-radius attenuation = %v, want 0", raw)
	}

	// Determinism: repeated identical explosion yields identical state digest.
	a, _ := newState(t, cfg, makeBoxes(true))
	b, _ := newState(t, cfg, makeBoxes(true))
	for _, st := range []*State{a, b} {
		st.Explosion(center, ExplosionParams{Radius: 8, Damage: 160}, 3, 20)
		st.ApplyDamage("target/body", 60, DamageProjectile, 3, 21)
	}
	if a.Digest() != b.Digest() {
		t.Fatalf("deterministic explosion digests differ: %s vs %s", a.Digest(), b.Digest())
	}
}

func collapseBoxes() []mapbake.StaticBox {
	return []mapbake.StaticBox{
		partBox("house", "w1", "concrete", mapbake.Vec3{-6, 0, -5}, mapbake.Vec3{6, 5, -4}, 100, true, false),
		partBox("house", "w2", "concrete", mapbake.Vec3{-6, 0, 4}, mapbake.Vec3{-2, 5, 6}, 100, true, false),
		partBox("house", "w3", "concrete", mapbake.Vec3{2, 0, 4}, mapbake.Vec3{6, 5, 6}, 100, true, false),
		partBox("house", "w4", "concrete", mapbake.Vec3{5, 0, -5}, mapbake.Vec3{6, 5, 5}, 100, true, false),
		partBox("house", "w5", "concrete", mapbake.Vec3{-6, 0, -5}, mapbake.Vec3{-5, 5, 5}, 100, true, true),
		partBox("house", "roof", "wood", mapbake.Vec3{-6.4, 5, -5.4}, mapbake.Vec3{6.4, 5.4, 6.4}, 0, false, false),
	}
}

func TestCollapseThresholdRuleAndRubbleGeneration(t *testing.T) {
	st, w := newState(t, DefaultConfig(), collapseBoxes())

	// Destroy two of five destructible parts (40% < 60%): no collapse.
	for _, id := range []string{"house/w1", "house/w2"} {
		changes := st.ApplyDamage(id, 1000, DamageProjectile, 1, 30)
		if len(changes) != 1 || changes[0].Kind != ChangePartDestroyed {
			t.Fatalf("%s changes = %+v, want destroyed only", id, changes)
		}
		if _, ok := w.Box(id); ok {
			t.Fatalf("%s box still in world after destroy", id)
		}
	}
	if st.IsCollapsed("house") {
		t.Fatal("house collapsed at 40% (threshold 60%)")
	}
	if ratio := st.DamagedRatio("house"); math.Abs(ratio-0.4) > 1e-9 {
		t.Fatalf("damaged ratio = %v, want 0.4", ratio)
	}

	// Damage a third wall (3/5 = 60%): threshold collapse triggers.
	changes := st.ApplyDamage("house/w3", 10, DamageProjectile, 1, 31)
	if len(changes) != 2 || changes[0].Kind != ChangePartDamaged || changes[1].Kind != ChangeStructureCollapsed {
		t.Fatalf("threshold changes = %+v, want damaged+collapsed", changes)
	}
	collapse := changes[1]
	if collapse.InstanceID != "house" || collapse.Reason != CollapseReasonThreshold || math.Abs(collapse.Value-0.6) > 1e-9 || collapse.RubbleCount == 0 {
		t.Fatalf("collapse change = %+v, want threshold 0.6 with rubble", collapse)
	}
	if !st.IsCollapsed("house") {
		t.Fatal("house should be collapsed")
	}
	// Remaining intact/damaged/non-destructible parts become rubble; destroyed stay destroyed.
	states := map[string]PartState{}
	for _, p := range st.Parts() {
		states[p.ID] = p.State
	}
	for id, want := range map[string]PartState{
		"house/w1": PartDestroyed, "house/w2": PartDestroyed,
		"house/w3": PartRubble, "house/w4": PartRubble, "house/w5": PartRubble, "house/roof": PartRubble,
	} {
		if states[id] != want {
			t.Fatalf("part %s state = %d, want %d", id, states[id], want)
		}
	}
	// All original house boxes removed from collision; rubble boxes added.
	for _, p := range st.Parts() {
		if _, ok := w.Box(p.ID); ok {
			t.Fatalf("collapsed part box %s still in collision world", p.ID)
		}
	}
	rubble := st.RubbleBoxes()
	if len(rubble) != collapse.RubbleCount {
		t.Fatalf("rubble boxes = %d, want %d", len(rubble), collapse.RubbleCount)
	}
	// House footprint width 12.8m / maxExtent 12m => 2 boxes along X; height 5.4*0.3=1.62 clamped to 1.6.
	if len(rubble) != 2 {
		t.Fatalf("house rubble boxes = %d, want 2 (12.8m footprint split at 12m)", len(rubble))
	}
	for _, rb := range rubble {
		h := rb.Max[1] - rb.Min[1]
		if h > 1.6+1e-9 || h < 0.6-1e-9 {
			t.Fatalf("rubble %s height = %v, want within [0.6,1.6]", rb.ID, h)
		}
		if rb.Max[0] < rb.Min[0] || rb.Max[2] < rb.Min[2] {
			t.Fatalf("invalid rubble box %+v", rb)
		}
	}
	// Rubble blocks rays and movement; destroyed wall opening does not.
	hit, ok := w.Raycast(mapbake.Vec3{0, 1.0, 10}, mapbake.Vec3{0, 0, -1}, 20)
	if !ok || hit.Kind != "box" || len(hit.BoxID) < 7 || hit.BoxID[:7] != "rubble/" {
		t.Fatalf("ray into rubble = %+v ok=%v, want rubble hit", hit, ok)
	}
	mv := w.MoveBox(mapbake.Vec3{0, 0, 8}, 0.35, 1.7, mapbake.Vec3{0, 0, -4}, 0.4)
	if !mv.HitZ {
		t.Fatalf("movement into rubble = %+v, want blocked", mv)
	}
	// Further damage to collapsed parts is a no-op.
	if got := st.ApplyDamage("house/w4", 100, DamageProjectile, 1, 32); len(got) != 0 {
		t.Fatalf("damage after collapse = %+v, want none", got)
	}
}

func TestCollapseThresholdConfigurableAndCriticalRule(t *testing.T) {
	// Configured threshold 40% collapses after two destroyed parts.
	cfg := DefaultConfig()
	cfg.CollapseThreshold = 0.4
	st, _ := newState(t, cfg, collapseBoxes())
	st.ApplyDamage("house/w1", 1000, DamageProjectile, 1, 1)
	if st.IsCollapsed("house") {
		t.Fatal("house collapsed at 20 percent with threshold 40 percent")
	}
	changes := st.ApplyDamage("house/w2", 1000, DamageProjectile, 1, 2)
	if len(changes) != 2 || changes[1].Kind != ChangeStructureCollapsed || changes[1].Reason != CollapseReasonThreshold {
		t.Fatalf("configured threshold changes = %+v, want collapsed at 40 percent", changes)
	}

	// Critical load-bearing part destroyed at 20% < 60% triggers collapse.
	st2, _ := newState(t, DefaultConfig(), collapseBoxes())
	changes = st2.ApplyDamage("house/w5", 1000, DamageProjectile, 1, 3)
	if len(changes) != 2 || changes[0].Kind != ChangePartDestroyed || changes[1].Kind != ChangeStructureCollapsed {
		t.Fatalf("critical changes = %+v, want destroyed+collapsed", changes)
	}
	if changes[1].Reason != CollapseReasonCritical {
		t.Fatalf("critical collapse reason = %d, want %d", changes[1].Reason, CollapseReasonCritical)
	}
	if !st2.IsCollapsed("house") {
		t.Fatal("critical part destruction must collapse instance")
	}

	// Critical rule can be disabled in config; then 20% does not collapse.
	cfg3 := DefaultConfig()
	cfg3.CriticalPartCollapse = false
	st3, _ := newState(t, cfg3, collapseBoxes())
	changes = st3.ApplyDamage("house/w5", 1000, DamageProjectile, 1, 4)
	if len(changes) != 1 || st3.IsCollapsed("house") {
		t.Fatalf("disabled critical changes = %+v collapsed=%v, want no collapse", changes, st3.IsCollapsed("house"))
	}

	// Single-part prefab (below minPartsForRatioCollapse) never ratio-collapses.
	single, w := newState(t, DefaultConfig(), []mapbake.StaticBox{
		partBox("crate", "body", "wood", mapbake.Vec3{0, 0, 0}, mapbake.Vec3{2, 1.5, 2}, 50, true, false),
	})
	changes = single.ApplyDamage("crate/body", 1000, DamageProjectile, 1, 5)
	if len(changes) != 1 || changes[0].Kind != ChangePartDestroyed {
		t.Fatalf("single part changes = %+v, want destroyed only", changes)
	}
	if single.IsCollapsed("crate") || len(single.RubbleBoxes()) != 0 {
		t.Fatalf("single-part instance collapsed/rubble: %+v", single.RubbleBoxes())
	}
	if _, ok := w.Box("crate/body"); ok {
		t.Fatal("destroyed single-part box still collides")
	}
}

func TestRubbleGenerationPartitionConfig(t *testing.T) {
	// Warehouse 24x16 footprint, height 8.5: maxExtent 12 => 2x2 = 4 boxes.
	boxes := []mapbake.StaticBox{
		partBox("wh", "north", "concrete", mapbake.Vec3{-12, 0, -8}, mapbake.Vec3{12, 8, -7}, 100, true, false),
		partBox("wh", "south", "concrete", mapbake.Vec3{-12, 0, 7}, mapbake.Vec3{12, 8, 8}, 100, true, false),
		partBox("wh", "east", "concrete", mapbake.Vec3{11, 0, -8}, mapbake.Vec3{12, 8, 8}, 100, true, false),
		partBox("wh", "west", "concrete", mapbake.Vec3{-12, 0, -8}, mapbake.Vec3{-11, 8, 8}, 100, true, false),
	}
	st, _ := newState(t, DefaultConfig(), boxes)
	st.ApplyDamage("wh/north", 1000, DamageProjectile, 1, 1)
	st.ApplyDamage("wh/south", 1000, DamageProjectile, 1, 2)
	changes := st.ApplyDamage("wh/east", 1000, DamageProjectile, 1, 3)
	if len(changes) != 2 || changes[1].Kind != ChangeStructureCollapsed {
		t.Fatalf("warehouse collapse changes = %+v", changes)
	}
	rubble := st.RubbleBoxes()
	if len(rubble) != 4 {
		t.Fatalf("warehouse rubble boxes = %d, want 4 (2x2 partition)", len(rubble))
	}
	// Height = 8 * 0.3 = 2.4 clamped to max 1.6.
	for _, rb := range rubble {
		if math.Abs((rb.Max[1]-rb.Min[1])-1.6) > 1e-9 {
			t.Fatalf("rubble %s height = %v, want 1.6 clamp", rb.ID, rb.Max[1]-rb.Min[1])
		}
	}
	// No damage double-application after collapse.
	if got := st.Explosion(mapbake.Vec3{0, 1, 0}, ExplosionParams{Radius: 20, Damage: 500}, 1, 4); len(got) != 0 {
		t.Fatalf("explosion after collapse = %+v, want none", got)
	}
}

func TestStateResetRestoresWorldAndParts(t *testing.T) {
	st, w := newState(t, DefaultConfig(), collapseBoxes())
	initialDigest := st.Digest()
	initialBoxes := len(w.Boxes())
	st.ApplyDamage("house/w1", 1000, DamageProjectile, 1, 1)
	st.ApplyDamage("house/w2", 1000, DamageProjectile, 1, 2)
	st.ApplyDamage("house/w3", 10, DamageProjectile, 1, 3)
	if !st.IsCollapsed("house") || len(st.RubbleBoxes()) == 0 {
		t.Fatal("expected collapse before reset")
	}
	st.Reset()
	if st.Digest() != initialDigest {
		t.Fatalf("digest after reset = %s, want initial %s", st.Digest(), initialDigest)
	}
	if st.IsCollapsed("house") || len(st.RubbleBoxes()) != 0 {
		t.Fatal("reset did not clear collapse/rubble")
	}
	for _, p := range st.Parts() {
		if p.State != PartIntact || p.HP != p.MaxHP {
			t.Fatalf("part after reset = %+v, want intact max hp", p)
		}
	}
	if len(w.Boxes()) != initialBoxes {
		t.Fatalf("world boxes after reset = %d, want %d", len(w.Boxes()), initialBoxes)
	}
	for _, id := range []string{"house/w1", "house/w2", "house/w3", "house/roof"} {
		if _, ok := w.Box(id); !ok {
			t.Fatalf("box %s missing after reset", id)
		}
	}
}

func TestSharedConfigLoadAndOverrides(t *testing.T) {
	path := FindConfigPath()
	if path == "" {
		t.Fatal("shared destruction.json not found")
	}
	cfg, err := LoadConfigFile(path)
	if err != nil {
		t.Fatalf("load shared config: %v", err)
	}
	if cfg.CollapseThreshold != 0.6 || cfg.MinPartsForRatioCollapse != 2 ||
		!cfg.CriticalPartCollapse || !cfg.WeightedRatio ||
		cfg.Explosion.LosBlockedMultiplier <= 0 || cfg.Rubble.MaxHeight <= 0 {
		t.Fatalf("unexpected shared config: %+v", cfg)
	}
	if cfg.Materials["wood"].ProjectileMultiplier <= cfg.Materials["concrete"].ProjectileMultiplier {
		t.Fatalf("expected wood to be more vulnerable than concrete: %+v", cfg.Materials)
	}

	// Room-style overlay changes threshold and rubble parameters.
	cfg = cfg.Overlay(Config{
		CollapseThreshold:        0.4,
		MinPartsForRatioCollapse: 3,
		Rubble:                   RubbleConfig{HeightFraction: 0.5, MaxFootprintExtent: 6},
	})
	normalized, err := cfg.Normalize()
	if err != nil {
		t.Fatalf("normalize overlay: %v", err)
	}
	if normalized.CollapseThreshold != 0.4 || normalized.MinPartsForRatioCollapse != 3 ||
		normalized.Rubble.HeightFraction != 0.5 || normalized.Rubble.MaxFootprintExtent != 6 {
		t.Fatalf("overlay not applied: %+v", normalized)
	}
	if normalized.Rubble.MinHeight != DefaultConfig().Rubble.MinHeight {
		t.Fatalf("overlay should keep unspecified rubble defaults: %+v", normalized.Rubble)
	}

	// Invalid configs are rejected.
	bad := DefaultConfig()
	bad.CollapseThreshold = 1.5
	if _, err := bad.Normalize(); err == nil {
		t.Fatal("threshold > 1 must be rejected")
	}
	bad = DefaultConfig()
	bad.Explosion.FalloffCurve = []FalloffPoint{{Fraction: 0.8, Multiplier: 1}, {Fraction: 0.2, Multiplier: 0.1}}
	if _, err := bad.Normalize(); err == nil {
		t.Fatal("non-ascending falloff curve must be rejected")
	}
}
