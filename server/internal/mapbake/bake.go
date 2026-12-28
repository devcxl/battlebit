package mapbake

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
)

// Bake deterministically converts a loaded source into both baked packages.
func Bake(ls *LoadedSource) (*BakeResult, error) {
	heights, samplesPerSide, err := bakeHeights(ls)
	if err != nil {
		return nil, err
	}
	if samplesPerSide < 2 {
		return nil, fmt.Errorf("map %q: heightfield needs at least 2 samples per side", ls.Source.ID)
	}
	terrain := BakedTerrain{
		Size:             ls.Source.Terrain.Size,
		Resolution:       ls.Source.Terrain.Resolution,
		SamplesPerSide:   samplesPerSide,
		Heights:          heights,
		RenderResolution: ls.Source.Terrain.RenderResolution,
	}

	staticBoxes := make([]StaticBox, 0)
	for _, inst := range ls.Source.Instances {
		prefab := ls.PrefabMap[inst.Prefab]
		for _, part := range prefab.Parts {
			if !part.Collidable {
				continue
			}
			wb := worldBox(inst.Position, inst.YawDeg, part.LocalBox)
			weight := part.Weight
			if weight == 0 {
				weight = 1
			}
			damageMul := part.DamageMultiplier
			if damageMul == 0 {
				damageMul = 1
			}
			debrisShape := part.DebrisShape
			if debrisShape == "" && len(part.Debris) > 0 {
				debrisShape = "box"
			}
			staticBoxes = append(staticBoxes, StaticBox{
				ID:               inst.ID + "/" + part.ID,
				InstanceID:       inst.ID,
				PrefabID:         prefab.ID,
				PartID:           part.ID,
				Min:              wb.Min,
				Max:              wb.Max,
				Destructible:     part.Destructible,
				HP:               part.HP,
				Material:         part.Material,
				PartType:         part.Type,
				Critical:         part.Critical,
				Weight:           weight,
				DamageMultiplier: damageMul,
				DebrisShape:      debrisShape,
				DebrisCount:      len(part.Debris),
			})
		}
	}

	bounds, err := computeBounds(&ls.Source, terrain, staticBoxes)
	if err != nil {
		return nil, err
	}

	collision := &CollisionPackage{
		FormatVersion: FormatVersion,
		MapID:         ls.Source.ID,
		SourceHash:    ls.SourceHash,
		Terrain:       terrain,
		Bounds:        bounds,
		PlayableSize:  ls.Source.Terrain.PlayableSize,
		SpatialHash:   SpatialHashInfo{CellSize: SpatialHashCellSize},
		StaticBoxes:   staticBoxes,
		ControlPoints: copyControlPoints(ls.Source.ControlPoints),
		SpawnZones:    copySpawnZones(ls.Source.SpawnZones),
		VehicleSpawns: copyVehicleSpawns(ls.Source.VehicleSpawns),
	}
	collision.ContentHash = collisionContentHash(*collision)
	collisionBytes, err := marshalIndented(collision)
	if err != nil {
		return nil, err
	}

	render, err := buildRenderPackage(ls, terrain, bounds)
	if err != nil {
		return nil, err
	}
	render.ContentHash = renderContentHash(*render)
	renderBytes, err := marshalIndented(render)
	if err != nil {
		return nil, err
	}

	return &BakeResult{
		Collision:      collision,
		Render:         render,
		CollisionBytes: collisionBytes,
		RenderBytes:    renderBytes,
		SourceHash:     ls.SourceHash,
	}, nil
}

