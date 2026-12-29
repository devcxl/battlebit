package modelgen

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"testing"

	"github.com/devcxl/battlebit/server/internal/modelimport"
)

func repoPath(parts ...string) string {
	return filepath.Join(append([]string{"..", "..", ".."}, parts...)...)
}

func TestInventoryRosterCountsAndUniqueness(t *testing.T) {
	if len(CharacterClasses) != 5 {
		t.Fatalf("classes = %d, want 5", len(CharacterClasses))
	}
	if len(Weapons) != 47 {
		t.Fatalf("weapons = %d, want 47", len(Weapons))
	}
	if len(Vehicles) != 3 {
		t.Fatalf("vehicles = %d, want 3", len(Vehicles))
	}
	classIDs := map[string]bool{}
	for _, c := range CharacterClasses {
		if classIDs[c.ID] {
			t.Fatalf("duplicate class id %q", c.ID)
		}
		classIDs[c.ID] = true
	}
	weaponIDs := map[string]bool{}
	weaponNames := map[string]bool{}
	categoryCounts := map[string]int{}
	for _, w := range Weapons {
		if weaponIDs[w.ID] {
			t.Fatalf("duplicate weapon id %q", w.ID)
		}
		if weaponNames[w.Name] {
			t.Fatalf("duplicate weapon name %q", w.Name)
		}
		weaponIDs[w.ID] = true
		weaponNames[w.Name] = true
		categoryCounts[w.Category]++
	}
	if len(categoryCounts) != 9 {
		t.Fatalf("weapon categories = %d, want 9 (%v)", len(categoryCounts), categoryCounts)
	}
	vehicleIDs := map[string]bool{}
	for _, v := range Vehicles {
		if vehicleIDs[v.ID] {
			t.Fatalf("duplicate vehicle id %q", v.ID)
		}
		vehicleIDs[v.ID] = true
	}
	// Required names from the wiki/facts roster.
	for _, want := range []string{"m4a1", "ak74", "mp7", "m200", "desert_eagle", "scorpion_evo", "ultimax_100", "mk14_ebr", "m110", "svd"} {
		if !weaponIDs[want] {
			t.Fatalf("missing required weapon %q", want)
		}
	}
	for _, want := range []string{"assault", "medic", "engineer", "support", "recon"} {
		if !classIDs[want] {
			t.Fatalf("missing required class %q", want)
		}
	}
	for _, want := range []string{"apc", "truck", "helicopter"} {
		if !vehicleIDs[want] {
			t.Fatalf("missing required vehicle %q", want)
		}
	}
}

