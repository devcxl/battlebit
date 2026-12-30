package mapbake

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// Hash gate constants for shared/maps/training-400m/source.json + prefabs.json.
// If source, prefabs, or baker output intentionally changes, re-run
// `go run ./cmd/map-tool bake --source ../shared/maps/training-400m/source.json`
// and update these expected hashes in the same commit.
const (
	expectedLegacySourceHash    = "b2e95c8a9bc9068d5c14af5cacf56e5b8f4ed6e51510e1e96081b267b014d6c6"
	expectedLegacyCollisionHash = "26b59048f7312e39333f8b58af33e9fe2d7e5f78c02f1e453482a7c276def968"
	expectedLegacyRenderHash    = "4d171ca018439c34579058c13bd02b4e457c5a68254baa1980e0848959ceba9b"

	// Hash gate constants for shared/maps/saltline-2km/source.json + prefabs-2km.json.
	expectedSaltlineSourceHash    = "38b84f9631464955ee61884314ec5a2ef31067882933a68d0f8e03c6b89d0531"
	expectedSaltlineCollisionHash = "53e6c107c2bb86bbc34cafd617b2cedd2e37d2cfa293d5940a5fa770b4052f81"
	expectedSaltlineRenderHash    = "a75e374d23a9dfe0e53a58d12860c1cf3e53fe56e5ab4de3c83080d9f79c12be"
)

func sharedMapsDir() string {
	return filepath.Join("..", "..", "..", "shared", "maps")
}

func legacySourcePath() string {
	return filepath.Join(sharedMapsDir(), "training-400m", "source.json")
}

func bakeLegacy(t *testing.T) (*LoadedSource, *BakeResult) {
	t.Helper()
	ls, err := LoadSourceFile(legacySourcePath())
	if err != nil {
		t.Fatalf("load legacy source: %v", err)
	}
	res, err := Bake(ls)
	if err != nil {
		t.Fatalf("bake legacy source: %v", err)
	}
	return ls, res
}

