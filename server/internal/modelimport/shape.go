package modelimport

import (
	"fmt"
	"math"
	"sort"
	"strings"
)

// ShapeConfig controls the configurable model transform rules.
type ShapeConfig struct {
	Renames     RenameConfig     `json:"renames"`
	Simplify    SimplifyConfig   `json:"simplify"`
	Materials   MaterialConfig   `json:"materials"`
	Textures    TextureConfig    `json:"textures"`
	Proportions ProportionConfig `json:"proportions"`
	Animations  AnimationConfig  `json:"animations"`
	Attachments AttachmentConfig `json:"attachments"`
}

// RenameConfig renames nodes, skeleton joints and materials.
type RenameConfig struct {
	Nodes     map[string]string `json:"nodes"`
	Bones     map[string]string `json:"bones"`
	Materials map[string]string `json:"materials"`
}

// SimplifyConfig configures triangle reduction (decimation).
type SimplifyConfig struct {
	TriangleRatio float64 `json:"triangleRatio"`
	MinTriangles  int     `json:"minTriangles"`
	// Strategy selects the decimation algorithm: "uniform" (default, even
	// triangle sampling) or "cluster" (vertex clustering that preserves closed
	// low-poly silhouettes).
	Strategy string `json:"strategy,omitempty"`
}

// MaterialConfig simplifies material slots by remapping / merging materials.
type MaterialConfig struct {
	Remap map[string]string `json:"remap"`
}

// TextureConfig removes or replaces original texture references.
type TextureConfig struct {
	Policy        string            `json:"policy"`
	Replacements  map[string]string `json:"replacements"`
	KeepUnmatched bool              `json:"keepUnmatched"`
}

// ProportionConfig scales geometry (and joint translations) to alter proportions.
type ProportionConfig struct {
	Scale     []float64            `json:"scale"`
	NodeScale map[string][]float64 `json:"nodeScale"`
}

// AnimationConfig removes explicit, unused or non-kept animations.
type AnimationConfig struct {
	Remove       []string `json:"remove"`
	Keep         []string `json:"keep"`
	RemoveUnused bool     `json:"removeUnused"`
}

// AttachmentConfig removes explicit or unused attachments.
type AttachmentConfig struct {
	Remove       []string `json:"remove"`
	RemoveUnused bool     `json:"removeUnused"`
}

// Validate checks config invariants before applying a shape pass.
func (c ShapeConfig) Validate() error {
	if c.Simplify.TriangleRatio < 0 || c.Simplify.TriangleRatio > 1 {
		return fmt.Errorf("simplify.triangleRatio must be in (0, 1], got %v", c.Simplify.TriangleRatio)
	}
	if c.Simplify.MinTriangles < 0 {
		return fmt.Errorf("simplify.minTriangles must be >= 0")
	}
	if c.Simplify.Strategy != "" && c.Simplify.Strategy != "uniform" && c.Simplify.Strategy != "cluster" && c.Simplify.Strategy != "collapse" {
		return fmt.Errorf("simplify.strategy = %q, want uniform, cluster, collapse or empty", c.Simplify.Strategy)
	}
	if len(c.Proportions.Scale) != 0 {
		if err := validateScale3(c.Proportions.Scale); err != nil {
			return fmt.Errorf("proportions.scale: %w", err)
		}
	}
	for name, scale := range c.Proportions.NodeScale {
		if err := validateScale3(scale); err != nil {
			return fmt.Errorf("proportions.nodeScale[%q]: %w", name, err)
		}
	}
	policy := strings.ToLower(c.Textures.Policy)
	if policy != "" && policy != "strip" && policy != "replace" {
		return fmt.Errorf("textures.policy = %q, want strip, replace or empty", c.Textures.Policy)
	}
	for from, to := range c.Textures.Replacements {
		if strings.TrimSpace(from) == "" || strings.TrimSpace(to) == "" {
			return fmt.Errorf("textures.replacements contains empty mapping")
		}
		if !IsAllowedTextureURI(to) {
			return fmt.Errorf("textures.replacements[%q] target %q must use procedural:// or cc0://", from, to)
		}
	}
	for _, m := range c.Renames.Nodes {
		if strings.TrimSpace(m) == "" {
			return fmt.Errorf("renames.nodes contains empty target")
		}
	}
	for _, m := range c.Renames.Bones {
		if strings.TrimSpace(m) == "" {
			return fmt.Errorf("renames.bones contains empty target")
		}
	}
	for _, m := range c.Renames.Materials {
		if strings.TrimSpace(m) == "" {
			return fmt.Errorf("renames.materials contains empty target")
		}
	}
	for old, target := range c.Materials.Remap {
		if strings.TrimSpace(old) == "" || strings.TrimSpace(target) == "" {
			return fmt.Errorf("materials.remap contains empty mapping")
		}
	}
	return nil
}

