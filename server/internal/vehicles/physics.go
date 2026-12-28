package vehicles

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
)

// State is the minimal mutable ground-vehicle physics state.
type State struct {
	Pos           mapbake.Vec3
	Yaw           float64
	Speed         float64 // signed forward speed in m/s (+ forward)
	VerticalSpeed float64 // T32 flight vertical speed (m/s, + up)
	Pitch         float64 // T32 flight nose-down tilt (radians)
	Roll          float64 // T32 flight bank angle (radians, visual)
}

// Input is the driver control input for one fixed tick. Throttle/steer are
// derived from the shared ClientInput: throttle = -MoveZ, steer = MoveX.
type Input struct {
	Throttle float64
	Steer    float64
	Brake    bool
	Ascend   bool // helicopter collective up (ButtonJump)
	Descend  bool // helicopter collective down (ButtonCrouch)
}

// ForwardVector returns the world-space unit forward vector for yaw
// (shared camera convention: yaw=0 faces -Z, positive yaw rotates toward -X).
func ForwardVector(yaw float64) (float64, float64) {
	return -math.Sin(yaw), -math.Cos(yaw)
}

// RightVector returns the world-space unit right vector for yaw.
func RightVector(yaw float64) (float64, float64) {
	return math.Cos(yaw), -math.Sin(yaw)
}

// VelocityVector returns the vehicle's horizontal velocity for a signed speed.
func VelocityVector(yaw, speed float64) mapbake.Vec3 {
	fx, fz := ForwardVector(yaw)
	return mapbake.Vec3{fx * speed, 0, fz * speed}
}

// SeatWorldPos transforms a seat's local offset (x right, y up, -z forward)
// into world coordinates for a vehicle at pos/yaw.
func SeatWorldPos(def *Def, seat int, pos mapbake.Vec3, yaw float64) (mapbake.Vec3, bool) {
	s, ok := def.SeatByIndex(seat)
	if !ok {
		return mapbake.Vec3{}, false
	}
	return SeatLocalToWorld(s.Offset, pos, yaw), true
}

// SeatLocalToWorld rotates a local offset around Y by yaw and translates by pos.
func SeatLocalToWorld(offset [3]float64, pos mapbake.Vec3, yaw float64) mapbake.Vec3 {
	sin, cos := math.Sin(yaw), math.Cos(yaw)
	// Three.js Y rotation: x' = x*cos + z*sin, z' = -x*sin + z*cos.
	wx := offset[0]*cos + offset[2]*sin
	wz := -offset[0]*sin + offset[2]*cos
	return mapbake.Vec3{pos[0] + wx, pos[1] + offset[1], pos[2] + wz}
}

