// Package mapcollision loads a baked server collision package and provides
// parameterized terrain heightfield, static-box spatial hash, raycast and
// swept AABB movement queries. Nothing here assumes a 400m map size.
package mapcollision

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

// Default player collision parameters (meters).
const (
	DefaultRadius  = 0.35
	DefaultHeight  = 1.7
	DefaultMaxStep = 0.4
)

type cellKey struct {
	x, y, z int
}

// World is a queryable baked collision world.
type World struct {
	pkg      mapbake.CollisionPackage
	samples  int // samples per side
	size     float64
	res      float64
	cellSize float64
	boxes    []mapbake.StaticBox
	grid     map[cellKey][]int
}

// LoadCollision parses and validates a baked collision package.
func LoadCollision(data []byte) (*World, error) {
	var pkg mapbake.CollisionPackage
	if err := json.Unmarshal(data, &pkg); err != nil {
		return nil, fmt.Errorf("decode collision package: %w", err)
	}
	return NewWorld(pkg)
}

// NewWorld builds a collision world from a package value.
func NewWorld(pkg mapbake.CollisionPackage) (*World, error) {
	if pkg.FormatVersion != mapbake.FormatVersion {
		return nil, fmt.Errorf("collision package: unsupported formatVersion %d", pkg.FormatVersion)
	}
	if pkg.Terrain.Size <= 0 || pkg.Terrain.Resolution <= 0 {
		return nil, fmt.Errorf("collision package: invalid terrain dimensions")
	}
	samples := pkg.Terrain.SamplesPerSide
	if samples < 2 {
		return nil, fmt.Errorf("collision package: samplesPerSide must be >= 2")
	}
	if want := int(math.Round(pkg.Terrain.Size/pkg.Terrain.Resolution)) + 1; want != samples {
		return nil, fmt.Errorf("collision package: samplesPerSide %d does not match size/resolution %d", samples, want)
	}
	if len(pkg.Terrain.Heights) != samples*samples {
		return nil, fmt.Errorf("collision package: heights length %d, want %d", len(pkg.Terrain.Heights), samples*samples)
	}
	if pkg.ContentHash != "" {
		if got := mapbake.ContentHashOfCollisionPackage(pkg); got != pkg.ContentHash {
			return nil, fmt.Errorf("collision package: contentHash mismatch (got %s, want %s)", got, pkg.ContentHash)
		}
	}
	cellSize := pkg.SpatialHash.CellSize
	if cellSize <= 0 {
		cellSize = mapbake.SpatialHashCellSize
	}
	w := &World{
		pkg:      pkg,
		samples:  samples,
		size:     pkg.Terrain.Size,
		res:      pkg.Terrain.Resolution,
		cellSize: cellSize,
		boxes:    append([]mapbake.StaticBox(nil), pkg.StaticBoxes...),
		grid:     make(map[cellKey][]int),
	}
	for i, box := range w.boxes {
		minCell := w.cellOf(box.Min)
		maxCell := w.cellOf(box.Max)
		for cx := minCell.x; cx <= maxCell.x; cx++ {
			for cy := minCell.y; cy <= maxCell.y; cy++ {
				for cz := minCell.z; cz <= maxCell.z; cz++ {
					k := cellKey{cx, cy, cz}
					w.grid[k] = append(w.grid[k], i)
				}
			}
		}
	}
	return w, nil
}

func (w *World) cellOf(v mapbake.Vec3) cellKey {
	return cellKey{
		x: int(math.Floor(v[0] / w.cellSize)),
		y: int(math.Floor(v[1] / w.cellSize)),
		z: int(math.Floor(v[2] / w.cellSize)),
	}
}

// Size returns the terrain edge length in meters.
func (w *World) Size() float64 { return w.size }

// CellSize returns the static-box spatial hash cell size in meters.
func (w *World) CellSize() float64 { return w.cellSize }

// PlayableSize returns the playable square edge length in meters.
func (w *World) PlayableSize() float64 {
	if w.pkg.PlayableSize > 0 {
		return w.pkg.PlayableSize
	}
	return w.size
}

// MapID returns the baked map identifier.
func (w *World) MapID() string { return w.pkg.MapID }

