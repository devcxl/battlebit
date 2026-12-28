package vehicles

import (
	"math"
	"strings"
	"testing"
)

func TestDefaultDamageTableArmorAmmoMatrix(t *testing.T) {
	table, err := LoadDefaultDamageTable()
	if err != nil {
		t.Fatalf("LoadDefaultDamageTable: %v", err)
	}
	if !table.ValidateArmor(ArmorLight) || !table.ValidateArmor(ArmorHeavy) || table.ValidateArmor("M-Armor") {
		t.Fatal("armor validation mismatch")
	}
	// Default ammo preserves the T30 baseline (L 1.0, H 0.5).
	if got := table.ApplyDamage(DamageInput{RawDamage: 100, ArmorClass: ArmorLight, AmmoType: "default"}); got != 100 {
		t.Fatalf("default L-Armor = %d, want 100", got)
	}
	if got := table.ApplyDamage(DamageInput{RawDamage: 100, ArmorClass: ArmorHeavy, AmmoType: "default"}); got != 50 {
		t.Fatalf("default H-Armor = %d, want 50", got)
	}
	// Unknown ammo falls back to default; unknown armor returns 0.
	if got := table.ApplyDamage(DamageInput{RawDamage: 100, ArmorClass: ArmorHeavy, AmmoType: "unknown"}); got != 50 {
		t.Fatalf("fallback ammo = %d, want 50", got)
	}
	if got := table.ApplyDamage(DamageInput{RawDamage: 100, ArmorClass: "X-Armor", AmmoType: "rpg_heat"}); got != 0 {
		t.Fatalf("unknown armor = %d, want 0", got)
	}
	// RPG variant matrix (design parameters from shared/data/vehicles-damage.json).
	want := []struct {
		ammo   string
		armor  ArmorClass
		raw    float64
		expect int
	}{
		{"rpg_heat", ArmorLight, 160, 160},
		{"rpg_heat", ArmorHeavy, 160, 128},
		{"rpg_frag", ArmorLight, 55, 33},
		{"rpg_frag", ArmorHeavy, 55, 8},
		{"rpg_tandem", ArmorLight, 220, 220},
		{"rpg_tandem", ArmorHeavy, 220, 264},
	}
	for _, tc := range want {
		got := table.ApplyDamage(DamageInput{RawDamage: tc.raw, ArmorClass: tc.armor, AmmoType: tc.ammo})
		if got != tc.expect {
			t.Errorf("ApplyDamage(%s,%s,%.0f) = %d, want %d", tc.ammo, tc.armor, tc.raw, got, tc.expect)
		}
	}
	if got := table.ApplyDamage(DamageInput{RawDamage: -10, ArmorClass: ArmorLight, AmmoType: "rpg_heat"}); got != 0 {
		t.Errorf("negative raw = %d, want 0", got)
	}
	if got := table.ApplyDamage(DamageInput{RawDamage: math.NaN(), ArmorClass: ArmorLight, AmmoType: "rpg_heat"}); got != 0 {
		t.Errorf("NaN raw = %d, want 0", got)
	}
}

func TestLoadDamageTableValidationRejectsInvalid(t *testing.T) {
	valid := `{"formatVersion":1,"source":"x","designParameters":["a"],"armorClasses":{"L-Armor":{"damageMultiplier":1},"H-Armor":{"damageMultiplier":0.5}},"ammoTypes":{"default":{"L-Armor":1,"H-Armor":1}}}`
	if _, err := LoadDamageTable([]byte(valid)); err != nil {
		t.Fatalf("valid rejected: %v", err)
	}
	cases := map[string]string{
		"unknown_field": strings.Replace(valid, `"formatVersion":1`, `"formatVersion":1,"unlock":true`, 1),
		"bad_version":   strings.Replace(valid, `"formatVersion":1`, `"formatVersion":9`, 1),
		"no_default":    strings.Replace(valid, `"ammoTypes":{"default"`, `"ammoTypes":{"other"`, 1),
		"unknown_armor": strings.Replace(valid, `{"L-Armor":1,"H-Armor":1}`, `{"L-Armor":1,"H-Armor":1,"M-Armor":1}`, 1),
		"zero_mult":     strings.Replace(valid, `"H-Armor":{"damageMultiplier":0.5}`, `"H-Armor":{"damageMultiplier":0}`, 1),
		"no_source":     strings.Replace(valid, `"source":"x",`, ``, 1),
	}
	for name, raw := range cases {
		if _, err := LoadDamageTable([]byte(raw)); err == nil {
			t.Errorf("%s: expected rejection", name)
		}
	}
}
