package modelimport

import (
	"errors"
	"fmt"
	"math"
	"strings"
)

var validModelTypes = map[string]bool{
	"character": true,
	"weapon":    true,
	"vehicle":   true,
	"prop":      true,
}

var validAnimProperties = map[string]int{
	"translation": 3,
	"rotation":    4,
	"scale":       3,
}

var allowedTextureSchemes = []string{"procedural://", "cc0://"}

// ValidateModel checks a shaped model document against the schema rules.
func ValidateModel(m *Model) error {
	return validateModel(m, false)
}

func validateModel(m *Model, allowRawTextures bool) error {
	if m == nil {
		return errors.New("model is nil")
	}
	if m.SchemaVersion != ModelSchemaVersion {
		return fmt.Errorf("schemaVersion = %q, want %q", m.SchemaVersion, ModelSchemaVersion)
	}
	if strings.TrimSpace(m.Name) == "" {
		return errors.New("name is required")
	}
	if !validModelTypes[m.Type] {
		return fmt.Errorf("type = %q is not supported", m.Type)
	}
	if len(m.Meshes) == 0 {
		return errors.New("at least one mesh is required")
	}
	if len(m.Materials) == 0 {
		return errors.New("at least one material is required")
	}

	seenNodes := map[string]bool{}
	for i, n := range m.Nodes {
		if strings.TrimSpace(n.Name) == "" {
			return fmt.Errorf("node %d: name is required", i)
		}
		if seenNodes[n.Name] {
			return fmt.Errorf("node %d: duplicate name %q", i, n.Name)
		}
		seenNodes[n.Name] = true
		if n.Parent < -1 || n.Parent >= len(m.Nodes) || n.Parent == i {
			return fmt.Errorf("node %d: invalid parent %d", i, n.Parent)
		}
	}
	for i := range m.Nodes {
		if err := checkParentChain(i, func(idx int) int { return m.Nodes[idx].Parent }); err != nil {
			return fmt.Errorf("node %d: %w", i, err)
		}
	}

	seenMaterials := map[string]bool{}
	for i, mat := range m.Materials {
		if strings.TrimSpace(mat.Name) == "" {
			return fmt.Errorf("material %d: name is required", i)
		}
		if seenMaterials[mat.Name] {
			return fmt.Errorf("material %d: duplicate name %q", i, mat.Name)
		}
		seenMaterials[mat.Name] = true
		if err := validateFinite4(mat.BaseColorFactor[:]); err != nil {
			return fmt.Errorf("material %d (%s): %w", i, mat.Name, err)
		}
		if !isFinite(mat.MetallicFactor) || !isFinite(mat.RoughnessFactor) {
			return fmt.Errorf("material %d (%s): non-finite factor", i, mat.Name)
		}
		for j, tex := range mat.Textures {
			if strings.TrimSpace(tex.Slot) == "" {
				return fmt.Errorf("material %d (%s): texture %d slot is required", i, mat.Name, j)
			}
			if strings.TrimSpace(tex.URI) == "" {
				return fmt.Errorf("material %d (%s): texture %d uri is required", i, mat.Name, j)
			}
			if !allowRawTextures && !IsAllowedTextureURI(tex.URI) {
				return fmt.Errorf("material %d (%s): texture %d uses disallowed uri %q (only procedural:// or cc0://)", i, mat.Name, j, tex.URI)
			}
		}
	}

	var jointCount int
	if m.Skeleton != nil {
		if strings.TrimSpace(m.Skeleton.Name) == "" {
			return errors.New("skeleton name is required")
		}
		if len(m.Skeleton.Joints) == 0 {
			return errors.New("skeleton must contain at least one joint")
		}
		jointCount = len(m.Skeleton.Joints)
		seenJoints := map[string]bool{}
		for i, j := range m.Skeleton.Joints {
			if strings.TrimSpace(j.Name) == "" {
				return fmt.Errorf("joint %d: name is required", i)
			}
			if seenJoints[j.Name] {
				return fmt.Errorf("joint %d: duplicate name %q", i, j.Name)
			}
			seenJoints[j.Name] = true
			if j.Parent < -1 || j.Parent >= jointCount || j.Parent == i {
				return fmt.Errorf("joint %d: invalid parent %d", i, j.Parent)
			}
			if err := validateFinite3(j.Translation); err != nil {
				return fmt.Errorf("joint %d: translation: %w", i, err)
			}
			if err := validateFinite4(j.Rotation[:]); err != nil {
				return fmt.Errorf("joint %d: rotation: %w", i, err)
			}
			if err := validateFinite3(j.Scale); err != nil {
				return fmt.Errorf("joint %d: scale: %w", i, err)
			}
		}
		for i := range m.Skeleton.Joints {
			if err := checkParentChain(i, func(idx int) int { return m.Skeleton.Joints[idx].Parent }); err != nil {
				return fmt.Errorf("joint %d: %w", i, err)
			}
		}
	}

	seenMeshes := map[string]bool{}
	for i, mesh := range m.Meshes {
		if strings.TrimSpace(mesh.Name) == "" {
			return fmt.Errorf("mesh %d: name is required", i)
		}
		if seenMeshes[mesh.Name] {
			return fmt.Errorf("mesh %d: duplicate name %q", i, mesh.Name)
		}
		seenMeshes[mesh.Name] = true
		if mesh.Node < 0 || mesh.Node >= len(m.Nodes) {
			return fmt.Errorf("mesh %d (%s): invalid node %d", i, mesh.Name, mesh.Node)
		}
		if mesh.Material < 0 || mesh.Material >= len(m.Materials) {
			return fmt.Errorf("mesh %d (%s): invalid material %d", i, mesh.Name, mesh.Material)
		}
		nV := len(mesh.Positions)
		if nV < 3 {
			return fmt.Errorf("mesh %d (%s): need at least 3 vertices", i, mesh.Name)
		}
		if len(mesh.Normals) != nV {
			return fmt.Errorf("mesh %d (%s): normals=%d, want %d", i, mesh.Name, len(mesh.Normals), nV)
		}
		if len(mesh.UVs) != nV {
			return fmt.Errorf("mesh %d (%s): uvs=%d, want %d", i, mesh.Name, len(mesh.UVs), nV)
		}
		for vi, p := range mesh.Positions {
			if err := validateFinite3(p); err != nil {
				return fmt.Errorf("mesh %d (%s): position %d: %w", i, mesh.Name, vi, err)
			}
		}
		for vi, n := range mesh.Normals {
			if err := validateFinite3(n); err != nil {
				return fmt.Errorf("mesh %d (%s): normal %d: %w", i, mesh.Name, vi, err)
			}
			if vecLen3(n) == 0 {
				return fmt.Errorf("mesh %d (%s): normal %d is zero", i, mesh.Name, vi)
			}
		}
		for vi, uv := range mesh.UVs {
			if !isFinite(uv[0]) || !isFinite(uv[1]) {
				return fmt.Errorf("mesh %d (%s): uv %d is non-finite", i, mesh.Name, vi)
			}
		}
		if len(mesh.Indices) == 0 || len(mesh.Indices)%3 != 0 {
			return fmt.Errorf("mesh %d (%s): indices must be a non-empty multiple of 3", i, mesh.Name)
		}
		for ii, idx := range mesh.Indices {
			if int(idx) >= nV {
				return fmt.Errorf("mesh %d (%s): index %d out of range (%d >= %d)", i, mesh.Name, ii, idx, nV)
			}
		}
		if mesh.Skin != nil {
			if m.Skeleton == nil {
				return fmt.Errorf("mesh %d (%s): skin requires skeleton", i, mesh.Name)
			}
			if len(mesh.Skin.Joints) != nV || len(mesh.Skin.Weights) != nV {
				return fmt.Errorf("mesh %d (%s): skin arrays must match vertex count %d", i, mesh.Name, nV)
			}
			for vi := range mesh.Skin.Joints {
				sum := float64(0)
				for k := 0; k < 4; k++ {
					if int(mesh.Skin.Joints[vi][k]) >= jointCount {
						return fmt.Errorf("mesh %d (%s): vertex %d joint index %d out of range", i, mesh.Name, vi, mesh.Skin.Joints[vi][k])
					}
					w := float64(mesh.Skin.Weights[vi][k])
					if !isFinite(w) || w < 0 || w > 1.000001 {
						return fmt.Errorf("mesh %d (%s): vertex %d weight %d invalid", i, mesh.Name, vi, k)
					}
					sum += w
				}
				if len(mesh.Skin.Joints) > 0 && math.Abs(sum-1) > 1e-3 {
					return fmt.Errorf("mesh %d (%s): vertex %d weights sum to %.4f, want 1", i, mesh.Name, vi, sum)
				}
			}
		}
	}

	if err := validateAnimations(m.Animations, jointCount); err != nil {
		return err
	}
	if len(m.LODs) > 0 {
		seenLevels := map[int]bool{}
		prev := -1
		for i, lod := range m.LODs {
			if lod.Level < 0 || lod.Level <= prev {
				return fmt.Errorf("lod %d: levels must be strictly increasing and non-negative", i)
			}
			if seenLevels[lod.Level] {
				return fmt.Errorf("lod %d: duplicate level %d", i, lod.Level)
			}
			seenLevels[lod.Level] = true
			prev = lod.Level
			if !isFinite(lod.ScreenRatio) || lod.ScreenRatio <= 0 || lod.ScreenRatio > 1 {
				return fmt.Errorf("lod %d: screenRatio must be in (0, 1]", i)
			}
			if len(lod.Meshes) == 0 {
				return fmt.Errorf("lod %d: meshes is required", i)
			}
			for _, mi := range lod.Meshes {
				if mi < 0 || mi >= len(m.Meshes) {
					return fmt.Errorf("lod %d: invalid mesh index %d", i, mi)
				}
			}
		}
		if m.LODs[0].Level != 0 {
			return errors.New("lods must start at level 0")
		}
	}
	seenAttachments := map[string]bool{}
	for i, a := range m.Attachments {
		if strings.TrimSpace(a.Name) == "" {
			return fmt.Errorf("attachment %d: name is required", i)
		}
		if seenAttachments[a.Name] {
			return fmt.Errorf("attachment %d: duplicate name %q", i, a.Name)
		}
		seenAttachments[a.Name] = true
		if a.Node < 0 || a.Node >= len(m.Nodes) {
			return fmt.Errorf("attachment %d (%s): invalid node %d", i, a.Name, a.Node)
		}
		if strings.TrimSpace(a.Kind) == "" {
			return fmt.Errorf("attachment %d (%s): kind is required", i, a.Name)
		}
	}
	if err := validateFinite3(m.Bounds.Min); err != nil {
		return fmt.Errorf("bounds.min: %w", err)
	}
	if err := validateFinite3(m.Bounds.Max); err != nil {
		return fmt.Errorf("bounds.max: %w", err)
	}
	for i := 0; i < 3; i++ {
		if m.Bounds.Min[i] > m.Bounds.Max[i] {
			return fmt.Errorf("bounds.min[%d] > bounds.max[%d]", i, i)
		}
	}
	return nil
}

