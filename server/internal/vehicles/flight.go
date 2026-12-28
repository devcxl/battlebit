package vehicles

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
)

// stepFlight advances a T32 simplified helicopter by exactly one fixed tick.
//
// Design model (all parameters live in Def.Physics, deterministic, no random):
//   - Cyclic forward/back tilt (throttle = -MoveZ) drives nose pitch toward
//     ±MaxTilt; horizontal speed follows pitch toward ±MaxForward/MaxReverse
//     and auto-decays to zero when the cyclic is released (attitude recovery +
//     velocity damping).
//   - Yaw (steer = MoveX) rotates the helicopter directly at SteerRate (can yaw
//     on the spot); roll banks toward MaxRoll and auto-levels when released.
//   - Collective (Ascend/Descend = ButtonJump/ButtonCrouch) drives vertical
//     speed toward MaxClimb/MaxDescent; with no input vertical speed damps to
//     zero so the helicopter hovers stably.
//   - Collision: horizontal and vertical moves use mapcollision.World.MoveBox
//     separately (no step-up, so walls/roofs/terrain block or catch the
//     helicopter); map boundary comes from World.PlayableSize() and altitude is
//     capped at MaxAltitude above the local terrain (all map-size parametric).
func stepFlight(world *mapcollision.World, def *Def, st *State, in Input, dt float64) {
	p := def.Physics
	throttle := clamp(in.Throttle, -1, 1)
	steer := clamp(in.Steer, -1, 1)

	// Attitude: pitch responds smoothly and auto-levels with no input.
	targetPitch := throttle * p.MaxTilt
	st.Pitch = moveToward(st.Pitch, targetPitch, p.PitchRate*dt)

	// Horizontal target speed from current nose-down attitude.
	var targetSpeed float64
	if p.MaxTilt > 0 {
		ratio := st.Pitch / p.MaxTilt
		if ratio >= 0 {
			targetSpeed = ratio * p.MaxForwardSpeed
		} else {
			targetSpeed = ratio * p.MaxReverseSpeed
		}
	}
	accel := p.Acceleration
	if throttle == 0 {
		accel = p.RollingDeceleration
	}
	if throttle != 0 && ((targetSpeed > 0 && st.Speed < 0) || (targetSpeed < 0 && st.Speed > 0)) {
		accel = p.BrakeDeceleration
	}
	if accel <= 0 {
		accel = p.Acceleration
	}
	st.Speed = moveToward(st.Speed, targetSpeed, accel*dt)
	if st.Speed > p.MaxForwardSpeed {
		st.Speed = p.MaxForwardSpeed
	}
	if st.Speed < -p.MaxReverseSpeed {
		st.Speed = -p.MaxReverseSpeed
	}

	// Yaw + visual bank with auto-leveling.
	st.Yaw += steer * p.SteerRate * dt
	st.Roll = moveToward(st.Roll, -steer*p.MaxRoll, p.RollRate*dt)

	// Collective vertical speed.
	groundNow := terrainMaxFootprint(world, st.Pos[0], st.Pos[2], p.CollisionHalfWidth)
	onGround := st.Pos[1] <= groundNow+1e-6 && st.VerticalSpeed <= 0
	var targetV float64
	if in.Ascend && !in.Descend {
		targetV = p.MaxClimbSpeed
	} else if in.Descend && !in.Ascend {
		targetV = -p.MaxDescentSpeed
	}
	if onGround && targetV <= 0 {
		st.VerticalSpeed = 0
	} else {
		vAccel := p.VerticalAcceleration
		if targetV == 0 {
			vAccel = p.VerticalDamping
		}
		if vAccel <= 0 {
			vAccel = p.VerticalAcceleration
		}
		st.VerticalSpeed = moveToward(st.VerticalSpeed, targetV, vAccel*dt)
		if st.VerticalSpeed > p.MaxClimbSpeed {
			st.VerticalSpeed = p.MaxClimbSpeed
		}
		if st.VerticalSpeed < -p.MaxDescentSpeed {
			st.VerticalSpeed = -p.MaxDescentSpeed
		}
	}

	// Horizontal swept collision with map bounds clamp (no step-up in flight).
	fx, fz := ForwardVector(st.Yaw)
	playable := world.PlayableSize()
	limit := playable/2 - p.CollisionHalfWidth
	if limit < 0 {
		limit = 0
	}
	rawX := st.Pos[0] + fx*st.Speed*dt
	rawZ := st.Pos[2] + fz*st.Speed*dt
	targetX := clamp(rawX, -limit, limit)
	targetZ := clamp(rawZ, -limit, limit)
	bounded := targetX != rawX || targetZ != rawZ
	deltaH := mapbake.Vec3{targetX - st.Pos[0], 0, targetZ - st.Pos[2]}
	if deltaH[0] != 0 || deltaH[2] != 0 {
		res := world.MoveBox(st.Pos, p.CollisionHalfWidth, p.CollisionHeight, deltaH, 0)
		st.Pos = res.Position
		if res.HitX || res.HitZ || bounded {
			st.Speed = 0
		}
	} else if bounded {
		st.Speed = 0
	}

	// Vertical collision (terrain/roofs/undersides) + altitude ceiling.
	if st.VerticalSpeed != 0 {
		dy := st.VerticalSpeed * dt
		res := world.MoveBox(st.Pos, p.CollisionHalfWidth, p.CollisionHeight, mapbake.Vec3{0, dy, 0}, 0)
		st.Pos = res.Position
		if res.HitY {
			st.VerticalSpeed = 0
			st.Pitch = moveToward(st.Pitch, 0, p.PitchRate*dt)
		}
	}
	ground := terrainMaxFootprint(world, st.Pos[0], st.Pos[2], p.CollisionHalfWidth)
	if p.MaxAltitude > 0 && st.Pos[1] > ground+p.MaxAltitude {
		st.Pos[1] = ground + p.MaxAltitude
		if st.VerticalSpeed > 0 {
			st.VerticalSpeed = 0
		}
	}
	if st.Pos[1] < ground {
		st.Pos[1] = ground
		if st.VerticalSpeed < 0 {
			st.VerticalSpeed = 0
		}
	}
}

// ClampAimYaw confines an absolute aim yaw to the gun mount's arc around the
// vehicle's yaw. Returns the clamped absolute yaw and the relative offset.
func ClampAimYaw(aimYaw, vehicleYaw, mountOffset, arc float64) (float64, float64) {
	mountYaw := vehicleYaw + mountOffset
	rel := wrapAngle(aimYaw - mountYaw)
	if arc > 0 {
		half := arc / 2
		rel = clamp(rel, -half, half)
	}
	return wrapAngle(mountYaw + rel), rel
}

// ClampAimPitch confines aim pitch to [min, max].
func ClampAimPitch(pitch, pitchMin, pitchMax float64) float64 {
	return clamp(pitch, pitchMin, pitchMax)
}

func wrapAngle(a float64) float64 {
	for a > math.Pi {
		a -= 2 * math.Pi
	}
	for a < -math.Pi {
		a += 2 * math.Pi
	}
	return a
}
