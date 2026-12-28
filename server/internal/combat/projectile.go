package combat

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
)

// CollisionWorld is the subset of mapcollision.World used by projectiles.
type CollisionWorld interface {
	Raycast(origin, dir mapbake.Vec3, maxDist float64) (mapcollision.RayHit, bool)
}

// Projectile is one server-authoritative bullet.
type Projectile struct {
	ID            uint64
	OwnerID       uint32
	Team          uint8
	WeaponID      string
	WeaponNumeric uint32
	// Weapon is the server-computed effective config (base + attachments) at
	// fire time; nil falls back to the base registry lookup for legacy paths.
	Weapon        *Weapon
	Pos           mapbake.Vec3
	Vel           mapbake.Vec3
	Life          float64
	MaxRange      float64
	Traveled      float64
	Gravity       float64
	DamageFalloff bool
	TargetPoses   map[uint32]TargetPose
	// VehicleTargets holds enemy vehicle poses captured at fire time (T32).
	VehicleTargets map[uint32]TargetPose
	// T31 explosive shell metadata (zero for bullets). When ExplosionRadius>0
	// the impact is resolved as a server-authoritative blast.
	ExplosionRadius float64
	ExplosionDamage float64
	VehicleDamage   float64
	VehicleAmmoType string
	SourceVehicleID uint32
	SourceSeat      uint32
	SourceSlot      string
}

// TargetPose is a player's pose captured at fire time (after lag-comp
// rewind). Pose stays fixed for the bullet's flight to keep hit adjudication
// fair and deterministic.
type TargetPose struct {
	ID     uint32
	Team   uint8
	Pos    mapbake.Vec3
	Radius float64
	Height float64
}

// TargetSnapshot is the live target description passed to StepProjectile;
// Pose and Alive come from the captured pose/live state.
type Target struct {
	ID     uint32
	Team   uint8
	Pos    mapbake.Vec3
	Radius float64
	Height float64
	Alive  bool
	// VehicleID is non-zero for vehicle AABB targets (T32 M134/vehicle guns).
	VehicleID uint32
	// BeaconID is non-empty for T28 deployable spawn beacon AABB targets.
	BeaconID string
}

// HitResult describes a projectile termination event.
type HitResult struct {
	Kind     string // "player" | "world" | "expired"
	Surface  string // "player" | "terrain" | "box" | "expired"
	Point    mapbake.Vec3
	Distance float64
	TargetID uint32
	// VehicleID is non-zero when Kind == "vehicle".
	VehicleID uint32
	// BeaconID is non-empty when Kind == "beacon".
	BeaconID   string
	Headshot   bool
	WorldBoxID string
}

// AimDirection converts yaw/pitch (radians; yaw=0 faces -Z, positive pitch
// looks up) into a unit direction vector matching the Three.js camera
// convention.
func AimDirection(yaw, pitch float64) mapbake.Vec3 {
	cp := math.Cos(pitch)
	return mapbake.Vec3{
		-math.Sin(yaw) * cp,
		math.Sin(pitch),
		-math.Cos(yaw) * cp,
	}
}

// NewProjectile constructs a projectile from a weapon definition, muzzle
// origin and normalized direction. Speed comes from Weapon.MuzzleVelocity;
// Gravity is Weapon.Gravity (0 = zero drop).
func NewProjectile(id uint64, ownerID uint32, team uint8, w *Weapon, origin, dir mapbake.Vec3) *Projectile {
	if w == nil {
		return nil
	}
	length := math.Sqrt(dir[0]*dir[0] + dir[1]*dir[1] + dir[2]*dir[2])
	if length < 1e-12 || math.IsNaN(length) || math.IsInf(length, 0) {
		return nil
	}
	d := mapbake.Vec3{dir[0] / length, dir[1] / length, dir[2] / length}
	return &Projectile{
		ID:            id,
		OwnerID:       ownerID,
		Team:          team,
		WeaponID:      w.ID,
		WeaponNumeric: w.NumericID,
		Weapon:        w,
		Pos:           origin,
		Vel: mapbake.Vec3{
			d[0] * w.MuzzleVelocity,
			d[1] * w.MuzzleVelocity,
			d[2] * w.MuzzleVelocity,
		},
		Life:          w.Lifetime,
		MaxRange:      w.MaxRange,
		Gravity:       w.Gravity,
		DamageFalloff: true,
		TargetPoses:   make(map[uint32]TargetPose),
	}
}

