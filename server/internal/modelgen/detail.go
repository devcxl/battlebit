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
	h := height
	s := shoulder
	tag := spec.ID
	accentColor := characterAccent(spec.ID)

	// Skeleton: proper parent-relative rest offsets so delta skinning rotates
	// limbs around real pivots (shoulders, elbows, hips, knees) rather than
	// model-space origins. 12 joints keep the VAT compact (48-texel width).
	const (
		jRoot   = uint16(0)
		jPelvis = uint16(1)
		jSpine  = uint16(2)
		jHead   = uint16(3)
		jArmL   = uint16(4)
		jForeL  = uint16(5)
		jArmR   = uint16(6)
		jForeR  = uint16(7)
		jLegL   = uint16(8)
		jShinL  = uint16(9)
		jLegR   = uint16(10)
		jShinR  = uint16(11)
	)
	nodes := []modelimport.Node{
		{Name: "orig_root", Parent: -1},
		{Name: "orig_pelvis", Parent: 0},
		{Name: "orig_spine", Parent: 1},
		{Name: "orig_head", Parent: 2},
		{Name: "orig_arm_l", Parent: 2},
		{Name: "orig_forearm_l", Parent: 4},
		{Name: "orig_arm_r", Parent: 2},
		{Name: "orig_forearm_r", Parent: 6},
		{Name: "orig_leg_l", Parent: 1},
		{Name: "orig_shin_l", Parent: 8},
		{Name: "orig_leg_r", Parent: 1},
		{Name: "orig_shin_r", Parent: 10},
	}
	pelvisT := modelimport.Vec3{0, 0.93 * h, 0}
	spineT := modelimport.Vec3{0, 0.17 * h, 0}
	headT := modelimport.Vec3{0, 0.37 * h, 0}
	armLT := modelimport.Vec3{-0.24 * s, 0.22 * h, 0}
	foreLT := modelimport.Vec3{0.18 * s, -0.16 * h, -0.18}
	armRT := modelimport.Vec3{0.24 * s, 0.22 * h, 0}
	foreRT := modelimport.Vec3{0.08 * s, -0.16 * h, -0.03}
	legLT := modelimport.Vec3{-0.11 * s, -0.03 * h, 0}
	shinLT := modelimport.Vec3{-0.01 * s, -0.42 * h, -0.01}
	legRT := modelimport.Vec3{0.11 * s, -0.03 * h, 0}
	shinRT := modelimport.Vec3{0.01 * s, -0.42 * h, -0.01}
	skeleton := &modelimport.Skeleton{
		Name: "orig_rig",
		Joints: []modelimport.Joint{
			restJoint("orig_root_bone", -1, modelimport.Vec3{0, 0, 0}),
			restJoint("orig_pelvis_bone", 0, pelvisT),
			restJoint("orig_spine_bone", 1, spineT),
			restJoint("orig_head_bone", 2, headT),
			restJoint("orig_arm_l_bone", 2, armLT),
			restJoint("orig_forearm_l_bone", 4, foreLT),
			restJoint("orig_arm_r_bone", 2, armRT),
			restJoint("orig_forearm_r_bone", 6, foreRT),
			restJoint("orig_leg_l_bone", 1, legLT),
			restJoint("orig_shin_l_bone", 8, shinLT),
			restJoint("orig_leg_r_bone", 1, legRT),
			restJoint("orig_shin_r_bone", 10, shinRT),
		},
	}

	mats := []modelimport.Material{
		rawMaterial("orig_primary_mat", spec.BaseColor, 0.08, 0.82, originalTexture(tag+"_body")),
		rawMaterial("orig_detail_mat", [4]float64{spec.BaseColor[0] * 0.55, spec.BaseColor[1] * 0.55, spec.BaseColor[2] * 0.52, 1}, 0.14, 0.76, originalTexture(tag+"_gear")),
		rawMaterial("orig_accent_mat", accentColor, 0.22, 0.6, originalTexture(tag+"_accent")),
		rawMaterial("orig_team_mat", [4]float64{0.92, 0.92, 0.92, 1}, 0.05, 0.7, originalTexture(tag+"_team")),
		rawMaterial("orig_unused_mat", [4]float64{0.5, 0.5, 0.5, 1}, 0, 1, ""),
	}

	primary := newMeshBuilder("orig_primary_mesh", 1, matPrimary, true)
	detail := newMeshBuilder("orig_detail_mesh", 1, matDetail, true)
	accent := newMeshBuilder("orig_head_mesh", 2, matAccent, true)
	team := newMeshBuilder("orig_team_mesh", 1, matTeam, true)

	pt := func(x, y, z float64) [3]float64 { return [3]float64{x, y, z} }
	seg := func(b *meshBuilder, a, c [3]float64, w0, d0, w1, d1 float64, joint uint16) {
		b.addSegment(a, c, w0, d0, w1, d1, joint)
	}
	band := func(b *meshBuilder, a, c [3]float64, t0, t1, w, d float64, joint uint16) {
		p0 := vLerp(vec3{a[0], a[1], a[2]}, vec3{c[0], c[1], c[2]}, t0)
		p1 := vLerp(vec3{a[0], a[1], a[2]}, vec3{c[0], c[1], c[2]}, t1)
		b.addSegment(p0, p1, w, d, w, d, joint)
	}

	// --- Core torso / pelvis / vest (human proportions, tactical silhouette) ---
	primary.addTaperedBox([3]float64{0, 0.93 * h, 0}, [3]float64{0.34 * s, 0.18 * h, 0.24 * s}, 1.02, 1.0, jPelvis)
	detail.addBox([3]float64{0, 0.995 * h, 0}, [3]float64{0.36 * s, 0.055, 0.255 * s}, jPelvis)
	primary.addTaperedBox([3]float64{0, 1.06 * h, 0}, [3]float64{0.38 * s, 0.17 * h, 0.25 * s}, 1.02, 1.0, jSpine)
	primary.addTaperedBox([3]float64{0, 1.215 * h, 0}, [3]float64{0.46 * s, 0.25 * h, 0.285 * s}, 0.94, 0.92, jSpine)
	detail.addTaperedBox([3]float64{0, 1.325 * h, 0}, [3]float64{0.42 * s, 0.10 * h, 0.25 * s}, 0.78, 0.80, jSpine)

	// Plate carrier / vest front + back + side cummerbund + mag pouches.
	detail.addTaperedBox([3]float64{0, 1.18 * h, -0.145 * s}, [3]float64{0.37 * s, 0.31 * h, 0.085}, 0.94, 1.0, jSpine)
	detail.addTaperedBox([3]float64{0, 1.18 * h, 0.145 * s}, [3]float64{0.37 * s, 0.30 * h, 0.085}, 0.94, 1.0, jSpine)
	detail.addBox([3]float64{0.185 * s, 1.17 * h, 0}, [3]float64{0.045, 0.25 * h, 0.19 * s}, jSpine)
	detail.addBox([3]float64{-0.185 * s, 1.17 * h, 0}, [3]float64{0.045, 0.25 * h, 0.19 * s}, jSpine)
	for i := 0; i < 3; i++ {
		x := (float64(i) - 1) * 0.105 * s
		detail.addBox([3]float64{x, 1.065 * h, -0.20 * s}, [3]float64{0.082, 0.125, 0.055}, jSpine)
		accent.addBox([3]float64{x, 1.118 * h, -0.206 * s}, [3]float64{0.05, 0.018, 0.02}, jSpine)
	}
	// Shoulder straps, belt pouches and sling.
	detail.addBox([3]float64{0.12 * s, 1.325 * h, -0.02}, [3]float64{0.065, 0.045, 0.24 * s}, jSpine)
	detail.addBox([3]float64{-0.12 * s, 1.325 * h, -0.02}, [3]float64{0.065, 0.045, 0.24 * s}, jSpine)
	detail.addBox([3]float64{0.165 * s, 0.955 * h, -0.085}, [3]float64{0.09, 0.11, 0.10}, jPelvis)
	detail.addBox([3]float64{-0.165 * s, 0.955 * h, -0.085}, [3]float64{0.09, 0.11, 0.10}, jPelvis)
	seg(detail, pt(-0.19*s, 1.30*h, -0.14*s), pt(0.19*s, 1.06*h, -0.16*s), 0.035, 0.018, 0.035, 0.018, jSpine)

	// Team identification: chest strip + back patch (only team material is tinted).
	team.addBox([3]float64{0, 1.265 * h, -0.192 * s}, [3]float64{0.17, 0.05, 0.02}, jSpine)
	team.addBox([3]float64{0, 1.245 * h, 0.192 * s}, [3]float64{0.22, 0.12, 0.02}, jSpine)

	// --- Head: neck, balaclava/mask, goggles, helmet, ear pro, team band ---
	detail.addBox([3]float64{0, 1.415 * h, 0}, [3]float64{0.12, 0.10 * h, 0.125}, jHead)
	detail.addTaperedBox([3]float64{0, 1.505 * h, -0.005}, [3]float64{0.205 * s, 0.205 * h, 0.215}, 0.92, 0.92, jHead)
	accent.addBox([3]float64{0, 1.535 * h, -0.115}, [3]float64{0.185, 0.055, 0.04}, jHead) // goggle lens
	detail.addBox([3]float64{0, 1.535 * h, 0}, [3]float64{0.215 * s, 0.032, 0.22}, jHead)  // goggle strap
	detail.addBox([3]float64{0, 1.465 * h, -0.112}, [3]float64{0.145, 0.075, 0.05}, jHead) // face mask
	primary.addTaperedBox([3]float64{0, 1.60 * h, 0.005}, [3]float64{0.31 * s, 0.17 * h, 0.325}, 0.72, 0.74, jHead)
	detail.addBox([3]float64{0, 1.548 * h, 0.005}, [3]float64{0.325 * s, 0.04, 0.34}, jHead) // helmet rim
	detail.addBox([3]float64{0.165 * s, 1.515 * h, 0.01}, [3]float64{0.055, 0.11, 0.135}, jHead)
	detail.addBox([3]float64{-0.165 * s, 1.515 * h, 0.01}, [3]float64{0.055, 0.11, 0.135}, jHead)
	team.addBox([3]float64{0, 1.585 * h, 0.005}, [3]float64{0.33 * s, 0.045, 0.345}, jHead) // helmet band

	// Class-specific headgear silhouette.
	switch spec.ID {
	case "assault":
		detail.addBox([3]float64{0, 1.53 * h, -0.19}, [3]float64{0.28, 0.03, 0.06}, jHead) // helmet rail
		accent.addBox([3]float64{0.165 * s, 1.65 * h, 0.02}, [3]float64{0.045, 0.075, 0.14}, jHead)
	case "medic":
		accent.addBox([3]float64{0, 1.69 * h, -0.06}, [3]float64{0.065, 0.028, 0.16}, jHead)
		accent.addBox([3]float64{0, 1.69 * h, -0.06}, [3]float64{0.17, 0.028, 0.055}, jHead)
		detail.addBox([3]float64{0, 1.56 * h, 0.02}, [3]float64{0.34 * s, 0.045, 0.30}, jHead)
	case "engineer":
		detail.addTaperedBox([3]float64{0, 1.51 * h, -0.115}, [3]float64{0.27 * s, 0.24 * h, 0.065}, 0.9, 1.0, jHead)
		accent.addBox([3]float64{0, 1.535 * h, -0.155}, [3]float64{0.19, 0.05, 0.025}, jHead)
		detail.addBox([3]float64{0.18 * s, 1.55 * h, 0}, [3]float64{0.08, 0.11, 0.20}, jHead)
		detail.addBox([3]float64{-0.18 * s, 1.55 * h, 0}, [3]float64{0.08, 0.11, 0.20}, jHead)
	case "support":
		primary.addTaperedBox([3]float64{0, 1.62 * h, 0.01}, [3]float64{0.36 * s, 0.15 * h, 0.36}, 0.72, 0.74, jHead)
		detail.addTaperedBox([3]float64{0, 1.50 * h, 0.125}, [3]float64{0.36 * s, 0.17 * h, 0.11}, 0.86, 1.0, jHead)
		accent.addBox([3]float64{0, 1.545 * h, -0.125}, [3]float64{0.21, 0.065, 0.04}, jHead)
	case "recon":
		detail.addBox([3]float64{0, 1.565 * h, 0}, [3]float64{0.42 * s, 0.035, 0.43}, jHead) // boonie brim
		primary.addTaperedBox([3]float64{0, 1.615 * h, 0}, [3]float64{0.27 * s, 0.10 * h, 0.28}, 0.8, 0.8, jHead)
	}

	// --- Arms: shoulder pads, bent upper arms/forearms, elbow pads, gloves, team armbands ---
	type armDef struct {
		shoulder, elbow, hand [3]float64
		upper, fore           uint16
		sign                  float64
	}
	arms := []armDef{
		{pt(-0.24*s, 1.32*h, 0), pt(-0.06*s, 1.16*h, -0.18), pt(0.17, 1.19*h, -0.44), jArmL, jForeL, -1}, // support arm across chest
		{pt(0.24*s, 1.32*h, 0), pt(0.32*s, 1.16*h, -0.03), pt(0.20, 1.08*h, -0.14), jArmR, jForeR, 1},    // trigger arm
	}
	for _, arm := range arms {
		detail.addTaperedBox([3]float64{arm.shoulder[0], arm.shoulder[1] + 0.01, arm.shoulder[2]}, [3]float64{0.17 * s, 0.11 * h, 0.22 * s}, 0.82, 0.82, arm.upper)
		seg(primary, arm.shoulder, arm.elbow, 0.135*s, 0.15*s, 0.115*s, 0.13*s, arm.upper)
		seg(detail, vLerp(vec3{arm.shoulder[0], arm.shoulder[1], arm.shoulder[2]}, vec3{arm.elbow[0], arm.elbow[1], arm.elbow[2]}, 0.72),
			vLerp(vec3{arm.shoulder[0], arm.shoulder[1], arm.shoulder[2]}, vec3{arm.elbow[0], arm.elbow[1], arm.elbow[2]}, 0.94),
			0.15*s, 0.16*s, 0.15*s, 0.16*s, arm.upper)
		seg(primary, arm.elbow, arm.hand, 0.105*s, 0.115*s, 0.09*s, 0.10*s, arm.fore)
		detail.addBox([3]float64{arm.hand[0], arm.hand[1], arm.hand[2]}, [3]float64{0.10, 0.095, 0.115}, arm.fore)                                 // glove
		detail.addBox([3]float64{arm.hand[0] + arm.sign*0.045, arm.hand[1] - 0.075, arm.hand[2] - 0.01}, [3]float64{0.045, 0.075, 0.10}, arm.fore) // thumb/fingers
		band(team, arm.shoulder, arm.elbow, 0.34, 0.56, 0.15*s, 0.165*s, arm.upper)
	}

	// --- Legs: thighs, knee pads, shins, boots + toe caps, drop pouch ---
	type legDef struct {
		hip, knee, ankle [3]float64
		leg, shin        uint16
		sign             float64
	}
	legs := []legDef{
		{pt(-0.11*s, 0.90*h, 0), pt(-0.12*s, 0.48*h, -0.01), pt(-0.12*s, 0.08*h, 0.01), jLegL, jShinL, -1},
		{pt(0.11*s, 0.90*h, 0), pt(0.12*s, 0.48*h, -0.01), pt(0.12*s, 0.08*h, 0.01), jLegR, jShinR, 1},
	}
	for _, leg := range legs {
		seg(primary, leg.hip, leg.knee, 0.175*s, 0.20*s, 0.145*s, 0.17*s, leg.leg)
		detail.addBox([3]float64{leg.knee[0], leg.knee[1] + 0.005, leg.knee[2] - 0.075}, [3]float64{0.145 * s, 0.105, 0.09}, leg.leg) // knee pad
		seg(primary, leg.knee, leg.ankle, 0.13*s, 0.15*s, 0.105*s, 0.12*s, leg.shin)
		detail.addBox([3]float64{leg.ankle[0], 0.06 * h, -0.025}, [3]float64{0.145 * s, 0.12 * h, 0.27}, leg.shin)      // boot
		detail.addBox([3]float64{leg.ankle[0], 0.045 * h, -0.155}, [3]float64{0.135 * s, 0.085 * h, 0.09}, leg.shin)    // toe cap
		detail.addBox([3]float64{leg.hip[0] + leg.sign*0.095*s, 0.72 * h, 0.0}, [3]float64{0.075, 0.16, 0.14}, leg.leg) // thigh pouch/holster
		team.addBox([3]float64{leg.hip[0] + leg.sign*0.11*s, 0.645 * h, 0}, [3]float64{0.035, 0.09, 0.12}, leg.leg)
	}

	// --- Backpack / radio / class gear ---
	detail.addTaperedBox([3]float64{0, 1.17 * h, 0.205 * s}, [3]float64{0.30 * s, 0.30 * h, 0.15}, 0.9, 0.86, jSpine)
	detail.addBox([3]float64{0, 1.29 * h, 0.20 * s}, [3]float64{0.24 * s, 0.05, 0.13}, jSpine)
	detail.addBox([3]float64{0.125 * s, 1.23 * h, 0.18 * s}, [3]float64{0.075, 0.13, 0.065}, jSpine) // radio
	accent.addCylinder([3]float64{0.15 * s, 1.43 * h, 0.19 * s}, 0.012, 0.008, 0.36, 1, 5, jSpine)

	switch spec.GearKind {
	case "medic_pack":
		detail.addTaperedBox([3]float64{0, 1.14 * h, 0.215 * s}, [3]float64{0.32 * s, 0.34 * h, 0.17}, 0.9, 0.9, jSpine)
		accent.addBox([3]float64{0, 1.15 * h, 0.31 * s}, [3]float64{0.07, 0.19, 0.02}, jSpine)
		accent.addBox([3]float64{0, 1.15 * h, 0.31 * s}, [3]float64{0.19, 0.07, 0.02}, jSpine)
		detail.addBox([3]float64{0.225 * s, 0.96 * h, 0.06}, [3]float64{0.10, 0.20, 0.15}, jPelvis)
		detail.addBox([3]float64{-0.225 * s, 0.96 * h, 0.06}, [3]float64{0.10, 0.20, 0.15}, jPelvis)
	case "tool_pack":
		detail.addTaperedBox([3]float64{0, 1.12 * h, 0.23 * s}, [3]float64{0.36 * s, 0.36 * h, 0.18}, 0.92, 0.88, jSpine)
		accent.addCylinder([3]float64{0.11 * s, 1.18 * h, 0.34 * s}, 0.035, 0.035, 0.34, 0, 6, jSpine)
		accent.addBox([3]float64{-0.12 * s, 1.16 * h, 0.33 * s}, [3]float64{0.06, 0.26, 0.035}, jSpine)
		detail.addBox([3]float64{0, 1.03 * h, -0.185 * s}, [3]float64{0.30 * s, 0.14, 0.07}, jSpine)
		detail.addBox([3]float64{0.24 * s, 0.94 * h, 0.02}, [3]float64{0.09, 0.18, 0.14}, jPelvis)
	case "ammo_pack":
		detail.addTaperedBox([3]float64{0, 1.15 * h, 0.235 * s}, [3]float64{0.42 * s, 0.40 * h, 0.20}, 0.88, 0.86, jSpine)
		for i := 0; i < 3; i++ {
			x := (float64(i) - 1) * 0.12 * s
			accent.addBox([3]float64{x, 1.20 * h, 0.345 * s}, [3]float64{0.085, 0.15, 0.04}, jSpine)
		}
		detail.addBox([3]float64{0, 1.37 * h, 0.235 * s}, [3]float64{0.26 * s, 0.045, 0.15}, jSpine)
		for i := 0; i < 3; i++ {
			x := (float64(i) - 1) * 0.11 * s
			detail.addBox([3]float64{x, 0.99 * h, -0.20 * s}, [3]float64{0.085, 0.13, 0.065}, jSpine)
		}
		detail.addBox([3]float64{0.245 * s, 0.92 * h, 0.04}, [3]float64{0.10, 0.22, 0.17}, jPelvis)
	case "recon_kit":
		detail.addTaperedBox([3]float64{0, 1.14 * h, 0.20 * s}, [3]float64{0.28 * s, 0.30 * h, 0.14}, 0.88, 0.86, jSpine)
		accent.addCylinder([3]float64{-0.14 * s, 1.47 * h, 0.20 * s}, 0.015, 0.01, 0.55, 1, 5, jSpine)
		detail.addBox([3]float64{0.10 * s, 1.19 * h, 0.30 * s}, [3]float64{0.14, 0.11, 0.035}, jSpine)
		// Ghillie shoulder/back strips.
		for i := 0; i < 4; i++ {
			x := (float64(i) - 1.5) * 0.09 * s
			detail.addTaperedBox([3]float64{x, 1.20 * h, 0.295 * s}, [3]float64{0.065, 0.26 * h, 0.03}, 0.7, 1.0, jSpine)
		}
		detail.addBox([3]float64{0.235 * s, 0.94 * h, 0.02}, [3]float64{0.09, 0.18, 0.14}, jPelvis)
	default: // assault chest rig
		detail.addBox([3]float64{0, 1.26 * h, -0.19 * s}, [3]float64{0.14, 0.055, 0.035}, jSpine)
		detail.addBox([3]float64{0.22 * s, 0.94 * h, 0.02}, [3]float64{0.09, 0.18, 0.14}, jPelvis)
	}

	// --- Animations (state indices line up with entity anim bits):
	// 0 idle, 1 run, 2 fire, 3 hit, 4 downed, 5 death ---
	// fps 20: idle 0.6s (13 rows), run 0.45s (10), fire 0.2s (5), hit 0.15s (4),
	// downed 0.4s (9), death 0.5s (11) => 52 rows x 48 texels.
	q := func(axis [3]float64, angle float64) []float64 { return quatVec(quatAxis(axis, angle)) }
	rotChan := func(joint int, times []float64, axes [][3]float64, angles []float64) modelimport.AnimationChannel {
		vals := make([][]float64, len(times))
		for i := range times {
			vals[i] = q(axes[i], angles[i])
		}
		return modelimport.AnimationChannel{Joint: joint, Property: "rotation", Times: times, Values: vals}
	}
	transChan := func(joint int, times []float64, base modelimport.Vec3, dys []float64) modelimport.AnimationChannel {
		vals := make([][]float64, len(times))
		for i := range times {
			vals[i] = []float64{base[0], base[1] + dys[i], base[2]}
		}
		return modelimport.AnimationChannel{Joint: joint, Property: "translation", Times: times, Values: vals}
	}
	xAxis := [3]float64{1, 0, 0}
	zAxis := [3]float64{0, 0, 1}
	yAxis := [3]float64{0, 1, 0}

	animIdle := modelimport.Animation{
		Name:     "idle",
		Duration: 0.6,
		Channels: []modelimport.AnimationChannel{
			transChan(1, []float64{0, 0.3, 0.6}, pelvisT, []float64{0, 0.008 * h, 0}),
			rotChan(2, []float64{0, 0.3, 0.6}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.02, -0.015, 0.02}),
			rotChan(3, []float64{0, 0.3, 0.6}, [][3]float64{yAxis, yAxis, yAxis}, []float64{-0.05, 0.05, -0.05}),
			rotChan(6, []float64{0, 0.3, 0.6}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.015, -0.01, 0.015}),
			rotChan(4, []float64{0, 0.3, 0.6}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.015, 0.01, -0.015}),
		},
	}
	animRun := modelimport.Animation{
		Name:     "run",
		Duration: 0.45,
		Channels: []modelimport.AnimationChannel{
			transChan(1, []float64{0, 0.1125, 0.225, 0.3375, 0.45}, pelvisT, []float64{0, 0.022 * h, 0, 0.022 * h, 0}),
			rotChan(2, []float64{0, 0.225, 0.45}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.11, -0.09, -0.11}),
			rotChan(10, []float64{0, 0.225, 0.45}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.58, -0.58, 0.58}),
			rotChan(11, []float64{0, 0.225, 0.45}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.18, -0.85, -0.18}),
			rotChan(8, []float64{0, 0.225, 0.45}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.58, 0.58, -0.58}),
			rotChan(9, []float64{0, 0.225, 0.45}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.85, -0.18, -0.85}),
			rotChan(6, []float64{0, 0.225, 0.45}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.03, -0.02, 0.03}),
			rotChan(4, []float64{0, 0.225, 0.45}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.025, 0.03, -0.025}),
		},
	}
	animFire := modelimport.Animation{
		Name:     "fire",
		Duration: 0.2,
		Channels: []modelimport.AnimationChannel{
			rotChan(2, []float64{0, 0.05, 0.2}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0, 0.075, 0}),
			rotChan(6, []float64{0, 0.05, 0.2}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0, 0.07, 0}),
			rotChan(4, []float64{0, 0.05, 0.2}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0, 0.055, 0}),
			rotChan(3, []float64{0, 0.05, 0.2}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0, -0.06, 0}),
		},
	}
	animHit := modelimport.Animation{
		Name:     "hit",
		Duration: 0.15,
		Channels: []modelimport.AnimationChannel{
			rotChan(2, []float64{0, 0.04, 0.15}, [][3]float64{zAxis, zAxis, zAxis}, []float64{0, 0.15, 0}),
			rotChan(3, []float64{0, 0.04, 0.15}, [][3]float64{zAxis, zAxis, zAxis}, []float64{0, -0.18, 0}),
			rotChan(6, []float64{0, 0.04, 0.15}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0, 0.12, 0}),
			rotChan(4, []float64{0, 0.04, 0.15}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0, 0.10, 0}),
		},
	}
	animDowned := modelimport.Animation{
		Name:     "downed",
		Duration: 0.4,
		Channels: []modelimport.AnimationChannel{
			transChan(1, []float64{0, 0.2, 0.4}, pelvisT, []float64{-0.30 * h, -0.285 * h, -0.30 * h}),
			rotChan(2, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.38, -0.34, -0.38}),
			rotChan(3, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.30, 0.26, 0.30}),
			rotChan(10, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{1.15, 1.10, 1.15}),
			rotChan(11, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-1.55, -1.50, -1.55}),
			rotChan(8, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.25, -0.22, -0.25}),
			rotChan(9, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-1.25, -1.20, -1.25}),
			rotChan(6, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.55, 0.50, 0.55}),
			rotChan(4, []float64{0, 0.2, 0.4}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.45, 0.42, 0.45}),
		},
	}
	animDeath := modelimport.Animation{
		Name:     "death",
		Duration: 0.5,
		Channels: []modelimport.AnimationChannel{
			{Joint: 0, Property: "translation", Times: []float64{0, 0.25, 0.5}, Values: [][]float64{
				{0, 0.14 * h, 0}, {0, 0.145 * h, 0}, {0, 0.14 * h, 0},
			}},
			rotChan(0, []float64{0, 0.25, 0.5}, [][3]float64{xAxis, xAxis, xAxis}, []float64{1.45, 1.43, 1.45}),
			rotChan(6, []float64{0, 0.25, 0.5}, [][3]float64{zAxis, zAxis, zAxis}, []float64{0.45, 0.42, 0.45}),
			rotChan(4, []float64{0, 0.25, 0.5}, [][3]float64{zAxis, zAxis, zAxis}, []float64{-0.55, -0.52, -0.55}),
			rotChan(10, []float64{0, 0.25, 0.5}, [][3]float64{xAxis, xAxis, xAxis}, []float64{0.18, 0.16, 0.18}),
			rotChan(8, []float64{0, 0.25, 0.5}, [][3]float64{xAxis, xAxis, xAxis}, []float64{-0.22, -0.20, -0.22}),
		},
	}
	animUnused := modelimport.Animation{
		Name:     "unused_reload",
		Duration: 0.7,
		Channels: []modelimport.AnimationChannel{
			{Joint: 6, Property: "translation", Times: []float64{0, 0.7}, Values: [][]float64{
				{armRT[0], armRT[1], armRT[2]}, {armRT[0], armRT[1] - 0.1, armRT[2] + 0.1},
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
			Description:    fmt.Sprintf("Project-generated low-poly tactical %s soldier with helmet/goggles/vest/gear, articulated aiming arms, class silhouette and team markers (deterministic, no original game assets).", spec.DisplayName),
			Tags:           []string{"project-generated", "character", spec.ID, "class", "partitioned", "tactical"},
			UsedAnimations: []string{"idle", "run", "fire", "hit", "downed", "death"},
		},
		Nodes:      nodes,
		Meshes:     []modelimport.Mesh{primary.build(), detail.build(), accent.build(), team.build()},
		Materials:  mats,
		Skeleton:   skeleton,
		Animations: []modelimport.Animation{animIdle, animRun, animFire, animHit, animDowned, animDeath, animUnused},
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
