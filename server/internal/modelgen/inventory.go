// Package modelgen deterministically generates the project-owned model set
// (5 classes, 47 weapons, 3 vehicles) as battlebit.raw-unpack/v1 documents and
// runs them through the modelimport import/shape/manifest pipeline.
//
// No original BattleBit game files are read or required. If local unpacked raw
// documents are supplied instead, the offline model-import pipeline can ingest
// them (see tools/model-import/README.md) without changing this inventory.
package modelgen

import "fmt"

// GeneratorVersion identifies the deterministic generator and its output rules.
const GeneratorVersion = "project-model-gen/1.2"

// FactsBaseline documents the roster source used for naming only.
const FactsBaseline = "battlebit-facts 2.2.5-hotfix (names/proportions only; no game assets)"

// CharacterClass describes one of the five playable classes.
type CharacterClass struct {
	ID              string
	DisplayName     string
	Role            string
	BaseColor       [4]float64
	HeightScale     float64
	ShoulderScale   float64
	GearKind        string
	DecimateRatio   float64
	ProportionScale [3]float64
}

// WeaponSpec describes one weapon in the 9-category, 47-entry roster.
type WeaponSpec struct {
	ID       string
	Name     string
	Category string
	Slot     string
}

// VehicleSpec describes one of the three first-edition vehicles.
type VehicleSpec struct {
	ID          string
	DisplayName string
	Role        string
	BaseColor   [4]float64
	Decimate    float64
	Scale       [3]float64
}

// CharacterClasses is the fixed 5-class roster (Squad Leader is not a class).
var CharacterClasses = []CharacterClass{
	{ID: "assault", DisplayName: "Assault", Role: "assault rifle / breaching", BaseColor: [4]float64{0.36, 0.44, 0.32, 1}, HeightScale: 1.0, ShoulderScale: 1.0, GearKind: "chest_rig", DecimateRatio: 0.72, ProportionScale: [3]float64{1.0, 1.0, 1.02}},
	{ID: "medic", DisplayName: "Medic", Role: "field medicine / revive", BaseColor: [4]float64{0.62, 0.64, 0.58, 1}, HeightScale: 0.98, ShoulderScale: 0.98, GearKind: "medic_pack", DecimateRatio: 0.72, ProportionScale: [3]float64{0.98, 1.0, 1.0}},
	{ID: "engineer", DisplayName: "Engineer", Role: "anti-vehicle / repair", BaseColor: [4]float64{0.42, 0.38, 0.3, 1}, HeightScale: 0.99, ShoulderScale: 1.02, GearKind: "tool_pack", DecimateRatio: 0.72, ProportionScale: [3]float64{1.02, 0.99, 1.0}},
	{ID: "support", DisplayName: "Support", Role: "suppression / resupply", BaseColor: [4]float64{0.3, 0.34, 0.38, 1}, HeightScale: 1.03, ShoulderScale: 1.08, GearKind: "ammo_pack", DecimateRatio: 0.72, ProportionScale: [3]float64{1.05, 1.0, 1.03}},
	{ID: "recon", DisplayName: "Recon", Role: "recon / sniping", BaseColor: [4]float64{0.27, 0.31, 0.24, 1}, HeightScale: 0.97, ShoulderScale: 0.94, GearKind: "recon_kit", DecimateRatio: 0.72, ProportionScale: [3]float64{0.98, 1.01, 0.98}},
}

// WeaponCategories are the 9 weapon categories from the spec §7.2.
var WeaponCategories = []string{
	"ar", "carbine", "pdw", "smg", "lsg", "lmg", "dmr", "sniper", "pistol",
}