// collisionContentHash hashes the canonical compact JSON of the package with
// contentHash cleared.
func collisionContentHash(pkg CollisionPackage) string {
	pkg.ContentHash = ""
	b, _ := json.Marshal(pkg)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// renderContentHash hashes the canonical compact JSON of the package with
// contentHash cleared.
func renderContentHash(pkg RenderPackage) string {
	pkg.ContentHash = ""
	b, _ := json.Marshal(pkg)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// ContentHashOfCollisionPackage recomputes the collision contentHash.
func ContentHashOfCollisionPackage(pkg CollisionPackage) string {
	return collisionContentHash(pkg)
}

// ContentHashOfRenderPackage recomputes the embedded contentHash.
func ContentHashOfRenderPackage(pkg RenderPackage) string {
	return renderContentHash(pkg)
}

func marshalIndented(v any) ([]byte, error) {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

func bakeHeights(ls *LoadedSource) ([]float64, int, error) {
	t := ls.Source.Terrain
	samples := int(math.Round(t.Size / t.Resolution))
	n := samples + 1
	hm := t.Heightmap
	heights := make([]float64, n*n)

	switch hm.Kind {
	case "procedural":
		switch hm.Generator {
		case "flat":
			for i := range heights {
				heights[i] = cleanFloat(hm.BaseHeight)
			}
		case "hills":
			amp := hm.Amplitude
			if amp == 0 {
				amp = 8
			}
			freq := hm.Frequency
			if freq == 0 {
				freq = 0.02
			}
			half := t.Size / 2
			for iz := 0; iz < n; iz++ {
				z := -half + float64(iz)*t.Resolution
				for ix := 0; ix < n; ix++ {
					x := -half + float64(ix)*t.Resolution
					v := 0.6*valueNoise(x*freq, z*freq, hm.Seed) +
						0.3*valueNoise(x*freq*2, z*freq*2, hm.Seed+101) +
						0.1*valueNoise(x*freq*4, z*freq*4, hm.Seed+202)
					heights[iz*n+ix] = cleanFloat(roundTo(hm.BaseHeight+amp*v, 0.001))
				}
			}
		default:
			return nil, 0, fmt.Errorf("map %q: unsupported procedural generator %q", ls.Source.ID, hm.Generator)
		}
	case "reference":
		path := filepath.Join(ls.Dir, hm.Path)
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, 0, fmt.Errorf("map %q: read heightmap reference: %w", ls.Source.ID, err)
		}
		want := n * n * 4
		if len(raw) != want {
			return nil, 0, fmt.Errorf("map %q: heightmap reference %s has %d bytes, want %d", ls.Source.ID, hm.Path, len(raw), want)
		}
		for i := 0; i < n*n; i++ {
			v := float64(math.Float32frombits(binary.LittleEndian.Uint32(raw[i*4 : i*4+4])))
			if !isFinite(v) {
				return nil, 0, fmt.Errorf("map %q: heightmap reference %s contains non-finite value at index %d", ls.Source.ID, hm.Path, i)
			}
			heights[i] = v
		}
	default:
		return nil, 0, fmt.Errorf("map %q: unsupported heightmap kind %q", ls.Source.ID, hm.Kind)
	}
	return heights, n, nil
}

func computeBounds(src *Source, terrain BakedTerrain, boxes []StaticBox) (Box3, error) {
	half := terrain.Size / 2
	minY, maxY := terrain.Heights[0], terrain.Heights[0]
	for _, h := range terrain.Heights {
		if h < minY {
			minY = h
		}
		if h > maxY {
			maxY = h
		}
	}
	b := Box3{
		Min: Vec3{-half, minY, -half},
		Max: Vec3{half, maxY, half},
	}
	for _, box := range boxes {
		for i := 0; i < 3; i++ {
			if box.Min[i] < b.Min[i] {
				b.Min[i] = box.Min[i]
			}
			if box.Max[i] > b.Max[i] {
				b.Max[i] = box.Max[i]
			}
		}
	}
	// Validate instance XZ extents stay inside terrain.
	for _, box := range boxes {
		if box.Min[0] < -half-1e-6 || box.Max[0] > half+1e-6 || box.Min[2] < -half-1e-6 || box.Max[2] > half+1e-6 {
			return Box3{}, fmt.Errorf("map %q: instance %q exceeds terrain XZ bounds", src.ID, box.InstanceID)
		}
	}
	return b, nil
}

func buildRenderPackage(ls *LoadedSource, terrain BakedTerrain, bounds Box3) (*RenderPackage, error) {
	half := terrain.Size / 2
	minCX := int(math.Floor(-half / ChunkSize))
	maxCX := int(math.Ceil(half/ChunkSize)) - 1
	minCZ := int(math.Floor(-half / ChunkSize))
	maxCZ := int(math.Ceil(half/ChunkSize)) - 1
	if maxCX < minCX {
		maxCX = minCX
	}
	if maxCZ < minCZ {
		maxCZ = minCZ
	}
	countX := maxCX - minCX + 1
	countZ := maxCZ - minCZ + 1

	chunkMap := make(map[[2]int][]ChunkInstance, countX*countZ)
	usedPrefabs := map[string]bool{}
	for _, inst := range ls.Source.Instances {
		prefab := ls.PrefabMap[inst.Prefab]
		usedPrefabs[prefab.ID] = true
		var wb Box3
		first := true
		for _, part := range prefab.Parts {
			pb := worldBox(inst.Position, inst.YawDeg, part.LocalBox)
			if first {
				wb = pb
				first = false
			} else {
				for i := 0; i < 3; i++ {
					if pb.Min[i] < wb.Min[i] {
						wb.Min[i] = pb.Min[i]
					}
					if pb.Max[i] > wb.Max[i] {
						wb.Max[i] = pb.Max[i]
					}
				}
			}
		}
		if first {
			return nil, fmt.Errorf("map %q: prefab %q has no parts", ls.Source.ID, prefab.ID)
		}
		ci := ChunkInstance{
			ID:       inst.ID,
			PrefabID: inst.Prefab,
			Position: inst.Position,
			YawDeg:   inst.YawDeg,
			Bounds:   wb,
		}
		cx0 := int(math.Floor(wb.Min[0] / ChunkSize))
		cx1 := int(math.Floor((wb.Max[0] - 1e-9) / ChunkSize))
		cz0 := int(math.Floor(wb.Min[2] / ChunkSize))
		cz1 := int(math.Floor((wb.Max[2] - 1e-9) / ChunkSize))
		if cx1 < cx0 {
			cx1 = cx0
		}
		if cz1 < cz0 {
			cz1 = cz0
		}
		assigned := false
		for cz := cz0; cz <= cz1; cz++ {
			for cx := cx0; cx <= cx1; cx++ {
				if cx < minCX || cx > maxCX || cz < minCZ || cz > maxCZ {
					continue
				}
				key := [2]int{cx, cz}
				chunkMap[key] = append(chunkMap[key], ci)
				assigned = true
			}
		}
		if !assigned {
			return nil, fmt.Errorf("map %q: instance %q does not fall inside terrain chunk grid", ls.Source.ID, inst.ID)
		}
	}

	chunks := make([]RenderChunk, 0, countX*countZ)
	for cz := minCZ; cz <= maxCZ; cz++ {
		for cx := minCX; cx <= maxCX; cx++ {
			insts := chunkMap[[2]int{cx, cz}]
			if insts == nil {
				insts = []ChunkInstance{}
			}
			chunks = append(chunks, RenderChunk{
				ID:        fmt.Sprintf("%d_%d", cx, cz),
				Coord:     [2]int{cx, cz},
				Origin:    Vec3{float64(cx) * ChunkSize, 0, float64(cz) * ChunkSize},
				Size:      ChunkSize,
				Instances: insts,
			})
		}
	}

	usedIDs := make([]string, 0, len(usedPrefabs))
	for id := range usedPrefabs {
		usedIDs = append(usedIDs, id)
	}
	sort.Strings(usedIDs)
	prefabs := make([]PrefabDef, 0, len(usedIDs))
	for _, id := range usedIDs {
		prefabs = append(prefabs, ls.PrefabMap[id])
	}

	return &RenderPackage{
		FormatVersion: FormatVersion,
		MapID:         ls.Source.ID,
		SourceHash:    ls.SourceHash,
		Terrain:       terrain,
		Bounds:        bounds,
		PlayableSize:  ls.Source.Terrain.PlayableSize,
		ChunkSize:     ChunkSize,
		ChunkGrid: ChunkGrid{
			MinX:   minCX,
			MinZ:   minCZ,
			CountX: countX,
			CountZ: countZ,
		},
		Chunks:        chunks,
		Prefabs:       prefabs,
		ControlPoints: copyControlPoints(ls.Source.ControlPoints),
		SpawnZones:    copySpawnZones(ls.Source.SpawnZones),
		VehicleSpawns: copyVehicleSpawns(ls.Source.VehicleSpawns),
	}, nil
}

func worldBox(pos Vec3, yawDeg float64, local Box3) Box3 {
	if yawDeg == 0 {
		return Box3{
			Min: Vec3{cleanFloat(pos[0] + local.Min[0]), cleanFloat(pos[1] + local.Min[1]), cleanFloat(pos[2] + local.Min[2])},
			Max: Vec3{cleanFloat(pos[0] + local.Max[0]), cleanFloat(pos[1] + local.Max[1]), cleanFloat(pos[2] + local.Max[2])},
		}
	}
	rad := yawDeg * math.Pi / 180
	c, s := math.Cos(rad), math.Sin(rad)
	out := Box3{
		Min: Vec3{math.Inf(1), math.Inf(1), math.Inf(1)},
		Max: Vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)},
	}
	for _, x := range [2]float64{local.Min[0], local.Max[0]} {
		for _, y := range [2]float64{local.Min[1], local.Max[1]} {
			for _, z := range [2]float64{local.Min[2], local.Max[2]} {
				wr := Vec3{
					roundTo(x*c-z*s+pos[0], 1e-6),
					roundTo(y+pos[1], 1e-6),
					roundTo(x*s+z*c+pos[2], 1e-6),
				}
				for i := 0; i < 3; i++ {
					if wr[i] < out.Min[i] {
						out.Min[i] = wr[i]
					}
					if wr[i] > out.Max[i] {
						out.Max[i] = wr[i]
					}
				}
			}
		}
	}
	return out
}

