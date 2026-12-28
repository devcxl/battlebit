package modelimport

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func repoPath(parts ...string) string {
	return filepath.Join(append([]string{"..", "..", ".."}, parts...)...)
}

func loadFixture(t *testing.T) (RawModel, ShapeConfig, []byte) {
	t.Helper()
	rawPath := repoPath("tools", "model-import", "fixtures", "synthetic_character.raw.json")
	cfgPath := repoPath("tools", "model-import", "config", "shape.example.json")
	rawBytes, err := os.ReadFile(rawPath)
	if err != nil {
		t.Fatalf("read raw fixture: %v", err)
	}
	var raw RawModel
	if err := json.Unmarshal(rawBytes, &raw); err != nil {
		t.Fatalf("decode raw fixture: %v", err)
	}
	cfgBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatalf("read shape config: %v", err)
	}
	var cfg ShapeConfig
	if err := json.Unmarshal(cfgBytes, &cfg); err != nil {
		t.Fatalf("decode shape config: %v", err)
	}
	return raw, cfg, rawBytes
}

func fixtureModel(t *testing.T) (*Model, []Change) {
	t.Helper()
	raw, cfg, _ := loadFixture(t)
	m, changes, err := ImportAndShape(raw, cfg)
	if err != nil {
		t.Fatalf("ImportAndShape: %v", err)
	}
	return m, changes
}

func cloneModel(t *testing.T, m *Model) *Model {
	t.Helper()
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatalf("clone marshal: %v", err)
	}
	var out Model
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatalf("clone unmarshal: %v", err)
	}
	return &out
}

