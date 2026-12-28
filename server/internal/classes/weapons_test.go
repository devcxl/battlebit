package classes

import (
	"testing"

	"github.com/devcxl/battlebit/server/internal/combat"
)

func loadTestAttachments(t *testing.T) *combat.AttachmentRegistry {
	t.Helper()
	reg, err := combat.LoadAttachmentRegistryFile(combat.DefaultAttachmentsPath())
	if err != nil {
		t.Fatalf("LoadAttachmentRegistryFile: %v", err)
	}
	return reg
}

func TestCatalogWeaponCrossCheckAnd47SelectableWithoutUnlock(t *testing.T) {
	cat := loadTestCatalog(t)
	weapons := loadTestWeapons(t)
	attachments := loadTestAttachments(t)
	if err := cat.ValidateWeaponCatalog(weapons); err != nil {
		t.Fatalf("ValidateWeaponCatalog: %v", err)
	}
	official := 0
	for i := range weapons.Weapons {
		w := &weapons.Weapons[i]
		if w.NumericID < 100 {
			continue
		}
		official++
		if w.Slot == "primary" {
			if len(w.AllowedClasses) == 0 {
				t.Fatalf("weapon %s has no allowed classes", w.ID)
			}
			legalClass := w.AllowedClasses[0]
			def, ok := cat.ClassByID(legalClass)
			if !ok {
				t.Fatalf("weapon %s allowed class %q missing", w.ID, legalClass)
			}
			res, err := cat.Resolve(Loadout{
				ClassID: legalClass, Primary: w.ID,
				Secondary: def.DefaultSecondary, Gadget: def.DefaultGadget, Armor: def.DefaultArmor,
			}, weapons, attachments)
			if err != nil {
				t.Fatalf("legal %s + %s rejected: %v", legalClass, w.ID, err)
			}
			if res.Loadout.Primary != w.ID || res.Primary == nil || res.EffectivePrimary == nil {
				t.Fatalf("resolved primary mismatch for %s: %+v", w.ID, res)
			}
			if res.Loadout.Attachments != "" {
				t.Fatalf("default no-attachment loadout got %q", res.Loadout.Attachments)
			}
			// Every class outside allowedClasses must reject this weapon.
			for _, cid := range StandardClassIDs {
				if contains(w.AllowedClasses, cid) {
					continue
				}
				cdef, _ := cat.ClassByID(cid)
				_, err := cat.Resolve(Loadout{
					ClassID: cid, Primary: w.ID,
					Secondary: cdef.DefaultSecondary, Gadget: cdef.DefaultGadget, Armor: cdef.DefaultArmor,
				}, weapons, attachments)
				if err == nil {
					t.Fatalf("%s + %s should be rejected (allowedClasses=%v)", cid, w.ID, w.AllowedClasses)
				}
				assertReason(t, err, ReasonWeaponNotAllowed)
			}
		} else {
			if w.Category != "pistol" || w.Slot != "secondary" {
				t.Fatalf("unexpected secondary weapon %s category=%s", w.ID, w.Category)
			}
			if len(w.AllowedClasses) != len(StandardClassIDs) {
				t.Fatalf("pistol %s must be allowed for all classes: %v", w.ID, w.AllowedClasses)
			}
			for _, cid := range StandardClassIDs {
				def, _ := cat.ClassByID(cid)
				res, err := cat.Resolve(Loadout{
					ClassID: cid, Primary: def.DefaultPrimary,
					Secondary: w.ID, Gadget: def.DefaultGadget, Armor: def.DefaultArmor,
				}, weapons, attachments)
				if err != nil {
					t.Fatalf("%s secondary %s rejected: %v", cid, w.ID, err)
				}
				if res.Loadout.Secondary != w.ID || res.Second == nil || res.EffectiveSecondary == nil {
					t.Fatalf("resolved secondary mismatch for %s", w.ID)
				}
			}
		}
	}
	if official != combat.OfficialWeaponCount {
		t.Fatalf("official weapons iterated = %d, want %d", official, combat.OfficialWeaponCount)
	}
}

func TestCatalogAttachmentResolutionAndRejection(t *testing.T) {
	cat := loadTestCatalog(t)
	weapons := loadTestWeapons(t)
	attachments := loadTestAttachments(t)

	res, err := cat.Resolve(Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "secondary=laser_sight, primary=red_dot, primary=extended_mag",
	}, weapons, attachments)
	if err != nil {
		t.Fatalf("Resolve with legal attachments: %v", err)
	}
	if res.Loadout.Attachments != "primary=extended_mag,primary=red_dot,secondary=laser_sight" {
		t.Fatalf("canonical attachments = %q", res.Loadout.Attachments)
	}
	if res.PrimaryAttachments[0] != "red_dot" || res.PrimaryAttachments[1] != "extended_mag" {
		t.Fatalf("primary attachment order = %v", res.PrimaryAttachments)
	}
	if res.EffectivePrimary.MagazineSize != 40 || res.EffectivePrimary.ADSTime <= res.Primary.ADSTime {
		t.Fatalf("effective primary not applied: %+v", res.EffectivePrimary)
	}
	if res.EffectiveSecondary.Spread.Hip >= res.Second.Spread.Hip {
		t.Fatalf("effective secondary laser not applied: %+v", res.EffectiveSecondary.Spread)
	}

	illegal := []struct {
		name        string
		loadout     Loadout
		reason      string
		regProvided bool
	}{
		{"unknown_attachment", Loadout{ClassID: "assault", Primary: "m4a1", Attachments: "primary=nope"}, ReasonUnknownAttachment, true},
		{"duplicate_slot", Loadout{ClassID: "assault", Primary: "m4a1", Attachments: "primary=red_dot,primary=holo_sight"}, ReasonDuplicateAttachmentSlot, true},
		{"incompatible_weapon", Loadout{ClassID: "assault", Primary: "m4a1", Attachments: "primary=sniper_scope"}, ReasonAttachmentNotCompatible, true},
		{"incompatible_secondary", Loadout{ClassID: "assault", Secondary: "m9", Attachments: "secondary=vertical_grip"}, ReasonAttachmentNotCompatible, true},
		{"malformed", Loadout{ClassID: "assault", Primary: "m4a1", Attachments: "primary"}, ReasonInvalidAttachmentSelection, true},
		{"bad_weapon_slot", Loadout{ClassID: "assault", Primary: "m4a1", Attachments: "tertiary=red_dot"}, ReasonInvalidAttachmentSelection, true},
		{"registry_missing", Loadout{ClassID: "assault", Primary: "m4a1", Attachments: "primary=red_dot"}, ReasonInvalidAttachmentSelection, false},
	}
	for _, tc := range illegal {
		t.Run(tc.name, func(t *testing.T) {
			var out Resolved
			var err error
			if tc.regProvided {
				out, err = cat.Resolve(tc.loadout, weapons, attachments)
			} else {
				out, err = cat.Resolve(tc.loadout, weapons)
			}
			if err == nil {
				t.Fatalf("expected rejection, got %+v", out)
			}
			assertReason(t, err, tc.reason)
		})
	}
}

func TestCatalogWeaponCrossCheckDetectsMismatch(t *testing.T) {
	cat := loadTestCatalog(t)
	weapons := loadTestWeapons(t)
	w, _ := weapons.WeaponByID("m4a1")
	orig := w.AllowedClasses
	w.AllowedClasses = []string{"recon"}
	defer func() { w.AllowedClasses = orig }()
	if err := cat.ValidateWeaponCatalog(weapons); err == nil {
		t.Fatal("expected allowedClasses mismatch error")
	}
}
