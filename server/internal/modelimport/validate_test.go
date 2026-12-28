package modelimport

import (
	"strings"
	"testing"
)

func TestValidateModelRejectsInvalidGeometry(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*Model)
		want   string
	}{
		{"schema version", func(m *Model) { m.SchemaVersion = "bad" }, "schemaVersion"},
		{"bad type", func(m *Model) { m.Type = "weird" }, "type"},
		{"duplicate node", func(m *Model) { m.Nodes[1].Name = m.Nodes[0].Name }, "duplicate name"},
		{"node cycle", func(m *Model) { m.Nodes[0].Parent = 1 }, "cycle"},
		{"index out of range", func(m *Model) { m.Meshes[0].Indices[0] = 99 }, "out of range"},
		{"normal length", func(m *Model) { m.Meshes[0].Normals = m.Meshes[0].Normals[1:] }, "normals"},
		{"zero normal", func(m *Model) { m.Meshes[0].Normals[0] = Vec3{} }, "zero"},
		{"material index", func(m *Model) { m.Meshes[0].Material = 42 }, "material"},
		{"skin weight sum", func(m *Model) { m.Meshes[0].Skin.Weights[0] = [4]float32{0.5, 0, 0, 0} }, "weights sum"},
		{"skin joint range", func(m *Model) { m.Meshes[0].Skin.Joints[0] = [4]uint16{99, 0, 0, 0} }, "joint index"},
		{"original texture", func(m *Model) {
			m.Materials[0].Textures = append(m.Materials[0].Textures, TextureRef{Slot: "baseColor", URI: "original://textures/x.png"})
		}, "disallowed uri"},
		{"animation joint", func(m *Model) { m.Animations[0].Channels[0].Joint = 99 }, "invalid joint"},
		{"animation width", func(m *Model) { m.Animations[0].Channels[0].Values[0] = []float64{0, 0} }, "width"},
		{"lod ordering", func(m *Model) { m.LODs[0].Level = 1; m.LODs[1].Level = 2 }, "start at level 0"},
		{"inverted bounds", func(m *Model) { m.Bounds.Min[0] = 100 }, "bounds.min"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, _ := fixtureModel(t)
			m = cloneModel(t, m)
			tc.mutate(m)
			err := ValidateModel(m)
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want substring %q", err, tc.want)
			}
		})
	}
}

func TestValidateModelValidFixture(t *testing.T) {
	m, _ := fixtureModel(t)
	if err := ValidateModel(m); err != nil {
		t.Fatalf("ValidateModel: %v", err)
	}
}

func TestConvertRawRejectsInvalidRaw(t *testing.T) {
	raw, _, _ := loadFixture(t)
	raw.SchemaVersion = "bad"
	if _, err := ConvertRaw(raw); err == nil {
		t.Fatal("expected schema error")
	}
	raw, _, _ = loadFixture(t)
	raw.SourceKind = "unknown"
	if _, err := ConvertRaw(raw); err == nil {
		t.Fatal("expected source kind error")
	}
	raw, _, _ = loadFixture(t)
	raw.Meshes[0].Indices[0] = 999
	if _, err := ConvertRaw(raw); err == nil {
		t.Fatal("expected geometry validation error")
	}
}
