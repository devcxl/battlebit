package audioimport

import (
	"encoding/json"
	"os"
	"testing"
)

func TestRequiredGameplaySlotCoverage(t *testing.T) {
	slotsPath := repoPath("shared", "audio", "slots.json")
	data, err := os.ReadFile(slotsPath)
	if err != nil {
		t.Fatalf("read slots.json: %v", err)
	}
	var sf SlotsFile
	if err := json.Unmarshal(data, &sf); err != nil {
		t.Fatalf("decode slots.json: %v", err)
	}
	byID := make(map[string]SlotSpec, len(sf.Slots))
	for _, s := range sf.Slots {
		byID[s.ID] = s
	}
	required := map[string]string{
		// weapons
		"weapon_fire_rifle":   CategoryWeapon,
		"weapon_fire_pistol":  CategoryWeapon,
		"weapon_fire_carbine": CategoryWeapon,
		"weapon_fire_pdw":     CategoryWeapon,
		"weapon_fire_smg":     CategoryWeapon,
		"weapon_fire_lsg":     CategoryWeapon,
		"weapon_fire_lmg":     CategoryWeapon,
		"weapon_fire_dmr":     CategoryWeapon,
		"weapon_fire_sniper":  CategoryWeapon,
		"weapon_reload":       CategoryWeapon,
		"weapon_dry_fire":     CategoryWeapon,
		"weapon_switch":       CategoryWeapon,
		"weapon_ads":          CategoryWeapon,
		// movement
		"player_footstep":     CategoryMovement,
		"player_footstep_alt": CategoryMovement,
		"player_sprint":       CategoryMovement,
		"player_jump":         CategoryMovement,
		"player_land":         CategoryMovement,
		// combat feedback
		"hit_marker":          CategoryCombat,
		"headshot_marker":     CategoryCombat,
		"kill_confirm":        CategoryCombat,
		"damage_taken":        CategoryCombat,
		"player_death":        CategoryCombat,
		"explosion":           CategoryCombat,
		"grenade_throw":       CategoryCombat,
		"bullet_impact_world": CategoryCombat,
		"bullet_impact_flesh": CategoryCombat,
		// medical placeholders (T20)
		"medical_bandage_use": CategoryMedical,
		"medical_revive":      CategoryMedical,
		"medical_kit_place":   CategoryMedical,
		"player_downed":       CategoryMedical,
		// destruction (T21)
		"part_damaged":        CategoryDestruction,
		"part_destroyed":      CategoryDestruction,
		"structure_collapsed": CategoryDestruction,
		"rubble_debris":       CategoryDestruction,
		// vehicles
		"vehicle_engine":      CategoryVehicle,
		"vehicle_engine_heli": CategoryVehicle,
		"vehicle_horn":        CategoryVehicle,
		"vehicle_collision":   CategoryVehicle,
		"vehicle_weapon":      CategoryVehicle,
		// ambient
		"ambience_wind": CategoryAmbient,
		// UI
		"ui_click":          CategoryUI,
		"ui_confirm":        CategoryUI,
		"ui_error":          CategoryUI,
		"ui_countdown":      CategoryUI,
		"ui_announce":       CategoryUI,
		"ui_capture":        CategoryUI,
		"ui_score":          CategoryUI,
		"ui_match_end":      CategoryUI,
		"ui_ticket_warning": CategoryUI,
		"ui_victory":        CategoryUI,
		"ui_defeat":         CategoryUI,
	}
	for id, category := range required {
		spec, ok := byID[id]
		if !ok {
			t.Errorf("required slot %q is missing from shared/audio/slots.json", id)
			continue
		}
		if spec.Category != category {
			t.Errorf("slot %q category = %q, want %q", id, spec.Category, category)
		}
		if spec.Synth == "" {
			t.Errorf("slot %q must define a deterministic synth recipe", id)
		}
	}
	// Non-spatial slots must stay non-spatial (UI/announcements/local feedback).
	for _, id := range []string{
		"ui_click", "ui_confirm", "ui_error", "ui_countdown", "ui_announce", "ui_capture", "ui_score", "ui_match_end",
		"ui_ticket_warning", "ui_victory", "ui_defeat",
		"hit_marker", "headshot_marker", "kill_confirm", "damage_taken", "player_downed",
	} {
		if spec, ok := byID[id]; ok && spec.Spatial {
			t.Errorf("slot %q must be non-spatial", id)
		}
	}
	// Verify manifest exists for every slot with provenance and a valid hash.
	manifestBytes, err := os.ReadFile(repoPath("shared", "audio", "manifest.json"))
	if err != nil {
		t.Fatalf("read manifest.json: %v", err)
	}
	var m Manifest
	if err := json.Unmarshal(manifestBytes, &m); err != nil {
		t.Fatalf("decode manifest.json: %v", err)
	}
	if len(m.Slots) != len(sf.Slots) {
		t.Fatalf("manifest slot count = %d, slots.json has %d", len(m.Slots), len(sf.Slots))
	}
	for _, entry := range m.Slots {
		if entry.Asset.Source.License == "" || len(entry.Asset.Processing) == 0 {
			t.Errorf("slot %q missing provenance/processing record", entry.ID)
		}
	}
	if err := VerifyAudioDir(repoPath("shared", "audio")); err != nil {
		t.Fatalf("VerifyAudioDir(shared/audio): %v", err)
	}
}
