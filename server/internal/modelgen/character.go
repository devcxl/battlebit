package modelgen

import (
	"fmt"
	"math"

	"github.com/devcxl/battlebit/server/internal/modelimport"
)

// characterPalette returns the per-class sRGB color palette. Colors are stored
// as sRGB and converted to linear by the VAT shader; team markers stay near
// white so the instance team color drives them.
type characterPalette struct {
	primary [4]float64
	detail  [4]float64
	accent  [4]float64
	camo    [4]float64
	skin    [4]float64
	optic   [4]float64
}

func characterPaletteFor(id string, base [4]float64) characterPalette {
	p := characterPalette{
		primary: base,
		detail:  [4]float64{0.145, 0.152, 0.15, 1},
		accent:  [4]float64{0.44, 0.37, 0.26, 1},
		camo:    [4]float64{0.17, 0.16, 0.11, 1},
		skin:    [4]float64{0.56, 0.41, 0.31, 1},
		optic:   [4]float64{0.07, 0.11, 0.14, 1},
	}
	switch id {
	case "medic":
		p.detail = [4]float64{0.17, 0.175, 0.168, 1}
		p.accent = [4]float64{0.62, 0.62, 0.58, 1}
		p.camo = [4]float64{0.24, 0.26, 0.21, 1}
	case "engineer":
		p.detail = [4]float64{0.16, 0.148, 0.13, 1}
		p.accent = [4]float64{0.52, 0.37, 0.18, 1}
		p.camo = [4]float64{0.23, 0.19, 0.13, 1}
	case "support":
		p.detail = [4]float64{0.14, 0.15, 0.145, 1}
		p.accent = [4]float64{0.40, 0.38, 0.25, 1}
		p.camo = [4]float64{0.15, 0.17, 0.14, 1}
	case "recon":
		p.detail = [4]float64{0.13, 0.145, 0.12, 1}
		p.accent = [4]float64{0.29, 0.33, 0.22, 1}
		p.camo = [4]float64{0.14, 0.175, 0.105, 1}
	}
	return p
}

