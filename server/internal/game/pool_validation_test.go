package game

import (
	"strings"
	"testing"
)

func TestRoomPoolConfigRejectsLegacyMapInOfficial256Pool(t *testing.T) {
	cfg := DefaultConquest256RoomPoolConfig()
	cfg.Template.Map = legacyDebugMap
	if _, err := cfg.normalize(); err == nil || !strings.Contains(err.Error(), "saltline-2km") {
		t.Fatalf("expected saltline map isolation error, got %v", err)
	}
}

func TestRoomPoolConfigRejectsDebugRoomOver32Players(t *testing.T) {
	cfg := DefaultRoomPoolConfig()
	cfg.Template.MaxPlayers = 64
	if _, err := cfg.normalize(); err == nil || !strings.Contains(err.Error(), "at most 32") {
		t.Fatalf("expected <=32 debug room error, got %v", err)
	}
}

func TestRoomPoolConfigRejectsLegacyMapWithLargeCapacity(t *testing.T) {
	cfg := DefaultRoomPoolConfig()
	cfg.Template.Map = legacyDebugMap
	cfg.Template.Mode = "conquest-256"
	cfg.Template.MaxPlayers = 256
	if _, err := cfg.normalize(); err == nil {
		t.Fatal("expected legacy map 256-player config to be rejected")
	}
}

func TestRoomPoolConfigPresetsAreIndependent(t *testing.T) {
	debug := DefaultRoomPoolConfig()
	debug.Template.MaxPlayers = 16
	fresh := DefaultRoomPoolConfig()
	if fresh.Template.MaxPlayers != 32 || fresh.Template.Map != "training-400m" {
		t.Fatalf("debug preset mutated: %+v", fresh.Template)
	}
	conquest, err := RoomPoolConfigForPreset(RoomPresetConquest256)
	if err != nil {
		t.Fatalf("conquest preset: %v", err)
	}
	if conquest.Template.Map != officialConquestMap || conquest.Template.MaxPlayers != 256 || conquest.Template.BotsPerTeam != 6 {
		t.Fatalf("unexpected 256 preset: %+v", conquest.Template)
	}
	cfg := conquest
	cfg.Template.Map = legacyDebugMap
	again, _ := RoomPoolConfigForPreset(RoomPresetConquest256)
	if again.Template.Map != officialConquestMap {
		t.Fatalf("conquest preset mutated: %+v", again.Template)
	}
}

func TestRoomPoolConfigBotsPerTeamValidationAndDisable(t *testing.T) {
	debug := DefaultRoomPoolConfig()
	if debug.Template.BotsPerTeam != 0 {
		t.Fatalf("debug preset BotsPerTeam = %d, want 0 (opt-in)", debug.Template.BotsPerTeam)
	}
	cfg := DefaultConquest256RoomPoolConfig()
	cfg.Template.BotsPerTeam = 0
	if normalized, err := cfg.normalize(); err != nil || normalized.Template.BotsPerTeam != 0 {
		t.Fatalf("BotsPerTeam=0 disable rejected: %+v err=%v", normalized.Template, err)
	}
	cfg.Template.BotsPerTeam = 65
	if _, err := cfg.normalize(); err == nil || !strings.Contains(err.Error(), "per team") {
		t.Fatalf("expected per-team bound error, got %v", err)
	}
}
