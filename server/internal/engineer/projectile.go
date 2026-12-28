package engineer

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
)

// Raycaster is the collision world subset used by RPG projectile flight.
type Raycaster interface {
	Raycast(origin, dir mapbake.Vec3, maxDist float64) (mapcollision.RayHit, bool)
}

// TargetBox is one axis-aligned collider (player or vehicle) for RPG hits.
type TargetBox struct {
	ID   uint32
	Kind string // "player" | "vehicle"
	Team uint8
	Min  mapbake.Vec3
	Max  mapbake.Vec3
}

// Projectile is one server-authoritative RPG rocket in flight.
type Projectile struct {
	ID       uint64
	OwnerID  uint32
	Team     uint8
	Variant  string
	AmmoType string
	Pos      mapbake.Vec3
	Vel      mapbake.Vec3
	Life     float64
	MaxRange float64
	Gravity  float64
	Traveled float64
}

// HitResult describes the terminating collision of an RPG projectile.
type HitResult struct {
	Kind       string // "player" | "vehicle" | "world" | "expired"
	Surface    string // "player" | "vehicle" | "terrain" | "box" | "expired"
	Point      mapbake.Vec3
	Distance   float64
	TargetID   uint32
	TargetKind string
	WorldBoxID string
}

// NewProjectile initializes an RPG projectile from a variant, origin and aim
// direction (direction is normalized internally).
func NewProjectile(id uint64, ownerID uint32, team uint8, v *Variant, origin, dir mapbake.Vec3) *Projectile {
	if v == nil {
		return nil
	}
	l := math.Sqrt(dir[0]*dir[0] + dir[1]*dir[1] + dir[2]*dir[2])
	if l < 1e-12 || math.IsNaN(l) || math.IsInf(l, 0) {
		return nil
	}
	d := mapbake.Vec3{dir[0] / l, dir[1] / l, dir[2] / l}
	return &Projectile{
		ID:       id,
		OwnerID:  ownerID,
		Team:     team,
		Variant:  v.ID,
		AmmoType: v.AmmoType,
		Pos:      origin,
		Vel: mapbake.Vec3{
			d[0] * v.MuzzleVelocity,
			d[1] * v.MuzzleVelocity,
			d[2] * v.MuzzleVelocity,
		},
		Life:     v.Lifetime,
		MaxRange: v.MaxRange,
		Gravity:  v.Gravity,
	}
}

// StepProjectile advances an RPG projectile by dt with deterministic substeps
// (gravity, world raycast, target AABB sweep). It returns the terminating hit
// and whether the projectile remains in flight. Expiry returns an "expired"
// hit so the room can detonate the warhead where it stopped.
func StepProjectile(world Raycaster, p *Projectile, boxes []TargetBox, dt, substep, gravityAccel float64) (HitResult, bool) {
	if p == nil {
		return HitResult{Kind: "expired", Surface: "expired"}, false
	}
	if dt <= 0 {
		return HitResult{}, p.Life > 0
	}
	if substep <= 0 {
		substep = 0.01
	}
	if gravityAccel <= 0 {
		gravityAccel = 9.81
	}
	remaining := dt
	for remaining > 1e-12 {
		if p.Life <= 0 {
			return HitResult{Kind: "expired", Surface: "expired", Point: p.Pos, Distance: p.Traveled}, false
		}
		step := substep
		if step > remaining {
			step = remaining
		}
		if step > p.Life {
			step = p.Life
		}
		oldPos := p.Pos
		p.Vel[1] -= gravityAccel * p.Gravity * step
		delta := mapbake.Vec3{p.Vel[0] * step, p.Vel[1] * step, p.Vel[2] * step}
		length := math.Sqrt(delta[0]*delta[0] + delta[1]*delta[1] + delta[2]*delta[2])
		if length < 1e-12 {
			remaining -= step
			p.Life -= step
			continue
		}
		if p.MaxRange > 0 && p.Traveled+length > p.MaxRange {
			frac := (p.MaxRange - p.Traveled) / length
			if frac < 0 {
				frac = 0
			}
			delta = mapbake.Vec3{delta[0] * frac, delta[1] * frac, delta[2] * frac}
			length = p.MaxRange - p.Traveled
		}
		dir := mapbake.Vec3{delta[0] / length, delta[1] / length, delta[2] / length}
		var worldHit mapcollision.RayHit
		hasWorld := false
		if world != nil {
			if hit, ok := world.Raycast(oldPos, dir, length); ok {
				worldHit = hit
				hasWorld = true
			}
		}
		// Nearest target box hit along segment.
		bestT := math.Inf(1)
		bestID := uint32(0)
		bestKind := ""
		for _, b := range boxes {
			bt, ok := segmentAABB(oldPos, delta, b.Min, b.Max)
			if !ok || bt >= bestT-1e-9 {
				continue
			}
			bestT = bt
			bestID = b.ID
			bestKind = b.Kind
		}
		boxDist := math.Inf(1)
		if bestKind != "" {
			boxDist = bestT * length
		}
		if !math.IsInf(boxDist, 1) && (!hasWorld || boxDist <= worldHit.T) {
			p.Pos = mapbake.Vec3{
				oldPos[0] + delta[0]*bestT,
				oldPos[1] + delta[1]*bestT,
				oldPos[2] + delta[2]*bestT,
			}
			p.Traveled += boxDist
			return HitResult{
				Kind:       bestKind,
				Surface:    bestKind,
				Point:      p.Pos,
				Distance:   p.Traveled,
				TargetID:   bestID,
				TargetKind: bestKind,
			}, false
		}
		if hasWorld {
			p.Pos = worldHit.Point
			p.Traveled += worldHit.T
			surface := worldHit.Kind
			if surface == "" {
				surface = "world"
			}
			return HitResult{
				Kind:       "world",
				Surface:    surface,
				Point:      worldHit.Point,
				Distance:   p.Traveled,
				WorldBoxID: worldHit.BoxID,
			}, false
		}
		p.Pos = mapbake.Vec3{
			oldPos[0] + delta[0],
			oldPos[1] + delta[1],
			oldPos[2] + delta[2],
		}
		p.Traveled += length
		remaining -= step
		p.Life -= step
		if p.MaxRange > 0 && p.Traveled >= p.MaxRange-1e-9 {
			return HitResult{Kind: "expired", Surface: "expired", Point: p.Pos, Distance: p.Traveled}, false
		}
	}
	if p.Life <= 0 {
		return HitResult{Kind: "expired", Surface: "expired", Point: p.Pos, Distance: p.Traveled}, false
	}
	return HitResult{}, true
}

func segmentAABB(origin, delta, min, max mapbake.Vec3) (float64, bool) {
	tmin := 0.0
	tmax := 1.0
	for i := 0; i < 3; i++ {
		if math.Abs(delta[i]) < 1e-15 {
			if origin[i] < min[i] || origin[i] > max[i] {
				return 0, false
			}
			continue
		}
		t1 := (min[i] - origin[i]) / delta[i]
		t2 := (max[i] - origin[i]) / delta[i]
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
	if tmax < 0 || tmin > 1 {
		return 0, false
	}
	if tmin < 0 {
		tmin = 0
	}
	return tmin, true
}
