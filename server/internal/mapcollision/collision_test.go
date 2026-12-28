package mapcollision

import (
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

func loadLegacyWorld(t *testing.T) *World {
	t.Helper()
	path := filepath.Join("..", "..", "..", "shared", "maps", "training-400m", "baked", "collision.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read legacy collision package: %v", err)
	}
	w, err := LoadCollision(data)
	if err != nil {
		t.Fatalf("load legacy collision package: %v", err)
	}
	return w
}

func syntheticWorld(t *testing.T, size, resolution float64, heights []float64, boxes []mapbake.StaticBox) *World {
	t.Helper()
	samples := int(math.Round(size/resolution)) + 1
	if len(heights) == 0 {
		heights = make([]float64, samples*samples)
	}
	if len(heights) != samples*samples {
		t.Fatalf("synthetic heights len %d, want %d", len(heights), samples*samples)
	}
	pkg := mapbake.CollisionPackage{
		FormatVersion: mapbake.FormatVersion,
		MapID:         "synthetic",
		Terrain: mapbake.BakedTerrain{
			Size:           size,
			Resolution:     resolution,
			SamplesPerSide: samples,
			Heights:        heights,
		},
		Bounds:       mapbake.Box3{Min: mapbake.Vec3{-size / 2, -100, -size / 2}, Max: mapbake.Vec3{size / 2, 100, size / 2}},
		PlayableSize: size,
		SpatialHash:  mapbake.SpatialHashInfo{CellSize: 8},
		StaticBoxes:  boxes,
	}
	pkg.ContentHash = mapbake.ContentHashOfCollisionPackage(pkg)
	w, err := NewWorld(pkg)
	if err != nil {
		t.Fatalf("NewWorld: %v", err)
	}
	return w
}

func box(id string, min, max mapbake.Vec3) mapbake.StaticBox {
	return mapbake.StaticBox{
		ID: id, InstanceID: id, PrefabID: "test", PartID: "body",
		Min: min, Max: max, Material: "concrete",
	}
}

func TestLegacyWorldLoadsAndQueries(t *testing.T) {
	w := loadLegacyWorld(t)
	if w.Size() != 400 {
		t.Errorf("size = %v, want 400", w.Size())
	}
	if w.CellSize() != 8 {
		t.Errorf("cellSize = %v, want 8", w.CellSize())
	}
	if got := len(w.Boxes()); got != 21 {
		t.Errorf("boxes = %d, want 21", got)
	}
	if h := w.HeightAt(-199, 199); math.Abs(h) > 1e-9 {
		t.Errorf("flat terrain height = %v, want 0", h)
	}

	crate, ok := w.Box("crate-1/body")
	if !ok {
		t.Fatal("missing crate-1/body")
	}
	if crate.Min != (mapbake.Vec3{-61.5, 0, -41.5}) || crate.Max != (mapbake.Vec3{-58.5, 1.5, -38.5}) {
		t.Errorf("crate bounds = %v..%v", crate.Min, crate.Max)
	}
	if !crate.Destructible || crate.HP != 150 || crate.Material != "wood" {
		t.Errorf("crate metadata = %+v", crate)
	}
	found := w.QueryBoxes(mapbake.Vec3{-60.5, 0, -40.5}, mapbake.Vec3{-59.5, 1, -39.5})
	if len(found) != 1 || found[0].ID != "crate-1/body" {
		t.Errorf("crate query = %+v", found)
	}
	if res := w.QueryBoxes(mapbake.Vec3{190, 0, 190}, mapbake.Vec3{195, 2, 195}); len(res) != 0 {
		t.Errorf("empty region query = %+v", res)
	}
	// Destructible boxes: center-cover-1 + 4 crates.
	destructible := 0
	for _, b := range w.Boxes() {
		if b.Destructible {
			destructible++
		}
	}
	if destructible != 5 {
		t.Errorf("destructible boxes = %d, want 5", destructible)
	}
}

