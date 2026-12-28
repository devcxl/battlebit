package main

import (
	"os"
	"path/filepath"
	"testing"
)

func repoPath(parts ...string) string {
	return filepath.Join(append([]string{"..", "..", ".."}, parts...)...)
}

func TestCLIImportShapeValidateVerify(t *testing.T) {
	dir := t.TempDir()
	modelPath := filepath.Join(dir, "character.json")
	manifestPath := filepath.Join(dir, "character.manifest.json")
	rawPath := repoPath("tools", "model-import", "fixtures", "synthetic_character.raw.json")
	cfgPath := repoPath("tools", "model-import", "config", "shape.example.json")

	if err := runImport([]string{
		"-in", rawPath,
		"-config", cfgPath,
		"-out", modelPath,
		"-manifest", manifestPath,
	}); err != nil {
		t.Fatalf("runImport: %v", err)
	}
	if err := runValidate([]string{"-manifest", manifestPath}); err != nil {
		t.Fatalf("runValidate: %v", err)
	}
	if err := runVerify([]string{"-dir", dir}); err != nil {
		t.Fatalf("runVerify: %v", err)
	}

	// Shape an already valid model with a second config.
	shapeCfg := filepath.Join(dir, "shape2.json")
	cfgJSON := []byte(`{
  "renames": {"nodes": {"body": "torso"}},
  "animations": {"remove": ["run"]}
}`)
	if err := os.WriteFile(shapeCfg, cfgJSON, 0o644); err != nil {
		t.Fatal(err)
	}
	shapedPath := filepath.Join(dir, "character_v2.json")
	shapedManifest := filepath.Join(dir, "character_v2.manifest.json")
	if err := runShape([]string{
		"-in", modelPath,
		"-out", shapedPath,
		"-config", shapeCfg,
		"-manifest", shapedManifest,
		"-source-kind", "local_game_unpack",
		"-game-version", "2.2.5-hotfix",
	}); err != nil {
		t.Fatalf("runShape: %v", err)
	}
	if err := runValidate([]string{"-model", shapedPath, "-manifest", shapedManifest}); err != nil {
		t.Fatalf("validate shaped: %v", err)
	}
	if err := runVerify([]string{"-dir", dir}); err != nil {
		t.Fatalf("verify dir after shape: %v", err)
	}
}
