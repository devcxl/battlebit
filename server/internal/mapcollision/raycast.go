package mapcollision

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

// RayHit is the nearest raycast intersection.
type RayHit struct {
	T     float64
	Point mapbake.Vec3
	Kind  string // "terrain" | "box"
	BoxID string
}

// Raycast returns the nearest hit along a ray against terrain and static boxes.
// dir is normalized internally; maxDist is in meters.
func (w *World) Raycast(origin, dir mapbake.Vec3, maxDist float64) (RayHit, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	if maxDist < 0 {
		return RayHit{}, false
	}
	length := math.Sqrt(dir[0]*dir[0] + dir[1]*dir[1] + dir[2]*dir[2])
	if length == 0 || math.IsNaN(length) || math.IsInf(length, 0) {
		return RayHit{}, false
	}
	d := mapbake.Vec3{dir[0] / length, dir[1] / length, dir[2] / length}

	// Starting below terrain is an immediate hit.
	if origin[1] < w.HeightAt(origin[0], origin[2])-1e-9 {
		return RayHit{T: 0, Point: origin, Kind: "terrain"}, true
	}

	boxT, boxIdx, boxHit := w.raycastBoxes(origin, d, maxDist)
	terrainT, terrainHit := w.raycastTerrain(origin, d, maxDist)

	if boxHit && (!terrainHit || boxT <= terrainT) {
		return RayHit{
			T:     boxT,
			Point: mapbake.Vec3{origin[0] + d[0]*boxT, origin[1] + d[1]*boxT, origin[2] + d[2]*boxT},
			Kind:  "box",
			BoxID: w.boxes[boxIdx].ID,
		}, true
	}
	if terrainHit {
		return RayHit{
			T:     terrainT,
			Point: mapbake.Vec3{origin[0] + d[0]*terrainT, origin[1] + d[1]*terrainT, origin[2] + d[2]*terrainT},
			Kind:  "terrain",
		}, true
	}
	return RayHit{}, false
}

// raycastBoxes walks the spatial hash grid with a 3D DDA and slab-tests boxes
// in each visited cell.
func (w *World) raycastBoxes(origin, dir mapbake.Vec3, maxDist float64) (float64, int, bool) {
	cs := w.cellSize
	cx := int(math.Floor(origin[0] / cs))
	cy := int(math.Floor(origin[1] / cs))
	cz := int(math.Floor(origin[2] / cs))

	stepX, tMaxX, tDeltaX := ddaAxis(origin[0], dir[0], float64(cx), cs)
	stepY, tMaxY, tDeltaY := ddaAxis(origin[1], dir[1], float64(cy), cs)
	stepZ, tMaxZ, tDeltaZ := ddaAxis(origin[2], dir[2], float64(cz), cs)

	bestT := math.Inf(1)
	bestIdx := -1
	seen := make(map[int]bool)
	t := 0.0
	steps := 0
	for t <= maxDist+1e-9 && t <= bestT+1e-9 {
		steps++
		if steps > 1_000_000 {
			break
		}
		for _, idx := range w.grid[cellKey{cx, cy, cz}] {
			if seen[idx] {
				continue
			}
			seen[idx] = true
			if bt, ok := raySlab(w.boxes[idx], origin, dir); ok && bt <= maxDist && bt < bestT {
				bestT = bt
				bestIdx = idx
			}
		}
		nextT := math.Min(tMaxX, math.Min(tMaxY, tMaxZ))
		if nextT > maxDist+1e-9 || nextT > bestT {
			break
		}
		if stepX == 0 && stepY == 0 && stepZ == 0 {
			break
		}
		if tMaxX <= tMaxY && tMaxX <= tMaxZ {
			t = tMaxX
			cx += stepX
			tMaxX += tDeltaX
		} else if tMaxY <= tMaxZ {
			t = tMaxY
			cy += stepY
			tMaxY += tDeltaY
		} else {
			t = tMaxZ
			cz += stepZ
			tMaxZ += tDeltaZ
		}
	}
	if bestIdx < 0 {
		return 0, -1, false
	}
	return bestT, bestIdx, true
}

func ddaAxis(origin, dir, cellIdx, cellSize float64) (step int, tMax, tDelta float64) {
	if dir > 0 {
		step = 1
		boundary := (cellIdx + 1) * cellSize
		return step, (boundary - origin) / dir, cellSize / dir
	}
	if dir < 0 {
		step = -1
		boundary := cellIdx * cellSize
		return step, (boundary - origin) / dir, -cellSize / dir
	}
	return 0, math.Inf(1), math.Inf(1)
}