func TestHeightAtBilinear(t *testing.T) {
	// size 4, res 2 -> 3x3 heights, height(ix,iz) = ix + 3*iz.
	heights := []float64{0, 1, 2, 3, 4, 5, 6, 7, 8}
	w := syntheticWorld(t, 4, 2, heights, nil)
	cases := []struct {
		x, z, want float64
	}{
		{-2, -2, 0},
		{0, 0, 4},
		{-1, -1, 2},
		{1, 1, 6},
		{-1.5, 0.5, 4},  // fx=0.25,fz=0.25 -> bilinear
		{-100, -100, 0}, // clamped
		{100, 100, 8},   // clamped
	}
	for _, c := range cases {
		if got := w.HeightAt(c.x, c.z); math.Abs(got-c.want) > 1e-9 {
			t.Errorf("HeightAt(%v,%v) = %v, want %v", c.x, c.z, got, c.want)
		}
	}
}

func TestRaycastFlatTerrainAndBoxes(t *testing.T) {
	w := loadLegacyWorld(t)

	// Straight down onto flat terrain.
	hit, ok := w.Raycast(mapbake.Vec3{0, 5, 10}, mapbake.Vec3{0, -1, 0}, 10)
	if !ok || hit.Kind != "terrain" || math.Abs(hit.T-5) > 1e-9 || math.Abs(hit.Point[1]) > 1e-9 {
		t.Errorf("terrain ray = %+v ok=%v", hit, ok)
	}
	// Horizontal ray above ground misses within 5m.
	if _, ok := w.Raycast(mapbake.Vec3{-10, 1, 0}, mapbake.Vec3{1, 0, 0}, 5); ok {
		t.Error("expected no hit within 5m")
	}
	// Same ray hits center-cover-1 at x=-4 (t=6).
	hit, ok = w.Raycast(mapbake.Vec3{-10, 1, 0}, mapbake.Vec3{1, 0, 0}, 8)
	if !ok || hit.Kind != "box" || hit.BoxID != "center-cover-1/body" || math.Abs(hit.T-6) > 1e-9 {
		t.Errorf("box ray = %+v ok=%v", hit, ok)
	}
	// Downward ray hits box top (y=2) before terrain.
	hit, ok = w.Raycast(mapbake.Vec3{0, 10, 0}, mapbake.Vec3{0, -1, 0}, 20)
	if !ok || hit.Kind != "box" || hit.BoxID != "center-cover-1/body" || math.Abs(hit.T-8) > 1e-9 {
		t.Errorf("top-down box ray = %+v ok=%v", hit, ok)
	}
	// Downward ray onto north wall top (y=4).
	hit, ok = w.Raycast(mapbake.Vec3{0, 10, 99}, mapbake.Vec3{0, -1, 0}, 20)
	if !ok || hit.Kind != "box" || hit.BoxID != "north-wall/body" || math.Abs(hit.T-6) > 1e-9 {
		t.Errorf("north wall ray = %+v ok=%v", hit, ok)
	}
	// Too short (terrain is 5m below, box top is 3m below).
	if _, ok := w.Raycast(mapbake.Vec3{0, 5, 0}, mapbake.Vec3{0, -1, 0}, 2.5); ok {
		t.Error("expected no hit with maxDist 2.5")
	}
	// Origin below terrain is immediate hit.
	hit, ok = w.Raycast(mapbake.Vec3{0, -1, 0}, mapbake.Vec3{0, 1, 0}, 5)
	if !ok || hit.Kind != "terrain" || hit.T != 0 {
		t.Errorf("below-terrain ray = %+v ok=%v", hit, ok)
	}
}

