package modelimport

import (
	"fmt"
	"strings"
)

// ConvertRaw converts an intermediate unpacked document into a model document.
// Original texture references may still be present on the returned model; shape
// rules must strip or replace them before validation.
func ConvertRaw(raw RawModel) (*Model, error) {
	if raw.SchemaVersion != RawSchemaVersion {
		return nil, fmt.Errorf("raw schemaVersion = %q, want %q", raw.SchemaVersion, RawSchemaVersion)
	}
	if !validSourceKinds[raw.SourceKind] {
		return nil, fmt.Errorf("raw sourceKind = %q is not supported", raw.SourceKind)
	}
	if strings.TrimSpace(raw.GameVersion) == "" {
		return nil, fmt.Errorf("raw gameVersion is required")
	}
	m := &Model{
		SchemaVersion: ModelSchemaVersion,
		Name:          raw.Name,
		Type:          raw.Type,
		Metadata:      raw.Metadata,
		Nodes:         raw.Nodes,
		Meshes:        raw.Meshes,
		Materials:     raw.Materials,
		Skeleton:      raw.Skeleton,
		Animations:    raw.Animations,
		LODs:          raw.LODs,
		Attachments:   raw.Attachments,
	}
	m.Bounds = ComputeBounds(m.Meshes)
	if err := validateModel(m, true); err != nil {
		return nil, fmt.Errorf("invalid raw document: %w", err)
	}
	return m, nil
}

// ComputeBounds returns the axis-aligned bounds covering all mesh positions.
func ComputeBounds(meshes []Mesh) Bounds {
	var hasPoint bool
	var min, max Vec3
	for _, mesh := range meshes {
		for _, p := range mesh.Positions {
			if !hasPoint {
				min, max, hasPoint = p, p, true
				continue
			}
			for i := 0; i < 3; i++ {
				if p[i] < min[i] {
					min[i] = p[i]
				}
				if p[i] > max[i] {
					max[i] = p[i]
				}
			}
		}
	}
	return Bounds{Min: min, Max: max}
}

// ModelStats counts total vertices and triangles.
func ModelStats(m *Model) (vertices, triangles int) {
	if m == nil {
		return 0, 0
	}
	for _, mesh := range m.Meshes {
		vertices += len(mesh.Positions)
		triangles += len(mesh.Indices) / 3
	}
	return vertices, triangles
}