func TestFixturePipelineEndToEnd(t *testing.T) {
	raw, cfg, rawBytes := loadFixture(t)
	model, changes, err := ImportAndShape(raw, cfg)
	if err != nil {
		t.Fatalf("ImportAndShape: %v", err)
	}
	if err := ValidateModel(model); err != nil {
		t.Fatalf("ValidateModel: %v", err)
	}

	// Renames.
	nodeNames := nodeNameSet(model.Nodes)
	for _, want := range []string{"root", "body", "head"} {
		if !nodeNames[want] {
			t.Fatalf("missing renamed node %q, got %v", want, nodeNames)
		}
	}
	jointNames := map[string]bool{}
	for _, j := range model.Skeleton.Joints {
		jointNames[j.Name] = true
	}
	for _, want := range []string{"root", "spine", "head"} {
		if !jointNames[want] {
			t.Fatalf("missing renamed joint %q", want)
		}
	}

	// Material simplification + texture replacement.
	if len(model.Materials) != 1 {
		t.Fatalf("materials = %d, want 1 merged material", len(model.Materials))
	}
	mat := model.Materials[0]
	if mat.Name != "mat_suit" {
		t.Fatalf("material name = %q, want mat_suit", mat.Name)
	}
	if len(mat.Textures) != 3 {
		t.Fatalf("merged textures = %d, want 3", len(mat.Textures))
	}
	for _, tex := range mat.Textures {
		if !IsAllowedTextureURI(tex.URI) || stringHasPrefix(tex.URI, "original://") {
			t.Fatalf("texture uri not project-owned: %q", tex.URI)
		}
	}
	if model.Meshes[0].Material != 0 || model.Meshes[1].Material != 0 {
		t.Fatalf("mesh material remap failed: %d %d", model.Meshes[0].Material, model.Meshes[1].Material)
	}

	// Decimation: each 12-triangle box becomes 6 triangles.
	for _, mesh := range model.Meshes {
		if got := len(mesh.Indices) / 3; got != 6 {
			t.Fatalf("mesh %s triangles = %d, want 6", mesh.Name, got)
		}
		if mesh.Skin == nil || len(mesh.Skin.Joints) != len(mesh.Positions) || len(mesh.Skin.Weights) != len(mesh.Positions) {
			t.Fatalf("mesh %s skin not remapped with vertices", mesh.Name)
		}
	}
	if v, tri := ModelStats(model); v == 0 || tri != 12 {
		t.Fatalf("stats = %d vertices, %d triangles, want 12 triangles", v, tri)
	}

	// Proportions: global scale + head node override applied to vertices.
	assertNear(t, model.Meshes[0].Positions[0][0], -0.525)
	assertNear(t, model.Meshes[0].Positions[0][1], -0.6)
	assertNear(t, model.Meshes[0].Positions[0][2], -0.475)
	assertNear(t, model.Meshes[1].Positions[0][0], -0.3*1.05*1.1)
	assertNear(t, model.Meshes[1].Positions[0][1], 0.9*1.1)
	assertNear(t, model.Meshes[1].Positions[0][2], -0.3*0.95*1.1)

	// Animations and attachments pruning.
	animNames := map[string]bool{}
	for _, a := range model.Animations {
		animNames[a.Name] = true
	}
	if len(model.Animations) != 2 || !animNames["idle"] || !animNames["run"] {
		t.Fatalf("animations = %v, want idle/run", animNames)
	}
	if len(model.Attachments) != 1 || model.Attachments[0].Name != "orig_badge" {
		t.Fatalf("attachments = %+v, want only orig_badge", model.Attachments)
	}

	// Manifest contains source, version, change records and compliance flag.
	modelBytes, err := MarshalIndented(model)
	if err != nil {
		t.Fatalf("MarshalIndented: %v", err)
	}
	source := Source{
		Kind:        raw.SourceKind,
		GameVersion: raw.GameVersion,
		InputName:   filepath.Base(repoPath("tools", "model-import", "fixtures", "synthetic_character.raw.json")),
		InputSHA256: SHA256Hex(rawBytes),
	}
	manifest, err := BuildManifest(source, model, changes, "synthetic_character.json", modelBytes)
	if err != nil {
		t.Fatalf("BuildManifest: %v", err)
	}
	if err := VerifyManifestModel(manifest, modelBytes); err != nil {
		t.Fatalf("VerifyManifestModel: %v", err)
	}
	if manifest.Source.Kind != SourceSyntheticFixture || manifest.Source.GameVersion != "synthetic-1.0" {
		t.Fatalf("unexpected manifest source: %+v", manifest.Source)
	}
	if manifest.Compliance.RawGameAssetsIncluded {
		t.Fatal("manifest must declare rawGameAssetsIncluded=false")
	}
	rules := map[string]bool{}
	for _, c := range manifest.Changes {
		rules[c.Rule] = true
	}
	for _, want := range []string{
		"import_raw", "rename_node", "rename_bone", "rename_material",
		"simplify_materials", "replace_textures", "adjust_proportions",
		"decimate", "remove_animation", "remove_attachment",
	} {
		if !rules[want] {
			t.Fatalf("manifest missing change rule %q (have %v)", want, rules)
		}
	}

	// Committed example artifacts stay in sync and verify cleanly.
	gotModel, err := os.ReadFile(repoPath("shared", "models", "examples", "synthetic_character.json"))
	if err != nil {
		t.Fatalf("read committed example: %v", err)
	}
	if string(gotModel) != string(modelBytes) {
		t.Fatal("shared/models/examples/synthetic_character.json is stale; regenerate with model-import import")
	}
	gotManifest, err := os.ReadFile(repoPath("shared", "models", "examples", "synthetic_character.manifest.json"))
	if err != nil {
		t.Fatalf("read committed manifest: %v", err)
	}
	manifestBytes, err := MarshalIndented(manifest)
	if err != nil {
		t.Fatalf("marshal manifest: %v", err)
	}
	if string(gotManifest) != string(manifestBytes) {
		t.Fatal("shared/models/examples/synthetic_character.manifest.json is stale; regenerate with model-import import")
	}
}

func TestRepositoryCompliance(t *testing.T) {
	if err := VerifyModelsDir(repoPath("shared", "models")); err != nil {
		t.Fatalf("shared/models verification failed: %v", err)
	}
	if err := CheckNoRawAssets(repoPath("tools", "model-import")); err != nil {
		t.Fatalf("tools/model-import raw asset check failed: %v", err)
	}
}

func nodeNameSet(nodes []Node) map[string]bool {
	out := map[string]bool{}
	for _, n := range nodes {
		out[n.Name] = true
	}
	return out
}

func stringHasPrefix(s, prefix string) bool {
	return len(s) >= len(prefix) && s[:len(prefix)] == prefix
}

func assertNear(t *testing.T, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-6 {
		t.Fatalf("got %v, want %v", got, want)
	}
}