func TestRaycastParameterizedLargeMap(t *testing.T) {
	size := 1024.0
	b := box("far/body", mapbake.Vec3{500, 0, -2}, mapbake.Vec3{502, 3, 2})
	w := syntheticWorld(t, size, 2, nil, []mapbake.StaticBox{b})

	if w.Size() != 1024 {
		t.Fatalf("size = %v", w.Size())
	}
	hit, ok := w.Raycast(mapbake.Vec3{450, 1.5, 0}, mapbake.Vec3{1, 0, 0}, 100)
	if !ok || hit.Kind != "box" || hit.BoxID != "far/body" || math.Abs(hit.T-50) > 1e-9 {
		t.Errorf("far ray = %+v ok=%v", hit, ok)
	}
	found := w.QueryBoxes(mapbake.Vec3{501, 1, 0}, mapbake.Vec3{501.5, 1.5, 0.5})
	if len(found) != 1 || found[0].ID != "far/body" {
		t.Errorf("far query = %+v", found)
	}
	if h := w.HeightAt(500, 500); h != 0 {
		t.Errorf("far terrain height = %v", h)
	}
}

func TestRaycastBilinearSlopeDDA(t *testing.T) {
	// size 10, res 2 -> 6x6; height = (worldX + 5) / 2 = ix.
	heights := make([]float64, 36)
	for iz := 0; iz < 6; iz++ {
		for ix := 0; ix < 6; ix++ {
			heights[iz*6+ix] = float64(ix)
		}
	}
	w := syntheticWorld(t, 10, 2, heights, nil)
	// Ray y = 4 - 0.5*(x+4) meets surface y=(x+5)/2 at x=-0.5, y=2.25.
	hit, ok := w.Raycast(mapbake.Vec3{-4, 4, 0}, mapbake.Vec3{1, -0.5, 0}, 20)
	if !ok || hit.Kind != "terrain" {
		t.Fatalf("slope ray = %+v ok=%v", hit, ok)
	}
	if math.Abs(hit.Point[0]-(-0.5)) > 0.05 || math.Abs(hit.Point[1]-2.25) > 0.05 {
		t.Errorf("slope hit point = %v, want approx (-0.5, 2.25)", hit.Point)
	}
}

