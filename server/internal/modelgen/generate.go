package modelgen

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"path"
	"strings"

	"github.com/devcxl/battlebit/server/internal/modelimport"
)

const (
	modelsDirRel = "shared/models"
	registryRel  = "shared/models/registry.json"
)

var cubeFaces = []struct {
	normal  modelimport.Vec3
	corners [4]modelimport.Vec3
}{
	{modelimport.Vec3{-1, 0, 0}, [4]modelimport.Vec3{{-1, -1, -1}, {-1, -1, 1}, {-1, 1, 1}, {-1, 1, -1}}},
	{modelimport.Vec3{1, 0, 0}, [4]modelimport.Vec3{{1, -1, 1}, {1, -1, -1}, {1, 1, -1}, {1, 1, 1}}},
	{modelimport.Vec3{0, -1, 0}, [4]modelimport.Vec3{{-1, -1, -1}, {1, -1, -1}, {1, -1, 1}, {-1, -1, 1}}},
	{modelimport.Vec3{0, 1, 0}, [4]modelimport.Vec3{{-1, 1, 1}, {1, 1, 1}, {1, 1, -1}, {-1, 1, -1}}},
	{modelimport.Vec3{0, 0, -1}, [4]modelimport.Vec3{{1, -1, -1}, {-1, -1, -1}, {-1, 1, -1}, {1, 1, -1}}},
	{modelimport.Vec3{0, 0, 1}, [4]modelimport.Vec3{{-1, -1, 1}, {1, -1, 1}, {1, 1, 1}, {-1, 1, 1}}},
}

type meshBuilder struct {
	mesh *modelimport.Mesh
	skin bool
}

func newMeshBuilder(name string, node, material int, skinned bool) *meshBuilder {
	b := &meshBuilder{
		mesh: &modelimport.Mesh{
			Name:     name,
			Node:     node,
			Material: material,
		},
		skin: skinned,
	}
	if skinned {
		b.mesh.Skin = &modelimport.MeshSkin{}
	}
	return b
}

func (b *meshBuilder) addBox(center, size [3]float64, joint uint16) {
	base := uint32(len(b.mesh.Positions))
	for _, face := range cubeFaces {
		for ci, c := range face.corners {
			p := modelimport.Vec3{
				center[0] + c[0]*size[0]/2,
				center[1] + c[1]*size[1]/2,
				center[2] + c[2]*size[2]/2,
			}
			uv := modelimport.Vec2{0, 0}
			switch ci {
			case 1:
				uv = modelimport.Vec2{1, 0}
			case 2:
				uv = modelimport.Vec2{1, 1}
			case 3:
				uv = modelimport.Vec2{0, 1}
			}
			b.mesh.Positions = append(b.mesh.Positions, p)
			b.mesh.Normals = append(b.mesh.Normals, face.normal)
			b.mesh.UVs = append(b.mesh.UVs, uv)
			if b.mesh.Skin != nil {
				b.mesh.Skin.Joints = append(b.mesh.Skin.Joints, [4]uint16{joint, 0, 0, 0})
				b.mesh.Skin.Weights = append(b.mesh.Skin.Weights, [4]float32{1, 0, 0, 0})
			}
		}
		b.mesh.Indices = append(b.mesh.Indices,
			base, base+1, base+2,
			base, base+2, base+3,
		)
		base += 4
	}
}

func (b *meshBuilder) build() modelimport.Mesh { return *b.mesh }

func hashBytes(parts ...string) []byte {
	h := sha256.Sum256([]byte(strings.Join(parts, "|")))
	return h[:]
}

func hashFloat(parts ...string) float64 {
	b := hashBytes(parts...)
	return float64(binary.BigEndian.Uint32(b[:4])) / float64(1<<32)
}

func quatAxis(axis [3]float64, angle float64) modelimport.Quat {
	l := math.Sqrt(axis[0]*axis[0] + axis[1]*axis[1] + axis[2]*axis[2])
	if l == 0 {
		return modelimport.Quat{0, 0, 0, 1}
	}
	s := math.Sin(angle/2) / l
	return modelimport.Quat{axis[0] * s, axis[1] * s, axis[2] * s, math.Cos(angle / 2)}
}

