package modelimport

import (
	"strings"
	"testing"
)

func mathAbs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

func baseModel(t *testing.T) *Model {
	t.Helper()
	raw, _, _ := loadFixture(t)
	m, err := ConvertRaw(raw)
	if err != nil {
		t.Fatalf("ConvertRaw: %v", err)
	}
	if _, err := ApplyShape(m, ShapeConfig{Textures: TextureConfig{Policy: "strip"}}); err != nil {
		t.Fatalf("strip base model: %v", err)
	}
	return m
}

func TestDefaultShapeStripsOriginalTextures(t *testing.T) {
	raw, _, _ := loadFixture(t)
	m, err := ConvertRaw(raw)
	if err != nil {
		t.Fatalf("ConvertRaw: %v", err)
	}
	changes, err := ApplyShape(m, ShapeConfig{})
	if err != nil {
		t.Fatalf("ApplyShape: %v", err)
	}
	if err := ValidateModel(m); err != nil {
		t.Fatalf("ValidateModel: %v", err)
	}
	totalTextures := 0
	for _, mat := range m.Materials {
		totalTextures += len(mat.Textures)
	}
	if totalTextures != 0 {
		t.Fatalf("default shape should strip original textures, got %d", totalTextures)
	}
	rules := changeRules(changes)
	if !rules["strip_textures"] {
		t.Fatalf("changes = %+v, want strip_textures", changes)
	}
	if !rules["simplify_materials"] {
		t.Fatalf("changes = %+v, want unused material simplification", changes)
	}
}

func TestShapeRenameRules(t *testing.T) {
	m := baseModel(t)
	changes, err := ApplyShape(m, ShapeConfig{
		Renames: RenameConfig{
			Nodes:     map[string]string{"orig_root": "root_x"},
			Bones:     map[string]string{"orig_spine_bone": "spine_x"},
			Materials: map[string]string{"orig_body_mat": "mat_x"},
		},
	})
	if err != nil {
		t.Fatalf("ApplyShape: %v", err)
	}
	if !nodeNameSet(m.Nodes)["root_x"] {
		t.Fatalf("node rename not applied: %+v", m.Nodes)
	}
	if m.Skeleton.Joints[1].Name != "spine_x" {
		t.Fatalf("bone rename not applied: %+v", m.Skeleton.Joints)
	}
	if m.Materials[0].Name != "mat_x" {
		t.Fatalf("material rename not applied: %+v", m.Materials)
	}
	rules := changeRules(changes)
	for _, want := range []string{"rename_node", "rename_bone", "rename_material"} {
		if !rules[want] {
			t.Fatalf("missing rule %q in %+v", want, changes)
		}
	}
}

func TestShapeDecimationConfigurable(t *testing.T) {
	for _, tc := range []struct {
		ratio float64
		want  int
	}{
		{0.5, 6},
		{0.25, 3},
	} {
		m := baseModel(t)
		if _, err := ApplyShape(m, ShapeConfig{Simplify: SimplifyConfig{TriangleRatio: tc.ratio, MinTriangles: 1}}); err != nil {
			t.Fatalf("ratio %v: %v", tc.ratio, err)
		}
		for _, mesh := range m.Meshes {
			if got := len(mesh.Indices) / 3; got != tc.want {
				t.Fatalf("ratio %v mesh %s triangles = %d, want %d", tc.ratio, mesh.Name, got, tc.want)
			}
		}
	}
}

func TestShapeMaterialSimplificationAndTextures(t *testing.T) {
	raw, _, _ := loadFixture(t)

	// Replace only known textures, strip unmatched original refs.
	m, err := ConvertRaw(raw)
	if err != nil {
		t.Fatalf("ConvertRaw: %v", err)
	}
	_, err = ApplyShape(m, ShapeConfig{Textures: TextureConfig{
		Policy: "replace",
		Replacements: map[string]string{
			"original://textures/body_color.png": "procedural://character/body",
		},
	}})
	if err != nil {
		t.Fatalf("replace partial: %v", err)
	}
	texCount := 0
	for _, mat := range m.Materials {
		for _, tex := range mat.Textures {
			texCount++
			if tex.URI != "procedural://character/body" {
				t.Fatalf("unexpected texture uri %q", tex.URI)
			}
		}
	}
	if texCount != 1 {
		t.Fatalf("textures kept = %d, want 1", texCount)
	}

	// replace + keepUnmatched rejects unmatched original texture.
	m2, err := ConvertRaw(raw)
	if err != nil {
		t.Fatalf("ConvertRaw: %v", err)
	}
	_, err = ApplyShape(m2, ShapeConfig{Textures: TextureConfig{
		Policy:        "replace",
		Replacements:  map[string]string{"original://textures/body_color.png": "procedural://character/body"},
		KeepUnmatched: true,
	}})
	if err == nil || !strings.Contains(err.Error(), "unmatched original texture") {
		t.Fatalf("expected unmatched texture error, got %v", err)
	}

	// Material merge + drop unused slot.
	m3 := baseModel(t)
	changes, err := ApplyShape(m3, ShapeConfig{
		Materials: MaterialConfig{Remap: map[string]string{
			"orig_body_mat": "mat_merged",
			"orig_head_mat": "mat_merged",
		}},
	})
	if err != nil {
		t.Fatalf("material simplify: %v", err)
	}
	if len(m3.Materials) != 1 || m3.Materials[0].Name != "mat_merged" {
		t.Fatalf("materials = %+v, want single merged material", m3.Materials)
	}
	for _, mesh := range m3.Meshes {
		if mesh.Material != 0 {
			t.Fatalf("mesh %s material = %d, want 0", mesh.Name, mesh.Material)
		}
	}
	if !changeRules(changes)["simplify_materials"] {
		t.Fatalf("missing simplify_materials change: %+v", changes)
	}
}