func TestMoveBoxStepUpLimitAndSweep(t *testing.T) {
	wStep04 := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{
		box("step-0.4", mapbake.Vec3{10, 0, -2}, mapbake.Vec3{12, 0.4, 2}),
	})
	res := wStep04.MoveBox(mapbake.Vec3{5, 0, 0}, DefaultRadius, DefaultHeight, mapbake.Vec3{6, 0, 0}, DefaultMaxStep)
	if math.Abs(res.Position[0]-11) > 1e-6 || math.Abs(res.Position[1]-0.4) > 1e-6 {
		t.Errorf("step up 0.4 position = %v, want (11,0.4,0)", res.Position)
	}
	if !res.SteppedUp || res.HitX {
		t.Errorf("step up 0.4 flags = %+v", res)
	}
	// Same step with maxStep 0.3 must block.
	resBlockedStep := wStep04.MoveBox(mapbake.Vec3{5, 0, 0}, DefaultRadius, DefaultHeight, mapbake.Vec3{6, 0, 0}, 0.3)
	if resBlockedStep.Position[1] > 1e-9 || !resBlockedStep.HitX || resBlockedStep.SteppedUp {
		t.Errorf("maxStep 0.3 result = %+v", resBlockedStep)
	}
	if resBlockedStep.Position[0] > 10 {
		t.Errorf("player passed a non-steppable obstacle: %v", resBlockedStep.Position)
	}

	wStep05 := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{
		box("step-0.5", mapbake.Vec3{10, 0, -2}, mapbake.Vec3{12, 0.5, 2}),
	})
	res05 := wStep05.MoveBox(mapbake.Vec3{5, 0, 0}, DefaultRadius, DefaultHeight, mapbake.Vec3{8, 0, 0}, DefaultMaxStep)
	if res05.SteppedUp || res05.Position[1] > 1e-9 || !res05.HitX || res05.Position[0] > 10 {
		t.Errorf("0.5m step result = %+v", res05)
	}

	// Thin wall must not be tunneled through at high speed.
	wThin := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{
		box("thin-wall", mapbake.Vec3{50, 0, -10}, mapbake.Vec3{50.2, 4, 10}),
	})
	resThin := wThin.MoveBox(mapbake.Vec3{45, 0, 0}, DefaultRadius, DefaultHeight, mapbake.Vec3{20, 0, 0}, DefaultMaxStep)
	if !resThin.HitX || resThin.Position[0] >= 50 {
		t.Errorf("thin wall tunneled: %+v", resThin)
	}

	// Slide along a wall: X blocked, Z preserved.
	wWall := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{
		box("wall", mapbake.Vec3{30, 0, -10}, mapbake.Vec3{32, 4, 10}),
	})
	resSlide := wWall.MoveBox(mapbake.Vec3{28, 0, 5}, DefaultRadius, DefaultHeight, mapbake.Vec3{3, 0, 3}, DefaultMaxStep)
	if !resSlide.HitX || resSlide.HitZ || resSlide.Position[0] > 30 || math.Abs(resSlide.Position[2]-8) > 1e-6 {
		t.Errorf("wall slide = %+v", resSlide)
	}

	// Fall onto box top.
	resFall := wStep04.MoveBox(mapbake.Vec3{11, 3, 0}, DefaultRadius, DefaultHeight, mapbake.Vec3{0, -5, 0}, DefaultMaxStep)
	if math.Abs(resFall.Position[1]-0.4) > 1e-6 || !resFall.HitY {
		t.Errorf("fall onto box = %+v", resFall)
	}
	// Fall onto terrain.
	resGround := wStep04.MoveBox(mapbake.Vec3{0, 5, 0}, DefaultRadius, DefaultHeight, mapbake.Vec3{0, -10, 0}, DefaultMaxStep)
	if math.Abs(resGround.Position[1]) > 1e-9 || !resGround.HitY {
		t.Errorf("fall onto terrain = %+v", resGround)
	}
}

func TestMoveBoxOnLegacyMap(t *testing.T) {
	w := loadLegacyWorld(t)
	// Walk toward north wall: wall spans z [98,100], player stops before z=98.
	res := w.MoveBox(mapbake.Vec3{0, 0, 96.5}, DefaultRadius, DefaultHeight, mapbake.Vec3{0, 0, 5}, DefaultMaxStep)
	if !res.HitZ || res.Position[2] > 98 || res.Position[2] < 97 {
		t.Errorf("north wall block = %+v", res)
	}
	if res.Position[1] != 0 {
		t.Errorf("player should stay on ground: %v", res.Position)
	}
	// Moving near blue spawn is unobstructed.
	resFree := w.MoveBox(mapbake.Vec3{-180, 0, -180}, DefaultRadius, DefaultHeight, mapbake.Vec3{1, 0, 0}, DefaultMaxStep)
	if math.Abs(resFree.Position[0]-(-179)) > 1e-6 || resFree.HitX {
		t.Errorf("free move = %+v", resFree)
	}
}

func TestNewWorldRejectsBadHashAndHeights(t *testing.T) {
	heights := []float64{0, 0, 0, 0}
	pkg := mapbake.CollisionPackage{
		FormatVersion: mapbake.FormatVersion,
		Terrain: mapbake.BakedTerrain{
			Size: 2, Resolution: 2, SamplesPerSide: 3, Heights: heights,
		},
		ContentHash: "deadbeef",
	}
	if _, err := NewWorld(pkg); err == nil {
		t.Fatal("expected height length error")
	}
	pkg.Terrain.Heights = []float64{0, 0, 0, 0, 0, 0, 0, 0, 0}
	if _, err := NewWorld(pkg); err == nil {
		t.Fatal("expected contentHash mismatch error")
	}
}
