package modelgen

import (
	"fmt"
	"math"

	"github.com/devcxl/battlebit/server/internal/modelimport"
)

// Material slots kept by the project generator after shaping:
//
//	0 primary  – main fabric/hull/receiver color
//	1 detail   – darker vest/pack/rubber/metal furniture
//	2 accent   – class accent / webbing / trim / lights
//	3 team     – high-visibility team marker (baked with teamTint = 1)
//	4 camo     – secondary camouflage cloth panels / helmet cover
//	5 skin     – visible neck/face skin tones
//	6 optic    – goggle lenses / optics glass
//	7 unused   – intentionally dropped by simplify_materials (audit trail)
const (
	matPrimary = 0
	matDetail  = 1
	matAccent  = 2
	matTeam    = 3
	matCamo    = 4
	matSkin    = 5
	matOptic   = 6
)

func characterAccent(id string) [4]float64 {
	switch id {
	case "medic":
		return [4]float64{0.84, 0.82, 0.74, 1}
	case "engineer":
		return [4]float64{0.66, 0.68, 0.72, 1}
	case "support":
		return [4]float64{0.72, 0.62, 0.46, 1}
	case "recon":
		return [4]float64{0.38, 0.44, 0.3, 1}
	default: // assault
		return [4]float64{0.74, 0.58, 0.44, 1}
	}
}

func weaponAccent(id, category string) [4]float64 {
	wood := map[string]bool{
		"ak74": true, "ak15": true, "ak5c": true, "fal": true, "g3": true,
		"svd": true, "mk14_ebr": true, "ssg69": true, "r700": true, "rem700": true,
	}
	if wood[id] {
		return [4]float64{0.28, 0.17, 0.09, 1}
	}
	switch category {
	case "sniper", "dmr":
		return [4]float64{0.2, 0.23, 0.16, 1}
	case "pistol":
		return [4]float64{0.17, 0.18, 0.2, 1}
	case "lmg", "lsg":
		return [4]float64{0.17, 0.21, 0.14, 1}
	default:
		return [4]float64{0.3, 0.27, 0.2, 1}
	}
}