func validateAnimations(anims []Animation, jointCount int) error {
	seen := map[string]bool{}
	for i, a := range anims {
		if strings.TrimSpace(a.Name) == "" {
			return fmt.Errorf("animation %d: name is required", i)
		}
		if seen[a.Name] {
			return fmt.Errorf("animation %d: duplicate name %q", i, a.Name)
		}
		seen[a.Name] = true
		if !isFinite(a.Duration) || a.Duration <= 0 {
			return fmt.Errorf("animation %d (%s): duration must be > 0", i, a.Name)
		}
		if len(a.Channels) == 0 {
			return fmt.Errorf("animation %d (%s): channels is required", i, a.Name)
		}
		for ci, ch := range a.Channels {
			width, ok := validAnimProperties[ch.Property]
			if !ok {
				return fmt.Errorf("animation %d (%s) channel %d: unsupported property %q", i, a.Name, ci, ch.Property)
			}
			if ch.Joint < 0 || ch.Joint >= jointCount {
				return fmt.Errorf("animation %d (%s) channel %d: invalid joint %d", i, a.Name, ci, ch.Joint)
			}
			if len(ch.Times) == 0 || len(ch.Times) != len(ch.Values) {
				return fmt.Errorf("animation %d (%s) channel %d: times/values length mismatch", i, a.Name, ci)
			}
			prev := -1.0
			for k, t := range ch.Times {
				if !isFinite(t) || t < 0 || t > a.Duration+1e-9 || t < prev {
					return fmt.Errorf("animation %d (%s) channel %d: invalid time at key %d", i, a.Name, ci, k)
				}
				prev = t
				if len(ch.Values[k]) != width {
					return fmt.Errorf("animation %d (%s) channel %d: key %d value width=%d, want %d", i, a.Name, ci, k, len(ch.Values[k]), width)
				}
				for _, v := range ch.Values[k] {
					if !isFinite(v) {
						return fmt.Errorf("animation %d (%s) channel %d: key %d non-finite value", i, a.Name, ci, k)
					}
				}
			}
		}
	}
	return nil
}

