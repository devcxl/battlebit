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

func quatVec(q modelimport.Quat) []float64 {
	return []float64{q[0], q[1], q[2], q[3]}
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

func buildShapeConfig(raw modelimport.RawModel, targetPrefix string, textureTargets map[string]string, scale [3]float64, ratio float64) modelimport.ShapeConfig {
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
		// Keep material partitions (primary/detail/accent/team) distinct so the
		// baked geometry can carry per-vertex colors/team masks. Unused slots are
		// still dropped by simplify_materials and recorded in the manifest.
		remap[renamed] = targetPrefix + "_" + renamed
	}
	textures := modelimport.TextureConfig{
		Policy:        "replace",
		Replacements:  textureTargets,
		KeepUnmatched: false,
	}
	anim := modelimport.AnimationConfig{}
	if len(raw.Animations) > 0 {
		anim.Keep = []string{"idle", "run", "fire", "hit", "downed", "death"}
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
	for _, m := range raw.Materials {
		slot := strings.TrimSuffix(strings.TrimPrefix(m.Name, "orig_"), "_mat")
		for _, t := range m.Textures {
			out[t.URI] = fmt.Sprintf("procedural://%s/%s_%s", modelType, id, slot)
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
	targetPrefix := fmt.Sprintf("mat_%s_%s", modelType, raw.Name)
	cfg := buildShapeConfig(raw, targetPrefix, textureTargets(raw, modelType, raw.Name), scale, ratio)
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
		doc, err := generateOne(raw, "weapon", [3]float64{1.0, y, 1.0}, 0.78)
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
