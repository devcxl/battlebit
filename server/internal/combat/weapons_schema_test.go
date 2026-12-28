package combat

import (
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"
)

func rawWeaponsDocument(t *testing.T) map[string]any {
	t.Helper()
	b, err := os.ReadFile(DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("read weapons.json: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatalf("unmarshal weapons.json: %v", err)
	}
	return doc
}

func marshalWeaponsDocument(t *testing.T, doc map[string]any) []byte {
	t.Helper()
	b, err := json.Marshal(doc)
	if err != nil {
		t.Fatalf("marshal mutated weapons doc: %v", err)
	}
	return b
}

func weaponEntry(t *testing.T, doc map[string]any, id string) map[string]any {
	t.Helper()
	list, ok := doc["weapons"].([]any)
	if !ok {
		t.Fatal("weapons list missing")
	}
	for _, raw := range list {
		entry, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if entry["id"] == id {
			return entry
		}
	}
	t.Fatalf("weapon %q missing from weapons.json", id)
	return nil
}

func TestWeaponsCatalogSchemaAnd47Count(t *testing.T) {
	reg := defaultRegistry(t)
	if len(reg.Weapons) != OfficialWeaponCount+2 {
		t.Fatalf("weapons total = %d, want %d (47 official + 2 trial)", len(reg.Weapons), OfficialWeaponCount+2)
	}
	if reg.Unlocks.Enabled || !reg.Unlocks.AllDefaultUnlocked {
		t.Fatalf("unlock policy = %+v, want all default unlocked", reg.Unlocks)
	}
	official := 0
	seenNumeric := map[uint32]bool{}
	catCounts := map[string]int{}
	for i := range reg.Weapons {
		w := &reg.Weapons[i]
		if isTrialWeapon(w) {
			continue
		}
		official++
		if w.ID == "" || seenNumeric[w.NumericID] {
			t.Fatalf("invalid/duplicate weapon entry %+v", w)
		}
		seenNumeric[w.NumericID] = true
		catCounts[w.Category]++
		if w.NumericID < 100 || w.NumericID > 146 {
			t.Fatalf("weapon %s numericId=%d out of official range 100..146", w.ID, w.NumericID)
		}
		if w.Source == "" || w.Notes == "" || len(w.DesignParameters) == 0 {
			t.Fatalf("weapon %s missing provenance annotations", w.ID)
		}
		if len(w.AllowedClasses) == 0 {
			t.Fatalf("weapon %s missing allowedClasses", w.ID)
		}
		if w.SoundSpread <= 0 || w.LightArmorDamage < 0 || w.HeavyArmorDamage < 0 {
			t.Fatalf("weapon %s invalid armor/sound fields", w.ID)
		}
	}
	if official != OfficialWeaponCount {
		t.Fatalf("official weapons = %d, want %d", official, OfficialWeaponCount)
	}
	for _, cat := range StandardWeaponCategories {
		if catCounts[cat] != ExpectedCategoryCounts[cat] {
			t.Fatalf("category %s count = %d, want %d", cat, catCounts[cat], ExpectedCategoryCounts[cat])
		}
	}
	for id := uint32(100); id <= 146; id++ {
		if !seenNumeric[id] {
			t.Fatalf("missing official weapon numericId %d", id)
		}
	}
	// Representative facts-baseline values from docs/dev/research/battlebit-facts.md.
	m4a1, _ := reg.WeaponByID("m4a1")
	if m4a1.Damage != 30 || math.Abs(m4a1.FireRate-700.0/60.0) > 1e-3 || m4a1.MagazineSize != 30 ||
		m4a1.MuzzleVelocity != 700 || m4a1.ReloadTime != 3.79 || m4a1.ADSTime != 0.24 {
		t.Fatalf("m4a1 facts baseline mismatch: %+v", m4a1)
	}
	m200, _ := reg.WeaponByID("m200")
	if m200.Damage != 70 || m200.MuzzleVelocity != 1400 || m200.MagazineSize != 7 ||
		m200.ReloadTime != 3.73 || m200.ADSTime != 0.34 || m200.LightArmorDamage != 15 || m200.HeavyArmorDamage != 5 {
		t.Fatalf("m200 facts baseline mismatch: %+v", m200)
	}
	deagle, _ := reg.WeaponByID("desert_eagle")
	if deagle.Damage != 72 || !deagle.LargeCaliber || deagle.HeadshotMultiplier != 1.5 {
		t.Fatalf("desert eagle facts baseline mismatch: %+v", deagle)
	}
	// Headshot and ballistic rules across all official weapons.
	for i := range reg.Weapons {
		w := &reg.Weapons[i]
		if isTrialWeapon(w) {
			continue
		}
		switch w.Category {
		case "smg":
			if w.HeadshotMultiplier != 1.2 {
				t.Fatalf("%s smg headshot = %v, want 1.2", w.ID, w.HeadshotMultiplier)
			}
		case "pistol":
			if !w.LargeCaliber && w.HeadshotMultiplier != 1.2 {
				t.Fatalf("%s pistol headshot = %v, want 1.2", w.ID, w.HeadshotMultiplier)
			}
			if w.LargeCaliber && w.HeadshotMultiplier == 1.2 {
				t.Fatalf("%s large-caliber pistol should not use x1.2", w.ID)
			}
		case "sniper":
			if w.HeadshotMultiplier != 1.9 {
				t.Fatalf("%s sniper headshot = %v, want 1.9", w.ID, w.HeadshotMultiplier)
			}
		default:
			if w.HeadshotMultiplier != 1.5 {
				t.Fatalf("%s headshot = %v, want 1.5", w.ID, w.HeadshotMultiplier)
			}
		}
		if w.Category == "sniper" || w.Category == "dmr" {
			if w.Gravity <= 0 {
				t.Fatalf("%s must enable gravity drop", w.ID)
			}
		} else if w.Gravity != 0 {
			t.Fatalf("%s gravity = %v, want 0", w.ID, w.Gravity)
		}
	}
}

func TestWeaponsSchemaRejectsInvalidCatalogs(t *testing.T) {
	mutate := func(t *testing.T, fn func(doc map[string]any)) []byte {
		doc := rawWeaponsDocument(t)
		fn(doc)
		return marshalWeaponsDocument(t, doc)
	}
	cases := []struct {
		name string
		fn   func(doc map[string]any)
		want string
	}{
		{"bad_count", func(doc map[string]any) {
			doc["weapons"] = doc["weapons"].([]any)[:len(doc["weapons"].([]any))-1]
		}, "official weapon count"},
		{"bad_category", func(doc map[string]any) {
			weaponEntry(t, doc, "m4a1")["category"] = "laser"
		}, "unknown category"},
		{"bad_headshot", func(doc map[string]any) {
			weaponEntry(t, doc, "m4a1")["headshotMultiplier"] = 1.2
		}, "headshotMultiplier"},
		{"sniper_no_gravity", func(doc map[string]any) {
			weaponEntry(t, doc, "m200")["gravity"] = 0
		}, "gravity must be > 0"},
		{"ar_gravity", func(doc map[string]any) {
			weaponEntry(t, doc, "m4a1")["gravity"] = 0.2
		}, "want 0"},
		{"dmr_heavy_falloff", func(doc map[string]any) {
			weaponEntry(t, doc, "g3")["falloff"] = []any{
				map[string]any{"distance": 0, "multiplier": 1.0},
				map[string]any{"distance": 600, "multiplier": 0.5},
			}
		}, "nearly flat"},
		{"sniper_no_far_boost", func(doc map[string]any) {
			weaponEntry(t, doc, "l96")["falloff"] = []any{
				map[string]any{"distance": 0, "multiplier": 1.0},
				map[string]any{"distance": 900, "multiplier": 0.8},
			}
		}, "increase damage at long range"},
		{"negative_damage", func(doc map[string]any) {
			weaponEntry(t, doc, "acr")["damage"] = -1
		}, "damage must be positive"},
		{"unlock_field_forbidden", func(doc map[string]any) {
			weaponEntry(t, doc, "acr")["unlockLevel"] = 10
		}, "unknown field"},
		{"unlock_policy_enabled", func(doc map[string]any) {
			doc["unlocks"] = map[string]any{"enabled": true, "allDefaultUnlocked": false}
		}, "unlocked by default"},
		{"missing_annotations", func(doc map[string]any) {
			weaponEntry(t, doc, "acr")["source"] = ""
		}, "provenance"},
		{"duplicate_numeric_id", func(doc map[string]any) {
			weaponEntry(t, doc, "ak15")["numericId"] = 100
		}, "duplicate weapon numericId"},
		{"bad_audio_slot", func(doc map[string]any) {
			weaponEntry(t, doc, "ak15")["audioSlot"] = "weapon_fire_pistol"
		}, "audioSlot"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			data := mutate(t, tc.fn)
			_, err := LoadRegistry(data)
			if err == nil {
				t.Fatal("expected schema validation error")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want containing %q", err, tc.want)
			}
		})
	}
}
