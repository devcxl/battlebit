package special

import (
	"strings"
	"testing"
)

func TestLoadConfigFileValidatesDesignParametersAndAnnotations(t *testing.T) {
	path := FindConfigPath()
	if path == "" {
		t.Fatal("special-equipment.json not found")
	}
	cfg, err := LoadConfigFile(path)
	if err != nil {
		t.Fatalf("LoadConfigFile: %v", err)
	}
	if cfg.RiotShield.GadgetID != "riot_shield" || cfg.RiotShield.FrontDamageReduction <= 0 {
		t.Fatalf("riot shield config = %+v", cfg.RiotShield)
	}
	if !ClassAllowed("assault", cfg.Classes.RiotShield) || ClassAllowed("support", cfg.Classes.RiotShield) {
		t.Fatalf("riot shield class permissions = %+v", cfg.Classes)
	}
	sledge, ok := cfg.Tool("sledge_hammer")
	if !ok || sledge.GadgetID != "sledge_hammer" || sledge.PartTypeMultiplier("wall") <= 1 {
		t.Fatalf("sledge tool = %+v ok=%v", sledge, ok)
	}
	pick, ok := cfg.Tool("pickaxe")
	if !ok || pick.GadgetID != "sledge_hammer" || !pick.AllowsPartType("wall") {
		t.Fatalf("pickaxe tool = %+v ok=%v", pick, ok)
	}
	if pick.AllowsPartType("railing") {
		t.Fatal("pickaxe should reject unlisted part types")
	}
	heavy, ok := cfg.AmmoKit("heavy_ammo_kit")
	if !ok || heavy.ThrowablesAmount <= 0 || heavy.ExplosivesAmount <= 0 {
		t.Fatalf("heavy ammo kit = %+v ok=%v", heavy, ok)
	}
	if !ClassAllowed("support", cfg.Classes.HeavyAmmoKit) || ClassAllowed("assault", cfg.Classes.HeavyAmmoKit) {
		t.Fatalf("heavy kit class permissions = %+v", cfg.Classes)
	}
	if len(cfg.DesignParameters) == 0 || cfg.Source == "" {
		t.Fatal("annotation fields missing")
	}
}

func TestLoadConfigRejectsInvalidValues(t *testing.T) {
	base, err := LoadConfigFile(FindConfigPath())
	if err != nil {
		t.Fatalf("load base: %v", err)
	}
	if err := base.Validate(); err != nil {
		t.Fatalf("base validate: %v", err)
	}
	bad := *base
	bad.RiotShield.FrontDamageReduction = 1.2
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "frontDamageReduction") {
		t.Fatalf("expected frontDamageReduction error, got %v", err)
	}
	bad2 := *base
	bad2.GrapplingHook.MaxDistance = 1
	if err := bad2.Validate(); err == nil {
		t.Fatal("expected grapple distance error")
	}
	bad3 := *base
	bad3.AmmoKits = append([]AmmoKitConfig(nil), base.AmmoKits...)
	bad3.AmmoKits[0].MaxCharges = 0
	if err := bad3.Validate(); err == nil {
		t.Fatal("expected ammo kit limits error")
	}
}
