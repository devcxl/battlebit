package combat

import (
	"encoding/json"
	"math"
	"testing"
)

func TestMarshalEffectiveStatsMatchesEffectiveWeapon(t *testing.T) {
	attReg := defaultAttachments(t)
	weapons := defaultRegistry(t)
	m4a1, _ := weapons.WeaponByID("m4a1")
	m9, _ := weapons.WeaponByID("m9")

	effPrimary, _, err := attReg.EffectiveWeapon(m4a1, []string{"red_dot", "extended_mag"})
	if err != nil {
		t.Fatalf("EffectiveWeapon primary: %v", err)
	}
	effSecondary, _, err := attReg.EffectiveWeapon(m9, []string{"laser_sight"})
	if err != nil {
		t.Fatalf("EffectiveWeapon secondary: %v", err)
	}

	encoded := MarshalEffectiveStats(effPrimary, effSecondary)
	if encoded == "" {
		t.Fatal("expected non-empty effective stats JSON")
	}
	var payload struct {
		Primary   *EffectiveStatsWeapon `json:"primary"`
		Secondary *EffectiveStatsWeapon `json:"secondary"`
	}
	if err := json.Unmarshal([]byte(encoded), &payload); err != nil {
		t.Fatalf("unmarshal effective stats: %v", err)
	}
	if payload.Primary == nil || payload.Secondary == nil {
		t.Fatalf("missing primary/secondary in %s", encoded)
	}
	p := payload.Primary
	if p.ID != "m4a1" || p.NumericID != m4a1.NumericID {
		t.Fatalf("primary identity = %+v", p)
	}
	if p.MagazineSize != 40 || p.ReserveAmmo != 140 {
		t.Fatalf("primary ammo = %d/%d, want 40/140", p.MagazineSize, p.ReserveAmmo)
	}
	if math.Abs(p.Damage-effPrimary.Damage) > 1e-9 {
		t.Fatalf("primary damage = %v, want %v", p.Damage, effPrimary.Damage)
	}
	if math.Abs(p.ADSTime-effPrimary.ADSTime) > 1e-9 {
		t.Fatalf("primary adsTime = %v, want %v", p.ADSTime, effPrimary.ADSTime)
	}
	if math.Abs(p.Spread.ADS-effPrimary.Spread.ADS) > 1e-9 {
		t.Fatalf("primary spread ads = %v, want %v", p.Spread.ADS, effPrimary.Spread.ADS)
	}
	if len(p.Falloff) != len(effPrimary.Falloff) {
		t.Fatalf("falloff len = %d, want %d", len(p.Falloff), len(effPrimary.Falloff))
	}
	// Secondary laser tightens hip spread.
	baseHip := m9.Spread.Hip
	if math.Abs(payload.Secondary.Spread.Hip-baseHip*0.82) > 1e-9 {
		t.Fatalf("secondary hip = %v, want %v", payload.Secondary.Spread.Hip, baseHip*0.82)
	}
	if payload.Secondary.AudioSlot != m9.AudioSlot {
		t.Fatalf("secondary audioSlot = %q", payload.Secondary.AudioSlot)
	}
	// Empty input yields no payload.
	if got := MarshalEffectiveStats(nil, nil); got != "" {
		t.Fatalf("empty marshal = %q", got)
	}
}

func TestEffectiveStatsJSONFieldNamesMatchClient(t *testing.T) {
	weapons := defaultRegistry(t)
	w, _ := weapons.WeaponByID("m200")
	encoded := MarshalEffectiveStats(w, nil)
	var raw map[string]any
	if err := json.Unmarshal([]byte(encoded), &raw); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	primary, ok := raw["primary"].(map[string]any)
	if !ok {
		t.Fatalf("missing primary: %s", encoded)
	}
	for _, key := range []string{
		"id", "numericId", "name", "category", "slot", "audioSlot", "damage", "fireRate",
		"magazineSize", "reserveAmmo", "reloadTime", "adsTime", "switchTime", "muzzleVelocity",
		"lifetime", "maxRange", "gravity", "spread", "recoil", "armorDamageMultiplier",
		"headshotMultiplier", "lightArmorDamage", "heavyArmorDamage", "soundSpread", "falloff",
	} {
		if _, ok := primary[key]; !ok {
			t.Fatalf("missing key %q in %s", key, encoded)
		}
	}
	// Provenance fields are omitted to keep the reliable frame compact.
	for _, key := range []string{"source", "notes", "allowedClasses", "designParameters"} {
		if _, ok := primary[key]; ok {
			t.Fatalf("unexpected provenance key %q", key)
		}
	}
}