func buildWeaponRaw(spec WeaponSpec) modelimport.RawModel {
	// Shape parameters by weapon category (meters, barrel points toward -Z).
	var length, height, width, barrelLen, stockLen, magLen float64
	var scope, bipod, pistol bool
	switch spec.Category {
	case "ar":
		length, height, width, barrelLen, stockLen, magLen = 0.86, 0.11, 0.055, 0.36, 0.18, 0.2
		scope = true
	case "carbine":
		length, height, width, barrelLen, stockLen, magLen = 0.7, 0.1, 0.052, 0.28, 0.14, 0.19
	case "pdw":
		length, height, width, barrelLen, stockLen, magLen = 0.62, 0.105, 0.055, 0.22, 0.14, 0.17
	case "smg":
		length, height, width, barrelLen, stockLen, magLen = 0.56, 0.1, 0.05, 0.17, 0.14, 0.21
	case "lsg":
		length, height, width, barrelLen, stockLen, magLen = 0.96, 0.12, 0.06, 0.48, 0.19, 0.22
		bipod = true
		scope = true
	case "lmg":
		length, height, width, barrelLen, stockLen, magLen = 1.02, 0.13, 0.07, 0.5, 0.2, 0.26
		bipod = true
		scope = true
	case "dmr":
		length, height, width, barrelLen, stockLen, magLen = 1.04, 0.115, 0.057, 0.46, 0.22, 0.18
		scope = true
	case "sniper":
		length, height, width, barrelLen, stockLen, magLen = 1.22, 0.11, 0.052, 0.66, 0.25, 0.12
		scope = true
		bipod = true
	default: // pistol
		pistol = true
		length, height, width, barrelLen, stockLen, magLen = 0.22, 0.08, 0.042, 0.04, 0, 0.16
	}

	// Deterministic per-weapon variation so all 47 silhouettes differ subtly.
	longJitter := 0.9 + hashFloat("weapon-long", spec.ID)*0.2
	heightJitter := 0.92 + hashFloat("weapon-height", spec.ID)*0.16
	barrelJitter := 0.9 + hashFloat("weapon-barrel", spec.ID)*0.2
	length *= longJitter
	height *= heightJitter
	barrelLen *= barrelJitter
	if spec.Category == "pistol" {
		length = 0.2 + hashFloat("weapon-pistol", spec.ID)*0.08
		barrelLen = 0.03 + hashFloat("weapon-pistol-b", spec.ID)*0.03
	}

	bodyLen := length - barrelLen - stockLen
	if bodyLen < 0.14 {
		bodyLen = 0.14
	}
	receiverRear := stockLen * 0.2
	receiverCenterZ := receiverRear - bodyLen/2
	barrelStartZ := receiverRear - bodyLen
	barrelCenterZ := barrelStartZ - barrelLen/2
	barrelEndZ := barrelStartZ - barrelLen

	hasSuppressor := hashFloat("weapon-suppressor", spec.ID) > 0.78
	if spec.Category == "sniper" || spec.ID == "as_val" || spec.ID == "mp5" {
		hasSuppressor = true
	}
	hasDrum := spec.ID == "p90" || spec.ID == "kriss_vector" || spec.ID == "pp19" || spec.ID == "m249"
	hasForegrip := !pistol && hashFloat("weapon-foregrip", spec.ID) > 0.55
	hasReflex := scope && hashFloat("weapon-reflex", spec.ID) > 0.35

	nodes := []modelimport.Node{
		{Name: "orig_root", Parent: -1},
		{Name: "orig_body", Parent: 0},
		{Name: "orig_barrel", Parent: 1},
	}

	color := [4]float64{0.3 + hashFloat("weapon-r", spec.ID)*0.15, 0.3 + hashFloat("weapon-g", spec.ID)*0.12, 0.3 + hashFloat("weapon-b", spec.ID)*0.15, 1}
	switch spec.Category {
	case "ar":
		color = [4]float64{0.17, 0.2, 0.19, 1}
	case "carbine":
		color = [4]float64{0.21, 0.18, 0.14, 1}
	case "pdw":
		color = [4]float64{0.15, 0.15, 0.17, 1}
	case "smg":
		color = [4]float64{0.13, 0.145, 0.16, 1}
	case "lsg", "lmg":
		color = [4]float64{0.14, 0.18, 0.14, 1}
	case "dmr":
		color = [4]float64{0.18, 0.19, 0.14, 1}
	case "sniper":
		color = [4]float64{0.1, 0.11, 0.125, 1}
	case "pistol":
		color = [4]float64{0.19, 0.19, 0.21, 1}
	}
	accentColor := weaponAccent(spec.ID, spec.Category)
	mats := []modelimport.Material{
		rawMaterial("orig_primary_mat", color, 0.45, 0.48, originalTexture("weapons/"+spec.ID+"_body")),
		rawMaterial("orig_detail_mat", [4]float64{0.065, 0.07, 0.075, 1}, 0.72, 0.38, originalTexture("weapons/"+spec.ID+"_detail")),
		rawMaterial("orig_accent_mat", accentColor, 0.35, 0.55, originalTexture("weapons/"+spec.ID+"_accent")),
		rawMaterial("orig_unused_mat", [4]float64{0.6, 0.4, 0.4, 1}, 0, 1, ""),
	}

	primary := newMeshBuilder("orig_body_mesh", 1, matPrimary, false)
	detail := newMeshBuilder("orig_barrel_mesh", 2, matDetail, false)
	accent := newMeshBuilder("orig_accent_mesh", 2, matAccent, false)
	_ = 0

	// --- Receiver (chamfered/tapered silhouette) ---
	primary.addTaperedBox([3]float64{0, height * 0.05, receiverCenterZ}, [3]float64{width, height, bodyLen}, 0.82, 1.0, 0)
	primary.addTaperedBox([3]float64{0, -height * 0.42, receiverCenterZ - bodyLen*0.08}, [3]float64{width * 0.82, height * 0.42, bodyLen * 0.6}, 0.9, 1.0, 0)
	detail.addBox([3]float64{width * 0.52, height * 0.12, receiverCenterZ - bodyLen*0.12}, [3]float64{0.014, height * 0.28, bodyLen * 0.26}, 0) // ejection port
	detail.addBox([3]float64{-width * 0.52, height * 0.1, receiverCenterZ + bodyLen*0.12}, [3]float64{0.012, height * 0.18, bodyLen * 0.14}, 0) // charging handle
	detail.addBox([3]float64{0, height * 0.62, receiverCenterZ - bodyLen*0.3}, [3]float64{width * 0.68, height * 0.14, bodyLen * 0.62}, 0)      // top rail

	// --- Grip / stock / trigger guard ---
	if !pistol {
		primary.addTaperedBox([3]float64{0, -height * 1.05, receiverRear - bodyLen*0.2}, [3]float64{width * 0.72, height * 1.5, bodyLen * 0.2}, 0.88, 0.92, 0)
		detail.addBox([3]float64{0, -height * 0.55, receiverRear - bodyLen*0.34}, [3]float64{width * 0.34, height * 0.12, bodyLen * 0.26}, 0) // trigger guard
	} else {
		primary.addTaperedBox([3]float64{0, -height * 1.3, receiverRear - bodyLen*0.26}, [3]float64{width * 0.78, height * 1.9, bodyLen * 0.3}, 0.86, 0.88, 0)
		detail.addBox([3]float64{0, -height * 0.35, receiverRear - bodyLen*0.66}, [3]float64{width * 0.55, height * 0.16, bodyLen * 0.26}, 0)
	}

	if stockLen > 0 {
		primary.addTaperedBox([3]float64{0, height * 0.02, receiverRear + stockLen*0.46}, [3]float64{width * 0.72, height * 0.9, stockLen * 0.82}, 0.82, 1.0, 0)
		detail.addBox([3]float64{0, height * 0.05, receiverRear + stockLen*0.94}, [3]float64{width * 0.86, height * 1.3, stockLen * 0.12}, 0) // butt pad
	}

	// --- Magazine (tapered; drum/box variations) ---
	if hasDrum && !pistol {
		accent.addCylinder([3]float64{0, -height * 1.15, receiverRear - bodyLen*0.6}, magLen*0.3, magLen*0.3, width*0.82, 0, 8, 0)
		accent.addBox([3]float64{0, -height * 0.7, receiverRear - bodyLen*0.6}, [3]float64{width * 0.55, height * 0.45, bodyLen * 0.16}, 0)
	} else if pistol {
		accent.addTaperedBox([3]float64{0, -height * 1.05, receiverRear - bodyLen*0.27}, [3]float64{width * 0.5, magLen * 0.85, bodyLen * 0.18}, 0.92, 0.96, 0)
	} else {
		accent.addTaperedBox([3]float64{0, -height*0.65 - magLen*0.28, receiverRear - bodyLen*0.63}, [3]float64{width * 0.62, magLen * 1.05, bodyLen * 0.19}, 0.9, 0.86, 0)
	}

	// --- Barrel + handguard + muzzle device ---
	detail.addCylinder([3]float64{0, height * 0.15, barrelCenterZ}, width*0.16, width*0.14, barrelLen, 2, 6, 0)
	primary.addTaperedBox([3]float64{0, 0, barrelStartZ - barrelLen*0.2}, [3]float64{width * 1.12, height * 1.02, barrelLen * 0.44}, 0.84, 1.0, 0)
	muzzleLen := 0.05
	if hasSuppressor {
		muzzleLen = 0.11
		detail.addCylinder([3]float64{0, height * 0.15, barrelEndZ - muzzleLen*0.42}, width*0.34, width*0.32, muzzleLen, 2, 6, 0)
	} else {
		detail.addCylinder([3]float64{0, height * 0.15, barrelEndZ - muzzleLen*0.4}, width*0.24, width*0.22, muzzleLen, 2, 6, 0)
	}
	if bipod {
		for _, sx := range []float64{-1, 1} {
			detail.addBox([3]float64{sx * 0.075, -height * 0.8, barrelStartZ - barrelLen*0.55}, [3]float64{0.022, height * 1.7, 0.03}, 0)
		}
	}
	if hasForegrip {
		primary.addTaperedBox([3]float64{0, -height * 0.85, barrelStartZ - barrelLen*0.42}, [3]float64{width * 0.52, height * 1.15, bodyLen * 0.1}, 0.82, 0.85, 0)
	}

	// --- Sights / optics (readable from first-person hip and ADS) ---
	if scope {
		if hasReflex {
			detail.addBox([3]float64{0, height * 1.0, receiverCenterZ}, [3]float64{width * 0.72, height * 0.55, bodyLen * 0.2}, 0)
			accent.addBox([3]float64{0, height * 1.0, receiverCenterZ + bodyLen*0.105}, [3]float64{width * 0.52, height * 0.36, 0.01}, 0) // lens
		} else {
			detail.addCylinder([3]float64{0, height * 1.05, receiverCenterZ - bodyLen*0.08}, height*0.28, height*0.3, bodyLen*0.62, 2, 6, 0)
			accent.addBox([3]float64{0, height * 1.05, receiverCenterZ + bodyLen*0.24}, [3]float64{width * 0.4, height * 0.26, 0.01}, 0) // rear lens
			detail.addBox([3]float64{0, height * 0.82, receiverCenterZ - bodyLen*0.08}, [3]float64{width * 0.46, height * 0.5, bodyLen * 0.14}, 0)
		}
	} else {
		detail.addBox([3]float64{0, height * 0.78, barrelEndZ + 0.035}, [3]float64{width * 0.3, height * 0.6, 0.012}, 0)
	}
	// Front sight post / rear notch remain visible for all weapons.
	detail.addBox([3]float64{0, height * 0.78, barrelStartZ - barrelLen*0.66}, [3]float64{width * 0.34, height * 0.32, 0.02}, 0)
	// Side accessory (laser/light) for some weapons.
	if hashFloat("weapon-accessory", spec.ID) > 0.55 && !pistol {
		accent.addBox([3]float64{-width * 0.72, height * 0.24, barrelStartZ - barrelLen*0.24}, [3]float64{width * 0.4, height * 0.34, bodyLen * 0.14}, 0)
	}

	raw := modelimport.RawModel{
		SchemaVersion: modelimport.RawSchemaVersion,
		Name:          spec.ID,
		Type:          "weapon",
		SourceKind:    modelimport.SourceProjectGenerated,
		GameVersion:   GeneratorVersion,
		Metadata: modelimport.Metadata{
			Description: fmt.Sprintf("Project-generated detailed low-poly %s (%s) weapon model with partitioned receiver/metal/accent materials (deterministic, no original game assets).", spec.Name, spec.Category),
			Tags:        []string{"project-generated", "weapon", spec.Category, spec.Slot, "partitioned"},
		},
		Nodes:     nodes,
		Meshes:    []modelimport.Mesh{primary.build(), detail.build(), accent.build()},
		Materials: mats,
		LODs: []modelimport.LOD{
			{Level: 0, ScreenRatio: 1.0, Meshes: []int{0, 1, 2}},
			{Level: 1, ScreenRatio: 0.3, Meshes: []int{0, 1}},
		},
		Attachments: []modelimport.Attachment{
			{Name: "orig_used_rail", Node: 1, Kind: "rail", Used: true},
			{Name: "orig_legacy_bayonet", Node: 2, Kind: "legacy", Used: false},
		},
	}
	return raw
}

