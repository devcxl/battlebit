package placeables

import "testing"

func TestLoadConfigFileDefaultsAndPermissions(t *testing.T) {
	path := FindConfigPath()
	if path == "" {
		t.Fatal("placeables.json not found")
	}
	cfg, err := LoadConfigFile(path)
	if err != nil {
		t.Fatalf("LoadConfigFile: %v", err)
	}
	if cfg.C4.MaxPerPlayer != 6 {
		t.Fatalf("c4 maxPerPlayer = %d, want 6", cfg.C4.MaxPerPlayer)
	}
	if cfg.Mine.MaxPerPlayer != 4 {
		t.Fatalf("mine maxPerPlayer = %d, want 4", cfg.Mine.MaxPerPlayer)
	}
	if !ClassAllowed("engineer", cfg.Classes.C4) || ClassAllowed("support", cfg.Classes.C4) {
		t.Fatalf("c4 permissions unexpected: %v", cfg.Classes.C4)
	}
	if !ClassAllowed("engineer", cfg.Classes.Mine) || ClassAllowed("assault", cfg.Classes.Mine) {
		t.Fatalf("mine permissions unexpected: %v", cfg.Classes.Mine)
	}
	if !ClassAllowed("support", cfg.Classes.Fortification) || ClassAllowed("assault", cfg.Classes.Fortification) {
		t.Fatalf("fortification permissions unexpected: %v", cfg.Classes.Fortification)
	}
	if !ClassAllowed("engineer", cfg.Classes.Repair) || !ClassAllowed("support", cfg.Classes.Repair) {
		t.Fatalf("repair permissions unexpected: %v", cfg.Classes.Repair)
	}
	if _, ok := cfg.Fortification("large_hesco_wall"); !ok {
		t.Fatal("missing large_hesco_wall fortification")
	}
	if _, ok := cfg.Fortification("sandbag"); !ok {
		t.Fatal("missing sandbag fortification")
	}
	if len(cfg.C4.DesignParameters) == 0 || len(cfg.Fortifications[0].DesignParameters) == 0 {
		t.Fatal("design parameters must be annotated")
	}
}

func TestConfigValidationRejectsInvalidValues(t *testing.T) {
	cfg := DefaultConfig()
	cfg.C4.MaxPerPlayer = -1
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected invalid c4 limit rejection")
	}
	cfg = DefaultConfig()
	cfg.Fortifications[0].Width = 0
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected invalid fort width rejection")
	}
	cfg = DefaultConfig()
	cfg.Fortifications[0].MinPlaceDistance = cfg.Fortifications[0].PlaceDistance + 1
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected invalid placement distance rejection")
	}
	cfg = DefaultConfig()
	cfg.C4.AllowedSurfaces = []string{"flying"}
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected unknown surface rejection")
	}
}

func TestOverlayAndNormalize(t *testing.T) {
	cfg := DefaultConfig().Overlay(Config{
		C4: C4Config{MaxPerPlayer: 2, CooldownSeconds: 0.01, DetonateCooldownSeconds: 0.01},
	})
	cfg.FormatVersion = 0
	norm, err := cfg.Normalize()
	if err != nil {
		t.Fatalf("Normalize: %v", err)
	}
	if norm.C4.MaxPerPlayer != 2 || norm.C4.CooldownSeconds != 0.01 {
		t.Fatalf("overlay not applied: %+v", norm.C4)
	}
	if norm.Mine.MaxPerPlayer != 4 {
		t.Fatalf("defaults not preserved: %+v", norm.Mine)
	}
}
