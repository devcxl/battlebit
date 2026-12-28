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
//	2 accent   – class accent / skin / optics / trim / lights
//	3 team     – high-visibility team marker (baked with teamTint = 1)
//	4 unused   – intentionally dropped by simplify_materials (audit trail)
const (
	matPrimary = 0
	matDetail  = 1
	matAccent  = 2
	matTeam    = 3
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

func buildCharacterRaw(spec CharacterClass) modelimport.RawModel {
	height := spec.HeightScale
	shoulder := spec.ShoulderScale
	tag := spec.ID
	accentColor := characterAccent(spec.ID)

	nodes := []modelimport.Node{
		{Name: "orig_root", Parent: -1},
		{Name: "orig_spine", Parent: 0},
		{Name: "orig_head", Parent: 1},
		{Name: "orig_arm_l", Parent: 1},
		{Name: "orig_arm_r", Parent: 1},
		{Name: "orig_leg_l", Parent: 0},
		{Name: "orig_leg_r", Parent: 0},
	}
	skeleton := &modelimport.Skeleton{
		Name: "orig_rig",
		Joints: []modelimport.Joint{
			restJoint("orig_root_bone", -1, modelimport.Vec3{0, 0, 0}),
			restJoint("orig_spine_bone", 0, modelimport.Vec3{0, 0.9 * height, 0}),
			restJoint("orig_head_bone", 1, modelimport.Vec3{0, 1.5 * height, 0}),
			restJoint("orig_arm_l_bone", 1, modelimport.Vec3{0.34 * shoulder, 1.2 * height, 0}),
			restJoint("orig_arm_r_bone", 1, modelimport.Vec3{-0.34 * shoulder, 1.2 * height, 0}),
			restJoint("orig_leg_l_bone", 0, modelimport.Vec3{0.16 * shoulder, 0.72 * height, 0}),
			restJoint("orig_leg_r_bone", 0, modelimport.Vec3{-0.16 * shoulder, 0.72 * height, 0}),
		},
	}

	mats := []modelimport.Material{
		rawMaterial("orig_primary_mat", spec.BaseColor, 0.08, 0.82, originalTexture(tag+"_body")),
		rawMaterial("orig_detail_mat", [4]float64{spec.BaseColor[0] * 0.55, spec.BaseColor[1] * 0.55, spec.BaseColor[2] * 0.52, 1}, 0.14, 0.76, originalTexture(tag+"_gear")),
		rawMaterial("orig_accent_mat", accentColor, 0.22, 0.6, originalTexture(tag+"_accent")),
		rawMaterial("orig_team_mat", [4]float64{0.92, 0.92, 0.92, 1}, 0.05, 0.7, originalTexture(tag+"_team")),
		rawMaterial("orig_unused_mat", [4]float64{0.5, 0.5, 0.5, 1}, 0, 1, ""),
	}

	const (
		jRoot  = uint16(0)
		jSpine = uint16(1)
		jHead  = uint16(2)
		jArmL  = uint16(3)
		jArmR  = uint16(4)
		jLegL  = uint16(5)
		jLegR  = uint16(6)
	)
	_ = jRoot

	primary := newMeshBuilder("orig_primary_mesh", 1, matPrimary, true)
	detail := newMeshBuilder("orig_detail_mesh", 1, matDetail, true)
	accent := newMeshBuilder("orig_head_mesh", 2, matAccent, true)
	team := newMeshBuilder("orig_team_mesh", 1, matTeam, true)

	// --- Core body proportions (tapered torso + limbs for readable silhouette) ---
	primary.addTaperedBox([3]float64{0, 0.72 * height, 0}, [3]float64{0.42 * shoulder, 0.2 * height, 0.27 * shoulder}, 1.04, 1.0, jSpine)
	primary.addTaperedBox([3]float64{0, 0.94 * height, 0}, [3]float64{0.44 * shoulder, 0.34 * height, 0.28 * shoulder}, 1.16, 1.1, jSpine)
	primary.addTaperedBox([3]float64{0, 1.16 * height, 0}, [3]float64{0.58 * shoulder, 0.3 * height, 0.34 * shoulder}, 0.88, 0.86, jSpine)
	detail.addTaperedBox([3]float64{0, 1.28 * height, 0}, [3]float64{0.6 * shoulder, 0.1 * height, 0.3 * shoulder}, 0.78, 0.8, jSpine)
	detail.addBox([3]float64{0, 1.35 * height, 0}, [3]float64{0.15, 0.09 * height, 0.15}, jSpine)

	// Head/face + helmet (accent = face/visor, primary = helmet shell).
	accent.addTaperedBox([3]float64{0, 1.47 * height, 0}, [3]float64{0.25, 0.25 * height, 0.24}, 0.9, 0.92, jHead)
	accent.addBox([3]float64{0, 1.51 * height, -0.13}, [3]float64{0.17, 0.05, 0.03}, jHead) // visor/goggles
	primary.addTaperedBox([3]float64{0, 1.6 * height, 0}, [3]float64{0.33, 0.21 * height, 0.32}, 0.72, 0.74, jHead)
	detail.addBox([3]float64{0, 1.51 * height, 0.14}, [3]float64{0.27, 0.1 * height, 0.06}, jHead) // neck guard
	// Team helmet band (bright marker visible from front/back).
	team.addBox([3]float64{0, 1.64 * height, 0}, [3]float64{0.345, 0.045, 0.335}, jHead)

	// Class-specific headgear silhouette.
	switch spec.ID {
	case "assault":
		detail.addBox([3]float64{0, 1.52 * height, -0.19}, [3]float64{0.31, 0.035, 0.07}, jHead)
		accent.addBox([3]float64{0.14 * shoulder, 1.67 * height, 0.02}, [3]float64{0.05, 0.08, 0.16}, jHead) // side rail
	case "medic":
		accent.addBox([3]float64{0, 1.7 * height, -0.06}, [3]float64{0.07, 0.03, 0.17}, jHead) // white cross
		accent.addBox([3]float64{0, 1.7 * height, -0.06}, [3]float64{0.19, 0.03, 0.06}, jHead)
		detail.addBox([3]float64{0, 1.56 * height, 0.04}, [3]float64{0.4, 0.06, 0.34}, jHead) // cap brim
	case "engineer":
		detail.addTaperedBox([3]float64{0, 1.52 * height, -0.15}, [3]float64{0.32, 0.27 * height, 0.07}, 0.92, 1.0, jHead)
		accent.addBox([3]float64{0, 1.55 * height, -0.19}, [3]float64{0.22, 0.055, 0.03}, jHead) // welding slit
		detail.addBox([3]float64{0.18, 1.55 * height, 0}, [3]float64{0.09, 0.12, 0.22}, jHead)   // ear cups
		detail.addBox([3]float64{-0.18, 1.55 * height, 0}, [3]float64{0.09, 0.12, 0.22}, jHead)
	case "support":
		primary.addTaperedBox([3]float64{0, 1.65 * height, 0}, [3]float64{0.38, 0.17 * height, 0.36}, 0.7, 0.72, jHead)
		detail.addTaperedBox([3]float64{0, 1.5 * height, 0.13}, [3]float64{0.4, 0.2 * height, 0.12}, 0.85, 1.0, jHead)
		detail.addBox([3]float64{0, 1.54 * height, -0.18}, [3]float64{0.34, 0.04, 0.06}, jHead)
	case "recon":
		detail.addBox([3]float64{0, 1.6 * height, 0}, [3]float64{0.5, 0.04, 0.48}, jHead) // boonie/cloak brim
		detail.addTaperedBox([3]float64{0, 1.3 * height, 0.18}, [3]float64{0.46 * shoulder, 0.42 * height, 0.14}, 0.78, 0.8, jSpine)
		for i := 0; i < 4; i++ {
			x := (float64(i) - 1.5) * 0.11 * shoulder
			detail.addTaperedBox([3]float64{x, 1.14 * height, 0.255}, [3]float64{0.07, 0.32 * height, 0.035}, 0.7, 1.0, jSpine)
		}
	}

	// --- Arms + legs ---
	for _, side := range []struct {
		sign   float64
		joint  uint16
		padX   float64
		mirror bool
	}{
		{1, jArmL, 1, false},
		{-1, jArmR, -1, true},
	} {
		x := side.sign * 0.4 * shoulder
		primary.addTaperedBox([3]float64{x, 1.16 * height, 0}, [3]float64{0.16 * shoulder, 0.3 * height, 0.19}, 0.88, 0.88, side.joint)
		primary.addTaperedBox([3]float64{x, 0.88 * height, -0.02}, [3]float64{0.14 * shoulder, 0.28 * height, 0.16}, 0.84, 0.88, side.joint)
		detail.addBox([3]float64{x, 0.7 * height, -0.04}, [3]float64{0.13 * shoulder, 0.14 * height, 0.16}, side.joint)
		// Shoulder pad + team armband (marker).
		detail.addTaperedBox([3]float64{side.sign * 0.42 * shoulder, 1.3 * height, 0}, [3]float64{0.2 * shoulder, 0.12 * height, 0.24 * shoulder}, 0.82, 0.82, side.joint)
		team.addBox([3]float64{side.sign * 0.42 * shoulder, 1.07 * height, 0}, [3]float64{0.18 * shoulder, 0.075, 0.215}, side.joint)

		legX := side.sign * 0.16 * shoulder
		primary.addTaperedBox([3]float64{legX, 0.56 * height, 0}, [3]float64{0.2 * shoulder, 0.42 * height, 0.24}, 0.86, 0.88, side.joint+2)
		primary.addTaperedBox([3]float64{legX, 0.23 * height, 0}, [3]float64{0.17 * shoulder, 0.32 * height, 0.21}, 0.86, 0.88, side.joint+2)
		detail.addBox([3]float64{legX, 0.06 * height, -0.045}, [3]float64{0.19 * shoulder, 0.12 * height, 0.33}, side.joint+2)
		detail.addBox([3]float64{legX, 0.39 * height, -0.12}, [3]float64{0.14 * shoulder, 0.12 * height, 0.07}, side.joint+2)
	}

	// --- Class gear (backpack/chest rig/bandolier) + team back panel ---
	team.addBox([3]float64{0.2 * shoulder, 1.23 * height, -0.17}, [3]float64{0.13, 0.09, 0.035}, jSpine)
	team.addBox([3]float64{-0.2 * shoulder, 1.23 * height, -0.17}, [3]float64{0.13, 0.09, 0.035}, jSpine)
	team.addBox([3]float64{0, 1.2 * height, 0.3}, [3]float64{0.24, 0.16, 0.025}, jSpine)

	switch spec.GearKind {
	case "medic_pack":
		detail.addTaperedBox([3]float64{0, 1.08 * height, 0.25}, [3]float64{0.36, 0.42 * height, 0.19}, 0.92, 0.9, jSpine)
		accent.addBox([3]float64{0, 1.1 * height, 0.36}, [3]float64{0.08, 0.22, 0.03}, jSpine)
		accent.addBox([3]float64{0, 1.1 * height, 0.36}, [3]float64{0.22, 0.08, 0.03}, jSpine)
		detail.addBox([3]float64{0.27 * shoulder, 0.86 * height, 0.08}, [3]float64{0.12, 0.24, 0.16}, jSpine)
		detail.addBox([3]float64{-0.27 * shoulder, 0.86 * height, 0.08}, [3]float64{0.12, 0.24, 0.16}, jSpine)
	case "tool_pack":
		detail.addTaperedBox([3]float64{0, 1.05 * height, 0.26}, [3]float64{0.42, 0.38 * height, 0.2}, 0.94, 0.88, jSpine)
		accent.addCylinder([3]float64{0.14 * shoulder, 1.16 * height, 0.38}, 0.06, 0.06, 0.3, 1, 6, jSpine)
		accent.addBox([3]float64{-0.14 * shoulder, 1.12 * height, 0.39}, [3]float64{0.08, 0.3, 0.04}, jSpine)
		detail.addBox([3]float64{0.0, 0.98 * height, -0.19}, [3]float64{0.36, 0.22, 0.07}, jSpine)
	case "ammo_pack":
		detail.addTaperedBox([3]float64{0, 1.12 * height, 0.28}, [3]float64{0.52, 0.46 * height, 0.22}, 0.86, 0.86, jSpine)
		for i := 0; i < 3; i++ {
			x := (float64(i) - 1) * 0.15 * shoulder
			accent.addBox([3]float64{x, 1.14 * height, 0.4}, [3]float64{0.1, 0.18, 0.05}, jSpine)
		}
		for i := 0; i < 4; i++ {
			x := (float64(i) - 1.5) * 0.11 * shoulder
			detail.addBox([3]float64{x, (1.2 - float64(i)*0.09) * height, -0.22}, [3]float64{0.09, 0.16, 0.07}, jSpine)
		}
		detail.addBox([3]float64{0.33 * shoulder, 1.0 * height, 0.05}, [3]float64{0.14, 0.32, 0.2}, jSpine)
	case "recon_kit":
		detail.addTaperedBox([3]float64{0, 1.12 * height, 0.22}, [3]float64{0.34, 0.36 * height, 0.16}, 0.88, 0.86, jSpine)
		accent.addCylinder([3]float64{0.18 * shoulder, 1.46 * height, 0.22}, 0.018, 0.012, 0.55, 1, 5, jSpine)
		accent.addBox([3]float64{-0.12 * shoulder, 1.18 * height, 0.33}, [3]float64{0.16, 0.12, 0.04}, jSpine)
		detail.addBox([3]float64{0.28 * shoulder, 0.84 * height, 0.04}, [3]float64{0.13, 0.26, 0.16}, jSpine)
	default: // assault chest_rig
		detail.addTaperedBox([3]float64{0, 1.08 * height, -0.19}, [3]float64{0.44 * shoulder, 0.34 * height, 0.1}, 0.92, 0.9, jSpine)
		for i := 0; i < 3; i++ {
			x := (float64(i) - 1) * 0.13 * shoulder
			detail.addBox([3]float64{x, 1.04 * height, -0.25}, [3]float64{0.09, 0.16, 0.07}, jSpine)
		}
		detail.addTaperedBox([3]float64{0, 1.12 * height, 0.21}, [3]float64{0.36 * shoulder, 0.32 * height, 0.15}, 0.9, 0.86, jSpine)
		accent.addBox([3]float64{0, 1.24 * height, -0.2}, [3]float64{0.18, 0.06, 0.04}, jSpine)
	}

	spineRest := 0.9 * height
	animIdle := modelimport.Animation{
		Name:     "idle",
		Duration: 1.0,
		Channels: []modelimport.AnimationChannel{
			{Joint: 1, Property: "translation", Times: []float64{0, 0.5, 1}, Values: [][]float64{
				{0, spineRest, 0}, {0, spineRest + 0.02, 0}, {0, spineRest, 0},
			}},
			{Joint: 3, Property: "rotation", Times: []float64{0, 0.5, 1}, Values: [][]float64{
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.04)),
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.04)),
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.04)),
			}},
			{Joint: 4, Property: "rotation", Times: []float64{0, 0.5, 1}, Values: [][]float64{
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.04)),
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.04)),
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.04)),
			}},
		},
	}
	animRun := modelimport.Animation{
		Name:     "run",
		Duration: 0.6,
		Channels: []modelimport.AnimationChannel{
			{Joint: 1, Property: "translation", Times: []float64{0, 0.15, 0.3, 0.45, 0.6}, Values: [][]float64{
				{0, spineRest, 0}, {0, spineRest + 0.04, 0}, {0, spineRest, 0}, {0, spineRest + 0.04, 0}, {0, spineRest, 0},
			}},
			{Joint: 5, Property: "rotation", Times: []float64{0, 0.3, 0.6}, Values: [][]float64{
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.5)),
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.5)),
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.5)),
			}},
			{Joint: 6, Property: "rotation", Times: []float64{0, 0.3, 0.6}, Values: [][]float64{
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.5)),
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.5)),
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.5)),
			}},
			{Joint: 3, Property: "rotation", Times: []float64{0, 0.3, 0.6}, Values: [][]float64{
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.35)),
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.35)),
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.35)),
			}},
			{Joint: 4, Property: "rotation", Times: []float64{0, 0.3, 0.6}, Values: [][]float64{
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.35)),
				quatVec(quatAxis([3]float64{1, 0, 0}, -0.35)),
				quatVec(quatAxis([3]float64{1, 0, 0}, 0.35)),
			}},
		},
	}
	animDeath := modelimport.Animation{
		Name:     "legacy_death",
		Duration: 0.8,
		Channels: []modelimport.AnimationChannel{
			{Joint: 1, Property: "rotation", Times: []float64{0, 0.8}, Values: [][]float64{
				quatVec(quatAxis([3]float64{1, 0, 0}, 0)),
				quatVec(quatAxis([3]float64{1, 0, 0}, 1.4)),
			}},
		},
	}
	animUnused := modelimport.Animation{
		Name:     "unused_reload",
		Duration: 0.7,
		Channels: []modelimport.AnimationChannel{
			{Joint: 3, Property: "translation", Times: []float64{0, 0.7}, Values: [][]float64{
				{0.34 * shoulder, 1.2 * height, 0}, {0.34 * shoulder, 1.1 * height, 0.1},
			}},
		},
	}

	return modelimport.RawModel{
		SchemaVersion: modelimport.RawSchemaVersion,
		Name:          spec.ID,
		Type:          "character",
		SourceKind:    modelimport.SourceProjectGenerated,
		GameVersion:   GeneratorVersion,
		Metadata: modelimport.Metadata{
			Description:    fmt.Sprintf("Project-generated detailed low-poly %s class model with material partitions and team markers (deterministic, no original game assets).", spec.DisplayName),
			Tags:           []string{"project-generated", "character", spec.ID, "class", "partitioned"},
			UsedAnimations: []string{"idle", "run"},
		},
		Nodes:      nodes,
		Meshes:     []modelimport.Mesh{primary.build(), detail.build(), accent.build(), team.build()},
		Materials:  mats,
		Skeleton:   skeleton,
		Animations: []modelimport.Animation{animIdle, animRun, animDeath, animUnused},
		LODs: []modelimport.LOD{
			{Level: 0, ScreenRatio: 1.0, Meshes: []int{0, 1, 2, 3}},
			{Level: 1, ScreenRatio: 0.35, Meshes: []int{0, 1, 2, 3}},
		},
		Attachments: []modelimport.Attachment{
			{Name: "orig_used_gear", Node: 1, Kind: "gear", Used: true},
			{Name: "orig_legacy_item", Node: 1, Kind: "legacy", Used: false},
		},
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