// IsAllowedTextureURI reports whether a material texture URI is a project-owned
// procedural or CC0 reference.
func IsAllowedTextureURI(uri string) bool {
	for _, prefix := range allowedTextureSchemes {
		if strings.HasPrefix(uri, prefix) && len(uri) > len(prefix) {
			return true
		}
	}
	return false
}

func checkParentChain(start int, parent func(int) int) error {
	seen := map[int]bool{start: true}
	cur := start
	for {
		p := parent(cur)
		if p == -1 {
			return nil
		}
		if p < 0 {
			return fmt.Errorf("invalid parent %d", p)
		}
		if seen[p] {
			return errors.New("parent cycle detected")
		}
		seen[p] = true
		cur = p
	}
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func validateFinite3(v Vec3) error {
	for _, x := range v {
		if !isFinite(x) {
			return errors.New("non-finite value")
		}
	}
	return nil
}

func validateFinite4(v []float64) error {
	for _, x := range v {
		if !isFinite(x) {
			return errors.New("non-finite value")
		}
	}
	return nil
}

func vecLen3(v Vec3) float64 {
	return math.Sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2])
}

func normalize3(v Vec3) Vec3 {
	l := vecLen3(v)
	if l == 0 {
		return v
	}
	return Vec3{v[0] / l, v[1] / l, v[2] / l}
}
