package combat

import (
	"errors"
	"math"
	"testing"
)

func defaultAttachments(t *testing.T) *AttachmentRegistry {
	t.Helper()
	reg, err := LoadAttachmentRegistryFile(DefaultAttachmentsPath())
	if err != nil {
		t.Fatalf("LoadAttachmentRegistryFile: %v", err)
	}
	return reg
}

func TestAttachmentsCatalogSchemaAndSlots(t *testing.T) {
	reg := defaultAttachments(t)
	weapons := defaultRegistry(t)
	if err := reg.ValidateAgainst(weapons); err != nil {
		t.Fatalf("ValidateAgainst: %v", err)
	}
	if reg.Unlocks.Enabled || !reg.Unlocks.AllDefaultUnlocked {
		t.Fatalf("attachment unlock policy = %+v", reg.Unlocks)
	}
	if len(reg.Slots) < 4 || len(reg.Attachments) < 20 {
		t.Fatalf("attachment catalog too small: slots=%d attachments=%d", len(reg.Slots), len(reg.Attachments))
	}
	wantSlots := map[string]bool{"optic": false, "muzzle": false, "underbarrel": false, "magazine": false, "stock": false, "grip": false, "laser": false}
	for _, s := range reg.Slots {
		if _, ok := wantSlots[s.ID]; ok {
			wantSlots[s.ID] = true
		}
	}
	for slot, ok := range wantSlots {
		if !ok {
			t.Fatalf("missing required attachment slot %q", slot)
		}
	}
	for _, a := range reg.Attachments {
		if a.Source == "" || a.Notes == "" {
			t.Fatalf("attachment %s missing provenance", a.ID)
		}
		if len(a.Modifiers) == 0 && a.AudioSlot == "" {
			t.Fatalf("attachment %s has no modifier", a.ID)
		}
		for _, m := range a.Modifiers {
			if !supportedModifierStats[m.Stat] {
				t.Fatalf("attachment %s unknown stat %s", a.ID, m.Stat)
			}
			if m.Op != "add" && m.Op != "mul" {
				t.Fatalf("attachment %s unknown op %s", a.ID, m.Op)
			}
		}
	}
}