// SpawnZones returns the baked team spawn zones.
func (w *World) SpawnZones() []mapbake.SpawnZone {
	return append([]mapbake.SpawnZone(nil), w.pkg.SpawnZones...)
}

// VehicleSpawns returns the baked vehicle spawn points.
func (w *World) VehicleSpawns() []mapbake.VehicleSpawn {
	return append([]mapbake.VehicleSpawn(nil), w.pkg.VehicleSpawns...)
}

// ControlPoints returns the baked control points.
func (w *World) ControlPoints() []mapbake.ControlPoint {
	return append([]mapbake.ControlPoint(nil), w.pkg.ControlPoints...)
}

// Bounds returns the baked world bounds.
func (w *World) Bounds() mapbake.Box3 { return w.pkg.Bounds }

// Boxes returns all static collision boxes in baked order.
func (w *World) Boxes() []mapbake.StaticBox {
	return append([]mapbake.StaticBox(nil), w.boxes...)
}

// Box returns the box with the given id, if present.
func (w *World) Box(id string) (mapbake.StaticBox, bool) {
	for _, b := range w.boxes {
		if b.ID == id {
			return b, true
		}
	}
	return mapbake.StaticBox{}, false
}

// HeightAt samples the terrain heightfield at world (x, z) using bilinear
// interpolation, clamping to the map edge.
func (w *World) HeightAt(x, z float64) float64 {
	n := w.samples
	minCoord := -w.size / 2
	fx := (x - minCoord) / w.res
	fz := (z - minCoord) / w.res
	fx = clamp(fx, 0, float64(n-1))
	fz = clamp(fz, 0, float64(n-1))
	ix0 := int(math.Floor(fx))
	iz0 := int(math.Floor(fz))
	if ix0 >= n-1 {
		ix0 = n - 2
	}
	if iz0 >= n-1 {
		iz0 = n - 2
	}
	tx := fx - float64(ix0)
	tz := fz - float64(iz0)
	h00 := w.pkg.Terrain.Heights[iz0*n+ix0]
	h10 := w.pkg.Terrain.Heights[iz0*n+ix0+1]
	h01 := w.pkg.Terrain.Heights[(iz0+1)*n+ix0]
	h11 := w.pkg.Terrain.Heights[(iz0+1)*n+ix0+1]
	a := h00 + (h10-h00)*tx
	b := h01 + (h11-h01)*tx
	return a + (b-a)*tz
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// QueryBoxes returns all static boxes overlapping the inclusive AABB [min,max],
// ordered by baked index.
func (w *World) QueryBoxes(min, max mapbake.Vec3) []mapbake.StaticBox {
	idxs := w.queryIndices(min, max)
	out := make([]mapbake.StaticBox, 0, len(idxs))
	for _, i := range idxs {
		out = append(out, w.boxes[i])
	}
	return out
}

func (w *World) queryIndices(min, max mapbake.Vec3) []int {
	c0 := w.cellOf(min)
	c1 := w.cellOf(max)
	seen := make(map[int]bool)
	var out []int
	for cx := c0.x; cx <= c1.x; cx++ {
		for cy := c0.y; cy <= c1.y; cy++ {
			for cz := c0.z; cz <= c1.z; cz++ {
				for _, idx := range w.grid[cellKey{cx, cy, cz}] {
					if seen[idx] {
						continue
					}
					seen[idx] = true
					if boxesOverlapInclusive(w.boxes[idx], min, max) {
						out = append(out, idx)
					}
				}
			}
		}
	}
	sort.Ints(out)
	return out
}

func boxesOverlapInclusive(b mapbake.StaticBox, min, max mapbake.Vec3) bool {
	for i := 0; i < 3; i++ {
		if b.Min[i] > max[i] || b.Max[i] < min[i] {
			return false
		}
	}
	return true
}

func overlapStrict(aMin, aMax, bMin, bMax mapbake.Vec3) bool {
	const eps = 1e-9
	for i := 0; i < 3; i++ {
		if aMax[i] <= bMin[i]+eps || aMin[i] >= bMax[i]-eps {
			return false
		}
	}
	return true
}