func restJoint(name string, parent int, t modelimport.Vec3) modelimport.Joint {
	return modelimport.Joint{
		Name:        name,
		Parent:      parent,
		Translation: t,
		Rotation:    modelimport.Quat{0, 0, 0, 1},
		Scale:       modelimport.Vec3{1, 1, 1},
	}
}

func rawMaterial(name string, color [4]float64, metallic, roughness float64, tex roundTexture) modelimport.Material {
	m := modelimport.Material{
		Name:            name,
		BaseColorFactor: color,
		MetallicFactor:  metallic,
		RoughnessFactor: roughness,
	}
	if tex != "" {
		m.Textures = []modelimport.TextureRef{{Slot: "baseColor", URI: string(tex)}}
	}
	return m
}

type roundTexture string

func originalTexture(name string) roundTexture {
	return roundTexture("original://textures/" + name + ".png")
}

func buildCharacterRaw(spec CharacterClass) modelimport.RawModel {
	height := spec.HeightScale
	shoulder := spec.ShoulderScale
	tag := spec.ID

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
		rawMaterial("orig_gear_mat", [4]float64{spec.BaseColor[0] * 0.72, spec.BaseColor[1] * 0.72, spec.BaseColor[2] * 0.72, 1}, 0.12, 0.78, originalTexture(tag+"_gear")),
		rawMaterial("orig_accent_mat", [4]float64{0.72, 0.68, 0.52, 1}, 0.2, 0.62, originalTexture(tag+"_accent")),
		rawMaterial("orig_unused_mat", [4]float64{0.5, 0.5, 0.5, 1}, 0, 1, ""),
	}

	body := newMeshBuilder("orig_body_mesh", 1, 0, true)
	body.addBox([3]float64{0, 1.03 * height, 0}, [3]float64{0.56 * shoulder, 0.58 * height, 0.32 * shoulder}, 1)
	body.addBox([3]float64{0, 0.73 * height, 0}, [3]float64{0.46 * shoulder, 0.22 * height, 0.3 * shoulder}, 1)
	body.addBox([3]float64{0.15 * shoulder, 0.36 * height, 0}, [3]float64{0.2 * shoulder, 0.64 * height, 0.22}, 5)
	body.addBox([3]float64{-0.15 * shoulder, 0.36 * height, 0}, [3]float64{0.2 * shoulder, 0.64 * height, 0.22}, 6)
	body.addBox([3]float64{0.38 * shoulder, 1.05 * height, 0}, [3]float64{0.15 * shoulder, 0.52 * height, 0.2}, 3)
	body.addBox([3]float64{-0.38 * shoulder, 1.05 * height, 0}, [3]float64{0.15 * shoulder, 0.52 * height, 0.2}, 4)

	head := newMeshBuilder("orig_head_mesh", 2, 1, true)
	head.addBox([3]float64{0, 1.56 * height, 0}, [3]float64{0.3, 0.32 * height, 0.28}, 2)
	if spec.ID == "recon" {
		head.addBox([3]float64{0, 1.73 * height, 0}, [3]float64{0.34, 0.08, 0.32}, 2)
	} else if spec.ID == "support" {
		head.addBox([3]float64{0, 1.72 * height, 0}, [3]float64{0.37, 0.16, 0.35}, 2)
	} else {
		head.addBox([3]float64{0, 1.7 * height, 0}, [3]float64{0.33, 0.12, 0.31}, 2)
	}

	gear := newMeshBuilder("orig_gear_mesh", 1, 2, true)
	switch spec.GearKind {
	case "medic_pack":
		gear.addBox([3]float64{0, 1.05 * height, 0.24}, [3]float64{0.34, 0.4, 0.18}, 1)
		gear.addBox([3]float64{0, 1.05 * height, 0.35}, [3]float64{0.12, 0.12, 0.06}, 1)
	case "tool_pack":
		gear.addBox([3]float64{0, 0.98 * height, 0.25}, [3]float64{0.4, 0.34, 0.2}, 1)
		gear.addBox([3]float64{0.26 * shoulder, 0.72 * height, 0.16}, [3]float64{0.12, 0.44, 0.14}, 1)
	case "ammo_pack":
		gear.addBox([3]float64{0, 1.02 * height, 0.29}, [3]float64{0.48, 0.48, 0.22}, 1)
		gear.addBox([3]float64{0.3 * shoulder, 0.92 * height, 0.1}, [3]float64{0.13, 0.3, 0.18}, 1)
	case "recon_kit":
		gear.addBox([3]float64{0, 1.04 * height, 0.22}, [3]float64{0.3, 0.36, 0.14}, 1)
		gear.addBox([3]float64{0.2 * shoulder, 0.82 * height, -0.16}, [3]float64{0.16, 0.18, 0.1}, 1)
	default: // assault chest_rig
		gear.addBox([3]float64{0, 1.04 * height, -0.2}, [3]float64{0.4, 0.26, 0.1}, 1)
		gear.addBox([3]float64{0, 1.32 * height, 0.2}, [3]float64{0.34, 0.2, 0.14}, 1)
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
			Description:    fmt.Sprintf("Project-generated low-poly %s class model (deterministic, no original game assets).", spec.DisplayName),
			Tags:           []string{"project-generated", "character", spec.ID, "class"},
			UsedAnimations: []string{"idle", "run"},
		},
		Nodes:      nodes,
		Meshes:     []modelimport.Mesh{body.build(), head.build(), gear.build()},
		Materials:  mats,
		Skeleton:   skeleton,
		Animations: []modelimport.Animation{animIdle, animRun, animDeath, animUnused},
		LODs: []modelimport.LOD{
			{Level: 0, ScreenRatio: 1.0, Meshes: []int{0, 1, 2}},
			{Level: 1, ScreenRatio: 0.35, Meshes: []int{0, 1, 2}},
		},
		Attachments: []modelimport.Attachment{
			{Name: "orig_used_gear", Node: 1, Kind: "gear", Used: true},
			{Name: "orig_legacy_item", Node: 1, Kind: "legacy", Used: false},
		},
	}
}