func buildVehicleRaw(spec VehicleSpec) modelimport.RawModel {
	nodes := []modelimport.Node{{Name: "orig_root", Parent: -1}}
	joints := []modelimport.Joint{restJoint("orig_root_bone", -1, modelimport.Vec3{0, 0, 0})}
	addJoint := func(name string, parent int, t modelimport.Vec3) int {
		nodes = append(nodes, modelimport.Node{Name: "orig_" + name, Parent: parent})
		joints = append(joints, restJoint("orig_"+name+"_bone", parent, t))
		return len(joints) - 1
	}
	bodyJoint := addJoint("body", 0, modelimport.Vec3{0, 0.8, 0})
	j := func() uint16 { return uint16(bodyJoint) }

	hull := newMeshBuilder("orig_hull_mesh", bodyJoint, matPrimary, true)
	detail := newMeshBuilder("orig_detail_mesh", bodyJoint, matDetail, true)
	accent := newMeshBuilder("orig_accent_mesh", bodyJoint, matAccent, true)
	team := newMeshBuilder("orig_team_mesh", bodyJoint, matTeam, true)

	running := newMeshBuilder("orig_running_gear_mesh", bodyJoint, matDetail, true)
	rims := newMeshBuilder("orig_rim_mesh", bodyJoint, matAccent, true)

	var wheelJoints []int
	var wheelCenters [][3]float64
	var animations []modelimport.Animation

	switch spec.ID {
	case "truck":
		// Chassis + cab + cargo bed.
		hull.addBox([3]float64{0, 0.85, 0}, [3]float64{2.1, 0.4, 6.6}, j())
		hull.addTaperedBox([3]float64{0, 0.68, -3.25}, [3]float64{2.0, 0.2, 0.3}, 0.85, 0.8, j()) // front bumper
		accent.addBox([3]float64{0, 0.92, -3.0}, [3]float64{2.0, 0.42, 0.16}, j())                // grille
		detail.addBox([3]float64{0, 0.98, -2.96}, [3]float64{1.5, 0.22, 0.12}, j())
		hull.addTaperedBox([3]float64{0, 1.55, -2.35}, [3]float64{2.1, 1.3, 2.0}, 0.86, 0.82, j())   // cab
		detail.addTaperedBox([3]float64{0, 1.78, -2.5}, [3]float64{1.85, 0.8, 1.2}, 0.86, 0.82, j()) // windshield/glasshouse
		detail.addBox([3]float64{0, 1.86, -3.11}, [3]float64{1.55, 0.52, 0.08}, j())                 // windshield
		detail.addBox([3]float64{1.06, 1.86, -2.6}, [3]float64{0.05, 0.44, 0.8}, j())                // side windows
		detail.addBox([3]float64{-1.06, 1.86, -2.6}, [3]float64{0.05, 0.44, 0.8}, j())
		accent.addBox([3]float64{0.9, 1.35, -3.05}, [3]float64{0.28, 0.22, 0.1}, j()) // headlights
		accent.addBox([3]float64{-0.9, 1.35, -3.05}, [3]float64{0.28, 0.22, 0.1}, j())
		detail.addBox([3]float64{1.15, 1.66, -2.78}, [3]float64{0.16, 0.28, 0.08}, j()) // mirrors
		detail.addBox([3]float64{-1.15, 1.66, -2.78}, [3]float64{0.16, 0.28, 0.08}, j())
		hull.addTaperedBox([3]float64{0, 0.96, 0.55}, [3]float64{2.32, 0.22, 4.3}, 1.0, 1.0, j()) // bed floor
		hull.addBox([3]float64{1.12, 1.45, 0.55}, [3]float64{0.12, 0.95, 4.3}, j())               // bed sides
		hull.addBox([3]float64{-1.12, 1.45, 0.55}, [3]float64{0.12, 0.95, 4.3}, j())
		hull.addBox([3]float64{0, 1.45, 2.68}, [3]float64{2.3, 0.95, 0.12}, j())                    // tailgate
		detail.addTaperedBox([3]float64{0, 1.9, 0.55}, [3]float64{2.05, 0.42, 4.0}, 0.9, 0.95, j()) // tarp
		for i := 0; i < 4; i++ {
			detail.addBox([3]float64{0, 2.14, -1.05 + float64(i)*1.1}, [3]float64{2.0, 0.07, 0.08}, j())
		}
		team.addBox([3]float64{1.16, 1.32, -0.6}, [3]float64{0.04, 0.3, 1.6}, j()) // team side stripe
		team.addBox([3]float64{-1.16, 1.32, -0.6}, [3]float64{0.04, 0.3, 1.6}, j())
		team.addBox([3]float64{0, 1.6, 2.75}, [3]float64{0.7, 0.35, 0.03}, j()) // rear insignia
		accent.addBox([3]float64{0, 0.86, -3.36}, [3]float64{0.5, 0.18, 0.05}, j())
		accent.addCylinder([3]float64{0.6, 0.72, 0.4}, 0.11, 0.11, 0.55, 2, 6, j())    // fuel tank
		detail.addCylinder([3]float64{-0.8, 1.35, -2.1}, 0.016, 0.012, 1.1, 1, 5, j()) // antenna
		wheelCenters = [][3]float64{{1.12, 0.46, -2.0}, {-1.12, 0.46, -2.0}, {1.12, 0.46, 1.35}, {-1.12, 0.46, 1.35}, {1.12, 0.46, 2.35}, {-1.12, 0.46, 2.35}}
	case "helicopter":
		// Fuselage + cockpit + tail boom + skids + M134 pods.
		hull.addTaperedBox([3]float64{0, 1.62, 0.05}, [3]float64{1.85, 1.55, 4.7}, 0.78, 0.72, j())
		hull.addTaperedBox([3]float64{0, 1.5, -2.5}, [3]float64{1.55, 1.1, 1.2}, 0.7, 0.7, j())      // nose
		detail.addTaperedBox([3]float64{0, 1.88, -2.5}, [3]float64{1.35, 0.62, 0.9}, 0.78, 0.7, j()) // canopy
		detail.addBox([3]float64{0, 1.9, -2.98}, [3]float64{1.15, 0.46, 0.06}, j())
		detail.addBox([3]float64{0.62, 1.7, -1.9}, [3]float64{0.06, 0.55, 1.3}, j()) // side windows
		detail.addBox([3]float64{-0.62, 1.7, -1.9}, [3]float64{0.06, 0.55, 1.3}, j())
		hull.addTaperedBox([3]float64{0, 1.86, 3.75}, [3]float64{0.52, 0.5, 2.5}, 0.7, 0.86, j())   // tail boom
		accent.addTaperedBox([3]float64{0, 2.25, 5.0}, [3]float64{0.12, 1.15, 0.42}, 0.8, 0.8, j()) // fin
		detail.addBox([3]float64{0, 1.95, 4.85}, [3]float64{1.5, 0.09, 0.42}, j())                  // stabilizer
		accent.addBox([3]float64{0.7, 0.42, 0.2}, [3]float64{0.12, 0.1, 3.2}, j())                  // skids
		accent.addBox([3]float64{-0.7, 0.42, 0.2}, [3]float64{0.12, 0.1, 3.2}, j())
		for _, z := range []float64{-1.05, 1.35} {
			detail.addCylinder([3]float64{0.7, 0.62, z}, 0.045, 0.045, 0.42, 1, 6, j())
			detail.addCylinder([3]float64{-0.7, 0.62, z}, 0.045, 0.045, 0.42, 1, 6, j())
		}
		// Side M134 pods + barrels.
		for _, sx := range []float64{0.96, -0.96} {
			detail.addBox([3]float64{sx, 1.7, -0.3}, [3]float64{0.16, 0.4, 0.72}, j())
			accent.addCylinder([3]float64{sx, 1.62, -0.95}, 0.07, 0.06, 0.9, 2, 6, j())
		}
		team.addBox([3]float64{0.94, 1.9, 0.9}, [3]float64{0.04, 0.28, 1.6}, j()) // team stripe
		team.addBox([3]float64{-0.94, 1.9, 0.9}, [3]float64{0.04, 0.28, 1.6}, j())
		team.addBox([3]float64{0, 2.34, 3.0}, [3]float64{0.42, 0.24, 0.03}, j())      // tail insignia
		accent.addBox([3]float64{0, 2.3, 4.95}, [3]float64{0.06, 0.14, 0.06}, j())    // tail light
		accent.addBox([3]float64{0, 1.24, -1.5}, [3]float64{0.3, 0.12, 0.5}, j())     // belly pod
		detail.addCylinder([3]float64{0.35, 2.62, 0.5}, 0.016, 0.012, 0.9, 1, 5, j()) // antenna
	default: // apc
		hull.addTaperedBox([3]float64{0, 1.02, 0}, [3]float64{2.55, 1.35, 5.8}, 0.86, 0.9, j())
		hull.addTaperedBox([3]float64{0, 1.42, -2.95}, [3]float64{2.3, 0.85, 0.95}, 0.86, 0.62, j())   // glacis
		detail.addTaperedBox([3]float64{0, 1.78, 0.15}, [3]float64{1.35, 0.55, 1.85}, 0.82, 0.82, j()) // turret
		detail.addBox([3]float64{0.5, 1.86, 0.4}, [3]float64{0.42, 0.2, 0.42}, j())                    // hatch
		detail.addBox([3]float64{-0.35, 1.9, -0.35}, [3]float64{0.28, 0.24, 0.4}, j())                 // optics
		accent.addCylinder([3]float64{0, 1.85, -2.1}, 0.09, 0.075, 2.5, 2, 6, j())                     // 25mm barrel
		accent.addCylinder([3]float64{0, 1.85, -3.3}, 0.14, 0.12, 0.36, 2, 6, j())                     // muzzle brake
		accent.addBox([3]float64{0, 0.82, -3.22}, [3]float64{2.3, 0.32, 0.18}, j())                    // bumper
		accent.addBox([3]float64{1.08, 1.15, -3.02}, [3]float64{0.28, 0.22, 0.1}, j())                 // headlights
		accent.addBox([3]float64{-1.08, 1.15, -3.02}, [3]float64{0.28, 0.22, 0.1}, j())
		detail.addBox([3]float64{1.29, 1.2, -1.4}, [3]float64{0.06, 0.62, 0.72}, j()) // side armor/doors
		detail.addBox([3]float64{-1.29, 1.2, -1.4}, [3]float64{0.06, 0.62, 0.72}, j())
		detail.addBox([3]float64{1.29, 1.2, 1.2}, [3]float64{0.06, 0.62, 0.72}, j())
		detail.addBox([3]float64{-1.29, 1.2, 1.2}, [3]float64{0.06, 0.62, 0.72}, j())
		detail.addBox([3]float64{0, 1.05, 2.96}, [3]float64{1.4, 0.8, 0.12}, j())  // rear ramp
		team.addBox([3]float64{1.3, 1.38, 0.55}, [3]float64{0.04, 0.28, 1.7}, j()) // team stripe
		team.addBox([3]float64{-1.3, 1.38, 0.55}, [3]float64{0.04, 0.28, 1.7}, j())
		team.addBox([3]float64{0, 1.55, 3.03}, [3]float64{0.6, 0.3, 0.03}, j())        // rear insignia
		detail.addCylinder([3]float64{-0.75, 1.72, 0.9}, 0.016, 0.012, 1.2, 1, 5, j()) // antenna
		wheelCenters = [][3]float64{
			{1.28, 0.46, -2.15}, {-1.28, 0.46, -2.15},
			{1.28, 0.46, -0.72}, {-1.28, 0.46, -0.72},
			{1.28, 0.46, 0.72}, {-1.28, 0.46, 0.72},
			{1.28, 0.46, 2.15}, {-1.28, 0.46, 2.15},
		}
	}

	if spec.ID == "helicopter" {
		rotorJoint := addJoint("rotor_main", bodyJoint, modelimport.Vec3{0, 1.45, 0})
		tailJoint := addJoint("rotor_tail", bodyJoint, modelimport.Vec3{0, 0.45, 4.2})
		rims.addCylinder([3]float64{0, 2.35, 0}, 0.28, 0.22, 0.28, 1, 8, uint16(rotorJoint)) // hub
		for i := 0; i < 4; i++ {
			angle := float64(i) * math.Pi / 2
			cx := math.Cos(angle) * 1.3
			cz := math.Sin(angle) * 1.3
			rims.addTaperedBox([3]float64{cx, 2.35, cz}, [3]float64{0.3, 0.06, 2.5}, 1.0, 1.0, uint16(rotorJoint))
		}
		// Tail rotor blades (rotated around X so both blades are visible).
		rims.addBox([3]float64{0.48, 2.3, 5.0}, [3]float64{0.08, 1.35, 0.2}, uint16(tailJoint))
		rims.addBox([3]float64{0.48, 2.3, 5.0}, [3]float64{0.08, 0.2, 1.35}, uint16(tailJoint))
		running.addBox([3]float64{0.42, 2.3, 5.0}, [3]float64{0.12, 0.28, 0.28}, uint16(tailJoint))
		animations = []modelimport.Animation{
			rotorAnimation("idle", 0.7, rotorJoint, tailJoint, [3]float64{0, 1, 0}, [3]float64{1, 0, 0}, 2.0, 1.0, true),
			rotorAnimation("run", 0.9, rotorJoint, tailJoint, [3]float64{0, 1, 0}, [3]float64{1, 0, 0}, 0.8, 0.4, true, 0.05),
		}
	} else {
		for i, c := range wheelCenters {
			name := fmt.Sprintf("wheel_%d", i)
			jj := addJoint(name, bodyJoint, modelimport.Vec3{c[0], c[1] - 0.8, c[2]})
			wheelJoints = append(wheelJoints, jj)
			sign := 1.0
			if c[0] < 0 {
				sign = -1
			}
			running.addCylinder(c, 0.42, 0.42, 0.34, 0, 8, uint16(jj))
			rims.addCylinder([3]float64{c[0] + sign*0.04, c[1], c[2]}, 0.22, 0.2, 0.36, 0, 8, uint16(jj))
			rims.addBox([3]float64{c[0] + sign*0.05, c[1], c[2]}, [3]float64{0.3, 0.08, 0.08}, uint16(jj))
		}
		animations = []modelimport.Animation{
			wheelAnimation("idle", 0.6, bodyJoint, 0.8, 0),
			wheelAnimation("run", 0.9, bodyJoint, 0.8, 0.8, wheelJoints...),
		}
	}
	animations = append(animations,
		modelimport.Animation{
			Name:     "legacy_death",
			Duration: 0.8,
			Channels: []modelimport.AnimationChannel{
				{Joint: 1, Property: "rotation", Times: []float64{0, 0.8}, Values: [][]float64{
					quatVec(quatAxis([3]float64{0, 0, 1}, 0)),
					quatVec(quatAxis([3]float64{0, 0, 1}, 0.8)),
				}},
			},
		},
		modelimport.Animation{
			Name:     "unused_horn",
			Duration: 0.5,
			Channels: []modelimport.AnimationChannel{
				{Joint: 1, Property: "translation", Times: []float64{0, 0.5}, Values: [][]float64{
					{0, 0.8, 0}, {0, 0.75, 0},
				}},
			},
		},
	)

	mats := []modelimport.Material{
		rawMaterial("orig_hull_mat", spec.BaseColor, 0.25, 0.68, originalTexture("vehicles/"+spec.ID+"_hull")),
		rawMaterial("orig_detail_mat", [4]float64{0.14, 0.15, 0.16, 1}, 0.38, 0.52, originalTexture("vehicles/"+spec.ID+"_detail")),
		rawMaterial("orig_accent_mat", [4]float64{0.56, 0.55, 0.48, 1}, 0.55, 0.42, originalTexture("vehicles/"+spec.ID+"_accent")),
		rawMaterial("orig_team_mat", [4]float64{0.92, 0.92, 0.92, 1}, 0.05, 0.68, originalTexture("vehicles/"+spec.ID+"_team")),
		rawMaterial("orig_unused_mat", [4]float64{0.5, 0.3, 0.3, 1}, 0, 1, ""),
	}
	return modelimport.RawModel{
		SchemaVersion: modelimport.RawSchemaVersion,
		Name:          spec.ID,
		Type:          "vehicle",
		SourceKind:    modelimport.SourceProjectGenerated,
		GameVersion:   GeneratorVersion,
		Metadata: modelimport.Metadata{
			Description:    fmt.Sprintf("Project-generated detailed low-poly %s (%s) vehicle model with material partitions, running gear and team insignia (deterministic, no original game assets).", spec.DisplayName, spec.ID),
			Tags:           []string{"project-generated", "vehicle", spec.ID, "partitioned"},
			UsedAnimations: []string{"idle", "run"},
		},
		Nodes:      nodes,
		Meshes:     []modelimport.Mesh{hull.build(), detail.build(), accent.build(), team.build(), running.build(), rims.build()},
		Materials:  mats,
		Skeleton:   &modelimport.Skeleton{Name: "orig_rig", Joints: joints},
		Animations: animations,
		LODs: []modelimport.LOD{
			{Level: 0, ScreenRatio: 1.0, Meshes: []int{0, 1, 2, 3, 4, 5}},
			{Level: 1, ScreenRatio: 0.35, Meshes: []int{0, 1, 4}},
		},
		Attachments: []modelimport.Attachment{
			{Name: "orig_used_antenna", Node: 1, Kind: "antenna", Used: true},
			{Name: "orig_legacy_flag", Node: 1, Kind: "legacy", Used: false},
		},
	}
}