func TestAttachmentEffectiveModifiers(t *testing.T) {
	reg := defaultAttachments(t)
	weapons := defaultRegistry(t)
	m4a1, _ := weapons.WeaponByID("m4a1")
	base := *m4a1
	base.Falloff = append([]FalloffPoint(nil), m4a1.Falloff...)

	eff, canonical, err := reg.EffectiveWeapon(m4a1, []string{"extended_mag", "red_dot", "suppressor", "vertical_grip", "tactical_stock", "stubby_grip", "laser_sight"})
	if err != nil {
		t.Fatalf("EffectiveWeapon: %v", err)
	}
	if len(canonical) != 7 {
		t.Fatalf("canonical ids = %v", canonical)
	}
	// Canonical ordering matches slot registry order: optic, muzzle, underbarrel, magazine, stock, grip, laser.
	wantOrder := []string{"red_dot", "suppressor", "vertical_grip", "extended_mag", "tactical_stock", "stubby_grip", "laser_sight"}
	for i, id := range wantOrder {
		if canonical[i] != id {
			t.Fatalf("canonical[%d] = %s, want %s (%v)", i, canonical[i], id, canonical)
		}
	}
	if math.Abs(eff.Damage-base.Damage) > 1e-9 {
		t.Fatalf("damage changed unexpectedly: %v", eff.Damage)
	}
	if eff.MagazineSize != 40 {
		t.Fatalf("magazineSize = %d, want 40", eff.MagazineSize)
	}
	if eff.ReserveAmmo != 140 {
		t.Fatalf("reserveAmmo = %d, want 140", eff.ReserveAmmo)
	}
	wantReload := base.ReloadTime * 1.08
	if math.Abs(eff.ReloadTime-wantReload) > 1e-9 {
		t.Fatalf("reloadTime = %v, want %v", eff.ReloadTime, wantReload)
	}
	wantADS := base.ADSTime * 1.02 * 1.03 * 1.05 * 0.97
	if math.Abs(eff.ADSTime-wantADS) > 1e-9 {
		t.Fatalf("adsTime = %v, want %v", eff.ADSTime, wantADS)
	}
	wantPitch := base.Recoil.Pitch * 0.95 * 0.82 * 0.88
	if math.Abs(eff.Recoil.Pitch-wantPitch) > 1e-9 {
		t.Fatalf("recoilPitch = %v, want %v", eff.Recoil.Pitch, wantPitch)
	}
	wantYaw := base.Recoil.Yaw * 0.9
	if math.Abs(eff.Recoil.Yaw-wantYaw) > 1e-9 {
		t.Fatalf("recoilYaw = %v, want %v", eff.Recoil.Yaw, wantYaw)
	}
	wantHip := base.Spread.Hip * 0.88 * 0.82
	if math.Abs(eff.Spread.Hip-wantHip) > 1e-9 {
		t.Fatalf("spread hip = %v, want %v", eff.Spread.Hip, wantHip)
	}
	wantADSspread := base.Spread.ADS * 0.95
	if math.Abs(eff.Spread.ADS-wantADSspread) > 1e-9 {
		t.Fatalf("spread ads = %v, want %v", eff.Spread.ADS, wantADSspread)
	}
	if math.Abs(eff.MuzzleVelocity-base.MuzzleVelocity*0.9) > 1e-9 {
		t.Fatalf("muzzleVelocity = %v, want %v", eff.MuzzleVelocity, base.MuzzleVelocity*0.9)
	}
	if math.Abs(eff.MaxRange-base.MaxRange*0.92) > 1e-9 {
		t.Fatalf("maxRange = %v, want %v", eff.MaxRange, base.MaxRange*0.92)
	}
	if math.Abs(eff.SoundSpread-base.SoundSpread*0.65) > 1e-9 {
		t.Fatalf("soundSpread = %v, want %v", eff.SoundSpread, base.SoundSpread*0.65)
	}
	// Base registry config must not be mutated by effective computation.
	if m4a1.MagazineSize != 30 || m4a1.ReloadTime != base.ReloadTime || m4a1.MuzzleVelocity != 700 {
		t.Fatalf("base weapon mutated: %+v", m4a1)
	}

	// Additive and multiplicative modifiers with a custom attachment and audioSlot override.
	customJSON := []byte(`{
		"formatVersion":1,
		"unlocks":{"enabled":false,"allDefaultUnlocked":true},
		"slots":[{"id":"custom","name":"Custom","nameEn":"Custom"}],
		"attachments":[{
			"id":"custom_mod","name":"Custom","slot":"custom",
			"compatibleCategories":["ar"],
			"modifiers":[
				{"stat":"damage","op":"add","value":5},
				{"stat":"fireRate","op":"mul","value":0.5},
				{"stat":"magazineSize","op":"add","value":-5},
				{"stat":"muzzleVelocity","op":"mul","value":1.25}
			],
			"audioSlot":"weapon_fire_special",
			"source":"test",
			"notes":"test attachment"
		}]
	}`)
	customReg, err := LoadAttachmentRegistry(customJSON)
	if err != nil {
		t.Fatalf("LoadAttachmentRegistry custom: %v", err)
	}
	eff2, _, err := customReg.EffectiveWeapon(m4a1, []string{"custom_mod"})
	if err != nil {
		t.Fatalf("custom effective: %v", err)
	}
	if eff2.Damage != base.Damage+5 || math.Abs(eff2.FireRate-base.FireRate*0.5) > 1e-9 ||
		eff2.MagazineSize != 25 || math.Abs(eff2.MuzzleVelocity-base.MuzzleVelocity*1.25) > 1e-9 ||
		eff2.AudioSlot != "weapon_fire_special" {
		t.Fatalf("custom effective = %+v", eff2)
	}
}