func TestLegacyDeterministicBakeAndHashGate(t *testing.T) {
	_, res1 := bakeLegacy(t)
	_, res2 := bakeLegacy(t)

	if !bytes.Equal(res1.CollisionBytes, res2.CollisionBytes) {
		t.Fatal("collision package bytes differ between repeated bakes")
	}
	if !bytes.Equal(res1.RenderBytes, res2.RenderBytes) {
		t.Fatal("render package bytes differ between repeated bakes")
	}
	if res1.SourceHash != res2.SourceHash || res1.Collision.ContentHash != res2.Collision.ContentHash || res1.Render.ContentHash != res2.Render.ContentHash {
		t.Fatal("hashes differ between repeated bakes")
	}

	if res1.SourceHash != expectedLegacySourceHash {
		t.Errorf("legacy sourceHash = %s, want %s", res1.SourceHash, expectedLegacySourceHash)
	}
	if res1.Collision.ContentHash != expectedLegacyCollisionHash {
		t.Errorf("legacy collision contentHash = %s, want %s", res1.Collision.ContentHash, expectedLegacyCollisionHash)
	}
	if res1.Render.ContentHash != expectedLegacyRenderHash {
		t.Errorf("legacy render contentHash = %s, want %s", res1.Render.ContentHash, expectedLegacyRenderHash)
	}

	if got := ContentHashOfCollisionPackage(*res1.Collision); got != res1.Collision.ContentHash {
		t.Errorf("collision contentHash recompute = %s, want %s", got, res1.Collision.ContentHash)
	}
	if got := ContentHashOfRenderPackage(*res1.Render); got != res1.Render.ContentHash {
		t.Errorf("render contentHash recompute = %s, want %s", got, res1.Render.ContentHash)
	}

	bakedDir := filepath.Join(sharedMapsDir(), "training-400m", "baked")
	for name, want := range map[string][]byte{
		"collision.json": res1.CollisionBytes,
		"render.json":    res1.RenderBytes,
	} {
		got, err := os.ReadFile(filepath.Join(bakedDir, name))
		if err != nil {
			t.Fatalf("read committed %s: %v", name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("committed %s is stale; re-bake with map-tool", name)
		}
	}
}

func saltlineSourcePath() string {
	return filepath.Join(sharedMapsDir(), "saltline-2km", "source.json")
}

func bakeSaltline(t *testing.T) (*LoadedSource, *BakeResult) {
	t.Helper()
	ls, err := LoadSourceFile(saltlineSourcePath())
	if err != nil {
		t.Fatalf("load saltline source: %v", err)
	}
	res, err := Bake(ls)
	if err != nil {
		t.Fatalf("bake saltline source: %v", err)
	}
	return ls, res
}

func TestSaltlineDeterministicBakeAndHashGate(t *testing.T) {
	ls, res1 := bakeSaltline(t)
	_, res2 := bakeSaltline(t)

	if !bytes.Equal(res1.CollisionBytes, res2.CollisionBytes) {
		t.Fatal("saltline collision bytes differ between repeated bakes")
	}
	if !bytes.Equal(res1.RenderBytes, res2.RenderBytes) {
		t.Fatal("saltline render bytes differ between repeated bakes")
	}
	if res1.SourceHash != res2.SourceHash ||
		res1.Collision.ContentHash != res2.Collision.ContentHash ||
		res1.Render.ContentHash != res2.Render.ContentHash {
		t.Fatal("saltline hashes differ between repeated bakes")
	}
	if res1.SourceHash != expectedSaltlineSourceHash {
		t.Errorf("saltline sourceHash = %s, want %s", res1.SourceHash, expectedSaltlineSourceHash)
	}
	if res1.Collision.ContentHash != expectedSaltlineCollisionHash {
		t.Errorf("saltline collision contentHash = %s, want %s", res1.Collision.ContentHash, expectedSaltlineCollisionHash)
	}
	if res1.Render.ContentHash != expectedSaltlineRenderHash {
		t.Errorf("saltline render contentHash = %s, want %s", res1.Render.ContentHash, expectedSaltlineRenderHash)
	}
	if got := ContentHashOfCollisionPackage(*res1.Collision); got != res1.Collision.ContentHash {
		t.Errorf("collision contentHash recompute = %s, want %s", got, res1.Collision.ContentHash)
	}
	if got := ContentHashOfRenderPackage(*res1.Render); got != res1.Render.ContentHash {
		t.Errorf("render contentHash recompute = %s, want %s", got, res1.Render.ContentHash)
	}

	if ls.Prefabs.FormatVersion != 1 || len(ls.Prefabs.Prefabs) < 8 {
		t.Fatalf("unexpected prefab library: %+v", ls.Prefabs)
	}
	bakedDir := filepath.Join(sharedMapsDir(), "saltline-2km", "baked")
	for name, want := range map[string][]byte{
		"collision.json": res1.CollisionBytes,
		"render.json":    res1.RenderBytes,
	} {
		got, err := os.ReadFile(filepath.Join(bakedDir, name))
		if err != nil {
			t.Fatalf("read committed %s: %v", name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("committed saltline %s is stale; re-bake with map-tool", name)
		}
	}
}

func TestSaltlineMapContentCompleteness(t *testing.T) {
	_, res := bakeSaltline(t)
	coll := res.Collision
	render := res.Render

	if coll.MapID != "saltline-2km" || render.MapID != "saltline-2km" {
		t.Errorf("mapId = %q/%q, want saltline-2km", coll.MapID, render.MapID)
	}
	if coll.Terrain.Size != 2048 || render.Terrain.Size != 2048 {
		t.Errorf("terrain size = %v/%v, want 2048", coll.Terrain.Size, render.Terrain.Size)
	}
	if coll.PlayableSize != 1536 || render.PlayableSize != 1536 {
		t.Errorf("playable size = %v/%v, want 1536", coll.PlayableSize, render.PlayableSize)
	}
	if coll.Terrain.Resolution != 2 || coll.Terrain.SamplesPerSide != 1025 || len(coll.Terrain.Heights) != 1025*1025 {
		t.Errorf("collision heightfield = res %v samples %d len %d", coll.Terrain.Resolution, coll.Terrain.SamplesPerSide, len(coll.Terrain.Heights))
	}
	if render.Terrain.RenderResolution != 4 {
		t.Errorf("renderResolution = %v, want 4", render.Terrain.RenderResolution)
	}
	if render.ChunkSize != 128 || render.ChunkGrid != (ChunkGrid{MinX: -8, MinZ: -8, CountX: 16, CountZ: 16}) || len(render.Chunks) != 256 {
		t.Errorf("chunk coverage = size %v grid %+v chunks %d", render.ChunkSize, render.ChunkGrid, len(render.Chunks))
	}

	minH, maxH := coll.Terrain.Heights[0], coll.Terrain.Heights[0]
	for _, h := range coll.Terrain.Heights {
		if h < minH {
			minH = h
		}
		if h > maxH {
			maxH = h
		}
	}
	if maxH-minH < 1 {
		t.Errorf("hills heightfield should vary, min=%v max=%v", minH, maxH)
	}

	if len(coll.StaticBoxes) < 100 {
		t.Fatalf("missing static collision boxes: %d", len(coll.StaticBoxes))
	}
	destructible := 0
	for _, b := range coll.StaticBoxes {
		if b.Destructible {
			destructible++
			if b.HP <= 0 {
				t.Errorf("destructible box %s has hp %d", b.ID, b.HP)
			}
		}
	}
	if destructible == 0 {
		t.Error("saltline map should include destructible parts")
	}

	if len(coll.ControlPoints) != 5 || len(render.ControlPoints) != 5 {
		t.Fatalf("control points = %d/%d, want 5", len(coll.ControlPoints), len(render.ControlPoints))
	}
	owners := map[string]string{}
	for _, cp := range coll.ControlPoints {
		owners[cp.ID] = cp.InitialOwner
		if cp.Name == "" || cp.Radius <= 0 {
			t.Errorf("incomplete control point %+v", cp)
		}
	}
	if owners["A"] != "blue" || owners["E"] != "red" || owners["B"] != "neutral" {
		t.Errorf("unexpected initial owners: %+v", owners)
	}

	if len(coll.SpawnZones) != 2 || len(render.SpawnZones) != 2 {
		t.Fatalf("spawn zones = %d/%d, want 2", len(coll.SpawnZones), len(render.SpawnZones))
	}
	for _, z := range coll.SpawnZones {
		if (z.Team != "blue" && z.Team != "red") || len(z.Points) < 4 {
			t.Errorf("incomplete spawn zone %+v", z)
		}
	}

	if len(coll.VehicleSpawns) != 8 || len(render.VehicleSpawns) != 8 {
		t.Fatalf("vehicle spawns = %d/%d, want 8", len(coll.VehicleSpawns), len(render.VehicleSpawns))
	}
	kinds := map[string]int{}
	for _, vs := range coll.VehicleSpawns {
		kinds[vs.Vehicle]++
		if vs.CooldownSeconds <= 0 {
			t.Errorf("vehicle spawn %s missing cooldown", vs.ID)
		}
	}
	for _, want := range []string{"apc", "truck", "helicopter"} {
		if kinds[want] == 0 {
			t.Errorf("missing vehicle type %q in %v", want, kinds)
		}
	}

	prefabIDs := map[string]bool{}
	for _, p := range render.Prefabs {
		prefabIDs[p.ID] = true
	}
	for _, inst := range render.Chunks[0].Instances {
		if !prefabIDs[inst.PrefabID] {
			t.Errorf("instance %s references prefab %q missing from render package", inst.ID, inst.PrefabID)
		}
	}
	if !prefabIDs["tree-pine"] || !prefabIDs["warehouse-24x8x16"] {
		t.Errorf("render package missing expected prefabs: %v", prefabIDs)
	}
}

func TestLegacyRenderPackageChunksAndPrefabs(t *testing.T) {
	ls, res := bakeLegacy(t)
	render := res.Render

	if render.ChunkSize != 128 {
		t.Fatalf("chunkSize = %v, want 128", render.ChunkSize)
	}
	if render.ChunkGrid != (ChunkGrid{MinX: -2, MinZ: -2, CountX: 4, CountZ: 4}) {
		t.Fatalf("chunkGrid = %+v, want -2..1 on both axes", render.ChunkGrid)
	}
	if len(render.Chunks) != 16 {
		t.Fatalf("chunks = %d, want 16", len(render.Chunks))
	}
	seenInstances := map[string]int{}
	chunkByCoord := map[[2]int]RenderChunk{}
	for _, ch := range render.Chunks {
		if ch.Size != 128 {
			t.Errorf("chunk %s size = %v, want 128", ch.ID, ch.Size)
		}
		if ch.Origin != (Vec3{float64(ch.Coord[0]) * 128, 0, float64(ch.Coord[1]) * 128}) {
			t.Errorf("chunk %s origin = %v for coord %v", ch.ID, ch.Origin, ch.Coord)
		}
		chunkByCoord[ch.Coord] = ch
		for _, inst := range ch.Instances {
			seenInstances[inst.ID]++
		}
	}
	sourceIDs := map[string]bool{}
	for _, inst := range ls.Source.Instances {
		sourceIDs[inst.ID] = true
	}
	for id := range sourceIDs {
		if seenInstances[id] == 0 {
			t.Errorf("instance %s missing from render chunks", id)
		}
	}
	for id := range seenInstances {
		if !sourceIDs[id] {
			t.Errorf("render chunk references unknown instance %s", id)
		}
	}
	// crate-1 at (-60, -40) is in chunk coord (-1, -1).
	if ch, ok := chunkByCoord[[2]int{-1, -1}]; !ok {
		t.Fatal("missing chunk (-1,-1)")
	} else {
		found := false
		for _, inst := range ch.Instances {
			if inst.ID == "crate-1" {
				found = true
			}
		}
		if !found {
			t.Error("crate-1 not assigned to chunk (-1,-1)")
		}
	}
	// north-wall spans x [-20,20], so it appears in chunks (-1,0) and (0,0).
	for _, coord := range [][2]int{{-1, 0}, {0, 0}} {
		found := false
		for _, inst := range chunkByCoord[coord].Instances {
			if inst.ID == "north-wall" {
				found = true
			}
		}
		if !found {
			t.Errorf("north-wall missing from spanning chunk %v", coord)
		}
	}

	prefabs := map[string]PrefabDef{}
	for _, p := range render.Prefabs {
		prefabs[p.ID] = p
	}
	for _, inst := range ls.Source.Instances {
		if _, ok := prefabs[inst.Prefab]; !ok {
			t.Errorf("render package missing prefab definition %q", inst.Prefab)
		}
	}
	crate, ok := prefabs["crate-3x1.5x3"]
	if !ok {
		t.Fatal("missing crate prefab definition")
	}
	if len(crate.Parts) != 1 || !crate.Parts[0].Destructible || crate.Parts[0].HP != 150 || len(crate.Parts[0].Debris) != 8 {
		t.Errorf("unexpected crate prefab: %+v", crate)
	}
	cover, ok := prefabs["center-cover-8x2x4"]
	if !ok {
		t.Fatal("missing center cover prefab definition")
	}
	if len(cover.Parts[0].Debris) != 8 || cover.Parts[0].HP != 400 {
		t.Errorf("unexpected center cover prefab: %+v", cover)
	}

	if len(render.ControlPoints) != 3 || len(render.SpawnZones) != 2 {
		t.Errorf("render points = %d control, %d spawn zones; want 3, 2", len(render.ControlPoints), len(render.SpawnZones))
	}
	if render.PlayableSize != 400 || render.Terrain.Size != 400 {
		t.Errorf("render sizes = playable %v terrain %v, want 400", render.PlayableSize, render.Terrain.Size)
	}
}

func writeTempMap(t *testing.T, source Source, prefabs PrefabLibrary, files map[string][]byte) string {
	t.Helper()
	dir := t.TempDir()
	src := source
	if src.PrefabLibrary == "" {
		src.PrefabLibrary = "prefabs.json"
	}
	libBytes, err := json.MarshalIndent(prefabs, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "prefabs.json"), libBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	srcBytes, err := json.MarshalIndent(src, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	srcPath := filepath.Join(dir, "source.json")
	if err := os.WriteFile(srcPath, srcBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	return srcPath
}

func testPrefabLibrary() PrefabLibrary {
	return PrefabLibrary{
		FormatVersion: 1,
		Prefabs: []PrefabDef{
			{
				ID: "test-box", Kind: "box",
				Parts: []PrefabPart{{
					ID: "body", Material: "stone",
					LocalBox:   Box3{Min: Vec3{-1, 0, -1}, Max: Vec3{1, 2, 1}},
					Collidable: true,
				}},
			},
			{
				ID: "test-crate", Kind: "crate",
				Parts: []PrefabPart{{
					ID: "body", Material: "wood",
					LocalBox:     Box3{Min: Vec3{-1, 0, -1}, Max: Vec3{1, 1, 1}},
					Collidable:   true,
					Destructible: true,
					HP:           100,
					Debris:       []Box3{{Min: Vec3{-1, 0, -1}, Max: Vec3{0, 1, 0}}},
				}},
			},
		},
	}
}

func TestBakeParameterizedSizeHillsAndVehicleSpawns(t *testing.T) {
	source := Source{
		FormatVersion: 1,
		ID:            "hills-600",
		Name:          "Hills 600",
		Terrain: TerrainSource{
			Size:         600,
			PlayableSize: 500,
			Resolution:   2,
			Heightmap: HeightmapSource{
				Kind:       "procedural",
				Generator:  "hills",
				Seed:       42,
				BaseHeight: 1,
				Amplitude:  5,
				Frequency:  0.01,
			},
		},
		Instances: []PrefabInstance{
			{ID: "center-box", Prefab: "test-box", Position: Vec3{250, 0, 250}},
			{ID: "rotated-crate", Prefab: "test-crate", Position: Vec3{-200, 0, 100}, YawDeg: 90},
		},
		ControlPoints: []ControlPoint{{ID: "A", Name: "A", Position: Vec3{100, 0, 0}, Radius: 20}},
		SpawnZones: []SpawnZone{
			{ID: "blue-spawn", Team: "blue", Min: Vec3{-295, 0, -295}, Max: Vec3{-250, 0, -250}, Points: []Vec3{{-280, 0, -280}}},
		},
		VehicleSpawns: []VehicleSpawn{
			{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: Vec3{-270, 0, -270}},
		},
	}
	srcPath := writeTempMap(t, source, testPrefabLibrary(), nil)

	ls, err := LoadSourceFile(srcPath)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	res1, err := Bake(ls)
	if err != nil {
		t.Fatalf("bake: %v", err)
	}
	res2, err := Bake(ls)
	if err != nil {
		t.Fatalf("bake 2: %v", err)
	}
	if !bytes.Equal(res1.CollisionBytes, res2.CollisionBytes) || !bytes.Equal(res1.RenderBytes, res2.RenderBytes) {
		t.Fatal("parameterized map bake is not byte-deterministic")
	}
	coll := res1.Collision
	render := res1.Render
	if coll.Terrain.Size != 600 || coll.PlayableSize != 500 {
		t.Errorf("sizes = terrain %v playable %v, want 600/500", coll.Terrain.Size, coll.PlayableSize)
	}
	if coll.Terrain.SamplesPerSide != 301 || len(coll.Terrain.Heights) != 301*301 {
		t.Fatalf("heightfield samples = %d len %d, want 301/90601", coll.Terrain.SamplesPerSide, len(coll.Terrain.Heights))
	}
	nonzero, varied := false, false
	minH, maxH := coll.Terrain.Heights[0], coll.Terrain.Heights[0]
	for _, h := range coll.Terrain.Heights {
		if h != 0 {
			nonzero = true
		}
		if h < minH {
			minH = h
		}
		if h > maxH {
			maxH = h
		}
	}
	if maxH-minH > 1e-9 {
		varied = true
	}
	if !nonzero || !varied {
		t.Errorf("hills heightmap should vary; min=%v max=%v", minH, maxH)
	}
	if minH < 1-5-1e-6 || maxH > 1+5+1e-6 {
		t.Errorf("hills heights out of base+/-amplitude range: min=%v max=%v", minH, maxH)
	}
	// 600m => chunk indices -3..2 (6x6 grid).
	if render.ChunkGrid != (ChunkGrid{MinX: -3, MinZ: -3, CountX: 6, CountZ: 6}) {
		t.Errorf("chunkGrid = %+v, want -3..2 6x6", render.ChunkGrid)
	}
	if len(render.Chunks) != 36 || render.ChunkSize != 128 {
		t.Errorf("chunks = %d size = %v, want 36/128", len(render.Chunks), render.ChunkSize)
	}
	if len(coll.StaticBoxes) != 2 {
		t.Fatalf("static boxes = %d, want 2", len(coll.StaticBoxes))
	}
	// Rotated crate at (-200,0,100) yaw 90: local [-1,1]x[-1,1] rotated -> same square bounds.
	rotated := coll.StaticBoxes[1]
	if rotated.ID != "rotated-crate/body" || rotated.Min != (Vec3{-201, 0, 99}) || rotated.Max != (Vec3{-199, 1, 101}) {
		t.Errorf("rotated box = %+v", rotated)
	}
	if len(coll.VehicleSpawns) != 1 || coll.VehicleSpawns[0].Vehicle != "apc" {
		t.Errorf("vehicle spawns = %+v", coll.VehicleSpawns)
	}
	if len(render.VehicleSpawns) != 1 {
		t.Errorf("render vehicle spawns = %d, want 1", len(render.VehicleSpawns))
	}
	if len(coll.ControlPoints) != 1 || len(coll.SpawnZones) != 1 {
		t.Errorf("points missing in collision package")
	}
}

func TestBakeReferenceHeightmap(t *testing.T) {
	// size 4, resolution 2 => 2 cells, 3x3 samples.
	values := []float32{0, 1, 2, 3, 4, 5, 6, 7, 8}
	raw := make([]byte, len(values)*4)
	for i, v := range values {
		binary.LittleEndian.PutUint32(raw[i*4:], math.Float32bits(v))
	}
	source := Source{
		FormatVersion: 1,
		ID:            "ref-4",
		Name:          "Ref 4",
		Terrain: TerrainSource{
			Size: 4, Resolution: 2,
			Heightmap: HeightmapSource{Kind: "reference", Path: "heights.f32"},
		},
		Instances: []PrefabInstance{},
	}
	srcPath := writeTempMap(t, source, testPrefabLibrary(), map[string][]byte{"heights.f32": raw})
	ls, err := LoadSourceFile(srcPath)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	res, err := Bake(ls)
	if err != nil {
		t.Fatalf("bake: %v", err)
	}
	if res.Collision.Terrain.SamplesPerSide != 3 {
		t.Fatalf("samples = %d, want 3", res.Collision.Terrain.SamplesPerSide)
	}
	for i, want := range values {
		if got := res.Collision.Terrain.Heights[i]; got != float64(want) {
			t.Errorf("height[%d] = %v, want %v", i, got, want)
		}
	}
	if len(res.Render.Prefabs) != 0 {
		t.Errorf("render prefabs = %d, want 0", len(res.Render.Prefabs))
	}
}

func TestLoadRejectsUnknownPrefabAndBadFormat(t *testing.T) {
	source := Source{
		FormatVersion: 1,
		ID:            "bad",
		Name:          "Bad",
		Terrain: TerrainSource{
			Size: 100, Resolution: 2,
			Heightmap: HeightmapSource{Kind: "procedural", Generator: "flat"},
		},
		Instances: []PrefabInstance{{ID: "x", Prefab: "missing"}},
	}
	srcPath := writeTempMap(t, source, testPrefabLibrary(), nil)
	if _, err := LoadSourceFile(srcPath); err == nil {
		t.Fatal("expected error for unknown prefab reference")
	}

	source.ID = "bad-size"
	source.Instances = nil
	source.Terrain.Size = 101
	srcPath = writeTempMap(t, source, testPrefabLibrary(), nil)
	if _, err := LoadSourceFile(srcPath); err == nil {
		t.Fatal("expected error for non-divisible terrain size/resolution")
	}
}

func TestBakedDestructionMetadata(t *testing.T) {
	_, legacy := bakeLegacy(t)
	var cratePart, pillarPart *StaticBox
	for i := range legacy.Collision.StaticBoxes {
		b := &legacy.Collision.StaticBoxes[i]
		switch b.ID {
		case "crate-1/body":
			cratePart = b
		case "pillar-a-1/body":
			pillarPart = b
		}
	}
	if cratePart == nil || pillarPart == nil {
		t.Fatal("missing crate/pillar static boxes")
	}
	if cratePart.PartType != "crate" || cratePart.Weight != 1 || cratePart.DamageMultiplier != 1 ||
		cratePart.DebrisShape != "box" || cratePart.DebrisCount != 8 || cratePart.Critical {
		t.Fatalf("crate destruction metadata = %+v", cratePart)
	}
	if pillarPart.PartType != "column" || pillarPart.Weight != 3 {
		t.Fatalf("pillar destruction metadata = %+v", pillarPart)
	}
	var cratePrefab *PrefabDef
	for i := range legacy.Render.Prefabs {
		if legacy.Render.Prefabs[i].ID == "crate-3x1.5x3" {
			cratePrefab = &legacy.Render.Prefabs[i]
			break
		}
	}
	if cratePrefab == nil || len(cratePrefab.Parts) == 0 {
		t.Fatal("missing crate prefab in render package")
	}
	part := cratePrefab.Parts[0]
	if part.Type != "crate" || part.Weight != 1 || part.DebrisShape != "box" || len(part.Debris) != 8 {
		t.Fatalf("render crate part = %+v", part)
	}

	_, salt := bakeSaltline(t)
	critical := 0
	for _, b := range salt.Collision.StaticBoxes {
		if b.Critical {
			critical++
			if !b.Destructible || b.HP <= 0 {
				t.Fatalf("critical part %s must be destructible with hp", b.ID)
			}
		}
	}
	if critical == 0 {
		t.Fatal("saltline should mark load-bearing critical parts")
	}
}

// Hash gate constants for shared/maps/golden-frontline/source.json + prefabs-2km.json
// (compact golden-path battlefield). Re-bake with map-tool if the layout changes.
const (
	expectedGoldenSourceHash    = "bc485c43eb79835cb4b82452f6f9d9b306a9f591262b2bab359d575fc4300ab7"
	expectedGoldenCollisionHash = "cc605acee994752356e3596d9039ec4f6fc52f92cdb0a8909d1752bd5e05a2f6"
	expectedGoldenRenderHash    = "e6c8ff70f96e6911ff7b396c5d7cd5a2b31ca2164c6399161f0d7deccbf068f8"
)

func goldenSourcePath() string {
	return filepath.Join(sharedMapsDir(), "golden-frontline", "source.json")
}

func TestGoldenFrontlineDeterministicBakeAndHashGate(t *testing.T) {
	ls, err := LoadSourceFile(goldenSourcePath())
	if err != nil {
		t.Fatalf("load golden source: %v", err)
	}
	res1, err := Bake(ls)
	if err != nil {
		t.Fatalf("bake golden source: %v", err)
	}
	ls2, err := LoadSourceFile(goldenSourcePath())
	if err != nil {
		t.Fatalf("reload golden source: %v", err)
	}
	res2, err := Bake(ls2)
	if err != nil {
		t.Fatalf("re-bake golden source: %v", err)
	}
	if !bytes.Equal(res1.CollisionBytes, res2.CollisionBytes) || !bytes.Equal(res1.RenderBytes, res2.RenderBytes) {
		t.Fatal("golden bake is not deterministic")
	}
	if res1.SourceHash != expectedGoldenSourceHash || res1.Collision.ContentHash != expectedGoldenCollisionHash || res1.Render.ContentHash != expectedGoldenRenderHash {
		t.Fatalf("golden hashes changed: source=%s collision=%s render=%s", res1.SourceHash, res1.Collision.ContentHash, res1.Render.ContentHash)
	}
	bakedDir := filepath.Join(sharedMapsDir(), "golden-frontline", "baked")
	for name, want := range map[string][]byte{
		"collision.json": res1.CollisionBytes,
		"render.json":    res1.RenderBytes,
	} {
		got, err := os.ReadFile(filepath.Join(bakedDir, name))
		if err != nil {
			t.Fatalf("read committed %s: %v", name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("committed golden %s is stale; re-bake with map-tool", name)
		}
	}
}

func TestGoldenFrontlineCompactLayoutInvariants(t *testing.T) {
	ls, err := LoadSourceFile(goldenSourcePath())
	if err != nil {
		t.Fatalf("load golden source: %v", err)
	}
	res, err := Bake(ls)
	if err != nil {
		t.Fatalf("bake golden source: %v", err)
	}
	coll := res.Collision
	if coll.MapID != "golden-frontline" || coll.Terrain.Size != 1024 || coll.PlayableSize != 400 {
		t.Fatalf("golden terrain = map %q size %v playable %v, want golden-frontline/1024/400", coll.MapID, coll.Terrain.Size, coll.PlayableSize)
	}
	if coll.Terrain.RenderResolution != 4 || coll.Terrain.Resolution != 2 {
		t.Fatalf("golden resolution = %v render %v, want 2/4", coll.Terrain.Resolution, coll.Terrain.RenderResolution)
	}
	if len(coll.ControlPoints) != 3 || len(coll.SpawnZones) != 2 {
		t.Fatalf("golden points/spawns = %d/%d, want 3/2", len(coll.ControlPoints), len(coll.SpawnZones))
	}
	if len(coll.StaticBoxes) < 200 {
		t.Fatalf("golden static boxes = %d, want dense cover >= 200", len(coll.StaticBoxes))
	}
	owners := map[string]string{}
	var center ControlPoint
	for _, cp := range coll.ControlPoints {
		owners[cp.ID] = cp.InitialOwner
		if cp.ID == "A" {
			center = cp
		}
	}
	if owners["A"] != "neutral" || owners["B"] != "blue" || owners["C"] != "red" {
		t.Fatalf("golden owners = %v, want A=neutral B=blue C=red", owners)
	}
	// Every spawn point must be clear of colliders and sit right on the edge of
	// the contested central point A (36m radius): ~39-45m from center so a
	// sprint enters the capture zone in seconds and combat starts within 10-15s.
	for _, zone := range coll.SpawnZones {
		if len(zone.Points) < 8 {
			t.Fatalf("%s points = %d, want >= 8", zone.ID, len(zone.Points))
		}
		for _, p := range zone.Points {
			dx, dz := p[0]-center.Position[0], p[2]-center.Position[2]
			dist := math.Hypot(dx, dz)
			if dist < 36 || dist > 60 {
				t.Errorf("%s point (%v,%v) distance to A = %.1fm, want 36..60m", zone.ID, p[0], p[2], dist)
			}
			for _, box := range coll.StaticBoxes {
				if p[0] >= box.Min[0]-0.6 && p[0] <= box.Max[0]+0.6 && p[2] >= box.Min[2]-0.6 && p[2] <= box.Max[2]+0.6 {
					t.Errorf("%s point (%v,%v) overlaps collider %s", zone.ID, p[0], p[2], box.ID)
				}
			}
		}
	}
	// Control point centers must not be buried in a collider.
	for _, cp := range coll.ControlPoints {
		for _, box := range coll.StaticBoxes {
			if cp.Position[0] >= box.Min[0]-1.5 && cp.Position[0] <= box.Max[0]+1.5 &&
				cp.Position[2] >= box.Min[2]-1.5 && cp.Position[2] <= box.Max[2]+1.5 {
				t.Errorf("control point %s center overlaps collider %s", cp.ID, box.ID)
			}
		}
	}
}
