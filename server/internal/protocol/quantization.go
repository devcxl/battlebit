package protocol

import "math"

// Quantization constants shared with the TypeScript implementation.
//
// Coordinate convention follows the Three.js camera:
//   - yaw = 0 faces -Z, positive yaw rotates toward -X (right-handed, Y up)
//   - angles are in radians; pitch is clamped to +/-89 degrees
//   - positions are in meters, quantized at 1/64 m
//   - velocities are in m/s, quantized at 1/128 m/s
const (
	PositionScale = 64.0
	VelocityScale = 128.0
	MoveScale     = 127.0

	YawSteps   = 65536
	PitchSteps = 65535

	PositionBits = 24
	VelocityBits = 16
	AngleBits    = 16

	maxPitchRad = 89.0 * math.Pi / 180.0
)

func clampInt64(v, lo, hi int64) int64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func clampFloat64(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// roundHalfUp is used on both sides so Go and TS agree on tie-breaking.
func roundHalfUp(v float64) float64 {
	return math.Floor(v + 0.5)
}

func quantizePosition(v float64) int64 {
	q := roundHalfUp(v * PositionScale)
	return clampInt64(int64(q), -(1 << (PositionBits - 1)), (1<<(PositionBits-1))-1)
}

func dequantizePosition(q int64) float64 {
	return float64(q) / PositionScale
}

func quantizeVelocity(v float64) int64 {
	q := roundHalfUp(v * VelocityScale)
	return clampInt64(int64(q), -(1 << (VelocityBits - 1)), (1<<(VelocityBits-1))-1)
}

func dequantizeVelocity(q int64) float64 {
	return float64(q) / VelocityScale
}

func quantizeMove(v float64) int64 {
	v = clampFloat64(v, -1, 1)
	q := roundHalfUp(v * MoveScale)
	return clampInt64(int64(q), -127, 127)
}

func dequantizeMove(q int64) float64 {
	return float64(q) / MoveScale
}

func normalizeYaw(yaw float64) float64 {
	twoPi := 2 * math.Pi
	y := math.Mod(yaw, twoPi)
	if y < 0 {
		y += twoPi
	}
	return y
}

// encodeYaw maps yaw in radians to [0, 65536) where 0 is yaw=0 (facing -Z).
func encodeYaw(yaw float64) uint16 {
	y := normalizeYaw(yaw)
	q := roundHalfUp(y / (2 * math.Pi) * YawSteps)
	q = math.Mod(q, YawSteps)
	return uint16(q)
}

// decodeYaw maps the wire angle back into [-pi, pi).
func decodeYaw(q uint16) float64 {
	y := float64(q) / YawSteps * (2 * math.Pi)
	if y >= math.Pi {
		y -= 2 * math.Pi
	}
	return y
}

// encodePitch clamps to +/-89 degrees then maps linearly to [0, 65535].
func encodePitch(pitch float64) uint16 {
	p := clampFloat64(pitch, -maxPitchRad, maxPitchRad)
	q := roundHalfUp((p + maxPitchRad) / (2 * maxPitchRad) * PitchSteps)
	q = clampFloat64(q, 0, PitchSteps)
	return uint16(q)
}

func decodePitch(q uint16) float64 {
	return -maxPitchRad + float64(q)/PitchSteps*(2*maxPitchRad)
}