func TestAttachmentInvalidSelectionsRejected(t *testing.T) {
	reg := defaultAttachments(t)
	weapons := defaultRegistry(t)
	m4a1, _ := weapons.WeaponByID("m4a1")
	m9, _ := weapons.WeaponByID("m9")
	cases := []struct {
		name   string
		weapon *Weapon
		ids    []string
		reason string
	}{
		{"unknown", m4a1, []string{"missing_attachment"}, AttachmentReasonUnknown},
		{"duplicate_slot_optic", m4a1, []string{"red_dot", "holo_sight"}, AttachmentReasonDuplicateSlot},
		{"duplicate_same_id", m4a1, []string{"red_dot", "red_dot"}, AttachmentReasonDuplicateSlot},
		{"incompatible_scope", m4a1, []string{"sniper_scope"}, AttachmentReasonNotCompatible},
		{"underbarrel_on_pistol", m9, []string{"vertical_grip"}, AttachmentReasonNotCompatible},
		{"stock_on_pistol", m9, []string{"tactical_stock"}, AttachmentReasonNotCompatible},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := reg.EffectiveWeapon(tc.weapon, tc.ids)
			if err == nil {
				t.Fatal("expected rejection")
			}
			var aerr *AttachmentError
			if !errors.As(err, &aerr) || aerr.Reason != tc.reason {
				t.Fatalf("error = %v, want reason %s", err, tc.reason)
			}
		})
	}

	// Selection string parser/format canonicalization and malformed input.
	parsed, err := ParseAttachmentSelection(" secondary=laser_sight , primary=red_dot,primary=suppressor ")
	if err != nil {
		t.Fatalf("ParseAttachmentSelection: %v", err)
	}
	if len(parsed.Primary) != 2 || len(parsed.Secondary) != 1 {
		t.Fatalf("parsed selection = %+v", parsed)
	}
	formatted := FormatAttachmentSelection([]string{"red_dot", "suppressor"}, []string{"laser_sight"})
	if formatted != "primary=red_dot,primary=suppressor,secondary=laser_sight" {
		t.Fatalf("formatted = %q", formatted)
	}
	for _, bad := range []string{"primary", "tertiary=red_dot", "primary=", "primary=red_dot,"} {
		if _, err := ParseAttachmentSelection(bad); err == nil {
			t.Fatalf("ParseAttachmentSelection(%q) expected error", bad)
		}
	}

	// Schema rejects unknown modifiers/ops, unlock fields and unknown weapons.
	badSchema := []struct {
		name string
		json string
		want string
	}{
		{"unknown_stat", `{"formatVersion":1,"unlocks":{"enabled":false,"allDefaultUnlocked":true},"slots":[{"id":"optic","name":"Optic","nameEn":"Optic"}],"attachments":[{"id":"x","name":"X","slot":"optic","compatibleCategories":["ar"],"modifiers":[{"stat":"nonexistent","op":"mul","value":1}],"source":"t","notes":"t"}]}`, "unknown stat"},
		{"unknown_op", `{"formatVersion":1,"unlocks":{"enabled":false,"allDefaultUnlocked":true},"slots":[{"id":"optic","name":"Optic","nameEn":"Optic"}],"attachments":[{"id":"x","name":"X","slot":"optic","compatibleCategories":["ar"],"modifiers":[{"stat":"damage","op":"set","value":1}],"source":"t","notes":"t"}]}`, "unknown op"},
		{"unlock_field", `{"formatVersion":1,"unlocks":{"enabled":false,"allDefaultUnlocked":true},"slots":[{"id":"optic","name":"Optic","nameEn":"Optic"}],"attachments":[{"id":"x","name":"X","slot":"optic","compatibleCategories":["ar"],"modifiers":[{"stat":"damage","op":"mul","value":1}],"source":"t","notes":"t","unlockLevel":5}]}`, "unknown field"},
	}
	for _, tc := range badSchema {
		t.Run(tc.name, func(t *testing.T) {
			_, err := LoadAttachmentRegistry([]byte(tc.json))
			if err == nil || !stringsContains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want containing %q", err, tc.want)
			}
		})
	}
	unknownWeaponJSON := []byte(`{"formatVersion":1,"unlocks":{"enabled":false,"allDefaultUnlocked":true},"slots":[{"id":"optic","name":"Optic","nameEn":"Optic"}],"attachments":[{"id":"x","name":"X","slot":"optic","compatibleWeapons":["missing_gun"],"modifiers":[{"stat":"damage","op":"mul","value":1}],"source":"t","notes":"t"}]}`)
	unedited, err := LoadAttachmentRegistry(unknownWeaponJSON)
	if err != nil {
		t.Fatalf("LoadAttachmentRegistry: %v", err)
	}
	if err := unedited.ValidateAgainst(weapons); err == nil || !stringsContains(err.Error(), "unknown weapon") {
		t.Fatalf("ValidateAgainst error = %v, want unknown weapon", err)
	}
}

func stringsContains(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