// Weapons is the 47-entry roster matching the BattleBit 2.2.5 wiki weapon table
// (47 rows / 46 distinct families + the wiki's separate R700 alias row).
var Weapons = []WeaponSpec{
	{ID: "acr", Name: "ACR", Category: "ar", Slot: "primary"},
	{ID: "ak15", Name: "AK15", Category: "ar", Slot: "primary"},
	{ID: "ak5c", Name: "AK5C", Category: "ar", Slot: "primary"},
	{ID: "ak74", Name: "AK74", Category: "ar", Slot: "primary"},
	{ID: "aug_a3", Name: "AUG A3", Category: "ar", Slot: "primary"},
	{ID: "f2000", Name: "F2000", Category: "ar", Slot: "primary"},
	{ID: "fal", Name: "FAL", Category: "ar", Slot: "primary"},
	{ID: "famas", Name: "FAMAS", Category: "ar", Slot: "primary"},
	{ID: "g36c", Name: "G36C", Category: "ar", Slot: "primary"},
	{ID: "hk419", Name: "HK419", Category: "ar", Slot: "primary"},
	{ID: "m4a1", Name: "M4A1", Category: "ar", Slot: "primary"},
	{ID: "scar_h", Name: "SCAR-H", Category: "ar", Slot: "primary"},
	{ID: "sg550", Name: "SG550", Category: "ar", Slot: "primary"},

	{ID: "as_val", Name: "AS Val", Category: "carbine", Slot: "primary"},
	{ID: "scorpion_evo", Name: "Scorpion EVO", Category: "carbine", Slot: "primary"},

	{ID: "groza", Name: "Groza", Category: "pdw", Slot: "primary"},
	{ID: "honey_badger", Name: "Honey Badger", Category: "pdw", Slot: "primary"},
	{ID: "p90", Name: "P90", Category: "pdw", Slot: "primary"},

	{ID: "kriss_vector", Name: "Kriss Vector", Category: "smg", Slot: "primary"},
	{ID: "mp5", Name: "MP5", Category: "smg", Slot: "primary"},
	{ID: "mp7", Name: "MP7", Category: "smg", Slot: "primary"},
	{ID: "pp19", Name: "PP19", Category: "smg", Slot: "primary"},
	{ID: "pp2000", Name: "PP2000", Category: "smg", Slot: "primary"},
	{ID: "ump45", Name: "UMP-45", Category: "smg", Slot: "primary"},

	{ID: "l86a1", Name: "L86A1", Category: "lsg", Slot: "primary"},
	{ID: "mg36", Name: "MG36", Category: "lsg", Slot: "primary"},

	{ID: "m249", Name: "M249", Category: "lmg", Slot: "primary"},
	{ID: "ultimax_100", Name: "Ultimax 100", Category: "lmg", Slot: "primary"},

	{ID: "g3", Name: "G3", Category: "dmr", Slot: "primary"},
	{ID: "m110", Name: "M110", Category: "dmr", Slot: "primary"},
	{ID: "mk14_ebr", Name: "MK14 EBR", Category: "dmr", Slot: "primary"},
	{ID: "mk20", Name: "MK20", Category: "dmr", Slot: "primary"},
	{ID: "svd", Name: "SVD", Category: "dmr", Slot: "primary"},

	{ID: "l96", Name: "L96", Category: "sniper", Slot: "primary"},
	{ID: "m200", Name: "M200", Category: "sniper", Slot: "primary"},
	{ID: "msr", Name: "MSR", Category: "sniper", Slot: "primary"},
	{ID: "r700", Name: "R700", Category: "sniper", Slot: "primary"},
	{ID: "rem700", Name: "REM700", Category: "sniper", Slot: "primary"},
	{ID: "ssg69", Name: "SSG 69", Category: "sniper", Slot: "primary"},
	{ID: "sv98", Name: "SV-98", Category: "sniper", Slot: "primary"},

	{ID: "desert_eagle", Name: "Desert Eagle", Category: "pistol", Slot: "secondary"},
	{ID: "glock18", Name: "Glock 18", Category: "pistol", Slot: "secondary"},
	{ID: "m9", Name: "M9", Category: "pistol", Slot: "secondary"},
	{ID: "mp443", Name: "MP 443", Category: "pistol", Slot: "secondary"},
	{ID: "rsh12", Name: "Rsh12", Category: "pistol", Slot: "secondary"},
	{ID: "unica", Name: "Unica", Category: "pistol", Slot: "secondary"},
	{ID: "usp", Name: "USP", Category: "pistol", Slot: "secondary"},
}

// Vehicles is the 3-vehicle roster from spec §7.4.
var Vehicles = []VehicleSpec{
	{ID: "apc", DisplayName: "装甲车", Role: "9-seat APC with 25mm autocannon", BaseColor: [4]float64{0.33, 0.38, 0.3, 1}, Decimate: 0.74, Scale: [3]float64{1.0, 1.0, 0.98}},
	{ID: "truck", DisplayName: "卡车", Role: "6-seat transport truck", BaseColor: [4]float64{0.42, 0.38, 0.28, 1}, Decimate: 0.74, Scale: [3]float64{1.02, 0.98, 1.0}},
	{ID: "helicopter", DisplayName: "直升机", Role: "8-seat transport helicopter with side M134", BaseColor: [4]float64{0.26, 0.3, 0.34, 1}, Decimate: 0.74, Scale: [3]float64{0.98, 1.02, 1.0}},
}

// ModelKey returns the registry key for a model.
func ModelKey(modelType, id string) string {
	return fmt.Sprintf("%s:%s", modelType, id)
}
