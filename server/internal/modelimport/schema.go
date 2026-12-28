// Package modelimport defines the project-owned JSON model schema and the
// offline import / shape / manifest validation pipeline.
//
// The package never reads original game files. It consumes either a synthetic
// fixture or an intermediate JSON document produced offline by a local unpack
// adapter; the final artifacts are validated model JSON plus a manifest.
package modelimport

import (
	"bytes"
	"encoding/json"
)

const (
	// ModelSchemaVersion is the schema version for shaped model documents.
	ModelSchemaVersion = "battlebit.model/v1"
	// RawSchemaVersion is the schema version for intermediate unpacked docs.
	RawSchemaVersion = "battlebit.raw-unpack/v1"
	// ManifestSchemaVersion is the schema version for model manifests.
	ManifestSchemaVersion = "battlebit.model-manifest/v1"
)

// Vec3 is a 3-component vector.
type Vec3 [3]float64

// Vec2 is a 2-component vector (UV).
type Vec2 [2]float64

// Quat is a quaternion in [x, y, z, w] order.
type Quat [4]float64

// Model is the project-owned JSON model document.
type Model struct {
	SchemaVersion string       `json:"schemaVersion"`
	Name          string       `json:"name"`
	Type          string       `json:"type"`
	Metadata      Metadata     `json:"metadata"`
	Nodes         []Node       `json:"nodes"`
	Meshes        []Mesh       `json:"meshes"`
	Materials     []Material   `json:"materials"`
	Skeleton      *Skeleton    `json:"skeleton,omitempty"`
	Animations    []Animation  `json:"animations,omitempty"`
	LODs          []LOD        `json:"lods,omitempty"`
	Attachments   []Attachment `json:"attachments,omitempty"`
	Bounds        Bounds       `json:"bounds"`
}

// Metadata carries non-geometry model information and usage hints.
type Metadata struct {
	Description    string   `json:"description,omitempty"`
	Tags           []string `json:"tags,omitempty"`
	UsedAnimations []string `json:"usedAnimations,omitempty"`
}

// Node is a named scene node. Parent is -1 for roots.
type Node struct {
	Name   string `json:"name"`
	Parent int    `json:"parent"`
}

// Mesh stores indexed triangle geometry, optional skin weights and a material index.
type Mesh struct {
	Name      string    `json:"name"`
	Node      int       `json:"node"`
	Positions []Vec3    `json:"positions"`
	Normals   []Vec3    `json:"normals"`
	UVs       []Vec2    `json:"uvs"`
	Indices   []uint32  `json:"indices"`
	Material  int       `json:"material"`
	Skin      *MeshSkin `json:"skin,omitempty"`
}

// MeshSkin stores up to four joint influences per vertex.
type MeshSkin struct {
	Joints  [][4]uint16  `json:"joints"`
	Weights [][4]float32 `json:"weights"`
}

// Material is a simplified material slot. Textures must use procedural:// or
// cc0:// URIs; original game texture references are rejected.
type Material struct {
	Name            string       `json:"name"`
	BaseColorFactor [4]float64   `json:"baseColorFactor"`
	MetallicFactor  float64      `json:"metallicFactor"`
	RoughnessFactor float64      `json:"roughnessFactor"`
	Textures        []TextureRef `json:"textures,omitempty"`
}

// TextureRef is a material texture slot reference.
type TextureRef struct {
	Slot string `json:"slot"`
	URI  string `json:"uri"`
}

// Skeleton is the single skeleton used by skinned meshes and animations.
type Skeleton struct {
	Name   string  `json:"name"`
	Joints []Joint `json:"joints"`
}

// Joint is a bone in the skeleton. Parent is -1 for the root.
type Joint struct {
	Name        string `json:"name"`
	Parent      int    `json:"parent"`
	Translation Vec3   `json:"translation"`
	Rotation    Quat   `json:"rotation"`
	Scale       Vec3   `json:"scale"`
}

// Animation is a keyframed joint animation.
type Animation struct {
	Name     string             `json:"name"`
	Duration float64            `json:"duration"`
	Channels []AnimationChannel `json:"channels"`
}

// AnimationChannel targets a joint property.
type AnimationChannel struct {
	Joint    int         `json:"joint"`
	Property string      `json:"property"`
	Times    []float64   `json:"times"`
	Values   [][]float64 `json:"values"`
}

// LOD groups mesh indices for a level of detail.
type LOD struct {
	Level       int     `json:"level"`
	ScreenRatio float64 `json:"screenRatio"`
	Meshes      []int   `json:"meshes"`
}

// Attachment is an optional add-on bound to a node.
type Attachment struct {
	Name string `json:"name"`
	Node int    `json:"node"`
	Kind string `json:"kind"`
	Used bool   `json:"used"`
}

// Bounds is the axis-aligned bounding box of the model.
type Bounds struct {
	Min Vec3 `json:"min"`
	Max Vec3 `json:"max"`
}

// RawModel is the intermediate unpacked document accepted by ConvertRaw.
// It mirrors Model geometry but permits original texture URIs until shaping.
type RawModel struct {
	SchemaVersion string       `json:"schemaVersion"`
	Name          string       `json:"name"`
	Type          string       `json:"type"`
	SourceKind    string       `json:"sourceKind"`
	GameVersion   string       `json:"gameVersion"`
	Metadata      Metadata     `json:"metadata"`
	Nodes         []Node       `json:"nodes"`
	Meshes        []Mesh       `json:"meshes"`
	Materials     []Material   `json:"materials"`
	Skeleton      *Skeleton    `json:"skeleton,omitempty"`
	Animations    []Animation  `json:"animations,omitempty"`
	LODs          []LOD        `json:"lods,omitempty"`
	Attachments   []Attachment `json:"attachments,omitempty"`
}

// Source describes where a model came from.
type Source struct {
	Kind        string `json:"kind"`
	GameVersion string `json:"gameVersion"`
	InputName   string `json:"inputName,omitempty"`
	InputSHA256 string `json:"inputSha256,omitempty"`
}

// ModelRef identifies the shaped model artifact.
type ModelRef struct {
	Name          string `json:"name"`
	Type          string `json:"type"`
	File          string `json:"file"`
	SHA256        string `json:"sha256"`
	SchemaVersion string `json:"schemaVersion"`
	Vertices      int    `json:"vertices"`
	Triangles     int    `json:"triangles"`
	LODs          int    `json:"lodCount,omitempty"`
}

// Change records one applied transform or processing step.
type Change struct {
	Rule    string `json:"rule"`
	Summary string `json:"summary"`
}

// Compliance records the raw-asset boundary for the artifact.
type Compliance struct {
	RawGameAssetsIncluded bool   `json:"rawGameAssetsIncluded"`
	RiskNotice            string `json:"riskNotice,omitempty"`
}

// Manifest records source, game version, changes and artifact hashes.
type Manifest struct {
	SchemaVersion string     `json:"schemaVersion"`
	Source        Source     `json:"source"`
	Model         ModelRef   `json:"model"`
	Changes       []Change   `json:"changes"`
	Compliance    Compliance `json:"compliance"`
}

// MarshalIndented encodes v as indented JSON with a trailing newline and without
// HTML escaping (so arrows and comparisons stay readable).
func MarshalIndented(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
