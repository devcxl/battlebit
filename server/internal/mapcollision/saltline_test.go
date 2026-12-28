package mapcollision

import (
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

func loadSaltlineWorld(t *testing.T) *World {
	t.Helper()
	path := filepath.Join("..", "..", "..", "shared", "maps", "saltline-2km", "baked", "collision.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read saltline collision package: %v", err)
	}
	w, err := LoadCollision(data)
	if err != nil {
		t.Fatalf("load saltline collision package: %v", err)
	}
	return w
}

func TestSaltlineWorldCollisionAndMetadata(t *testing.T) {
	w := loadSaltlineWorld(t)
	if w.MapID() != "saltline-2km" {
		t.Errorf("mapId = %q, want saltline-2km", w.MapID())
	}
	if w.Size() != 2048 || w.PlayableSize() != 1536 {
		t.Errorf("sizes = terrain %v playable %v, want 2048/1536", w.Size(), w.PlayableSize())
	}
	if w.CellSize() != 8 {
		t.Errorf("cellSize = %v, want 8", w.CellSize())
	}
	if len(w.Boxes()) < 100 {
		t.Fatalf("boxes = %d, want a complete 2km prefab set", len(w.Boxes()))
	}
	destructible := 0
	for _, b := range w.Boxes() {
		if b.Destructible {
			destructible++
		}
		if b.Min[0] < -1024 || b.Max[0] > 1024 || b.Min[2] < -1024 || b.Max[2] > 1024 {
			t.Errorf("box %s exceeds terrain bounds: %v..%v", b.ID, b.Min, b.Max)
		}
	}
	if destructible == 0 {
		t.Error("saltline map has no destructible boxes")
	}

	// Heightfield bilinear sampling on hills terrain.
	hCenter := w.HeightAt(0, 0)
	if math.IsNaN(hCenter) || math.IsInf(hCenter, 0) {
		t.Fatalf("invalid center height %v", hCenter)
	}
	// At exact sample (-1024 + 20, -1024 + 20) bilinear returns heights[10*1025+10].
	box := w.Bounds()
	if box.Min[0] != -1024 || box.Max[0] != 1024 || box.Min[2] != -1024 || box.Max[2] != 1024 {
		t.Errorf("bounds XZ = %v..%v, want +/-1024 square", box.Min, box.Max)
	}

	known, ok := w.Box("blue-base-warehouse/wall-north")
	if !ok {
		t.Fatal("missing blue-base-warehouse/wall-north")
	}
	mid := mapbake.Vec3{
		(known.Min[0] + known.Max[0]) / 2,
		(known.Min[1] + known.Max[1]) / 2,
		(known.Min[2] + known.Max[2]) / 2,
	}
	queryMin := mapbake.Vec3{mid[0] - 0.1, mid[1] - 0.1, mid[2] - 0.1}
	queryMax := mapbake.Vec3{mid[0] + 0.1, mid[1] + 0.1, mid[2] + 0.1}
	found := w.QueryBoxes(queryMin, queryMax)
	matched := false
	for _, b := range found {
		if b.ID == known.ID {
			matched = true
		}
	}
	if !matched {
		t.Errorf("QueryBoxes at warehouse wall center missed %s; got %d boxes", known.ID, len(found))
	}

	// Downward ray hits the warehouse roof before terrain.
	roof, ok := w.Box("blue-base-warehouse/roof")
	if !ok {
		t.Fatal("missing blue-base-warehouse/roof")
	}
	roofMidX := (roof.Min[0] + roof.Max[0]) / 2
	roofMidZ := (roof.Min[2] + roof.Max[2]) / 2
	hit, ok := w.Raycast(
		mapbake.Vec3{roofMidX, roof.Max[1] + 50, roofMidZ},
		mapbake.Vec3{0, -1, 0},
		200,
	)
	if !ok || hit.Kind != "box" || hit.BoxID != roof.ID {
		t.Errorf("downward roof ray = %+v ok=%v, want %s", hit, ok, roof.ID)
	}

	// Terrain ray ignores boxes by targeting open ground far from prefab clusters.
	openX, openZ := 0.0, -700.0
	groundH := w.HeightAt(openX, openZ)
	hit, ok = w.Raycast(
		mapbake.Vec3{openX, groundH + 60, openZ},
		mapbake.Vec3{0, -1, 0},
		200,
	)
	if !ok || hit.Kind != "terrain" || math.Abs(hit.Point[1]-groundH) > 0.5 {
		t.Errorf("terrain ray = %+v ok=%v, expected y~%v", hit, ok, groundH)
	}

	cps := w.ControlPoints()
	if len(cps) != 5 {
		t.Fatalf("control points = %d, want 5", len(cps))
	}
	owners := map[string]string{}
	for _, cp := range cps {
		if cp.Name == "" || cp.Radius <= 0 {
			t.Errorf("incomplete control point %+v", cp)
		}
		if math.Abs(cp.Position[0]) > 768 || math.Abs(cp.Position[2]) > 768 {
			t.Errorf("control point %s outside playable area: %v", cp.ID, cp.Position)
		}
		owners[cp.ID] = cp.InitialOwner
	}
	if owners["A"] != "blue" || owners["E"] != "red" || owners["B"] != "neutral" {
		t.Errorf("initial owners = %+v", owners)
	}

	zones := w.SpawnZones()
	if len(zones) != 2 {
		t.Fatalf("spawn zones = %d, want 2", len(zones))
	}
	teams := map[string]int{}
	for _, z := range zones {
		teams[z.Team] = len(z.Points)
		if len(z.Points) < 4 {
			t.Errorf("spawn zone %s has %d points", z.ID, len(z.Points))
		}
		if math.Abs(z.Min[0]) > 768 || math.Abs(z.Max[0]) > 768 {
			t.Errorf("spawn zone %s outside playable X range: %v..%v", z.ID, z.Min, z.Max)
		}
	}
	if teams["blue"] == 0 || teams["red"] == 0 {
		t.Errorf("spawn zone teams = %+v", teams)
	}

	vehicles := w.VehicleSpawns()
	if len(vehicles) != 8 {
		t.Fatalf("vehicle spawns = %d, want 8", len(vehicles))
	}
	kinds := map[string]int{}
	teamsByVehicle := map[string]map[string]bool{}
	for _, vs := range vehicles {
		kinds[vs.Vehicle]++
		if teamsByVehicle[vs.Vehicle] == nil {
			teamsByVehicle[vs.Vehicle] = map[string]bool{}
		}
		teamsByVehicle[vs.Vehicle][vs.Team] = true
		if vs.CooldownSeconds <= 0 {
			t.Errorf("vehicle spawn %s cooldown = %d", vs.ID, vs.CooldownSeconds)
		}
	}
	for _, kind := range []string{"apc", "truck", "helicopter"} {
		if kinds[kind] < 2 {
			t.Errorf("vehicle kind %s count = %d, want >=2", kind, kinds[kind])
		}
		if !teamsByVehicle[kind]["blue"] || !teamsByVehicle[kind]["red"] {
			t.Errorf("vehicle kind %s missing team spawn: %+v", kind, teamsByVehicle[kind])
		}
	}
}
