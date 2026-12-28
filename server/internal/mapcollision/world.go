// Package mapcollision loads a baked server collision package and provides
// parameterized terrain heightfield, static-box spatial hash, raycast and
// swept AABB movement queries. Nothing here assumes a 400m map size.
package mapcollision

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"sync"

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

// World is a queryable baked collision world. Static boxes may be updated at
// runtime (destroyed parts replaced by rubble) through RemoveBox/AddBox/
// ReplaceBoxes; all queries observe the current box set.
type World struct {
	mu       sync.RWMutex
	pkg      mapbake.CollisionPackage
	samples  int // samples per side
	size     float64
	res      float64
	cellSize float64
	boxes    []mapbake.StaticBox
	grid     map[cellKey][]int
	idIndex  map[string]int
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
		idIndex:  make(map[string]int, len(pkg.StaticBoxes)),
	}
	w.rebuildIndexLocked()
	return w, nil
}

// rebuildIndexLocked rebuilds the spatial hash and id index from boxes.
func (w *World) rebuildIndexLocked() {
	w.grid = make(map[cellKey][]int)
	w.idIndex = make(map[string]int, len(w.boxes))
	for i, box := range w.boxes {
		w.idIndex[box.ID] = i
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
}

func validateDynamicBox(b mapbake.StaticBox) error {
	if b.ID == "" {
		return fmt.Errorf("dynamic box id is required")
	}
	for i := 0; i < 3; i++ {
		if math.IsNaN(b.Min[i]) || math.IsInf(b.Min[i], 0) || math.IsNaN(b.Max[i]) || math.IsInf(b.Max[i], 0) {
			return fmt.Errorf("box %q contains non-finite coordinate", b.ID)
		}
		if b.Min[i] > b.Max[i] {
			return fmt.Errorf("box %q min[%d] > max[%d]", b.ID, i, i)
		}
	}
	return nil
}

// RemoveBox removes the box with the given id from the collision world. It
// returns false when the id is not present. The spatial hash is rebuilt
// deterministically in the remaining baked order.
func (w *World) RemoveBox(id string) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	idx, ok := w.idIndex[id]
	if !ok {
		return false
	}
	boxes := make([]mapbake.StaticBox, 0, len(w.boxes)-1)
	boxes = append(boxes, w.boxes[:idx]...)
	boxes = append(boxes, w.boxes[idx+1:]...)
	w.boxes = boxes
	w.rebuildIndexLocked()
	return true
}

// AddBox appends a dynamic box (e.g. rubble) to the collision world. It fails
// when a box with the same id already exists.
func (w *World) AddBox(box mapbake.StaticBox) error {
	if err := validateDynamicBox(box); err != nil {
		return err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if _, exists := w.idIndex[box.ID]; exists {
		return fmt.Errorf("duplicate box id %q", box.ID)
	}
	w.boxes = append(w.boxes, box)
	w.rebuildIndexLocked()
	return nil
}

// BoxChange is one atomic collision-world update: remove then add boxes.
type BoxChange struct {
	RemoveIDs []string
	Add       []mapbake.StaticBox
}

// ReplaceBoxes atomically removes boxes by id and appends new dynamic boxes.
// All removals/additions are validated before any mutation.
func (w *World) ReplaceBoxes(change BoxChange) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	removed := make(map[string]bool, len(change.RemoveIDs))
	for _, id := range change.RemoveIDs {
		if _, ok := w.idIndex[id]; !ok {
			return fmt.Errorf("remove unknown box id %q", id)
		}
		if removed[id] {
			return fmt.Errorf("duplicate remove id %q", id)
		}
		removed[id] = true
	}
	added := make(map[string]bool, len(change.Add))
	for _, box := range change.Add {
		if err := validateDynamicBox(box); err != nil {
			return err
		}
		if _, exists := w.idIndex[box.ID]; exists && !removed[box.ID] {
			return fmt.Errorf("duplicate box id %q", box.ID)
		}
		if added[box.ID] {
			return fmt.Errorf("duplicate add box id %q", box.ID)
		}
		added[box.ID] = true
	}
	next := make([]mapbake.StaticBox, 0, len(w.boxes)-len(removed)+len(change.Add))
	for _, box := range w.boxes {
		if removed[box.ID] {
			continue
		}
		next = append(next, box)
	}
	next = append(next, change.Add...)
	w.boxes = next
	w.rebuildIndexLocked()
	return nil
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

// Boxes returns all current collision boxes in deterministic order.
func (w *World) Boxes() []mapbake.StaticBox {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return append([]mapbake.StaticBox(nil), w.boxes...)
}

// Box returns the box with the given id, if present.
func (w *World) Box(id string) (mapbake.StaticBox, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	if idx, ok := w.idIndex[id]; ok && idx >= 0 && idx < len(w.boxes) {
		return w.boxes[idx], true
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
	w.mu.RLock()
	defer w.mu.RUnlock()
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
