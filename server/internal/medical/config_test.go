package medical

import "testing"

func TestDefaultConfigMatchesSharedFile(t *testing.T) {
	path := FindConfigPath()
	if path == "" {
		t.Fatal("shared/data/medical.json not found")
	}
	loaded, err := LoadConfigFile(path)
	if err != nil {
		t.Fatalf("LoadConfigFile: %v", err)
	}
	want := DefaultConfig()
	if loaded != want {
		t.Fatalf("medical.json = %+v, want defaults %+v", loaded, want)
	}
}

func TestConfigNormalizeOverlayAndTicks(t *testing.T) {
	cfg := DefaultConfig().Overlay(Config{
		BleedDurationSeconds: 1.5,
		ReviveSeconds:        2,
		BeaconDemo:           true,
		VehicleDemo:          true,
	})
	normalized, err := cfg.Normalize()
	if err != nil {
		t.Fatalf("Normalize: %v", err)
	}
	if normalized.BleedDurationSeconds != 1.5 || normalized.ReviveSeconds != 2 || !normalized.BeaconDemo || !normalized.VehicleDemo {
		t.Fatalf("overlay not applied: %+v", normalized)
	}
	if got := Ticks(2.0, 60); got != 120 {
		t.Fatalf("Ticks(2,60) = %d, want 120", got)
	}
	if got := Ticks(5.0, 60); got != 300 {
		t.Fatalf("Ticks(5,60) = %d, want 300", got)
	}
	if got := Ticks(0.1, 60); got != 6 {
		t.Fatalf("Ticks(0.1,60) = %d, want 6", got)
	}
	if _, err := (Config{DragSpeedMultiplier: 2, BleedDurationSeconds: 1, ReviveSeconds: 1, ReviveRange: 1,
		BandageSelfSeconds: 1, DragRange: 1, DragBreakDistance: 1, MedicKitHealPerSecond: 1,
		MedicKitRange: 1, MedicKitDurationSeconds: 1, MedicKitPlaceHealPerSecond: 1,
		MedicKitPlaceRadius: 1, MedicKitPlaceDurationSecs: 1}).Normalize(); err == nil {
		t.Fatal("expected invalid drag speed rejection")
	}
}