func raySlab(box mapbake.StaticBox, origin, dir mapbake.Vec3) (float64, bool) {
	tmin := math.Inf(-1)
	tmax := math.Inf(1)
	for i := 0; i < 3; i++ {
		if math.Abs(dir[i]) < 1e-15 {
			if origin[i] < box.Min[i] || origin[i] > box.Max[i] {
				return 0, false
			}
			continue
		}
		t1 := (box.Min[i] - origin[i]) / dir[i]
		t2 := (box.Max[i] - origin[i]) / dir[i]
		if t1 > t2 {
			t1, t2 = t2, t1
		}
		if t1 > tmin {
			tmin = t1
		}
		if t2 < tmax {
			tmax = t2
		}
		if tmin > tmax {
			return 0, false
		}
	}
	if tmax < 0 {
		return 0, false
	}
	if tmin < 0 {
		tmin = 0
	}
	return tmin, true
}

// raycastTerrain marches heightfield cells along the ray (2D DDA) and finds
// the first crossing of the bilinear terrain surface.
func (w *World) raycastTerrain(origin, dir mapbake.Vec3, maxDist float64) (float64, bool) {
	minX, minZ := -w.size/2, -w.size/2
	maxX, maxZ := w.size/2, w.size/2
	tStart, tEnd, ok := rayBoundsInterval(origin, dir, minX, maxX, minZ, maxZ, maxDist)
	if !ok {
		return 0, false
	}
	cells := w.samples - 1
	if cells < 1 {
		return 0, false
	}

	// Cell at tStart.
	px := origin[0] + dir[0]*tStart
	pz := origin[2] + dir[2]*tStart
	ix := int(math.Floor((px - minX) / w.res))
	iz := int(math.Floor((pz - minZ) / w.res))
	ix = int(clamp(float64(ix), 0, float64(cells-1)))
	iz = int(clamp(float64(iz), 0, float64(cells-1)))

	var stepX, stepZ int
	var tMaxX, tMaxZ, tDeltaX, tDeltaZ float64
	if dir[0] > 0 {
		stepX = 1
		tMaxX = (minX + float64(ix+1)*w.res - origin[0]) / dir[0]
		tDeltaX = w.res / dir[0]
	} else if dir[0] < 0 {
		stepX = -1
		tMaxX = (minX + float64(ix)*w.res - origin[0]) / dir[0]
		tDeltaX = -w.res / dir[0]
	} else {
		tMaxX, tDeltaX = math.Inf(1), math.Inf(1)
	}
	if dir[2] > 0 {
		stepZ = 1
		tMaxZ = (minZ + float64(iz+1)*w.res - origin[2]) / dir[2]
		tDeltaZ = w.res / dir[2]
	} else if dir[2] < 0 {
		stepZ = -1
		tMaxZ = (minZ + float64(iz)*w.res - origin[2]) / dir[2]
		tDeltaZ = -w.res / dir[2]
	} else {
		tMaxZ, tDeltaZ = math.Inf(1), math.Inf(1)
	}

	t := tStart
	for steps := 0; steps < 1_000_000; steps++ {
		if ix < 0 || ix >= cells || iz < 0 || iz >= cells {
			break
		}
		nextT := math.Min(math.Min(tMaxX, tMaxZ), tEnd)
		if nextT < t {
			nextT = t
		}
		if f0 := rayMinusTerrain(w, origin, dir, t); f0 <= 0 {
			return t, true
		}
		if f1 := rayMinusTerrain(w, origin, dir, nextT); f1 <= 0 {
			lo, hi := t, nextT
			for k := 0; k < 40; k++ {
				mid := (lo + hi) / 2
				if rayMinusTerrain(w, origin, dir, mid) <= 0 {
					hi = mid
				} else {
					lo = mid
				}
			}
			return hi, true
		}
		if nextT >= tEnd {
			break
		}
		t = nextT
		if tMaxX <= tMaxZ {
			if stepX == 0 {
				break
			}
			ix += stepX
			tMaxX += tDeltaX
		} else {
			if stepZ == 0 {
				break
			}
			iz += stepZ
			tMaxZ += tDeltaZ
		}
	}
	return 0, false
}

func rayMinusTerrain(w *World, origin, dir mapbake.Vec3, t float64) float64 {
	x := origin[0] + dir[0]*t
	z := origin[2] + dir[2]*t
	y := origin[1] + dir[1]*t
	return y - w.HeightAt(x, z)
}

func rayBoundsInterval(origin, dir mapbake.Vec3, minX, maxX, minZ, maxZ, maxDist float64) (float64, float64, bool) {
	tmin := 0.0
	tmax := maxDist
	checkAxis := func(o, d, lo, hi float64) bool {
		if math.Abs(d) < 1e-15 {
			return o >= lo && o <= hi
		}
		t1 := (lo - o) / d
		t2 := (hi - o) / d
		if t1 > t2 {
			t1, t2 = t2, t1
		}
		if t1 > tmin {
			tmin = t1
		}
		if t2 < tmax {
			tmax = t2
		}
		return tmin <= tmax
	}
	if !checkAxis(origin[0], dir[0], minX, maxX) {
		return 0, 0, false
	}
	if !checkAxis(origin[2], dir[2], minZ, maxZ) {
		return 0, 0, false
	}
	if tmin > tmax || tmax < 0 {
		return 0, 0, false
	}
	if tmin < 0 {
		tmin = 0
	}
	return tmin, tmax, true
}
