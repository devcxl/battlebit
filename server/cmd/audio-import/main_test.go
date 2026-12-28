package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCLIFixtureConvertVerify(t *testing.T) {
	tmp := t.TempDir()
	specPath := filepath.Join("..", "..", "..", "tools", "audio-import", "fixtures", "synthetic_tone.spec.json")
	cfgPath := filepath.Join("..", "..", "..", "tools", "audio-import", "config", "convert.example.json")
	rawPath := filepath.Join(tmp, "raw-fixture.wav")
	if err := runFixture([]string{"-spec", specPath, "-out", rawPath}); err != nil {
		t.Fatalf("runFixture: %v", err)
	}
	outDir := filepath.Join(tmp, "out")
	outPath := filepath.Join(outDir, "weapon_fire_example.wav")
	manifestPath := filepath.Join(outDir, "manifest.json")
	if err := runConvert([]string{
		"-in", rawPath,
		"-out", outPath,
		"-manifest", manifestPath,
		"-config", cfgPath,
		"-source-kind", "converted-original",
		"-game-version", "2.2.5-hotfix-synthetic",
		"-slot", "weapon_fire_rifle",
	}); err != nil {
		t.Fatalf("runConvert: %v", err)
	}
	if _, err := os.Stat(outPath); err != nil {
		t.Fatalf("output missing: %v", err)
	}
	if err := runVerify([]string{"-dir", outDir}); err != nil {
		t.Fatalf("runVerify: %v", err)
	}
	// Raw fixture must not be inside the processed output directory.
	if _, err := os.Stat(filepath.Join(outDir, "raw-fixture.wav")); err == nil {
		t.Fatal("raw fixture should not be copied into output directory")
	}
}

func TestCLIConvertRejectsCC0WithoutSource(t *testing.T) {
	tmp := t.TempDir()
	specPath := filepath.Join("..", "..", "..", "tools", "audio-import", "fixtures", "synthetic_tone.spec.json")
	rawPath := filepath.Join(tmp, "raw.wav")
	if err := runFixture([]string{"-spec", specPath, "-out", rawPath}); err != nil {
		t.Fatal(err)
	}
	err := runConvert([]string{
		"-in", rawPath,
		"-out", filepath.Join(tmp, "out", "cc0.wav"),
		"-source-kind", "cc0",
		"-slot", "ui_confirm",
	})
	if err == nil {
		t.Fatal("expected cc0 convert without source-url to fail")
	}
}

func TestCLISynthesizeTempDir(t *testing.T) {
	tmp := t.TempDir()
	slotsPath := filepath.Join("..", "..", "..", "shared", "audio", "slots.json")
	slotsBytes, err := os.ReadFile(slotsPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "slots.json"), slotsBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := runSynthesize([]string{"-dir", tmp}); err != nil {
		t.Fatalf("runSynthesize: %v", err)
	}
	if err := runVerify([]string{"-dir", tmp}); err != nil {
		t.Fatalf("runVerify synthesized dir: %v", err)
	}
}

func TestCLIVerifyRepositorySharedAudioAndTools(t *testing.T) {
	audioDir := filepath.Join("..", "..", "..", "shared", "audio")
	toolsDir := filepath.Join("..", "..", "..", "tools", "audio-import")
	if err := runVerify([]string{"-dir", audioDir, "-tools", toolsDir}); err != nil {
		t.Fatalf("runVerify repo: %v", err)
	}
}