func validateScale3(scale []float64) error {
	if len(scale) != 3 {
		return fmt.Errorf("scale must have 3 components, got %d", len(scale))
	}
	for _, s := range scale {
		if !isFinite(s) || s <= 0 {
			return fmt.Errorf("scale components must be finite and > 0")
		}
	}
	return nil
}

// ApplyShape mutates the model according to cfg and returns a record of every
// applied change. The model is validated at the end.
func ApplyShape(m *Model, cfg ShapeConfig) ([]Change, error) {
	if m == nil {
		return nil, fmt.Errorf("model is nil")
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	var changes []Change
	add := func(rule, summary string) {
		changes = append(changes, Change{Rule: rule, Summary: summary})
	}

	// 1. Renames: nodes, bones, materials.
	for _, old := range sortedKeys(cfg.Renames.Nodes) {
		newName := cfg.Renames.Nodes[old]
		found := false
		for i := range m.Nodes {
			if m.Nodes[i].Name == old {
				m.Nodes[i].Name = newName
				found = true
			}
		}
		if found {
			add("rename_node", fmt.Sprintf("%s -> %s", old, newName))
		}
	}
	for _, old := range sortedKeys(cfg.Renames.Bones) {
		newName := cfg.Renames.Bones[old]
		found := false
		if m.Skeleton != nil {
			for i := range m.Skeleton.Joints {
				if m.Skeleton.Joints[i].Name == old {
					m.Skeleton.Joints[i].Name = newName
					found = true
				}
			}
		}
		if found {
			add("rename_bone", fmt.Sprintf("%s -> %s", old, newName))
		}
	}
	for _, old := range sortedKeys(cfg.Renames.Materials) {
		newName := cfg.Renames.Materials[old]
		found := false
		for i := range m.Materials {
			if m.Materials[i].Name == old {
				m.Materials[i].Name = newName
				found = true
			}
		}
		if found {
			add("rename_material", fmt.Sprintf("%s -> %s", old, newName))
		}
	}

	// 2. Material slot simplification: remap/merge and drop unused slots.
	simplifyChanges, err := simplifyMaterials(m, cfg.Materials)
	if err != nil {
		return nil, err
	}
	changes = append(changes, simplifyChanges...)

	// 3. Texture handling.
	textureChanges, err := applyTexturePolicy(m, cfg.Textures)
	if err != nil {
		return nil, err
	}
	changes = append(changes, textureChanges...)

	// 4. Proportion adjustments.
	proportionChanged, err := applyProportions(m, cfg.Proportions)
	if err != nil {
		return nil, err
	}
	if proportionChanged {
		summary := fmt.Sprintf("global scale=%v", cfg.Proportions.Scale)
		if len(cfg.Proportions.Scale) == 0 {
			summary = "node scale overrides"
		} else if len(cfg.Proportions.NodeScale) > 0 {
			summary += fmt.Sprintf(", %d node overrides", len(cfg.Proportions.NodeScale))
		}
		add("adjust_proportions", summary)
	}

	// 5. Decimation.
	if cfg.Simplify.TriangleRatio > 0 && cfg.Simplify.TriangleRatio < 1 {
		minTri := cfg.Simplify.MinTriangles
		if minTri == 0 {
			minTri = 1
		}
		strategy := cfg.Simplify.Strategy
		if strategy == "" {
			strategy = "uniform"
		}
		for i := range m.Meshes {
			before := len(m.Meshes[i].Indices) / 3
			var after int
			switch strategy {
			case "cluster":
				after = decimateMeshCluster(&m.Meshes[i], cfg.Simplify.TriangleRatio, minTri)
			case "collapse":
				after = decimateMeshCollapse(&m.Meshes[i], cfg.Simplify.TriangleRatio, minTri)
			default:
				after = decimateMesh(&m.Meshes[i], cfg.Simplify.TriangleRatio, minTri)
			}
			if after < before {
				if strategy == "uniform" {
					add("decimate", fmt.Sprintf("mesh %s: %d -> %d triangles (ratio %.3f)", m.Meshes[i].Name, before, after, cfg.Simplify.TriangleRatio))
				} else {
					add("decimate", fmt.Sprintf("mesh %s: %d -> %d triangles (strategy %s, ratio %.3f)", m.Meshes[i].Name, before, after, strategy, cfg.Simplify.TriangleRatio))
				}
			}
		}
	}

	// 6. Remove unused / explicit animations.
	animChanges := filterAnimations(m, cfg.Animations)
	changes = append(changes, animChanges...)

	// 7. Remove unused / explicit attachments.
	attChanges := filterAttachments(m, cfg.Attachments)
	changes = append(changes, attChanges...)

	// 8. Recompute bounds and validate final document.
	m.Bounds = ComputeBounds(m.Meshes)
	if err := ValidateModel(m); err != nil {
		return nil, fmt.Errorf("shaped model failed validation: %w", err)
	}
	return changes, nil
}

func simplifyMaterials(m *Model, cfg MaterialConfig) ([]Change, error) {
	var changes []Change
	origCount := len(m.Materials)
	out := make([]Material, 0, len(m.Materials))
	indexByTarget := map[string]int{}
	indexByOld := make(map[int]int, len(m.Materials))
	merged := 0
	for i, mat := range m.Materials {
		target := mat.Name
		if to, ok := cfg.Remap[target]; ok {
			target = to
		}
		if target == "" {
			return nil, fmt.Errorf("material %q remapped to empty name", mat.Name)
		}
		if existing, ok := indexByTarget[target]; ok {
			out[existing].Textures = mergeTextures(out[existing].Textures, mat.Textures)
			indexByOld[i] = existing
			merged++
			continue
		}
		cp := mat
		cp.Name = target
		cp.Textures = append([]TextureRef(nil), mat.Textures...)
		indexByTarget[target] = len(out)
		indexByOld[i] = len(out)
		out = append(out, cp)
	}
	if merged > 0 {
		changes = append(changes, Change{Rule: "simplify_materials", Summary: fmt.Sprintf("merged %d material slots", merged)})
	}
	for i := range m.Meshes {
		oldIdx := m.Meshes[i].Material
		newIdx, ok := indexByOld[oldIdx]
		if !ok {
			return nil, fmt.Errorf("mesh %s references missing material %d", m.Meshes[i].Name, oldIdx)
		}
		m.Meshes[i].Material = newIdx
	}

	// Compact away material slots no longer referenced by any mesh.
	used := make([]bool, len(out))
	for _, mesh := range m.Meshes {
		if mesh.Material < 0 || mesh.Material >= len(out) {
			return nil, fmt.Errorf("mesh %s references invalid material %d", mesh.Name, mesh.Material)
		}
		used[mesh.Material] = true
	}
	remap := make([]int, len(out))
	compact := make([]Material, 0, len(out))
	dropped := 0
	for i, mat := range out {
		if used[i] {
			remap[i] = len(compact)
			compact = append(compact, mat)
		} else {
			remap[i] = -1
			dropped++
		}
	}
	if dropped > 0 {
		for i := range m.Meshes {
			m.Meshes[i].Material = remap[m.Meshes[i].Material]
		}
		changes = append(changes, Change{Rule: "simplify_materials", Summary: fmt.Sprintf("dropped %d unused material slots", dropped)})
	}
	if len(compact) == 0 {
		return nil, fmt.Errorf("material simplification left no materials (started with %d)", origCount)
	}
	m.Materials = compact
	return changes, nil
}

func mergeTextures(a, b []TextureRef) []TextureRef {
	out := append([]TextureRef(nil), a...)
	seen := map[string]bool{}
	for _, t := range out {
		seen[t.Slot+"\x00"+t.URI] = true
	}
	for _, t := range b {
		key := t.Slot + "\x00" + t.URI
		if !seen[key] {
			seen[key] = true
			out = append(out, t)
		}
	}
	return out
}

func applyTexturePolicy(m *Model, cfg TextureConfig) ([]Change, error) {
	policy := strings.ToLower(cfg.Policy)
	replaced, stripped := 0, 0
	for i := range m.Materials {
		var kept []TextureRef
		for _, tex := range m.Materials[i].Textures {
			switch policy {
			case "strip":
				stripped++
				continue
			case "replace":
				if to, ok := cfg.Replacements[tex.URI]; ok {
					tex.URI = to
					replaced++
					kept = append(kept, tex)
					continue
				}
				if IsAllowedTextureURI(tex.URI) {
					kept = append(kept, tex)
					continue
				}
				if cfg.KeepUnmatched {
					return nil, fmt.Errorf("material %s: unmatched original texture %q", m.Materials[i].Name, tex.URI)
				}
				stripped++
			default:
				// Empty policy: always strip non-project texture references.
				if IsAllowedTextureURI(tex.URI) {
					kept = append(kept, tex)
				} else {
					stripped++
				}
			}
		}
		m.Materials[i].Textures = kept
	}
	var changes []Change
	if replaced > 0 {
		changes = append(changes, Change{Rule: "replace_textures", Summary: fmt.Sprintf("replaced %d texture references", replaced)})
	}
	if stripped > 0 {
		changes = append(changes, Change{Rule: "strip_textures", Summary: fmt.Sprintf("removed %d original/unmatched texture references", stripped)})
	}
	return changes, nil
}

func applyProportions(m *Model, cfg ProportionConfig) (bool, error) {
	hasGlobal := len(cfg.Scale) == 3
	if !hasGlobal && len(cfg.NodeScale) == 0 {
		return false, nil
	}
	var global Vec3
	if hasGlobal {
		global = Vec3{cfg.Scale[0], cfg.Scale[1], cfg.Scale[2]}
	} else {
		global = Vec3{1, 1, 1}
	}
	nodeScale := map[string]Vec3{}
	for name, s := range cfg.NodeScale {
		if len(s) != 3 {
			return false, fmt.Errorf("nodeScale[%q] must have 3 components", name)
		}
		nodeScale[name] = Vec3{s[0], s[1], s[2]}
	}
	changed := false
	for i := range m.Meshes {
		scale := global
		if m.Meshes[i].Node >= 0 && m.Meshes[i].Node < len(m.Nodes) {
			nodeName := m.Nodes[m.Meshes[i].Node].Name
			if ns, ok := nodeScale[nodeName]; ok {
				scale = Vec3{global[0] * ns[0], global[1] * ns[1], global[2] * ns[2]}
			}
		}
		if isIdentityScale(scale) {
			continue
		}
		changed = true
		mesh := &m.Meshes[i]
		for vi := range mesh.Positions {
			mesh.Positions[vi][0] *= scale[0]
			mesh.Positions[vi][1] *= scale[1]
			mesh.Positions[vi][2] *= scale[2]
			n := mesh.Normals[vi]
			n = Vec3{n[0] / scale[0], n[1] / scale[1], n[2] / scale[2]}
			mesh.Normals[vi] = normalize3(n)
		}
	}
	if hasGlobal && !isIdentityScale(global) && m.Skeleton != nil {
		changed = true
		for i := range m.Skeleton.Joints {
			tr := &m.Skeleton.Joints[i].Translation
			tr[0] *= global[0]
			tr[1] *= global[1]
			tr[2] *= global[2]
		}
	}
	return changed, nil
}

func isIdentityScale(s Vec3) bool {
	return s == (Vec3{1, 1, 1})
}

// decimateMesh keeps an evenly spaced subset of triangles, then compacts the
// vertex attributes (positions/normals/uvs/skin). It returns the new triangle count.
func decimateMesh(mesh *Mesh, ratio float64, minTriangles int) int {
	triCount := len(mesh.Indices) / 3
	if triCount == 0 || ratio >= 1 {
		return triCount
	}
	target := int(math.Round(float64(triCount) * ratio))
	if target < minTriangles {
		target = minTriangles
	}
	if target >= triCount {
		return triCount
	}
	if target < 1 {
		target = 1
	}
	newIndices := make([]uint32, 0, target*3)
	remap := make(map[uint32]uint32, len(mesh.Positions))
	order := make([]uint32, 0, len(mesh.Positions))
	for k := 0; k < target; k++ {
		srcTri := k * triCount / target
		for c := 0; c < 3; c++ {
			oldIdx := mesh.Indices[srcTri*3+c]
			newIdx, ok := remap[oldIdx]
			if !ok {
				newIdx = uint32(len(order))
				remap[oldIdx] = newIdx
				order = append(order, oldIdx)
			}
			newIndices = append(newIndices, newIdx)
		}
	}
	newPositions := make([]Vec3, len(order))
	newNormals := make([]Vec3, len(order))
	newUVs := make([]Vec2, len(order))
	var newSkin *MeshSkin
	if mesh.Skin != nil {
		newSkin = &MeshSkin{
			Joints:  make([][4]uint16, len(order)),
			Weights: make([][4]float32, len(order)),
		}
	}
	for newIdx, oldIdx := range order {
		newPositions[newIdx] = mesh.Positions[oldIdx]
		newNormals[newIdx] = mesh.Normals[oldIdx]
		newUVs[newIdx] = mesh.UVs[oldIdx]
		if newSkin != nil {
			newSkin.Joints[newIdx] = mesh.Skin.Joints[oldIdx]
			newSkin.Weights[newIdx] = mesh.Skin.Weights[oldIdx]
		}
	}
	mesh.Positions = newPositions
	mesh.Normals = newNormals
	mesh.UVs = newUVs
	mesh.Indices = newIndices
	mesh.Skin = newSkin
	return target
}

// decimateMeshCollapse iteratively collapses the shortest triangle edge until
// the target triangle count is reached. It keeps the mesh watertight-ish and is
// well suited to low-poly project-generated models.
func decimateMeshCollapse(mesh *Mesh, ratio float64, minTriangles int) int {
	triCount := len(mesh.Indices) / 3
	if triCount == 0 || ratio >= 1 || len(mesh.Positions) == 0 {
		return triCount
	}
	target := int(math.Round(float64(triCount) * ratio))
	if target < minTriangles {
		target = minTriangles
	}
	if target >= triCount {
		return triCount
	}
	positions := append([]Vec3(nil), mesh.Positions...)
	normals := append([]Vec3(nil), mesh.Normals...)
	uvs := append([]Vec2(nil), mesh.UVs...)
	var skinJoints [][4]uint16
	var skinWeights [][4]float32
	if mesh.Skin != nil {
		skinJoints = append([][4]uint16(nil), mesh.Skin.Joints...)
		skinWeights = append([][4]float32(nil), mesh.Skin.Weights...)
	}
	indices := append([]uint32(nil), mesh.Indices...)
	for len(indices)/3 > target {
		bestLen2 := math.Inf(1)
		var bestA, bestB uint32
		found := false
		seen := map[[2]uint32]bool{}
		for t := 0; t+2 < len(indices); t += 3 {
			tri := [3]uint32{indices[t], indices[t+1], indices[t+2]}
			for e := 0; e < 3; e++ {
				a, b := tri[e], tri[(e+1)%3]
				if a == b {
					continue
				}
				if a > b {
					a, b = b, a
				}
				key := [2]uint32{a, b}
				if seen[key] {
					continue
				}
				seen[key] = true
				dx := positions[a][0] - positions[b][0]
				dy := positions[a][1] - positions[b][1]
				dz := positions[a][2] - positions[b][2]
				len2 := dx*dx + dy*dy + dz*dz
				if len2 < bestLen2-1e-12 || (math.Abs(len2-bestLen2) <= 1e-12 && (!found || a < bestA || (a == bestA && b < bestB))) {
					bestLen2 = len2
					bestA, bestB = a, b
					found = true
				}
			}
		}
		if !found {
			break
		}
		// Merge bestB into bestA (deterministic midpoint + averaged normal/uv).
		for axis := 0; axis < 3; axis++ {
			positions[bestA][axis] = (positions[bestA][axis] + positions[bestB][axis]) / 2
			normals[bestA][axis] = normals[bestA][axis] + normals[bestB][axis]
		}
		normals[bestA] = normalize3(normals[bestA])
		if vecLen3(normals[bestA]) == 0 {
			normals[bestA] = Vec3{0, 1, 0}
		}
		uvs[bestA] = Vec2{(uvs[bestA][0] + uvs[bestB][0]) / 2, (uvs[bestA][1] + uvs[bestB][1]) / 2}
		newIndices := indices[:0]
		for t := 0; t+2 < len(indices); t += 3 {
			a, b, c := indices[t], indices[t+1], indices[t+2]
			if a == bestB {
				a = bestA
			}
			if b == bestB {
				b = bestA
			}
			if c == bestB {
				c = bestA
			}
			if a == b || b == c || a == c {
				continue
			}
			newIndices = append(newIndices, a, b, c)
		}
		indices = newIndices
		if len(indices) < 3 {
			break
		}
	}
	// Compact away merged-away vertices and remap indices.
	used := make([]bool, len(positions))
	for _, idx := range indices {
		used[idx] = true
	}
	remap := make([]uint32, len(positions))
	newPositions := make([]Vec3, 0, len(positions))
	newNormals := make([]Vec3, 0, len(positions))
	newUVs := make([]Vec2, 0, len(positions))
	var newSkin *MeshSkin
	if mesh.Skin != nil {
		newSkin = &MeshSkin{}
	}
	for i, ok := range used {
		if !ok {
			continue
		}
		remap[i] = uint32(len(newPositions))
		newPositions = append(newPositions, positions[i])
		newNormals = append(newNormals, normals[i])
		newUVs = append(newUVs, uvs[i])
		if newSkin != nil {
			newSkin.Joints = append(newSkin.Joints, skinJoints[i])
			newSkin.Weights = append(newSkin.Weights, skinWeights[i])
		}
	}
	for i, idx := range indices {
		indices[i] = remap[idx]
	}
	if len(newPositions) < 3 || len(indices) < 3 {
		return triCount
	}
	mesh.Positions = newPositions
	mesh.Normals = newNormals
	mesh.UVs = newUVs
	mesh.Indices = indices
	mesh.Skin = newSkin
	return len(indices) / 3
}

// decimateMeshCluster reduces triangles by clustering vertices onto a grid,
// remapping indices and dropping degenerate triangles. This preserves a closed
// low-poly silhouette far better than uniform triangle dropping.
func decimateMeshCluster(mesh *Mesh, ratio float64, minTriangles int) int {
	triCount := len(mesh.Indices) / 3
	if triCount == 0 || ratio >= 1 || len(mesh.Positions) == 0 {
		return triCount
	}
	target := int(math.Round(float64(triCount) * ratio))
	if target < minTriangles {
		target = minTriangles
	}
	if target >= triCount {
		return triCount
	}
	// Bounding-box diagonal drives the search range for the grid cell size.
	min := mesh.Positions[0]
	max := mesh.Positions[0]
	for _, p := range mesh.Positions {
		for axis := 0; axis < 3; axis++ {
			if p[axis] < min[axis] {
				min[axis] = p[axis]
			}
			if p[axis] > max[axis] {
				max[axis] = p[axis]
			}
		}
	}
	diag := math.Sqrt(
		(max[0]-min[0])*(max[0]-min[0]) +
			(max[1]-min[1])*(max[1]-min[1]) +
			(max[2]-min[2])*(max[2]-min[2]),
	)
	if diag <= 0 {
		return triCount
	}
	var best *Mesh
	bestTriangles := triCount
	cell := diag * 0.002
	for step := 0; step < 160; step++ {
		candidate, tris := clusterMeshAtCell(mesh, min, cell)
		if tris > 0 && tris <= target && tris >= minTriangles {
			if best == nil || tris > bestTriangles {
				best = candidate
				bestTriangles = tris
			}
			// Found a candidate in range; smaller cells cannot get closer to
			// target without exceeding it, so continue a few steps to be sure.
			if tris > target-2 {
				break
			}
		}
		if tris > 0 && tris < bestTriangles && (best == nil || tris <= target) {
			best = candidate
			bestTriangles = tris
		}
		cell *= 1.08
		if cell > diag*2 {
			break
		}
	}
	if best == nil || bestTriangles <= 0 {
		return triCount
	}
	*mesh = *best
	return bestTriangles
}

func clusterMeshAtCell(mesh *Mesh, origin Vec3, cell float64) (*Mesh, int) {
	// Map quantized grid cells to new vertex indices.
	type bucket struct {
		position Vec3
		normal   Vec3
		uv       Vec2
		joints   [4]uint16
		weights  [4]float32
		count    float64
		hasSkin  bool
	}
	keyFor := func(p Vec3) [3]int64 {
		return [3]int64{
			int64(math.Floor((p[0] - origin[0]) / cell)),
			int64(math.Floor((p[1] - origin[1]) / cell)),
			int64(math.Floor((p[2] - origin[2]) / cell)),
		}
	}
	buckets := map[[3]int64]int{}
	list := make([]bucket, 0, len(mesh.Positions))
	remap := make([]uint32, len(mesh.Positions))
	for i, p := range mesh.Positions {
		key := keyFor(p)
		idx, ok := buckets[key]
		if !ok {
			idx = len(list)
			buckets[key] = idx
			b := bucket{
				position: Vec3{},
				normal:   Vec3{},
				uv:       Vec2{},
				hasSkin:  mesh.Skin != nil,
			}
			if mesh.Skin != nil {
				b.joints = mesh.Skin.Joints[i]
				b.weights = mesh.Skin.Weights[i]
			}
			list = append(list, b)
		}
		b := &list[idx]
		for axis := 0; axis < 3; axis++ {
			b.position[axis] += p[axis]
			b.normal[axis] += mesh.Normals[i][axis]
		}
		b.uv[0] += mesh.UVs[i][0]
		b.uv[1] += mesh.UVs[i][1]
		b.count++
		remap[i] = uint32(idx)
	}
	if len(list) < 3 {
		return nil, 0
	}
	positions := make([]Vec3, len(list))
	normals := make([]Vec3, len(list))
	uvs := make([]Vec2, len(list))
	var skin *MeshSkin
	if mesh.Skin != nil {
		skin = &MeshSkin{
			Joints:  make([][4]uint16, len(list)),
			Weights: make([][4]float32, len(list)),
		}
	}
	for i := range list {
		b := &list[i]
		inv := 1 / b.count
		for axis := 0; axis < 3; axis++ {
			positions[i][axis] = b.position[axis] * inv
			normals[i][axis] = b.normal[axis] * inv
		}
		normals[i] = normalize3(normals[i])
		if vecLen3(normals[i]) == 0 {
			normals[i] = Vec3{0, 1, 0}
		}
		uvs[i] = Vec2{b.uv[0] * inv, b.uv[1] * inv}
		if skin != nil {
			skin.Joints[i] = b.joints
			skin.Weights[i] = b.weights
		}
	}
	indices := make([]uint32, 0, len(mesh.Indices))
	for t := 0; t+2 < len(mesh.Indices); t += 3 {
		a, b, c := remap[mesh.Indices[t]], remap[mesh.Indices[t+1]], remap[mesh.Indices[t+2]]
		if a == b || b == c || a == c {
			continue
		}
		indices = append(indices, a, b, c)
	}
	if len(indices) < 3 {
		return nil, 0
	}
	// Compact away unused clustered vertices.
	used := make([]bool, len(positions))
	for _, idx := range indices {
		used[idx] = true
	}
	compact := make([]int, len(positions))
	newPositions := make([]Vec3, 0, len(positions))
	newNormals := make([]Vec3, 0, len(positions))
	newUVs := make([]Vec2, 0, len(positions))
	var newSkin *MeshSkin
	if skin != nil {
		newSkin = &MeshSkin{}
	}
	for i, ok := range used {
		if !ok {
			continue
		}
		compact[i] = len(newPositions)
		newPositions = append(newPositions, positions[i])
		newNormals = append(newNormals, normals[i])
		newUVs = append(newUVs, uvs[i])
		if newSkin != nil && skin != nil {
			newSkin.Joints = append(newSkin.Joints, skin.Joints[i])
			newSkin.Weights = append(newSkin.Weights, skin.Weights[i])
		}
	}
	for i, idx := range indices {
		indices[i] = uint32(compact[idx])
	}
	out := &Mesh{
		Name:      mesh.Name,
		Node:      mesh.Node,
		Positions: newPositions,
		Normals:   newNormals,
		UVs:       newUVs,
		Indices:   indices,
		Material:  mesh.Material,
		Skin:      newSkin,
	}
	return out, len(indices) / 3
}

func filterAnimations(m *Model, cfg AnimationConfig) []Change {
	if len(cfg.Remove) == 0 && len(cfg.Keep) == 0 && !cfg.RemoveUnused {
		return nil
	}
	removeSet := stringSet(cfg.Remove)
	var keepSet map[string]bool
	if len(cfg.Keep) > 0 {
		keepSet = stringSet(cfg.Keep)
	}
	var usedSet map[string]bool
	if len(m.Metadata.UsedAnimations) > 0 {
		usedSet = stringSet(m.Metadata.UsedAnimations)
	}
	var changes []Change
	kept := make([]Animation, 0, len(m.Animations))
	keptNames := map[string]bool{}
	for _, anim := range m.Animations {
		drop := false
		if removeSet[anim.Name] {
			drop = true
		}
		if keepSet != nil && !keepSet[anim.Name] {
			drop = true
		}
		if cfg.RemoveUnused && usedSet != nil && !usedSet[anim.Name] {
			drop = true
		}
		if drop {
			changes = append(changes, Change{Rule: "remove_animation", Summary: "removed animation " + anim.Name})
			continue
		}
		kept = append(kept, anim)
		keptNames[anim.Name] = true
	}
	if len(changes) > 0 {
		m.Animations = kept
		if len(m.Metadata.UsedAnimations) > 0 {
			filtered := make([]string, 0, len(m.Metadata.UsedAnimations))
			for _, name := range m.Metadata.UsedAnimations {
				if keptNames[name] {
					filtered = append(filtered, name)
				}
			}
			m.Metadata.UsedAnimations = filtered
		}
	}
	return changes
}

func filterAttachments(m *Model, cfg AttachmentConfig) []Change {
	if len(cfg.Remove) == 0 && !cfg.RemoveUnused {
		return nil
	}
	removeSet := stringSet(cfg.Remove)
	var changes []Change
	kept := make([]Attachment, 0, len(m.Attachments))
	for _, a := range m.Attachments {
		if removeSet[a.Name] || (cfg.RemoveUnused && !a.Used) {
			changes = append(changes, Change{Rule: "remove_attachment", Summary: "removed attachment " + a.Name})
			continue
		}
		kept = append(kept, a)
	}
	if len(changes) > 0 {
		m.Attachments = kept
	}
	return changes
}

func stringSet(values []string) map[string]bool {
	set := make(map[string]bool, len(values))
	for _, v := range values {
		set[v] = true
	}
	return set
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// ImportAndShape is the full raw -> model -> shaped -> validated pipeline.
func ImportAndShape(raw RawModel, cfg ShapeConfig) (*Model, []Change, error) {
	m, err := ConvertRaw(raw)
	if err != nil {
		return nil, nil, err
	}
	changes, err := ApplyShape(m, cfg)
	if err != nil {
		return nil, nil, err
	}
	changes = append([]Change{{
		Rule:    "import_raw",
		Summary: fmt.Sprintf("converted %s document to %s", raw.SchemaVersion, ModelSchemaVersion),
	}}, changes...)
	return m, changes, nil
}