func TestRenderAllDeterministicAndAuditable(t *testing.T) {
	a, err := RenderAll()
	if err != nil {
		t.Fatalf("RenderAll: %v", err)
	}
	b, err := RenderAll()
	if err != nil {
		t.Fatalf("RenderAll second: %v", err)
	}
	if len(a) != len(b) {
		t.Fatalf("non-deterministic file count: %d vs %d", len(a), len(b))
	}
	for rel, bytesA := range a {
		bytesB, ok := b[rel]
		if !ok || !bytes.Equal(bytesA, bytesB) {
			t.Fatalf("non-deterministic artifact %s", rel)
		}
	}

	// Verify all generated files into a temp models dir (keeping examples for registry).
	dir := t.TempDir()
	exampleRel := []string{
		"examples/synthetic_character.json",
		"examples/synthetic_character.manifest.json",
		"examples/synthetic_vehicle.json",
		"examples/synthetic_vehicle.manifest.json",
		"examples/synthetic_weapon.json",
		"examples/synthetic_weapon.manifest.json",
	}
	for _, rel := range exampleRel {
		data, err := os.ReadFile(repoPath("shared", "models", filepath.FromSlash(rel)))
		if err != nil {
			t.Fatal(err)
		}
		dst := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dst, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for rel, data := range a {
		dst := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dst, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := modelimport.VerifyModelsDir(dir); err != nil {
		t.Fatalf("VerifyModelsDir generated set: %v", err)
	}

	// Registry covers 5 classes + 47 weapons + 3 vehicles + 3 legacy fixtures = 58.
	var registry struct {
		Models map[string]struct {
			Manifest string `json:"manifest"`
		} `json:"models"`
	}
	if err := json.Unmarshal(a["registry.json"], &registry); err != nil {
		t.Fatalf("decode registry: %v", err)
	}
	if len(registry.Models) != 58 {
		t.Fatalf("registry entries = %d, want 58", len(registry.Models))
	}
	prefixCounts := map[string]int{}
	for key := range registry.Models {
		for _, p := range []string{"character:", "weapon:", "vehicle:"} {
			if bytes.HasPrefix([]byte(key), []byte(p)) {
				prefixCounts[p]++
			}
		}
	}
	if prefixCounts["character:"] != 5 || prefixCounts["weapon:"] != 47 || prefixCounts["vehicle:"] != 3 {
		t.Fatalf("registry prefix counts = %v", prefixCounts)
	}
	for _, legacy := range []string{"character", "vehicle", "weapon"} {
		if _, ok := registry.Models[legacy]; !ok {
			t.Fatalf("registry missing legacy key %q", legacy)
		}
	}

	// Audit: every production manifest must record project_generated source,
	// hash, generator version, full shaping rules and compliance=false.
	requiredRules := []string{
		"generate_raw", "import_raw", "rename_node", "rename_material",
		"simplify_materials", "replace_textures", "adjust_proportions", "decimate",
	}
	productionManifests := 0
	for rel, data := range a {
		if filepath.Ext(rel) != ".json" || filepath.Base(rel) == "registry.json" || filepath.Ext(filepath.Base(rel)) == "" {
			continue
		}
		if len(rel) < 14 || rel[len(rel)-14:] != ".manifest.json" {
			continue
		}
		var m modelimport.Manifest
		if err := json.Unmarshal(data, &m); err != nil {
			t.Fatalf("%s: %v", rel, err)
		}
		if m.Source.Kind != modelimport.SourceProjectGenerated {
			t.Fatalf("%s: source.kind = %q", rel, m.Source.Kind)
		}
		if m.Source.GameVersion != GeneratorVersion {
			t.Fatalf("%s: gameVersion = %q", rel, m.Source.GameVersion)
		}
		if len(m.Source.InputSHA256) != 64 || m.Source.InputName == "" {
			t.Fatalf("%s: missing input hash/name", rel)
		}
		if m.Compliance.RawGameAssetsIncluded {
			t.Fatalf("%s: rawGameAssetsIncluded must be false", rel)
		}
		rules := map[string]bool{}
		for _, c := range m.Changes {
			rules[c.Rule] = true
		}
		for _, rule := range requiredRules {
			if !rules[rule] {
				t.Fatalf("%s: missing change rule %q", rel, rule)
			}
		}
		if m.Model.Type != "weapon" {
			for _, rule := range []string{"rename_bone", "remove_animation", "remove_attachment"} {
				if !rules[rule] {
					t.Fatalf("%s: missing change rule %q", rel, rule)
				}
			}
		} else if !rules["remove_attachment"] {
			t.Fatalf("%s: missing remove_attachment rule", rel)
		}
		productionManifests++
	}
	if productionManifests != 55 {
		t.Fatalf("production manifests = %d, want 55", productionManifests)
	}
}

func TestCommittedModelSetInSync(t *testing.T) {
	generated, err := RenderAll()
	if err != nil {
		t.Fatalf("RenderAll: %v", err)
	}
	keys := make([]string, 0, len(generated))
	for k := range generated {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, rel := range keys {
		path := repoPath("shared", "models", filepath.FromSlash(rel))
		committed, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("missing committed artifact %s: %v", rel, err)
		}
		if !bytes.Equal(committed, generated[rel]) {
			t.Fatalf("%s is stale; run `cd server && go run ./cmd/model-gen -dir ../shared/models`", rel)
		}
	}
}

func TestRepositoryModelSetVerifies(t *testing.T) {
	dir := repoPath("shared", "models")
	if err := modelimport.VerifyModelsDir(dir); err != nil {
		t.Fatalf("verify shared/models: %v", err)
	}
	if err := modelimport.CheckNoRawAssets(repoPath("tools", "model-import")); err != nil {
		t.Fatalf("raw asset check: %v", err)
	}
}

func TestMaterialPartitionsDetailsAndBudget(t *testing.T) {
	files, err := RenderAll()
	if err != nil {
		t.Fatalf("RenderAll: %v", err)
	}
	totalTris := 0
	totalVerts := 0
	for rel, data := range files {
		if len(rel) < 5 || rel[len(rel)-5:] != ".json" || filepath.Base(rel) == "registry.json" {
			continue
		}
		if len(rel) >= 14 && rel[len(rel)-14:] == ".manifest.json" {
			continue
		}
		var m modelimport.Model
		if err := json.Unmarshal(data, &m); err != nil {
			t.Fatalf("%s: %v", rel, err)
		}
		if m.Type != "character" && m.Type != "weapon" && m.Type != "vehicle" {
			continue
		}
		verts, tris := 0, 0
		for _, mesh := range m.Meshes {
			verts += len(mesh.Positions)
			tris += len(mesh.Indices) / 3
		}
		totalVerts += verts
		totalTris += tris
		if len(m.Materials) < 3 {
			t.Fatalf("%s: expected >=3 material partitions, got %d", rel, len(m.Materials))
		}
		slots := map[string][4]float64{}
		hasTeam := false
		for _, mat := range m.Materials {
			for _, suffix := range []string{"primary", "detail", "accent", "team", "hull"} {
				if len(mat.Name) >= len(suffix) && mat.Name[len(mat.Name)-len(suffix):] == suffix {
					slots[suffix] = mat.BaseColorFactor
					if suffix == "team" {
						hasTeam = true
					}
				}
			}
		}
		if m.Type == "character" || m.Type == "vehicle" {
			if !hasTeam {
				t.Fatalf("%s: missing team marker material slot", rel)
			}
			primarySlot := "primary"
			if m.Type == "vehicle" {
				primarySlot = "hull"
			}
			if slots[primarySlot] == slots["team"] {
				t.Fatalf("%s: team slot must be distinct from body color", rel)
			}
		}
		switch m.Type {
		case "character":
			if tris < 600 || tris > 1500 {
				t.Fatalf("%s: character tris %d outside detail budget 600..1500", rel, tris)
			}
			animNames := map[string]bool{}
			for _, anim := range m.Animations {
				animNames[anim.Name] = true
			}
			for _, want := range []string{"idle", "run", "fire", "hit", "downed", "death"} {
				if !animNames[want] {
					t.Fatalf("%s: missing character animation %q", rel, want)
				}
			}
			if m.Skeleton == nil || len(m.Skeleton.Joints) < 12 {
				t.Fatalf("%s: expected articulated skeleton >=12 joints", rel)
			}
		case "weapon":
			if tris < 120 || tris > 400 {
				t.Fatalf("%s: weapon tris %d outside detail budget 120..400", rel, tris)
			}
		case "vehicle":
			if tris < 300 || tris > 900 {
				t.Fatalf("%s: vehicle tris %d outside detail budget 300..900", rel, tris)
			}
		}
	}
	if totalTris > 22000 {
		t.Fatalf("total production triangles %d exceeds budget 22000", totalTris)
	}
	if totalVerts > 34000 {
		t.Fatalf("total production vertices %d exceeds budget 34000", totalVerts)
	}
}
