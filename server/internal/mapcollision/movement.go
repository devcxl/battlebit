package mapcollision

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

// MoveResult reports the post-move position and which axes were blocked.
type MoveResult struct {
	Position  mapbake.Vec3
	HitX      bool
	HitY      bool
	HitZ      bool
	SteppedUp bool
}

// MoveBox performs an axis-separated swept AABB move (X -> Z -> Y) with
// substepping to prevent tunneling. pos is the bottom-center (feet) of the
// AABB, halfWidth is the XZ half extent and height the vertical extent.
// Horizontal obstacles no taller than pos.y+maxStep are climbed automatically.
// A maxStep of 0 disables step-up. Typical player values are DefaultRadius,
// DefaultHeight, DefaultMaxStep (0.4m).
func (w *World) MoveBox(pos mapbake.Vec3, halfWidth, height float64, delta mapbake.Vec3, maxStep float64) MoveResult {
	w.mu.RLock()
	defer w.mu.RUnlock()
	res := MoveResult{Position: pos}
	if halfWidth <= 0 || height <= 0 {
		return res
	}
	if maxStep < 0 {
		maxStep = 0
	}
	total := math.Sqrt(delta[0]*delta[0] + delta[1]*delta[1] + delta[2]*delta[2])
	if total == 0 || math.IsNaN(total) || math.IsInf(total, 0) {
		return res
	}
	safeStep := halfWidth * 0.8
	if safeStep < 0.05 {
		safeStep = 0.05
	}
	substeps := int(math.Ceil(total / safeStep))
	if substeps < 1 {
		substeps = 1
	}
	sdx := delta[0] / float64(substeps)
	sdy := delta[1] / float64(substeps)
	sdz := delta[2] / float64(substeps)

	for i := 0; i < substeps; i++ {
		if sdx != 0 {
			p, hit, stepped := w.tryHorizontal(res.Position, 0, sdx, halfWidth, height, maxStep)
			res.Position = p
			res.HitX = res.HitX || hit
			res.SteppedUp = res.SteppedUp || stepped
		}
		if sdz != 0 {
			p, hit, stepped := w.tryHorizontal(res.Position, 2, sdz, halfWidth, height, maxStep)
			res.Position = p
			res.HitZ = res.HitZ || hit
			res.SteppedUp = res.SteppedUp || stepped
		}
		if sdy != 0 {
			p, hit := w.tryVertical(res.Position, sdy, halfWidth, height)
			res.Position = p
			res.HitY = res.HitY || hit
		}
	}
	return res
}

func (w *World) tryHorizontal(pos mapbake.Vec3, axis int, d, halfWidth, height, maxStep float64) (mapbake.Vec3, bool, bool) {
	const eps = 1e-9
	candidate := pos
	candidate[axis] += d
	baseY := pos[1]
	ground := w.terrainMaxFootprint(candidate[0], candidate[2], halfWidth)
	neededY := baseY
	if ground > neededY {
		neededY = ground
	}
	if neededY > baseY+maxStep+eps {
		return pos, true, false
	}

	minC := mapbake.Vec3{candidate[0] - halfWidth, baseY, candidate[2] - halfWidth}
	maxC := mapbake.Vec3{candidate[0] + halfWidth, baseY + height, candidate[2] + halfWidth}
	for _, idx := range w.queryIndices(minC, maxC) {
		box := w.boxes[idx]
		if !overlapStrict(minC, maxC, box.Min, box.Max) {
			continue
		}
		if box.Max[1] > baseY+maxStep+eps {
			return pos, true, false
		}
		if box.Max[1] > neededY {
			neededY = box.Max[1]
		}
	}
	if neededY > baseY+maxStep+eps {
		return pos, true, false
	}

	// Clearance check at the (possibly raised) position.
	minN := mapbake.Vec3{candidate[0] - halfWidth, neededY, candidate[2] - halfWidth}
	maxN := mapbake.Vec3{candidate[0] + halfWidth, neededY + height, candidate[2] + halfWidth}
	for _, idx := range w.queryIndices(minN, maxN) {
		box := w.boxes[idx]
		if overlapStrict(minN, maxN, box.Min, box.Max) {
			return pos, true, false
		}
	}

	candidate[1] = neededY
	stepped := neededY > baseY+eps
	return candidate, false, stepped
}

func (w *World) tryVertical(pos mapbake.Vec3, dy, halfWidth, height float64) (mapbake.Vec3, bool) {
	const eps = 1e-9
	candidateY := pos[1] + dy
	ground := w.terrainMaxFootprint(pos[0], pos[2], halfWidth)
	hit := false
	if candidateY < ground {
		candidateY = ground
		hit = true
	}
	footprintMin := mapbake.Vec3{pos[0] - halfWidth, math.Min(candidateY, pos[1]), pos[2] - halfWidth}
	footprintMax := mapbake.Vec3{pos[0] + halfWidth, math.Max(candidateY, pos[1]) + height, pos[2] + halfWidth}
	var overlaps []int
	for _, idx := range w.queryIndices(footprintMin, footprintMax) {
		box := w.boxes[idx]
		aMin := mapbake.Vec3{pos[0] - halfWidth, candidateY, pos[2] - halfWidth}
		aMax := mapbake.Vec3{pos[0] + halfWidth, candidateY + height, pos[2] + halfWidth}
		if overlapStrict(aMin, aMax, box.Min, box.Max) {
			overlaps = append(overlaps, idx)
		}
	}
	if len(overlaps) > 0 {
		if dy < 0 {
			bestTop := math.Inf(-1)
			for _, idx := range overlaps {
				box := w.boxes[idx]
				if box.Max[1] <= pos[1]+eps && box.Max[1] > bestTop {
					bestTop = box.Max[1]
				}
			}
			if bestTop > math.Inf(-1) {
				if bestTop > candidateY {
					candidateY = bestTop
				}
				if w.overlapsAt(pos[0], candidateY, pos[2], halfWidth, height) {
					return pos, true
				}
				hit = true
			} else {
				return pos, true
			}
		} else if dy > 0 {
			return pos, true
		} else {
			return pos, true
		}
	}
	if candidateY < ground {
		candidateY = ground
		hit = true
	}
	return mapbake.Vec3{pos[0], candidateY, pos[2]}, hit
}

func (w *World) overlapsAt(x, y, z, halfWidth, height float64) bool {
	min := mapbake.Vec3{x - halfWidth, y, z - halfWidth}
	max := mapbake.Vec3{x + halfWidth, y + height, z + halfWidth}
	for _, idx := range w.queryIndices(min, max) {
		box := w.boxes[idx]
		if overlapStrict(min, max, box.Min, box.Max) {
			return true
		}
	}
	return false
}

func (w *World) terrainMaxFootprint(x, z, halfWidth float64) float64 {
	h := w.HeightAt(x, z)
	for _, dx := range [2]float64{-halfWidth, halfWidth} {
		for _, dz := range [2]float64{-halfWidth, halfWidth} {
			if v := w.HeightAt(x+dx, z+dz); v > h {
				h = v
			}
		}
	}
	return h
}
