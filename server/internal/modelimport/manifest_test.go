package modelimport

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func validManifestFixture(t *testing.T) (*Manifest, []byte) {
	t.Helper()
	raw, cfg, rawBytes := loadFixture(t)
	model, changes, err := ImportAndShape(raw, cfg)
	if err != nil {
		t.Fatalf("ImportAndShape: %v", err)
	}
	modelBytes, err := MarshalIndented(model)
	if err != nil {
		t.Fatalf("MarshalIndented: %v", err)
	}
	source := Source{
		Kind:        raw.SourceKind,
		GameVersion: raw.GameVersion,
		InputName:   "synthetic_character.raw.json",
		InputSHA256: SHA256Hex(rawBytes),
	}
	manifest, err := BuildManifest(source, model, changes, "synthetic_character.json", modelBytes)
	if err != nil {
		t.Fatalf("BuildManifest: %v", err)
	}
	return manifest, modelBytes
}

func TestManifestValidation(t *testing.T) {
	base, modelBytes := validManifestFixture(t)
	if err := VerifyManifestModel(base, modelBytes); err != nil {
		t.Fatalf("valid manifest rejected: %v", err)
	}

	cases := []struct {
		name   string
		mutate func(*Manifest)
		want   string
	}{
		{"schema", func(m *Manifest) { m.SchemaVersion = "x" }, "schemaVersion"},
		{"source kind", func(m *Manifest) { m.Source.Kind = "steam_cache" }, "source.kind"},
		{"missing game version", func(m *Manifest) { m.Source.GameVersion = "" }, "gameVersion"},
		{"bad input sha", func(m *Manifest) { m.Source.InputSHA256 = "abc" }, "inputSha256"},
		{"missing changes", func(m *Manifest) { m.Changes = nil }, "at least one change"},
		{"empty change", func(m *Manifest) { m.Changes = []Change{{Rule: "", Summary: "x"}} }, "requires rule"},
		{"raw included true", func(m *Manifest) { m.Compliance.RawGameAssetsIncluded = true }, "rawGameAssetsIncluded"},
		{"traversal path", func(m *Manifest) { m.Model.File = "../x.json" }, "stay inside"},
		{"absolute path", func(m *Manifest) { m.Model.File = "/tmp/x.json" }, "relative"},
		{"non json path", func(m *Manifest) { m.Model.File = "model.glb" }, ".json"},
		{"bad model sha", func(m *Manifest) { m.Model.SHA256 = "deadbeef" }, "sha256"},
		{"zero counts", func(m *Manifest) { m.Model.Vertices = 0 }, "positive"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m := *base
			tc.mutate(&m)
			err := ValidateManifest(&m)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want substring %q", err, tc.want)
			}
		})
	}

	// Hash mismatch and tampered model are caught by VerifyManifestModel.
	tampered := append([]byte{}, modelBytes...)
	tampered[0] = ' '
	if err := VerifyManifestModel(base, tampered); err == nil {
		t.Fatal("expected hash mismatch error")
	}
}

func TestVerifyModelsDirCompliance(t *testing.T) {
	dir := t.TempDir()
	raw, cfg, rawBytes := loadFixture(t)
	model, changes, err := ImportAndShape(raw, cfg)
	if err != nil {
		t.Fatalf("ImportAndShape: %v", err)
	}
	modelBytes, err := MarshalIndented(model)
	if err != nil {
		t.Fatalf("marshal model: %v", err)
	}
	source := Source{
		Kind:        raw.SourceKind,
		GameVersion: raw.GameVersion,
		InputName:   "synthetic_character.raw.json",
		InputSHA256: SHA256Hex(rawBytes),
	}
	manifest, err := BuildManifest(source, model, changes, "character.json", modelBytes)
	if err != nil {
		t.Fatalf("BuildManifest: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "character.json"), modelBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	manifestBytes, err := MarshalIndented(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "character.manifest.json"), manifestBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyModelsDir(dir); err != nil {
		t.Fatalf("clean dir rejected: %v", err)
	}

	// Raw game/unpacked binary extension is rejected.
	rawAsset := filepath.Join(dir, "unpacked", "character.glb")
	if err := os.MkdirAll(filepath.Dir(rawAsset), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rawAsset, []byte("fake-binary"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyModelsDir(dir); err == nil || !strings.Contains(err.Error(), "raw/binary asset not allowed") {
		t.Fatalf("expected raw asset rejection, got %v", err)
	}
	if err := os.Remove(rawAsset); err != nil {
		t.Fatal(err)
	}

	// Manifest claiming bundled raw assets is rejected.
	badManifest := *manifest
	badManifest.Compliance.RawGameAssetsIncluded = true
	badBytes, _ := MarshalIndented(&badManifest)
	if err := os.WriteFile(filepath.Join(dir, "character.manifest.json"), badBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyModelsDir(dir); err == nil || !strings.Contains(err.Error(), "rawGameAssetsIncluded") {
		t.Fatalf("expected compliance rejection, got %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "character.manifest.json"), manifestBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	// Orphan model without manifest is rejected.
	orphan := filepath.Join(dir, "orphan.json")
	if err := os.WriteFile(orphan, modelBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyModelsDir(dir); err == nil || !strings.Contains(err.Error(), "no manifest") {
		t.Fatalf("expected orphan model rejection, got %v", err)
	}
	if err := os.Remove(orphan); err != nil {
		t.Fatal(err)
	}

	// Raw unpacked document stored in models dir is rejected.
	rawCopy := filepath.Join(dir, "raw.json")
	rawDoc, _ := json.Marshal(raw)
	if err := os.WriteFile(rawCopy, rawDoc, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyModelsDir(dir); err == nil || !strings.Contains(err.Error(), "raw unpacked documents") {
		t.Fatalf("expected raw document rejection, got %v", err)
	}
	if err := os.Remove(rawCopy); err != nil {
		t.Fatal(err)
	}

	// Tampered model fails hash check.
	if err := os.WriteFile(filepath.Join(dir, "character.json"), append(modelBytes, ' '), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyModelsDir(dir); err == nil || !strings.Contains(err.Error(), "sha256") {
		t.Fatalf("expected hash rejection, got %v", err)
	}
}
