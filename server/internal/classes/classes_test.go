package classes

import (
	"errors"
	"testing"

	"github.com/devcxl/battlebit/server/internal/combat"
)

func loadTestCatalog(t *testing.T) *Catalog {
	t.Helper()
	cat, err := LoadCatalogFile(DefaultClassesPath())
	if err != nil {
		t.Fatalf("LoadCatalogFile: %v", err)
	}
	return cat
}

func loadTestWeapons(t *testing.T) *combat.Registry {
	t.Helper()
	reg, err := combat.LoadRegistryFile(combat.DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("LoadRegistryFile: %v", err)
	}
	return reg
}

func TestCatalogFactsBaseline(t *testing.T) {
	cat := loadTestCatalog(t)
	if len(cat.Classes) != 5 {
		t.Fatalf("classes = %d, want 5", len(cat.Classes))
	}
	for _, id := range StandardClassIDs {
		def, ok := cat.ClassByID(id)
		if !ok || def == nil {
			t.Fatalf("missing class %q", id)
		}
		if len(def.ArmorOptions) == 0 || len(def.WeaponCategories) == 0 || len(def.Gadgets) == 0 {
			t.Fatalf("class %s missing armor/weapon/gadget pools: %+v", id, def)
		}
	}
	medic, _ := cat.ClassByID("medic")
	if medic.Bandages != 20 {
		t.Fatalf("medic bandages = %d, want 20 (fact baseline)", medic.Bandages)
	}
	for _, id := range []string{"assault", "engineer", "support"} {
		def, _ := cat.ClassByID(id)
		if def.Bandages < 5 || def.Bandages > 6 {
			t.Fatalf("%s bandages = %d, want 5-6", id, def.Bandages)
		}
	}
	recon, _ := cat.ClassByID("recon")
	if recon.Bandages != 5 {
		t.Fatalf("recon bandages = %d, want 5", recon.Bandages)
	}
	if _, ok := cat.ClassByID("squad_leader"); ok {
		t.Fatal("Squad Leader must not be a class")
	}
	// Support only LSG/LMG; Recon only Sniper/DMR.
	support, _ := cat.ClassByID("support")
	if !contains(support.WeaponCategories, "lsg") || !contains(support.WeaponCategories, "lmg") || len(support.WeaponCategories) != 2 {
		t.Fatalf("support categories = %v", support.WeaponCategories)
	}
	if !contains(recon.WeaponCategories, "sniper") || !contains(recon.WeaponCategories, "dmr") || len(recon.WeaponCategories) != 2 {
		t.Fatalf("recon categories = %v", recon.WeaponCategories)
	}
}

func TestResolveFiveClassLoadouts(t *testing.T) {
	cat := loadTestCatalog(t)
	reg := loadTestWeapons(t)
	cases := []struct {
		name      string
		loadout   Loadout
		wantClass string
		wantPrim  string
		wantArmor string
	}{
		{"assault", Loadout{ClassID: "assault"}, "assault", "m4a1", "heavy"},
		{"medic", Loadout{ClassID: "medic"}, "medic", "mp7", "standard"},
		{"engineer", Loadout{ClassID: "engineer"}, "engineer", "scorpion_evo", "standard"},
		{"support", Loadout{ClassID: "support"}, "support", "m249", "heavy"},
		{"recon", Loadout{ClassID: "recon"}, "recon", "m200", "light"},
		// Explicit legal choices from each class pool.
		{"assault_ak74", Loadout{ClassID: "assault", Primary: "ak74", Secondary: "glock18", Gadget: "riot_shield", Armor: "light"}, "assault", "ak74", "light"},
		{"medic_m4a1", Loadout{ClassID: "medic", Primary: "m4a1", Secondary: "m9", Gadget: "medic_kit", Armor: "heavy"}, "medic", "m4a1", "heavy"},
		{"engineer_dmr", Loadout{ClassID: "engineer", Primary: "svd", Secondary: "usp", Gadget: "rpg7", Armor: "none"}, "engineer", "svd", "none"},
		{"support_lsg", Loadout{ClassID: "support", Primary: "mg36", Secondary: "m9", Gadget: "sandbag", Armor: "exo"}, "support", "mg36", "exo"},
		{"recon_sniper", Loadout{ClassID: "recon", Primary: "l96", Secondary: "desert_eagle", Gadget: "grappling_hook", Armor: "ranger"}, "recon", "l96", "ranger"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res, err := cat.Resolve(tc.loadout, reg)
			if err != nil {
				t.Fatalf("Resolve(%+v): %v", tc.loadout, err)
			}
			if res.Class.ID != tc.wantClass || res.Loadout.Primary != tc.wantPrim || res.Loadout.Armor != tc.wantArmor {
				t.Fatalf("resolved = %+v want class=%s primary=%s armor=%s", res, tc.wantClass, tc.wantPrim, tc.wantArmor)
			}
		})
	}
}