func roundTo(v, q float64) float64 {
	r := math.Round(v/q) * q
	return cleanFloat(r)
}

func cleanFloat(v float64) float64 {
	if v == 0 {
		return 0
	}
	return v
}

func valueNoise(x, z float64, seed int64) float64 {
	x0 := int64(math.Floor(x))
	z0 := int64(math.Floor(z))
	fx := smoothStep(x - float64(x0))
	fz := smoothStep(z - float64(z0))
	v00 := hashUnit(x0, z0, seed)
	v10 := hashUnit(x0+1, z0, seed)
	v01 := hashUnit(x0, z0+1, seed)
	v11 := hashUnit(x0+1, z0+1, seed)
	a := v00 + (v10-v00)*fx
	b := v01 + (v11-v01)*fx
	return (a+(b-a)*fz)*2 - 1
}

func smoothStep(t float64) float64 {
	return t * t * (3 - 2*t)
}

func hashUnit(ix, iz, seed int64) float64 {
	x := uint64(ix)
	z := uint64(iz)
	h := uint64(seed) ^ (x * 0x9E3779B97F4A7C15) ^ ((z * 0xC2B2AE3D27D4EB4F) + 0x165667B19E3779F9)
	h ^= h >> 30
	h *= 0xBF58476D1CE4E5B9
	h ^= h >> 27
	h *= 0x94D049BB133111EB
	h ^= h >> 31
	return float64(h>>11) / float64(uint64(1)<<53)
}

func copyControlPoints(in []ControlPoint) []ControlPoint {
	out := make([]ControlPoint, len(in))
	copy(out, in)
	return out
}

func copySpawnZones(in []SpawnZone) []SpawnZone {
	out := make([]SpawnZone, len(in))
	for i, z := range in {
		out[i] = z
		out[i].Points = append([]Vec3(nil), z.Points...)
	}
	return out
}

func copyVehicleSpawns(in []VehicleSpawn) []VehicleSpawn {
	out := make([]VehicleSpawn, len(in))
	copy(out, in)
	return out
}