func TestShapeAnimationAndAttachmentRules(t *testing.T) {
	// Explicit remove + keep.
	m := baseModel(t)
	changes, err := ApplyShape(m, ShapeConfig{
		Animations: AnimationConfig{Remove: []string{"legacy_death"}, Keep: []string{"idle", "run"}},
	})
	if err != nil {
		t.Fatalf("animation shape: %v", err)
	}
	if len(m.Animations) != 2 || m.Animations[0].Name != "idle" || m.Animations[1].Name != "run" {
		t.Fatalf("animations = %+v", m.Animations)
	}
	if countRule(changes, "remove_animation") != 2 {
		t.Fatalf("remove_animation changes = %d, want 2: %+v", countRule(changes, "remove_animation"), changes)
	}

	// removeUnused uses metadata.usedAnimations.
	m2 := baseModel(t)
	if _, err := ApplyShape(m2, ShapeConfig{Animations: AnimationConfig{RemoveUnused: true}}); err != nil {
		t.Fatalf("removeUnused: %v", err)
	}
	if len(m2.Animations) != 2 {
		t.Fatalf("animations after removeUnused = %d, want 2", len(m2.Animations))
	}

	// Attachments: explicit remove and removeUnused.
	m3 := baseModel(t)
	if _, err := ApplyShape(m3, ShapeConfig{Attachments: AttachmentConfig{Remove: []string{"orig_badge"}}}); err != nil {
		t.Fatalf("attachment explicit remove: %v", err)
	}
	if len(m3.Attachments) != 1 || m3.Attachments[0].Name != "orig_bayonet_legacy" {
		t.Fatalf("attachments = %+v", m3.Attachments)
	}
	m4 := baseModel(t)
	if _, err := ApplyShape(m4, ShapeConfig{Attachments: AttachmentConfig{RemoveUnused: true}}); err != nil {
		t.Fatalf("attachment removeUnused: %v", err)
	}
	if len(m4.Attachments) != 1 || m4.Attachments[0].Name != "orig_badge" {
		t.Fatalf("attachments after removeUnused = %+v", m4.Attachments)
	}
}

func TestShapeProportions(t *testing.T) {
	m := baseModel(t)
	if _, err := ApplyShape(m, ShapeConfig{Proportions: ProportionConfig{
		Scale:     []float64{2, 2, 2},
		NodeScale: map[string][]float64{"orig_head": {3, 1, 1}},
	}}); err != nil {
		t.Fatalf("proportions: %v", err)
	}
	// Body vertex scaled by global only.
	assertNear(t, m.Meshes[0].Positions[0][0], -0.5*2)
	assertNear(t, m.Meshes[0].Positions[0][1], -0.6*2)
	// Head vertex scaled by global * node override.
	assertNear(t, m.Meshes[1].Positions[0][0], -0.3*2*3)
	assertNear(t, m.Meshes[1].Positions[0][1], 0.9*2)
	// Skeleton translation follows global scale.
	assertNear(t, m.Skeleton.Joints[1].Translation[1], 0.6*2)
	for vi, n := range m.Meshes[1].Normals {
		if l := vecLen3(n); mathAbs(l-1) > 1e-6 {
			t.Fatalf("normal %d not renormalized: len=%v", vi, l)
		}
	}
}

func TestShapeConfigValidation(t *testing.T) {
	cases := []ShapeConfig{
		{Simplify: SimplifyConfig{TriangleRatio: 1.5}},
		{Proportions: ProportionConfig{Scale: []float64{1, 1}}},
		{Proportions: ProportionConfig{NodeScale: map[string][]float64{"x": {0, 1, 1}}}},
		{Textures: TextureConfig{Policy: "bogus"}},
		{Textures: TextureConfig{Policy: "replace", Replacements: map[string]string{"a": "original://x"}}},
		{Materials: MaterialConfig{Remap: map[string]string{"a": ""}}},
	}
	for i, cfg := range cases {
		if err := cfg.Validate(); err == nil {
			t.Fatalf("case %d: expected validation error for %+v", i, cfg)
		}
	}
}

func changeRules(changes []Change) map[string]bool {
	out := map[string]bool{}
	for _, c := range changes {
		out[c.Rule] = true
	}
	return out
}

func countRule(changes []Change, rule string) int {
	n := 0
	for _, c := range changes {
		if c.Rule == rule {
			n++
		}
	}
	return n
}
