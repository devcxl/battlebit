package room

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// MoveState is the mutable per-player movement state simulated by StepMovement.
type MoveState struct {
	Pos       mapbake.Vec3
	Vel       mapbake.Vec3
	Yaw       float64
	Pitch     float64
	Grounded  bool
	Sprinting bool
	Stamina   float64
}

// StepMovement advances one player by dt using a client input. The client
// predictor mirrors this function exactly. Position is always derived from
// server-side input and collision; there is no way for clients to submit a
// position or velocity.
func StepMovement(world *mapcollision.World, cfg MoveConfig, st *MoveState, input protocol.ClientInput, dt float64) {
	if dt <= 0 {
		return
	}
	st.Yaw = input.Yaw
	st.Pitch = input.Pitch

	forwardX := -math.Sin(st.Yaw)
	forwardZ := -math.Cos(st.Yaw)
	rightX := math.Cos(st.Yaw)
	rightZ := -math.Sin(st.Yaw)

	fwd := -input.MoveZ
	strafe := input.MoveX
	mx := forwardX*fwd + rightX*strafe
	mz := forwardZ*fwd + rightZ*strafe
	mag := math.Hypot(mx, mz)
	if mag > 1 {
		mx /= mag
		mz /= mag
		mag = 1
	}
	moving := mag > 1e-6

	sprintHeld := input.Buttons&protocol.ButtonSprint != 0
	sprinting := sprintHeld && st.Stamina > 0 && st.Grounded && moving
	if sprinting {
		st.Stamina = math.Max(0, st.Stamina-cfg.StaminaDrain*dt)
	} else {
		st.Stamina = math.Min(cfg.StaminaMax, st.Stamina+cfg.StaminaRegen*dt)
	}
	speed := cfg.WalkSpeed
	if sprinting {
		speed = cfg.SprintSpeed
	}
	vx := mx * speed
	vz := mz * speed

	if input.Buttons&protocol.ButtonJump != 0 && st.Grounded {
		st.Vel[1] = cfg.JumpVelocity
		st.Grounded = false
	}
	if !st.Grounded {
		st.Vel[1] -= cfg.Gravity * dt
	} else if st.Vel[1] < 0 {
		st.Vel[1] = 0
	}

	dy := st.Vel[1] * dt
	if st.Grounded && st.Vel[1] <= 0 {
		// Ground snap: pull down by at most one maxStep each tick so slopes
		// and small ledges stay attached while bigger drops become airborne.
		dy = -cfg.MaxStep
	}

	playable := world.PlayableSize()
	minCoord := -playable/2 + cfg.Radius
	maxCoord := playable/2 - cfg.Radius
	if minCoord > maxCoord {
		minCoord, maxCoord = 0, 0
	}
	nextX := clamp(st.Pos[0]+vx*dt, minCoord, maxCoord)
	nextZ := clamp(st.Pos[2]+vz*dt, minCoord, maxCoord)
	delta := mapbake.Vec3{nextX - st.Pos[0], dy, nextZ - st.Pos[2]}

	res := world.MoveBox(st.Pos, cfg.Radius, cfg.Height, delta, cfg.MaxStep)
	st.Pos = res.Position

	switch {
	case dy < 0 && res.HitY:
		st.Grounded = true
		st.Vel[1] = 0
	case dy > 0 && res.HitY:
		// Ceiling hit while jumping: stop upward velocity, stay airborne.
		st.Vel[1] = 0
	case dy < 0:
		// Walked off an edge or still falling.
		st.Grounded = false
	}
	st.Sprinting = sprinting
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