// LocalPointToWorld transforms an arbitrary local point using a vehicle pose.
func LocalPointToWorld(local [3]float64, pos mapbake.Vec3, yaw float64) mapbake.Vec3 {
	return SeatLocalToWorld(local, pos, yaw)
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

func moveToward(v, target, maxDelta float64) float64 {
	if v < target {
		return math.Min(target, v+maxDelta)
	}
	if v > target {
		return math.Max(target, v-maxDelta)
	}
	return v
}

func terrainMaxFootprint(world *mapcollision.World, x, z, halfWidth float64) float64 {
	h := world.HeightAt(x, z)
	for _, dx := range [2]float64{-halfWidth, halfWidth} {
		for _, dz := range [2]float64{-halfWidth, halfWidth} {
			if v := world.HeightAt(x+dx, z+dz); v > h {
				h = v
			}
		}
	}
	return h
}

// Step advances a ground vehicle by exactly one fixed tick deterministically.
//
// Model: simplified arcade ground physics.
//   - Throttle accelerates toward MaxForwardSpeed or MaxReverseSpeed; opposite
//     throttle and Brake decelerate using BrakeDeceleration; coasting uses
//     RollingDeceleration.
//   - Terrain grade along the forward axis applies a gravity deceleration
//     (uphill slows, downhill accelerates) for slope stability.
//   - Steering yaw rate scales with signed forward speed (no turning on the
//     spot; reversing reverses steering direction like a real car).
//   - Horizontal motion uses mapcollision.World.MoveBox swept AABB collision
//     (blocks walls/terrain cliffs, prevents tunneling); map bounds come from
//     World.PlayableSize() (never a hardcoded 400m constant).
//   - Ground constraint: vehicle Y snaps to the maximum terrain height under
//     its footprint each tick so it stays glued to slopes.
func Step(world *mapcollision.World, def *Def, st *State, in Input, dt float64) {
	if world == nil || def == nil || dt <= 0 {
		return
	}
	if def.Physics.Flight {
		stepFlight(world, def, st, in, dt)
		return
	}
	p := def.Physics
	throttle := clamp(in.Throttle, -1, 1)
	steer := clamp(in.Steer, -1, 1)
	speed := st.Speed
	yaw := st.Yaw

	// Longitudinal dynamics.
	switch {
	case in.Brake:
		speed = moveToward(speed, 0, p.BrakeDeceleration*dt)
	case throttle > 0:
		if speed < -0.01 {
			speed = moveToward(speed, 0, p.BrakeDeceleration*dt)
		} else {
			speed += p.Acceleration * throttle * dt
			if speed > p.MaxForwardSpeed {
				speed = p.MaxForwardSpeed
			}
		}
	case throttle < 0:
		if speed > 0.01 {
			speed = moveToward(speed, 0, p.BrakeDeceleration*dt)
		} else {
			speed += p.Acceleration * throttle * dt
			if speed < -p.MaxReverseSpeed {
				speed = -p.MaxReverseSpeed
			}
		}
	default:
		speed = moveToward(speed, 0, p.RollingDeceleration*dt)
	}

	// Slope gravity: sample terrain height ahead along the forward axis.
	fx, fz := ForwardVector(yaw)
	const slopeProbe = 1.0
	curH := world.HeightAt(st.Pos[0], st.Pos[2])
	aheadH := world.HeightAt(st.Pos[0]+fx*slopeProbe, st.Pos[2]+fz*slopeProbe)
	grade := (aheadH - curH) / slopeProbe
	if !in.Brake && p.SlopeGravityFactor > 0 && grade != 0 {
		speed -= 9.81 * p.SlopeGravityFactor * grade * dt
		if p.MaxForwardSpeed > 0 && speed > p.MaxForwardSpeed && throttle >= 0 {
			speed = p.MaxForwardSpeed
		}
		if p.MaxReverseSpeed > 0 && speed < -p.MaxReverseSpeed && throttle <= 0 {
			speed = -p.MaxReverseSpeed
		}
	}

	// Steering scales with signed speed for stable low-speed behavior.
	if math.Abs(speed) > 0.05 {
		scale := speed / p.SteerFullSpeed
		if scale > 1 {
			scale = 1
		}
		if scale < -1 {
			scale = -1
		}
		yaw += steer * p.SteerRate * scale * dt
	}

	// Horizontal swept collision + map bounds clamp.
	dx := fx * speed * dt
	dz := fz * speed * dt
	playable := world.PlayableSize()
	limit := playable/2 - p.CollisionHalfWidth
	if limit < 0 {
		limit = 0
	}
	targetX := clamp(st.Pos[0]+dx, -limit, limit)
	targetZ := clamp(st.Pos[2]+dz, -limit, limit)
	bounded := targetX != st.Pos[0]+dx || targetZ != st.Pos[2]+dz
	delta := mapbake.Vec3{targetX - st.Pos[0], 0, targetZ - st.Pos[2]}
	res := world.MoveBox(st.Pos, p.CollisionHalfWidth, p.CollisionHeight, delta, p.MaxStep)
	pos := res.Position
	if res.HitX || res.HitZ || bounded {
		speed = 0
	}

	// Ground constraint: stay glued to the terrain height under the footprint.
	ground := terrainMaxFootprint(world, pos[0], pos[2], p.CollisionHalfWidth)
	pos[1] = ground

	st.Pos = pos
	st.Yaw = yaw
	st.Speed = speed
}