func quatVec(q modelimport.Quat) []float64 {
	return []float64{q[0], q[1], q[2], q[3]}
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

	nodes := []modelimport.Node{
		{Name: "orig_root", Parent: -1},
		{Name: "orig_body", Parent: 0},
		{Name: "orig_barrel", Parent: 1},
	}
	color := [4]float64{0.3 + hashFloat("weapon-r", spec.ID)*0.15, 0.3 + hashFloat("weapon-g", spec.ID)*0.12, 0.3 + hashFloat("weapon-b", spec.ID)*0.15, 1}
	switch spec.Category {
	case "ar":
		color = [4]float64{0.26, 0.3, 0.28, 1}
	case "carbine":
		color = [4]float64{0.32, 0.28, 0.22, 1}
	case "pdw":
		color = [4]float64{0.24, 0.24, 0.26, 1}
	case "smg":
		color = [4]float64{0.2, 0.22, 0.24, 1}
	case "lsg", "lmg":
		color = [4]float64{0.22, 0.28, 0.22, 1}
	case "dmr":
		color = [4]float64{0.28, 0.3, 0.22, 1}
	case "sniper":
		color = [4]float64{0.18, 0.2, 0.22, 1}
	case "pistol":
		color = [4]float64{0.3, 0.3, 0.32, 1}
	}
	mats := []modelimport.Material{
		rawMaterial("orig_primary_mat", color, 0.45, 0.48, originalTexture("weapons/"+spec.ID+"_body")),
		rawMaterial("orig_detail_mat", [4]float64{color[0] * 0.7, color[1] * 0.7, color[2] * 0.7, 1}, 0.6, 0.4, originalTexture("weapons/"+spec.ID+"_detail")),
		rawMaterial("orig_accent_mat", [4]float64{0.42, 0.4, 0.32, 1}, 0.35, 0.55, originalTexture("weapons/"+spec.ID+"_accent")),
		rawMaterial("orig_unused_mat", [4]float64{0.6, 0.4, 0.4, 1}, 0, 1, ""),
	}

	body := newMeshBuilder("orig_body_mesh", 1, 0, false)
	body.addBox([3]float64{0, 0, receiverCenterZ}, [3]float64{width, height, bodyLen}, 0)
	if !pistol {
		// Grip + trigger guard block.
		body.addBox([3]float64{0, -height * 0.9, receiverRear - bodyLen*0.22}, [3]float64{width * 0.8, height * 1.5, bodyLen * 0.25}, 0)
		// Magazine.
		body.addBox([3]float64{0, -height * 1.05, receiverRear - bodyLen*0.62}, [3]float64{width * 0.75, magLen, bodyLen * 0.24}, 0)
	} else {
		body.addBox([3]float64{0, -height * 1.2, receiverRear - bodyLen*0.25}, [3]float64{width * 0.82, height * 2.1, bodyLen * 0.34}, 0)
		body.addBox([3]float64{0, -height * 0.3, receiverRear - bodyLen*0.7}, [3]float64{width * 0.7, magLen * 0.15, bodyLen * 0.22}, 0)
	}
	if stockLen > 0 {
		body.addBox([3]float64{0, -height * 0.1, receiverRear + stockLen*0.5}, [3]float64{width * 0.75, height * 1.15, stockLen}, 0)
		body.addBox([3]float64{0, height * 0.15, receiverRear + stockLen*0.92}, [3]float64{width * 0.9, height * 1.5, stockLen * 0.14}, 0)
	}

	barrel := newMeshBuilder("orig_barrel_mesh", 2, 1, false)
	barrel.addBox([3]float64{0, height * 0.12, barrelCenterZ}, [3]float64{width * 0.5, height * 0.55, barrelLen}, 0)
	// Handguard around the barrel root.
	barrel.addBox([3]float64{0, 0, barrelStartZ - barrelLen*0.24}, [3]float64{width * 1.05, height * 1.08, barrelLen * 0.46}, 0)
	barrel.addBox([3]float64{0, height * 0.05, barrelEndZ - 0.02}, [3]float64{width * 0.6, height * 0.6, 0.045}, 0)
	if bipod {
		barrel.addBox([3]float64{0.08, -height * 0.5, barrelStartZ - barrelLen*0.62}, [3]float64{0.025, height * 1.4, 0.03}, 0)
		barrel.addBox([3]float64{-0.08, -height * 0.5, barrelStartZ - barrelLen*0.62}, [3]float64{0.025, height * 1.4, 0.03}, 0)
	}

	accent := newMeshBuilder("orig_accent_mesh", 2, 2, false)
	if scope {
		accent.addBox([3]float64{0, height * 0.95, receiverCenterZ - bodyLen*0.1}, [3]float64{width * 0.55, height * 0.55, bodyLen * 0.36}, 0)
		accent.addBox([3]float64{0, height * 0.95, barrelStartZ - 0.02}, [3]float64{width * 0.42, height * 0.42, 0.06}, 0)
	} else {
		accent.addBox([3]float64{0, height * 0.86, receiverCenterZ - bodyLen*0.25}, [3]float64{width * 0.28, height * 0.25, bodyLen * 0.18}, 0)
	}

	raw := modelimport.RawModel{
		SchemaVersion: modelimport.RawSchemaVersion,
		Name:          spec.ID,
		Type:          "weapon",
		SourceKind:    modelimport.SourceProjectGenerated,
		GameVersion:   GeneratorVersion,
		Metadata: modelimport.Metadata{
			Description: fmt.Sprintf("Project-generated low-poly %s (%s) weapon model (deterministic, no original game assets).", spec.Name, spec.Category),
			Tags:        []string{"project-generated", "weapon", spec.Category, spec.Slot},
		},
		Nodes:     nodes,
		Meshes:    []modelimport.Mesh{body.build(), barrel.build(), accent.build()},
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

	hull := newMeshBuilder("orig_hull_mesh", bodyJoint, 0, true)
	detail := newMeshBuilder("orig_detail_mesh", bodyJoint, 1, true)
	accent := newMeshBuilder("orig_accent_mesh", bodyJoint, 2, true)

	var wheelJoints []int
	var wheelCenters [][3]float64
	var animations []modelimport.Animation
	var dims [3]float64

	switch spec.ID {
	case "truck":
		dims = [3]float64{2.4, 1.5, 7.2}
		// Chassis + cab + cargo bed.
		hull.addBox([3]float64{0, 0.95, 0}, [3]float64{2.2, 0.45, 6.8}, uint16(bodyJoint))
		detail.addBox([3]float64{0, 1.55, -2.35}, [3]float64{2.1, 1.25, 2.0}, uint16(bodyJoint))
		detail.addBox([3]float64{0, 1.55, 0.45}, [3]float64{2.3, 1.35, 4.1}, uint16(bodyJoint))
		accent.addBox([3]float64{0, 1.25, -3.35}, [3]float64{2.0, 0.35, 0.2}, uint16(bodyJoint))
		wheelCenters = [][3]float64{{1.12, 0.42, -2.1}, {-1.12, 0.42, -2.1}, {1.12, 0.42, 1.35}, {-1.12, 0.42, 1.35}, {1.12, 0.42, 2.35}, {-1.12, 0.42, 2.35}}
	case "helicopter":
		dims = [3]float64{2.0, 2.6, 8.6}
		// Fuselage + cockpit + tail boom + skids.
		hull.addBox([3]float64{0, 1.6, 0}, [3]float64{1.85, 1.55, 4.9}, uint16(bodyJoint))
		detail.addBox([3]float64{0, 1.55, -2.75}, [3]float64{1.55, 1.05, 1.1}, uint16(bodyJoint))
		detail.addBox([3]float64{0, 1.85, 3.85}, [3]float64{0.45, 0.45, 2.4}, uint16(bodyJoint))
		accent.addBox([3]float64{0, 2.25, 5.0}, [3]float64{0.12, 1.15, 0.38}, uint16(bodyJoint))
		accent.addBox([3]float64{0.7, 0.42, 0.2}, [3]float64{0.12, 0.12, 3.4}, uint16(bodyJoint))
		accent.addBox([3]float64{-0.7, 0.42, 0.2}, [3]float64{0.12, 0.12, 3.4}, uint16(bodyJoint))
		accent.addBox([3]float64{0.7, 0.58, -1.2}, [3]float64{0.1, 0.32, 0.1}, uint16(bodyJoint))
		accent.addBox([3]float64{-0.7, 0.58, -1.2}, [3]float64{0.1, 0.32, 0.1}, uint16(bodyJoint))
	default: // apc
		dims = [3]float64{2.7, 2.1, 6.2}
		hull.addBox([3]float64{0, 1.05, 0}, [3]float64{2.55, 1.35, 5.9}, uint16(bodyJoint))
		detail.addBox([3]float64{0, 1.85, 0.2}, [3]float64{1.35, 0.55, 1.8}, uint16(bodyJoint))
		detail.addBox([3]float64{0, 1.85, -2.2}, [3]float64{0.18, 0.18, 2.4}, uint16(bodyJoint))
		accent.addBox([3]float64{0, 1.25, -3.0}, [3]float64{2.35, 0.6, 0.18}, uint16(bodyJoint))
		wheelCenters = [][3]float64{{1.32, 0.42, -1.95}, {-1.32, 0.42, -1.95}, {1.32, 0.42, 1.95}, {-1.32, 0.42, 1.95}}
	}

	wheelBuilder := newMeshBuilder("orig_running_gear_mesh", bodyJoint, 1, true)
	if spec.ID == "helicopter" {
		rotorJoint := addJoint("rotor_main", bodyJoint, modelimport.Vec3{0, 1.45, 0})
		tailJoint := addJoint("rotor_tail", bodyJoint, modelimport.Vec3{0, 0.45, 4.2})
		// Re-parent running gear mesh node to rotor joint? Mesh node is body; skin joints animate.
		wheelBuilder.addBox([3]float64{0, 2.25, 0}, [3]float64{7.6, 0.08, 0.35}, uint16(rotorJoint))
		wheelBuilder.addBox([3]float64{0, 2.25, 0}, [3]float64{0.35, 0.08, 7.6}, uint16(rotorJoint))
		wheelBuilder.addBox([3]float64{0, 2.3, 0}, [3]float64{0.45, 0.25, 0.45}, uint16(rotorJoint))
		wheelBuilder.addBox([3]float64{0.42, 2.3, 5.0}, [3]float64{0.08, 1.25, 0.2}, uint16(tailJoint))
		wheelBuilder.addBox([3]float64{0.42, 2.3, 5.0}, [3]float64{0.08, 0.2, 1.25}, uint16(tailJoint))
		animations = []modelimport.Animation{
			rotorAnimation("idle", 0.7, rotorJoint, tailJoint, [3]float64{0, 1, 0}, [3]float64{1, 0, 0}, 2.0, 1.0, true),
			rotorAnimation("run", 0.9, rotorJoint, tailJoint, [3]float64{0, 1, 0}, [3]float64{1, 0, 0}, 0.8, 0.4, true, 0.05),
		}
	} else {
		for i, c := range wheelCenters {
			name := fmt.Sprintf("wheel_%d", i)
			j := addJoint(name, bodyJoint, modelimport.Vec3{c[0], c[1] - 0.8, c[2]})
			wheelJoints = append(wheelJoints, j)
			wheelBuilder.addBox(c, [3]float64{0.34, 0.72, 0.82}, uint16(j))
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
		rawMaterial("orig_detail_mat", [4]float64{spec.BaseColor[0] * 0.8, spec.BaseColor[1] * 0.8, spec.BaseColor[2] * 0.8, 1}, 0.35, 0.58, originalTexture("vehicles/"+spec.ID+"_detail")),
		rawMaterial("orig_accent_mat", [4]float64{0.14, 0.15, 0.16, 1}, 0.5, 0.5, originalTexture("vehicles/"+spec.ID+"_accent")),
		rawMaterial("orig_unused_mat", [4]float64{0.5, 0.3, 0.3, 1}, 0, 1, ""),
	}
	_ = dims
	return modelimport.RawModel{
		SchemaVersion: modelimport.RawSchemaVersion,
		Name:          spec.ID,
		Type:          "vehicle",
		SourceKind:    modelimport.SourceProjectGenerated,
		GameVersion:   GeneratorVersion,
		Metadata: modelimport.Metadata{
			Description:    fmt.Sprintf("Project-generated low-poly %s (%s) vehicle model (deterministic, no original game assets).", spec.DisplayName, spec.ID),
			Tags:           []string{"project-generated", "vehicle", spec.ID},
			UsedAnimations: []string{"idle", "run"},
		},
		Nodes:      nodes,
		Meshes:     []modelimport.Mesh{hull.build(), detail.build(), accent.build(), wheelBuilder.build()},
		Materials:  mats,
		Skeleton:   &modelimport.Skeleton{Name: "orig_rig", Joints: joints},
		Animations: animations,
		LODs: []modelimport.LOD{
			{Level: 0, ScreenRatio: 1.0, Meshes: []int{0, 1, 2, 3}},
			{Level: 1, ScreenRatio: 0.35, Meshes: []int{0, 1, 3}},
		},
		Attachments: []modelimport.Attachment{
			{Name: "orig_used_antenna", Node: 1, Kind: "antenna", Used: true},
			{Name: "orig_legacy_flag", Node: 1, Kind: "legacy", Used: false},
		},
	}
}

func rotorAnimation(name string, bodyBob float64, rotorJoint, tailJoint int, mainAxis, tailAxis [3]float64, duration, amplitude float64, _ bool, extra ...float64) modelimport.Animation {
	steps := 5
	times := make([]float64, steps)
	mainValues := make([][]float64, steps)
	tailValues := make([][]float64, steps)
	for i := 0; i < steps; i++ {
		t := duration * float64(i) / float64(steps-1)
		times[i] = t
		angle := 2 * math.Pi * float64(i) / float64(steps-1)
		mainValues[i] = quatVec(quatAxis(mainAxis, angle))
		tailValues[i] = quatVec(quatAxis(tailAxis, angle*1.5))
	}
	bob := 0.0
	if len(extra) > 0 {
		bob = extra[0]
	}
	return modelimport.Animation{
		Name:     name,
		Duration: duration,
		Channels: []modelimport.AnimationChannel{
			{Joint: 1, Property: "translation", Times: []float64{0, duration / 2, duration}, Values: [][]float64{
				{0, 0.8, 0}, {0, 0.8 + bodyBob*0.03 + bob, 0}, {0, 0.8, 0},
			}},
			{Joint: rotorJoint, Property: "rotation", Times: times, Values: mainValues},
			{Joint: tailJoint, Property: "rotation", Times: times, Values: tailValues},
		},
	}
}

func wheelAnimation(name string, duration float64, bodyJoint int, bodyBob float64, wheelAngle float64, wheelJoints ...int) modelimport.Animation {
	channels := []modelimport.AnimationChannel{
		{Joint: bodyJoint, Property: "translation", Times: []float64{0, duration / 2, duration}, Values: [][]float64{
			{0, 0.8, 0}, {0, 0.8 + 0.02, 0}, {0, 0.8, 0},
		}},
	}
	if len(wheelJoints) > 0 {
		steps := 5
		times := make([]float64, steps)
		values := make([][]float64, steps)
		for i := 0; i < steps; i++ {
			times[i] = duration * float64(i) / float64(steps-1)
			angle := 2 * math.Pi * float64(i) / float64(steps-1)
			values[i] = quatVec(quatAxis([3]float64{1, 0, 0}, angle*wheelAngle))
		}
		for _, j := range wheelJoints {
			channels = append(channels, modelimport.AnimationChannel{Joint: j, Property: "rotation", Times: times, Values: values})
		}
	}
	return modelimport.Animation{Name: name, Duration: duration, Channels: channels}
}

func buildShapeConfig(raw modelimport.RawModel, targetMaterial string, textureTargets map[string]string, scale [3]float64, ratio float64) modelimport.ShapeConfig {
	renames := modelimport.RenameConfig{
		Nodes:     map[string]string{},
		Bones:     map[string]string{},
		Materials: map[string]string{},
	}
	for _, n := range raw.Nodes {
		clean := strings.TrimPrefix(n.Name, "orig_")
		renames.Nodes[n.Name] = clean
	}
	if raw.Skeleton != nil {
		for _, j := range raw.Skeleton.Joints {
			clean := strings.TrimSuffix(strings.TrimPrefix(j.Name, "orig_"), "_bone")
			renames.Bones[j.Name] = clean
		}
	}
	remap := map[string]string{}
	for _, m := range raw.Materials {
		renamed := strings.TrimSuffix(strings.TrimPrefix(m.Name, "orig_"), "_mat")
		renames.Materials[m.Name] = renamed
		remap[renamed] = targetMaterial
	}
	textures := modelimport.TextureConfig{
		Policy:        "replace",
		Replacements:  textureTargets,
		KeepUnmatched: false,
	}
	anim := modelimport.AnimationConfig{}
	if len(raw.Animations) > 0 {
		anim.Keep = []string{"idle", "run"}
		anim.RemoveUnused = true
	}
	return modelimport.ShapeConfig{
		Renames:   renames,
		Simplify:  modelimport.SimplifyConfig{TriangleRatio: ratio, MinTriangles: 4, Strategy: "collapse"},
		Materials: modelimport.MaterialConfig{Remap: remap},
		Textures:  textures,
		Proportions: modelimport.ProportionConfig{
			Scale: []float64{scale[0], scale[1], scale[2]},
		},
		Animations:  anim,
		Attachments: modelimport.AttachmentConfig{RemoveUnused: true},
	}
}

func textureTargets(raw modelimport.RawModel, modelType, id string) map[string]string {
	out := map[string]string{}
	idx := 0
	for _, m := range raw.Materials {
		for _, t := range m.Textures {
			suffix := []string{"primary", "detail", "accent"}[idx%3]
			out[t.URI] = fmt.Sprintf("procedural://%s/%s_%s", modelType, id, suffix)
			idx++
		}
	}
	return out
}

// Artifact is one generated in-memory file.
type Artifact struct {
	RelPath string
	Bytes   []byte
}

type modelDoc struct {
	model    *modelimport.Model
	manifest *modelimport.Manifest
	changes  []modelimport.Change
	raw      modelimport.RawModel
	modelRel string
	manRel   string
}

func generateOne(raw modelimport.RawModel, modelType string, scale [3]float64, ratio float64) (*modelDoc, error) {
	targetMat := fmt.Sprintf("mat_%s_%s", modelType, raw.Name)
	cfg := buildShapeConfig(raw, targetMat, textureTargets(raw, modelType, raw.Name), scale, ratio)
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("%s/%s: shape config: %w", modelType, raw.Name, err)
	}
	rawBytes, err := modelimport.MarshalIndented(raw)
	if err != nil {
		return nil, err
	}
	model, changes, err := modelimport.ImportAndShape(raw, cfg)
	if err != nil {
		return nil, fmt.Errorf("%s/%s: import+shape: %w", modelType, raw.Name, err)
	}
	modelBytes, err := modelimport.MarshalIndented(model)
	if err != nil {
		return nil, err
	}
	source := modelimport.Source{
		Kind:        modelimport.SourceProjectGenerated,
		GameVersion: GeneratorVersion,
		InputName:   raw.Name + ".raw.json",
		InputSHA256: modelimport.SHA256Hex(rawBytes),
	}
	changes = append([]modelimport.Change{{
		Rule:    "generate_raw",
		Summary: fmt.Sprintf("%s deterministic generator produced raw-unpack input from roster specs (%s); no original game assets", GeneratorVersion, FactsBaseline),
	}}, changes...)
	modelFile := raw.Name + ".json"
	manifest, err := modelimport.BuildManifest(source, model, changes, modelFile, modelBytes)
	if err != nil {
		return nil, err
	}
	return &modelDoc{
		model:    model,
		manifest: manifest,
		changes:  changes,
		raw:      raw,
		modelRel: path.Join(modelType+"s", modelFile),
		manRel:   path.Join(modelType+"s", raw.Name+".manifest.json"),
	}, nil
}

func manifestRegistryEntry(manRel string) map[string]any {
	return map[string]any{"manifest": manRel}
}

// RenderAll generates the complete model set and registry deterministically and
// returns all files keyed by path relative to shared/models. Nothing is written
// to disk by this function.
func RenderAll() (map[string][]byte, error) {
	files := map[string][]byte{}
	entries := map[string]any{}

	// Existing synthetic fixtures stay compatible in registry.
	entries["character"] = manifestRegistryEntry("examples/synthetic_character.manifest.json")
	entries["vehicle"] = manifestRegistryEntry("examples/synthetic_vehicle.manifest.json")
	entries["weapon"] = manifestRegistryEntry("examples/synthetic_weapon.manifest.json")

	add := func(doc *modelDoc) error {
		modelBytes, err := modelimport.MarshalIndented(doc.model)
		if err != nil {
			return err
		}
		manBytes, err := modelimport.MarshalIndented(doc.manifest)
		if err != nil {
			return err
		}
		files[doc.modelRel] = modelBytes
		files[doc.manRel] = manBytes
		entries[ModelKey(doc.raw.Type, doc.raw.Name)] = manifestRegistryEntry(doc.manRel)
		return nil
	}

	for _, spec := range CharacterClasses {
		raw := buildCharacterRaw(spec)
		doc, err := generateOne(raw, "character", spec.ProportionScale, spec.DecimateRatio)
		if err != nil {
			return nil, err
		}
		if err := add(doc); err != nil {
			return nil, err
		}
	}
	for _, spec := range Weapons {
		raw := buildWeaponRaw(spec)
		y := 0.92 + hashFloat("weapon-scale", spec.ID)*0.14
		if math.Abs(y-1) < 0.005 {
			y = 1.01
		}
		doc, err := generateOne(raw, "weapon", [3]float64{1.0, y, 1.0}, 0.82)
		if err != nil {
			return nil, err
		}
		if err := add(doc); err != nil {
			return nil, err
		}
	}
	for _, spec := range Vehicles {
		raw := buildVehicleRaw(spec)
		doc, err := generateOne(raw, "vehicle", spec.Scale, spec.Decimate)
		if err != nil {
			return nil, err
		}
		if err := add(doc); err != nil {
			return nil, err
		}
	}
	registry := map[string]any{
		"schemaVersion": "battlebit.model-registry/v1",
		"models":        entries,
	}
	regBytes, err := marshalAny(registry)
	if err != nil {
		return nil, err
	}
	files["registry.json"] = regBytes
	return files, nil
}

func marshalAny(v any) ([]byte, error) {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}