// StepProjectile advances one projectile by dt, integrating gravity and
// testing world geometry plus player body/head AABBs along each substep. It
// returns the terminating hit (if any) and whether the projectile survives.
func StepProjectile(world CollisionWorld, p *Projectile, targets []Target, cfg Config, dt float64) (HitResult, bool) {
	if p == nil {
		return HitResult{Kind: "expired", Surface: "expired"}, false
	}
	if dt <= 0 {
		return HitResult{}, p.Life > 0
	}
	if cfg.ProjectileSubstep <= 0 {
		cfg.ProjectileSubstep = 0.01
	}
	if cfg.GravityAcceleration <= 0 {
		cfg.GravityAcceleration = 9.81
	}
	remaining := dt
	for remaining > 1e-12 {
		if p.Life <= 0 {
			return HitResult{Kind: "expired", Surface: "expired", Point: p.Pos, Distance: p.Traveled}, false
		}
		step := cfg.ProjectileSubstep
		if step > remaining {
			step = remaining
		}
		if step > p.Life {
			step = p.Life
		}
		oldPos := p.Pos
		p.Vel[1] -= cfg.GravityAcceleration * p.Gravity * step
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

		// Nearest player hitbox along this segment.
		bestT := math.Inf(1)
		var bestTarget uint32
		var bestVehicle uint32
		var bestBeacon string
		bestHead := false
		for _, t := range targets {
			if !t.Alive || t.Team == p.Team {
				continue
			}
			if t.VehicleID == 0 && t.BeaconID == "" && t.ID == p.OwnerID {
				continue
			}
			if t.Radius <= 0 || t.Height <= 0 {
				continue
			}
			bodyMin := mapbake.Vec3{t.Pos[0] - t.Radius, t.Pos[1], t.Pos[2] - t.Radius}
			bodyMax := mapbake.Vec3{t.Pos[0] + t.Radius, t.Pos[1] + t.Height, t.Pos[2] + t.Radius}
			if bt, ok := segmentAABB(oldPos, delta, bodyMin, bodyMax); ok && bt < bestT-1e-9 {
				bestT = bt
				bestTarget = t.ID
				bestVehicle = t.VehicleID
				bestBeacon = t.BeaconID
				// Head is the top zone of the player AABB; determine after
				// computing the exact hit point so a narrower head box cannot
				// be shadowed by the wider body front face.
				headH := cfg.HeadHeight
				if headH > t.Height {
					headH = t.Height
				}
				hitY := oldPos[1] + delta[1]*bt
				bestHead = hitY >= t.Pos[1]+t.Height-headH-1e-9
			}
		}
		playerDist := math.Inf(1)
		if bestTarget != 0 || bestVehicle != 0 || bestBeacon != "" {
			playerDist = bestT * length
		}
		if !math.IsInf(playerDist, 1) && (!hasWorld || playerDist <= worldHit.T) {
			p.Pos = mapbake.Vec3{
				oldPos[0] + delta[0]*bestT,
				oldPos[1] + delta[1]*bestT,
				oldPos[2] + delta[2]*bestT,
			}
			p.Traveled += playerDist
			kind := "player"
			surface := "player"
			if bestVehicle != 0 {
				kind = "vehicle"
				surface = "vehicle"
			} else if bestBeacon != "" {
				kind = "beacon"
				surface = "beacon"
			}
			return HitResult{
				Kind:      kind,
				Surface:   surface,
				Point:     p.Pos,
				Distance:  p.Traveled,
				TargetID:  bestTarget,
				VehicleID: bestVehicle,
				BeaconID:  bestBeacon,
				Headshot:  bestHead,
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

// segmentAABB tests a finite segment origin + delta*t (t in [0,1]) against an
// AABB and returns the earliest hit parameter t.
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