func buildCharacterRaw(spec CharacterClass) modelimport.RawModel {
	height := spec.HeightScale
	shoulder := spec.ShoulderScale
	h := height
	s := shoulder
	tag := spec.ID
	pal := characterPaletteFor(spec.ID, spec.BaseColor)

	// Skeleton: parent-relative rest offsets so delta skinning rotates around
	// real pivots (shoulders, elbows, hips, knees). 12 joints keep VAT compact.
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
		rawMaterial("orig_primary_mat", pal.primary, 0.05, 0.88, originalTexture(tag+"_body")),
		rawMaterial("orig_detail_mat", pal.detail, 0.12, 0.78, originalTexture(tag+"_gear")),
		rawMaterial("orig_accent_mat", pal.accent, 0.1, 0.72, originalTexture(tag+"_accent")),
		rawMaterial("orig_team_mat", [4]float64{0.92, 0.92, 0.92, 1}, 0.05, 0.7, originalTexture(tag+"_team")),
		rawMaterial("orig_camo_mat", pal.camo, 0.04, 0.9, originalTexture(tag+"_camo")),
		rawMaterial("orig_skin_mat", pal.skin, 0.0, 0.85, originalTexture(tag+"_skin")),
		rawMaterial("orig_optic_mat", pal.optic, 0.35, 0.25, originalTexture(tag+"_optic")),
		rawMaterial("orig_unused_mat", [4]float64{0.5, 0.5, 0.5, 1}, 0, 1, ""),
	}

	primary := newMeshBuilder("orig_primary_mesh", 1, matPrimary, true)
	detail := newMeshBuilder("orig_detail_mesh", 1, matDetail, true)
	accent := newMeshBuilder("orig_accent_mesh", 2, matAccent, true)
	team := newMeshBuilder("orig_team_mesh", 1, matTeam, true)
	camo := newMeshBuilder("orig_camo_mesh", 1, matCamo, true)
	skin := newMeshBuilder("orig_skin_mesh", 1, matSkin, true)
	optic := newMeshBuilder("orig_optic_mesh", 3, matOptic, true)

	pt := func(x, y, z float64) [3]float64 { return [3]float64{x, y, z} }
	seg := func(b *meshBuilder, a, c [3]float64, w0, d0, w1, d1 float64, joint uint16) {
		b.addSegment(a, c, w0, d0, w1, d1, joint)
	}
	band := func(b *meshBuilder, a, c [3]float64, t0, t1, w, d float64, joint uint16) {
		p0 := vLerp(vec3{a[0], a[1], a[2]}, vec3{c[0], c[1], c[2]}, t0)
		p1 := vLerp(vec3{a[0], a[1], a[2]}, vec3{c[0], c[1], c[2]}, t1)
		b.addSegment(p0, p1, w, d, w, d, joint)
	}

	// --- Core torso: natural hips/abdomen/chest/shoulder slope ---
	primary.addTaperedBox([3]float64{0, 0.94 * h, 0}, [3]float64{0.33 * s, 0.16 * h, 0.23 * s}, 1.06, 1.02, jPelvis)
	detail.addBox([3]float64{0, 0.995 * h, 0}, [3]float64{0.35 * s, 0.055, 0.255 * s}, jPelvis)   // belt
	accent.addBox([3]float64{0, 0.995 * h, -0.132 * s}, [3]float64{0.065, 0.045, 0.022}, jPelvis) // buckle
	primary.addTaperedBox([3]float64{0, 1.065 * h, 0}, [3]float64{0.34 * s, 0.13 * h, 0.225 * s}, 1.06, 1.04, jSpine)
	primary.addTaperedBox([3]float64{0, 1.20 * h, 0}, [3]float64{0.43 * s, 0.22 * h, 0.265 * s}, 0.90, 0.90, jSpine)
	primary.addTaperedBox([3]float64{0, 1.315 * h, 0}, [3]float64{0.47 * s, 0.075 * h, 0.24 * s}, 0.82, 0.86, jSpine)
	// Sloped trapezius/shoulder line (angled, not a flat plank).
	primary.addOBox([3]float64{0.175 * s, 1.345 * h, 0.01}, [3]float64{0.16 * s, 0.06 * h, 0.21 * s}, 0, 0, 0.32, jSpine)
	primary.addOBox([3]float64{-0.175 * s, 1.345 * h, 0.01}, [3]float64{0.16 * s, 0.06 * h, 0.21 * s}, 0, 0, -0.32, jSpine)

	// --- Plate carrier: front/back plates, cummerbund, straps, mag pouches ---
	detail.addTaperedBox([3]float64{0, 1.205 * h, -0.142 * s}, [3]float64{0.35 * s, 0.29 * h, 0.065}, 0.94, 1.0, jSpine)
	detail.addOBox([3]float64{0, 1.30 * h, -0.15 * s}, [3]float64{0.27 * s, 0.11 * h, 0.04}, 0.16, 0, 0, jSpine)
	detail.addTaperedBox([3]float64{0, 1.205 * h, 0.142 * s}, [3]float64{0.35 * s, 0.28 * h, 0.07}, 0.94, 1.0, jSpine)
	camo.addBox([3]float64{0.178 * s, 1.16 * h, 0}, [3]float64{0.045, 0.22 * h, 0.22 * s}, jSpine)
	camo.addBox([3]float64{-0.178 * s, 1.16 * h, 0}, [3]float64{0.045, 0.22 * h, 0.22 * s}, jSpine)
	detail.addOBox([3]float64{0.118 * s, 1.33 * h, -0.01}, [3]float64{0.06, 0.04, 0.25 * s}, 0, 0, 0.12, jSpine)
	detail.addOBox([3]float64{-0.118 * s, 1.33 * h, -0.01}, [3]float64{0.06, 0.04, 0.25 * s}, 0, 0, -0.12, jSpine)
	for i := 0; i < 3; i++ {
		x := (float64(i) - 1) * 0.102 * s
		accent.addTaperedBox([3]float64{x, 1.07 * h, -0.185 * s}, [3]float64{0.082, 0.135, 0.06}, 0.94, 1.0, jSpine)
	}
	// Admin pouch, radio + antenna, sling, team chest strip and back patch.
	detail.addBox([3]float64{0.125 * s, 1.29 * h, -0.155 * s}, [3]float64{0.06, 0.10, 0.035}, jSpine)
	detail.addCylinder([3]float64{0.135 * s, 1.44 * h, -0.15 * s}, 0.008, 0.006, 0.30, 1, 4, jSpine)
	seg(detail, pt(-0.18*s, 1.30*h, -0.145*s), pt(0.16*s, 1.07*h, -0.165*s), 0.03, 0.015, 0.03, 0.015, jSpine)
	team.addBox([3]float64{0, 1.265 * h, -0.196 * s}, [3]float64{0.16, 0.04, 0.02}, jSpine)
	team.addBox([3]float64{0, 1.255 * h, 0.185 * s}, [3]float64{0.20, 0.10, 0.02}, jSpine)

	// --- Belt pouches, canteen, dump pouch/holster ---
	accent.addBox([3]float64{0.155 * s, 0.94 * h, -0.08}, [3]float64{0.075, 0.10, 0.09}, jPelvis)
	accent.addBox([3]float64{-0.155 * s, 0.94 * h, -0.08}, [3]float64{0.075, 0.10, 0.09}, jPelvis)
	accent.addCylinder([3]float64{-0.165 * s, 0.93 * h, 0.11 * s}, 0.045, 0.04, 0.15, 1, 5, jPelvis)
	detail.addBox([3]float64{0.195 * s, 0.92 * h, 0.04}, [3]float64{0.075, 0.15, 0.12}, jPelvis)

	// --- Head: neck skin, balaclava head, face skin strip, mask, goggles, ears ---
	skin.addTaperedBox([3]float64{0, 1.445 * h, 0}, [3]float64{0.10 * s, 0.10 * h, 0.105}, 1.0, 1.0, jHead)
	detail.addBox([3]float64{0, 1.398 * h, 0}, [3]float64{0.16 * s, 0.04, 0.17}, jSpine) // collar
	detail.addEllipsoid([3]float64{0, 1.525 * h, -0.005}, 0.097*s, 0.118*h, 0.105, 6, 3, jHead)
	zface := 0.0
	_ = zface
	skin.addTaperedBox([3]float64{0, 1.535 * h, -0.085}, [3]float64{0.148 * s, 0.085, 0.05}, 0.9, 1.0, jHead)
	camo.addOBox([3]float64{0, 1.472 * h, -0.078}, [3]float64{0.132 * s, 0.092, 0.085}, 0.15, 0, 0, jHead)
	detail.addBox([3]float64{0, 1.558 * h, -0.102}, [3]float64{0.18 * s, 0.055, 0.04}, jHead)
	optic.addBox([3]float64{0, 1.559 * h, -0.126}, [3]float64{0.15 * s, 0.038, 0.018}, jHead)
	detail.addBox([3]float64{0.102 * s, 1.525 * h, 0.005}, [3]float64{0.045, 0.085, 0.095}, jHead)
	detail.addBox([3]float64{-0.102 * s, 1.525 * h, 0.005}, [3]float64{0.045, 0.085, 0.095}, jHead)

	// --- Helmet / class headgear silhouette ---
	switch spec.ID {
	case "recon":
		// Boonie hat: soft crown + wide brim + team band + scrim strips.
		detail.addEllipsoid([3]float64{0, 1.615 * h, 0.0}, 0.132*s, 0.085*h, 0.14, 8, 3, jHead)
		camo.addTaperedBox([3]float64{0, 1.572 * h, 0.0}, [3]float64{0.37 * s, 0.026, 0.385}, 0.80, 0.80, jHead)
		team.addEllipsoidBand([3]float64{0, 1.615 * h, 0.0}, 0.137*s, 0.09*h, 0.145, -0.28, 0.22, 8, jHead)
		for i := 0; i < 3; i++ {
			x := (float64(i) - 1) * 0.08 * s
			camo.addOBox([3]float64{x, 1.535 * h, 0.105}, [3]float64{0.055, 0.14, 0.022}, -0.35, 0, 0, jHead)
		}
	default:
		helmetRX, helmetRY, helmetRZ := 0.148*s, 0.112*h, 0.158
		if spec.ID == "support" {
			helmetRX, helmetRY, helmetRZ = 0.158*s, 0.122*h, 0.168
		}
		camo.addEllipsoid([3]float64{0, 1.605 * h, 0.005}, helmetRX, helmetRY, helmetRZ, 8, 3, jHead)
		detail.addTaperedBox([3]float64{0, 1.575 * h, 0.005}, [3]float64{0.272 * s, 0.03, 0.292}, 0.95, 0.95, jHead)
		team.addEllipsoidBand([3]float64{0, 1.605 * h, 0.005}, helmetRX+0.006, helmetRY+0.004, helmetRZ+0.006, -0.16, 0.20, 8, jHead)
		detail.addBox([3]float64{0.143 * s, 1.60 * h, -0.02}, [3]float64{0.025, 0.038, 0.14}, jHead)
		detail.addBox([3]float64{-0.143 * s, 1.60 * h, -0.02}, [3]float64{0.025, 0.038, 0.14}, jHead)
		detail.addBox([3]float64{0, 1.672 * h, -0.135}, [3]float64{0.05, 0.045, 0.05}, jHead)
		switch spec.ID {
		case "assault":
			// Flip-down NVG binocular on helmet mount.
			detail.addOBox([3]float64{0, 1.70 * h, -0.165}, [3]float64{0.11, 0.042, 0.05}, 0.2, 0, 0, jHead)
			optic.addBox([3]float64{0.033, 1.702 * h, -0.196}, [3]float64{0.032, 0.032, 0.02}, jHead)
			optic.addBox([3]float64{-0.033, 1.702 * h, -0.196}, [3]float64{0.032, 0.032, 0.02}, jHead)
		case "medic":
			// White medical cross patch on helmet top and side.
			accent.addBox([3]float64{0, 1.705 * h, 0.0}, [3]float64{0.10, 0.02, 0.036}, jHead)
			accent.addBox([3]float64{0, 1.705 * h, 0.0}, [3]float64{0.036, 0.02, 0.10}, jHead)
			accent.addBox([3]float64{0.145 * s, 1.615 * h, 0.0}, [3]float64{0.02, 0.06, 0.06}, jHead)
		case "engineer":
			// Headlamp + heavier ear defenders.
			accent.addBox([3]float64{0.10 * s, 1.68 * h, -0.095}, [3]float64{0.06, 0.045, 0.055}, jHead)
			optic.addBox([3]float64{0.10 * s, 1.68 * h, -0.125}, [3]float64{0.042, 0.032, 0.016}, jHead)
			detail.addBox([3]float64{0.118 * s, 1.525 * h, 0.005}, [3]float64{0.055, 0.105, 0.11}, jHead)
			detail.addBox([3]float64{-0.118 * s, 1.525 * h, 0.005}, [3]float64{0.055, 0.105, 0.11}, jHead)
		case "support":
			// Heavy neck guard and brow shield.
			camo.addTaperedBox([3]float64{0, 1.495 * h, 0.125}, [3]float64{0.30 * s, 0.15 * h, 0.075}, 0.80, 1.0, jHead)
			accent.addOBox([3]float64{0, 1.60 * h, -0.148}, [3]float64{0.19 * s, 0.06, 0.035}, 0.25, 0, 0, jHead)
		}
	}

	// --- Arms: shoulder pads, camo sleeves, elbow pads, gloves, team armbands ---
	type armDef struct {
		shoulder, elbow, hand [3]float64
		upper, fore           uint16
		sign                  float64
	}
	arms := []armDef{
		{pt(-0.24*s, 1.32*h, 0), pt(-0.06*s, 1.16*h, -0.18), pt(0.17, 1.19*h, -0.44), jArmL, jForeL, -1},
		{pt(0.24*s, 1.32*h, 0), pt(0.32*s, 1.16*h, -0.03), pt(0.20, 1.08*h, -0.14), jArmR, jForeR, 1},
	}
	for _, arm := range arms {
		camo.addTaperedBox([3]float64{arm.shoulder[0], arm.shoulder[1] + 0.02, arm.shoulder[2]}, [3]float64{0.16 * s, 0.105 * h, 0.20 * s}, 0.78, 0.82, arm.upper)
		seg(primary, arm.shoulder, arm.elbow, 0.13*s, 0.145*s, 0.11*s, 0.125*s, arm.upper)
		detail.addBox([3]float64{arm.elbow[0], arm.elbow[1], arm.elbow[2]}, [3]float64{0.13 * s, 0.085, 0.13 * s}, arm.upper)
		seg(primary, arm.elbow, arm.hand, 0.10*s, 0.11*s, 0.085*s, 0.095*s, arm.fore)
		detail.addBox([3]float64{arm.hand[0], arm.hand[1], arm.hand[2]}, [3]float64{0.095, 0.09, 0.11}, arm.fore)
		detail.addBox([3]float64{arm.hand[0] + arm.sign*0.02, arm.hand[1] - 0.05, arm.hand[2] - 0.035}, [3]float64{0.08, 0.05, 0.085}, arm.fore)
		band(team, arm.shoulder, arm.elbow, 0.55, 0.76, 0.142*s, 0.158*s, arm.upper)
	}

	// --- Legs: thighs, cargo pockets, knee pads, shins, boots, laces, team strips ---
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
		seg(primary, leg.hip, leg.knee, 0.165*s, 0.19*s, 0.135*s, 0.16*s, leg.leg)
		camo.addBox([3]float64{leg.hip[0] + leg.sign*0.085*s, 0.69 * h, 0.0}, [3]float64{0.055, 0.15, 0.13}, leg.leg)
		team.addBox([3]float64{leg.hip[0] + leg.sign*0.118*s, 0.69 * h, 0.0}, [3]float64{0.02, 0.08, 0.11}, leg.leg)
		if leg.sign > 0 {
			detail.addBox([3]float64{leg.hip[0] + 0.10*s, 0.77 * h, -0.02}, [3]float64{0.06, 0.13, 0.09}, leg.leg)
		} else {
			accent.addBox([3]float64{leg.hip[0] - 0.09*s, 0.77 * h, -0.03}, [3]float64{0.055, 0.12, 0.08}, leg.leg)
		}
		detail.addTaperedBox([3]float64{leg.knee[0], leg.knee[1] + 0.01, leg.knee[2] - 0.075}, [3]float64{0.14 * s, 0.115, 0.08}, 0.85, 0.9, leg.leg)
		seg(primary, leg.knee, leg.ankle, 0.12*s, 0.14*s, 0.095*s, 0.11*s, leg.shin)
		detail.addTaperedBox([3]float64{leg.ankle[0], 0.075 * h, 0.005}, [3]float64{0.125 * s, 0.13 * h, 0.16}, 0.92, 0.95, leg.shin)
		detail.addTaperedBox([3]float64{leg.ankle[0], 0.035 * h, -0.055}, [3]float64{0.125 * s, 0.07, 0.29}, 0.95, 0.92, leg.shin)
		camo.addTaperedBox([3]float64{leg.ankle[0], 0.038 * h, -0.175}, [3]float64{0.112 * s, 0.06, 0.10}, 0.88, 0.85, leg.shin)
	}

	// --- Backpack / radio / class-specific silhouette ---
	detail.addTaperedBox([3]float64{0, 1.17 * h, 0.205 * s}, [3]float64{0.28 * s, 0.28 * h, 0.14}, 0.88, 0.86, jSpine)
	detail.addBox([3]float64{0, 1.30 * h, 0.20 * s}, [3]float64{0.24 * s, 0.05, 0.12}, jSpine)
	detail.addBox([3]float64{-0.125 * s, 1.23 * h, 0.18 * s}, [3]float64{0.07, 0.13, 0.06}, jSpine)
	detail.addCylinder([3]float64{-0.15 * s, 1.43 * h, 0.19 * s}, 0.012, 0.008, 0.36, 1, 5, jSpine)

	switch spec.GearKind {
	case "medic_pack":
		detail.addTaperedBox([3]float64{0, 1.14 * h, 0.215 * s}, [3]float64{0.30 * s, 0.32 * h, 0.16}, 0.9, 0.9, jSpine)
		accent.addBox([3]float64{0, 1.15 * h, 0.30 * s}, [3]float64{0.055, 0.17, 0.02}, jSpine)
		accent.addBox([3]float64{0, 1.15 * h, 0.30 * s}, [3]float64{0.16, 0.055, 0.02}, jSpine)
		accent.addBox([3]float64{0.225 * s, 0.96 * h, 0.06}, [3]float64{0.095, 0.19, 0.14}, jPelvis)
		accent.addBox([3]float64{-0.225 * s, 0.96 * h, 0.06}, [3]float64{0.095, 0.19, 0.14}, jPelvis)
	case "tool_pack":
		detail.addTaperedBox([3]float64{0, 1.12 * h, 0.225 * s}, [3]float64{0.34 * s, 0.34 * h, 0.17}, 0.92, 0.88, jSpine)
		accent.addCylinder([3]float64{0.11 * s, 1.18 * h, 0.33 * s}, 0.035, 0.035, 0.34, 0, 6, jSpine)
		accent.addBox([3]float64{-0.12 * s, 1.16 * h, 0.32 * s}, [3]float64{0.06, 0.26, 0.035}, jSpine)
		detail.addBox([3]float64{0, 1.03 * h, -0.185 * s}, [3]float64{0.28 * s, 0.14, 0.065}, jSpine)
		accent.addBox([3]float64{0.235 * s, 0.94 * h, 0.02}, [3]float64{0.085, 0.17, 0.13}, jPelvis)
	case "ammo_pack":
		camo.addTaperedBox([3]float64{0, 1.15 * h, 0.225 * s}, [3]float64{0.40 * s, 0.38 * h, 0.19}, 0.88, 0.86, jSpine)
		for i := 0; i < 3; i++ {
			x := (float64(i) - 1) * 0.12 * s
			accent.addBox([3]float64{x, 1.20 * h, 0.335 * s}, [3]float64{0.085, 0.15, 0.04}, jSpine)
		}
		detail.addBox([3]float64{0, 1.37 * h, 0.225 * s}, [3]float64{0.26 * s, 0.045, 0.14}, jSpine)
		for i := 0; i < 3; i++ {
			x := (float64(i) - 1) * 0.11 * s
			accent.addBox([3]float64{x, 0.99 * h, -0.20 * s}, [3]float64{0.08, 0.12, 0.06}, jSpine)
		}
		detail.addBox([3]float64{0.245 * s, 0.92 * h, 0.04}, [3]float64{0.095, 0.21, 0.16}, jPelvis)
	case "recon_kit":
		detail.addTaperedBox([3]float64{0, 1.14 * h, 0.20 * s}, [3]float64{0.26 * s, 0.28 * h, 0.13}, 0.88, 0.86, jSpine)
		detail.addCylinder([3]float64{-0.14 * s, 1.47 * h, 0.20 * s}, 0.013, 0.009, 0.55, 1, 5, jSpine)
		detail.addBox([3]float64{0.10 * s, 1.19 * h, 0.29 * s}, [3]float64{0.13, 0.10, 0.035}, jSpine)
		for i := 0; i < 4; i++ {
			x := (float64(i) - 1.5) * 0.09 * s
			camo.addTaperedBox([3]float64{x, 1.20 * h, 0.285 * s}, [3]float64{0.065, 0.26 * h, 0.03}, 0.7, 1.0, jSpine)
		}
		accent.addBox([3]float64{0.235 * s, 0.94 * h, 0.02}, [3]float64{0.085, 0.17, 0.13}, jPelvis)
	default: // assault chest rig
		detail.addBox([3]float64{0, 1.04 * h, -0.188 * s}, [3]float64{0.14, 0.055, 0.035}, jSpine)
		accent.addBox([3]float64{0.22 * s, 0.94 * h, 0.02}, [3]float64{0.085, 0.17, 0.13}, jPelvis)
	}

	// --- Animations (0 idle, 1 run, 2 fire, 3 hit, 4 downed, 5 death) ---
	// fps 20: idle 0.6s (13 rows), run 0.45s (10), fire 0.2s (5), hit 0.15s (4),
	// downed 0.4s (9), death 0.5s (11) => 52 rows x 48 texels.
	qx := [3]float64{1, 0, 0}
	qy := [3]float64{0, 1, 0}
	qz := [3]float64{0, 0, 1}
	qAxis := func(axis [3]float64, angle float64) modelimport.Quat { return quatAxis(axis, angle) }
	qMul := func(a, b modelimport.Quat) modelimport.Quat {
		return modelimport.Quat{
			a[3]*b[0] + a[0]*b[3] + a[1]*b[2] - a[2]*b[1],
			a[3]*b[1] - a[0]*b[2] + a[1]*b[3] + a[2]*b[0],
			a[3]*b[2] + a[0]*b[1] - a[1]*b[0] + a[2]*b[3],
			a[3]*b[3] - a[0]*b[0] - a[1]*b[1] - a[2]*b[2],
		}
	}
	rotVals := func(joint int, times []float64, vals []modelimport.Quat) modelimport.AnimationChannel {
		rows := make([][]float64, len(vals))
		for i, v := range vals {
			rows[i] = quatVec(v)
		}
		return modelimport.AnimationChannel{Joint: joint, Property: "rotation", Times: times, Values: rows}
	}
	rotXY := func(joint int, times []float64, xs, ys []float64) modelimport.AnimationChannel {
		vals := make([]modelimport.Quat, len(times))
		for i := range times {
			vals[i] = qMul(qAxis(qy, ys[i]), qAxis(qx, xs[i]))
		}
		return rotVals(joint, times, vals)
	}
	rotXZ := func(joint int, times []float64, xs, zs []float64) modelimport.AnimationChannel {
		vals := make([]modelimport.Quat, len(times))
		for i := range times {
			vals[i] = qMul(qAxis(qz, zs[i]), qAxis(qx, xs[i]))
		}
		return rotVals(joint, times, vals)
	}
	rotXYZ := func(joint int, times []float64, xs, ys, zs []float64) modelimport.AnimationChannel {
		vals := make([]modelimport.Quat, len(times))
		for i := range times {
			vals[i] = qMul(qAxis(qy, ys[i]), qMul(qAxis(qz, zs[i]), qAxis(qx, xs[i])))
		}
		return rotVals(joint, times, vals)
	}
	transY := func(joint int, times []float64, base modelimport.Vec3, dys []float64) modelimport.AnimationChannel {
		rows := make([][]float64, len(times))
		for i := range times {
			rows[i] = []float64{base[0], base[1] + dys[i], base[2]}
		}
		return modelimport.AnimationChannel{Joint: joint, Property: "translation", Times: times, Values: rows}
	}
	transYZ := func(joint int, times []float64, base modelimport.Vec3, dys, dzs []float64) modelimport.AnimationChannel {
		rows := make([][]float64, len(times))
		for i := range times {
			rows[i] = []float64{base[0], base[1] + dys[i], base[2] + dzs[i]}
		}
		return modelimport.AnimationChannel{Joint: joint, Property: "translation", Times: times, Values: rows}
	}

	idleT := []float64{0, 0.3, 0.6}
	animIdle := modelimport.Animation{
		Name:     "idle",
		Duration: 0.6,
		Channels: []modelimport.AnimationChannel{
			transY(1, idleT, pelvisT, []float64{0, 0.008 * h, 0}),
			rotXY(2, idleT, []float64{0.02, -0.018, 0.02}, []float64{0.012, -0.008, 0.012}),
			rotXY(3, idleT, []float64{0.01, -0.012, 0.01}, []float64{-0.075, 0.06, -0.075}),
			rotXZ(6, idleT, []float64{0.02, -0.012, 0.02}, []float64{0.012, -0.006, 0.012}),
			rotXZ(4, idleT, []float64{-0.02, 0.014, -0.02}, []float64{-0.01, 0.005, -0.01}),
			rotXY(7, idleT, []float64{0.015, -0.01, 0.015}, []float64{0, 0.015, 0}),
			rotXY(5, idleT, []float64{-0.012, 0.015, -0.012}, []float64{0, -0.012, 0}),
			rotVals(8, idleT, []modelimport.Quat{qAxis(qz, 0.006), qAxis(qz, -0.004), qAxis(qz, 0.006)}),
			rotVals(10, idleT, []modelimport.Quat{qAxis(qz, -0.006), qAxis(qz, 0.004), qAxis(qz, -0.006)}),
		},
	}

	runT := []float64{0, 0.1125, 0.225, 0.3375, 0.45}
	animRun := modelimport.Animation{
		Name:     "run",
		Duration: 0.45,
		Channels: []modelimport.AnimationChannel{
			transY(1, runT, pelvisT, []float64{0, 0.028 * h, 0, 0.028 * h, 0}),
			rotXYZ(1, runT, []float64{0, 0, 0, 0, 0}, []float64{0.09, 0, -0.09, 0, 0.09}, []float64{0, 0, 0, 0, 0}),
			rotXY(2, runT, []float64{-0.14, -0.17, -0.14, -0.17, -0.14}, []float64{-0.06, 0, 0.06, 0, -0.06}),
			rotXY(3, runT, []float64{0.10, 0.13, 0.10, 0.13, 0.10}, []float64{0.04, 0, -0.04, 0, 0.04}),
			rotXZ(10, runT, []float64{0.62, 0.18, -0.58, 0.05, 0.62}, []float64{0, 0, 0, 0, 0}),
			rotXZ(11, runT, []float64{-0.18, -0.42, -0.78, -1.20, -0.18}, []float64{0, 0, 0, 0, 0}),
			rotXZ(8, runT, []float64{-0.58, 0.05, 0.62, 0.18, -0.58}, []float64{0, 0, 0, 0, 0}),
			rotXZ(9, runT, []float64{-0.78, -1.20, -0.18, -0.42, -0.78}, []float64{0, 0, 0, 0, 0}),
			rotXZ(6, runT, []float64{0.07, 0.01, -0.05, 0.0, 0.07}, []float64{0.02, 0, -0.015, 0, 0.02}),
			rotXZ(4, runT, []float64{-0.06, 0.0, 0.07, 0.01, -0.06}, []float64{-0.015, 0, 0.02, 0, -0.015}),
			rotVals(7, runT, []modelimport.Quat{qAxis(qx, 0.02), qAxis(qx, 0.0), qAxis(qx, -0.015), qAxis(qx, 0.0), qAxis(qx, 0.02)}),
			rotVals(5, runT, []modelimport.Quat{qAxis(qx, -0.015), qAxis(qx, 0.0), qAxis(qx, 0.02), qAxis(qx, 0.0), qAxis(qx, -0.015)}),
		},
	}

	fireT := []float64{0, 0.04, 0.10, 0.2}
	animFire := modelimport.Animation{
		Name:     "fire",
		Duration: 0.2,
		Channels: []modelimport.AnimationChannel{
			transYZ(1, fireT, pelvisT, []float64{0, -0.006 * h, 0, 0}, []float64{0, 0.020 * h, 0.010 * h, 0}),
			rotXY(2, fireT, []float64{0, 0.11, 0.06, 0}, []float64{0, -0.05, -0.02, 0}),
			rotXZ(3, fireT, []float64{0, -0.08, -0.04, 0}, []float64{0, 0.03, 0.01, 0}),
			rotXZ(6, fireT, []float64{0, 0.10, 0.05, 0}, []float64{0, 0.04, 0.02, 0}),
			rotVals(7, fireT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, 0.07), qAxis(qx, 0.03), qAxis(qx, 0)}),
			rotXZ(4, fireT, []float64{0, 0.07, 0.035, 0}, []float64{0, -0.03, -0.015, 0}),
			rotVals(5, fireT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, 0.05), qAxis(qx, 0.02), qAxis(qx, 0)}),
			rotVals(8, fireT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, 0.04), qAxis(qx, 0.02), qAxis(qx, 0)}),
			rotVals(10, fireT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, 0.04), qAxis(qx, 0.02), qAxis(qx, 0)}),
			rotVals(9, fireT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, -0.035), qAxis(qx, -0.015), qAxis(qx, 0)}),
			rotVals(11, fireT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, -0.035), qAxis(qx, -0.015), qAxis(qx, 0)}),
		},
	}

	hitT := []float64{0, 0.035, 0.075, 0.15}
	animHit := modelimport.Animation{
		Name:     "hit",
		Duration: 0.15,
		Channels: []modelimport.AnimationChannel{
			transYZ(1, hitT, pelvisT, []float64{0, -0.015 * h, -0.004 * h, 0}, []float64{0, 0.028 * h, 0.010 * h, 0}),
			rotXYZ(2, hitT, []float64{0, -0.10, -0.03, 0}, []float64{0, 0.08, 0.02, 0}, []float64{0, 0.20, -0.07, 0}),
			rotXYZ(3, hitT, []float64{0, 0.10, 0.02, 0}, []float64{0, -0.10, -0.02, 0}, []float64{0, -0.24, 0.09, 0}),
			rotXZ(6, hitT, []float64{0, 0.14, 0.04, 0}, []float64{0, 0.10, 0.03, 0}),
			rotVals(7, hitT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, 0.10), qAxis(qx, 0.03), qAxis(qx, 0)}),
			rotXZ(4, hitT, []float64{0, 0.12, 0.03, 0}, []float64{0, -0.06, -0.02, 0}),
			rotVals(5, hitT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, 0.08), qAxis(qx, 0.02), qAxis(qx, 0)}),
			rotVals(8, hitT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, -0.08), qAxis(qx, -0.02), qAxis(qx, 0)}),
			rotVals(10, hitT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, 0.05), qAxis(qx, 0.01), qAxis(qx, 0)}),
			rotVals(9, hitT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, -0.12), qAxis(qx, -0.03), qAxis(qx, 0)}),
			rotVals(11, hitT, []modelimport.Quat{qAxis(qx, 0), qAxis(qx, -0.08), qAxis(qx, -0.02), qAxis(qx, 0)}),
		},
	}

	downT := []float64{0, 0.2, 0.4}
	animDowned := modelimport.Animation{
		Name:     "downed",
		Duration: 0.4,
		Channels: []modelimport.AnimationChannel{
			transYZ(1, downT, pelvisT, []float64{-0.285 * h, -0.30 * h, -0.285 * h}, []float64{-0.03 * h, -0.04 * h, -0.03 * h}),
			rotXY(2, downT, []float64{-0.44, -0.48, -0.44}, []float64{0.10, 0.08, 0.10}),
			rotXY(3, downT, []float64{0.24, 0.28, 0.24}, []float64{-0.12, -0.10, -0.12}),
			rotXZ(10, downT, []float64{1.15, 1.19, 1.15}, []float64{0.10, 0.08, 0.10}),
			rotXZ(11, downT, []float64{-1.55, -1.59, -1.55}, []float64{0, 0, 0}),
			rotXZ(8, downT, []float64{-0.28, -0.32, -0.28}, []float64{-0.08, -0.06, -0.08}),
			rotXZ(9, downT, []float64{-1.25, -1.29, -1.25}, []float64{0, 0, 0}),
			rotXZ(6, downT, []float64{0.52, 0.56, 0.52}, []float64{0.15, 0.12, 0.15}),
			rotXZ(4, downT, []float64{0.44, 0.48, 0.44}, []float64{-0.16, -0.13, -0.16}),
			rotVals(7, downT, []modelimport.Quat{qAxis(qx, 0.42), qAxis(qx, 0.46), qAxis(qx, 0.42)}),
			rotVals(5, downT, []modelimport.Quat{qAxis(qx, 0.34), qAxis(qx, 0.38), qAxis(qx, 0.34)}),
		},
	}

	deathT := []float64{0, 0.17, 0.33, 0.5}
	animDeath := modelimport.Animation{
		Name:     "death",
		Duration: 0.5,
		Channels: []modelimport.AnimationChannel{
			{Joint: 0, Property: "translation", Times: deathT, Values: [][]float64{
				{0, 0.14 * h, 0}, {0, 0.142 * h, 0}, {0, 0.14 * h, 0}, {0, 0.14 * h, 0},
			}},
			rotXZ(0, deathT, []float64{1.45, 1.47, 1.45, 1.45}, []float64{0, 0, 0, 0}),
			rotXYZ(2, deathT, []float64{0.05, 0.03, 0.05, 0.05}, []float64{0.04, 0.02, 0.04, 0.04}, []float64{0.03, 0.02, 0.03, 0.03}),
			rotXZ(3, deathT, []float64{0.06, 0.04, 0.06, 0.06}, []float64{0.18, 0.15, 0.18, 0.18}),
			rotXZ(6, deathT, []float64{0.16, 0.12, 0.16, 0.16}, []float64{0.55, 0.52, 0.55, 0.55}),
			rotXZ(4, deathT, []float64{0.10, 0.14, 0.10, 0.10}, []float64{-0.62, -0.58, -0.62, -0.62}),
			rotVals(7, deathT, []modelimport.Quat{qAxis(qx, -0.25), qAxis(qx, -0.22), qAxis(qx, -0.25), qAxis(qx, -0.25)}),
			rotVals(5, deathT, []modelimport.Quat{qAxis(qx, 0.30), qAxis(qx, 0.26), qAxis(qx, 0.30), qAxis(qx, 0.30)}),
			rotXZ(10, deathT, []float64{0.12, 0.15, 0.12, 0.12}, []float64{0.14, 0.11, 0.14, 0.14}),
			rotVals(11, deathT, []modelimport.Quat{qAxis(qx, -0.18), qAxis(qx, -0.14), qAxis(qx, -0.18), qAxis(qx, -0.18)}),
			rotXZ(8, deathT, []float64{-0.20, -0.24, -0.20, -0.20}, []float64{-0.10, -0.08, -0.10, -0.10}),
			rotVals(9, deathT, []modelimport.Quat{qAxis(qx, -0.32), qAxis(qx, -0.28), qAxis(qx, -0.32), qAxis(qx, -0.32)}),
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
			Description:    fmt.Sprintf("Project-generated low-poly modern tactical %s soldier with camo cloth, rounded helmet/goggles/mask, plate carrier + mag pouches/radio/backpack, visible skin, padded gloves/knees/boots and class gear (deterministic, no original game assets).", spec.DisplayName),
			Tags:           []string{"project-generated", "character", spec.ID, "class", "partitioned", "tactical"},
			UsedAnimations: []string{"idle", "run", "fire", "hit", "downed", "death"},
		},
		Nodes:      nodes,
		Meshes:     []modelimport.Mesh{primary.build(), detail.build(), accent.build(), team.build(), camo.build(), skin.build(), optic.build()},
		Materials:  mats,
		Skeleton:   skeleton,
		Animations: []modelimport.Animation{animIdle, animRun, animFire, animHit, animDowned, animDeath, animUnused},
		LODs: []modelimport.LOD{
			{Level: 0, ScreenRatio: 1.0, Meshes: []int{0, 1, 2, 3, 4, 5, 6}},
			{Level: 1, ScreenRatio: 0.35, Meshes: []int{0, 1, 2, 3}},
		},
		Attachments: []modelimport.Attachment{
			{Name: "orig_used_gear", Node: 1, Kind: "gear", Used: true},
			{Name: "orig_legacy_item", Node: 1, Kind: "legacy", Used: false},
		},
	}
}

// keep math imported for future pose helpers
var _ = math.Pi
