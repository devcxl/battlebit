package modelimport

import (
	"strings"
	"testing"
)

func TestProjectGeneratedSourceKindAndCollapseDecimation(t *testing.T) {
	raw, cfg, _ := loadFixture(t)
	m, changes, err := ImportAndShape(raw, cfg)
	if err != nil {
		t.Fatalf("ImportAndShape: %v", err)
	}
	modelBytes, err := MarshalIndented(m)
	if err != nil {
		t.Fatalf("marshal model: %v", err)
	}
	manifest, err := BuildManifest(Source{
		Kind:        SourceProjectGenerated,
		GameVersion: "test-gen/1.0",
		InputName:   "test.raw.json",
		InputSHA256: strings.Repeat("a", 64),
	}, m, changes, "test.json", modelBytes)
	if err != nil {
		t.Fatalf("BuildManifest project_generated source: %v", err)
	}
	if err := VerifyManifestModel(manifest, modelBytes); err != nil {
		t.Fatalf("VerifyManifestModel: %v", err)
	}
	if manifest.Source.Kind != "project_generated" {
		t.Fatalf("source kind = %q", manifest.Source.Kind)
	}

	// Unknown strategy rejected; collapse strategy reduces triangles and records it.
	cfg.Simplify.Strategy = "magic"
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected unknown simplify.strategy rejection")
	}
	cfg.Simplify.Strategy = "collapse"
	cfg.Simplify.TriangleRatio = 0.6
	m2, changes2, err := ImportAndShape(raw, cfg)
	if err != nil {
		t.Fatalf("ImportAndShape collapse: %v", err)
	}
	if err := ValidateModel(m2); err != nil {
		t.Fatalf("ValidateModel collapse: %v", err)
	}
	before := 12 * len(raw.Meshes)
	if _, tris := ModelStats(m2); tris >= before || tris == 0 {
		t.Fatalf("collapse triangles = %d, want in (0, %d)", tris, before)
	}
	found := false
	for _, c := range changes2 {
		if c.Rule == "decimate" && strings.Contains(c.Summary, "strategy collapse") {
			found = true
		}
	}
	if !found {
		t.Fatalf("collapse change record missing: %+v", changes2)
	}
}