func assertReason(t *testing.T, err error, want string) {
	t.Helper()
	var verr *ValidationError
	if !errors.As(err, &verr) {
		t.Fatalf("error = %v (%T), want ValidationError reason %s", err, err, want)
	}
	if verr.Reason != want {
		t.Fatalf("reason = %q, want %q (%v)", verr.Reason, want, err)
	}
}

func TestResolveRejectsIllegalCombinations(t *testing.T) {
	cat := loadTestCatalog(t)
	reg := loadTestWeapons(t)
	cases := []struct {
		name    string
		loadout Loadout
		reason  string
	}{
		{"unknown_class", Loadout{ClassID: "squad_leader"}, ReasonInvalidClass},
		{"empty_class", Loadout{Primary: "m4a1"}, ReasonInvalidClass},
		{"unknown_primary", Loadout{ClassID: "assault", Primary: "nope"}, ReasonUnknownWeapon},
		{"unknown_secondary", Loadout{ClassID: "assault", Secondary: "nope"}, ReasonUnknownWeapon},
		{"medic_sniper", Loadout{ClassID: "medic", Primary: "m200"}, ReasonWeaponNotAllowed},
		{"medic_lmg", Loadout{ClassID: "medic", Primary: "m249"}, ReasonWeaponNotAllowed},
		{"support_ar", Loadout{ClassID: "support", Primary: "m4a1"}, ReasonWeaponNotAllowed},
		{"recon_smg", Loadout{ClassID: "recon", Primary: "mp7"}, ReasonWeaponNotAllowed},
		{"assault_sniper", Loadout{ClassID: "assault", Primary: "m200"}, ReasonWeaponNotAllowed},
		{"engineer_sniper", Loadout{ClassID: "engineer", Primary: "l96"}, ReasonWeaponNotAllowed},
		{"pistol_as_primary", Loadout{ClassID: "assault", Primary: "m9"}, ReasonInvalidSlot},
		{"rifle_as_secondary", Loadout{ClassID: "assault", Secondary: "m4a1"}, ReasonInvalidSlot},
		{"smg_as_secondary", Loadout{ClassID: "medic", Secondary: "mp7"}, ReasonInvalidSlot},
		{"medic_wrong_gadget", Loadout{ClassID: "medic", Gadget: "rpg7"}, ReasonInvalidGadget},
		{"assault_wrong_gadget", Loadout{ClassID: "assault", Gadget: "medic_kit"}, ReasonInvalidGadget},
		{"recon_wrong_armor", Loadout{ClassID: "recon", Armor: "exo"}, ReasonInvalidArmor},
		{"medic_none_armor", Loadout{ClassID: "medic", Armor: "none"}, ReasonInvalidArmor},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := cat.Resolve(tc.loadout, reg)
			if err == nil {
				t.Fatal("expected rejection")
			}
			assertReason(t, err, tc.reason)
		})
	}
}

func TestArmorAndPassiveDifferences(t *testing.T) {
	cat := loadTestCatalog(t)
	want := map[string]struct {
		armor    uint8
		health   uint8
		speed    float64
		bandages int
	}{
		"assault":  {50, 100, 1.0, 6},
		"medic":    {30, 100, 1.0, 20},
		"engineer": {30, 100, 0.98, 6},
		"support":  {50, 125, 0.92, 6},
		"recon":    {15, 90, 1.03, 5},
	}
	for id, w := range want {
		def, _ := cat.ClassByID(id)
		res, err := cat.Resolve(Loadout{ClassID: id}, loadTestWeapons(t))
		if err != nil {
			t.Fatalf("%s resolve: %v", id, err)
		}
		if res.Armor.MaxArmor != w.armor || def.BaseHealth != w.health ||
			def.MoveSpeedMultiplier != w.speed || def.Bandages != w.bandages {
			t.Fatalf("%s stats = armor %d health %d speed %v bandages %d, want %+v",
				id, res.Armor.MaxArmor, def.BaseHealth, def.MoveSpeedMultiplier, def.Bandages, w)
		}
	}
	assault, _ := cat.ClassByID("assault")
	if assault.Passives.ReloadSpeedMultiplier != 1.25 || assault.Passives.ADSSpeedMultiplier != 1.2 || assault.Passives.SwitchSpeedMultiplier != 1.25 {
		t.Fatalf("assault passives missing: %+v", assault.Passives)
	}
	medic, _ := cat.ClassByID("medic")
	if medic.Passives.BandageUseSpeedMultiplier != 2.0 {
		t.Fatalf("medic bandage passive = %v, want 2.0", medic.Passives.BandageUseSpeedMultiplier)
	}
}
