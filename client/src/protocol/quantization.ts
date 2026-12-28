/**
 * Quantization shared with Go. Conventions follow Three.js camera:
 * yaw=0 faces -Z, radians, pitch clamped to +/-89 degrees,
 * positions in meters at 1/64 m, velocities in m/s at 1/128 m/s.
 */

export const POSITION_SCALE = 64;
export const VELOCITY_SCALE = 128;
export const MOVE_SCALE = 127;
export const YAW_STEPS = 65536;
export const PITCH_STEPS = 65535;
export const POSITION_BITS = 24;
export const VELOCITY_BITS = 16;
export const ANGLE_BITS = 16;

const TWO_PI = 2 * Math.PI;
export const MAX_PITCH = (89 * Math.PI) / 180;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function roundHalfUp(v: number): number {
  return Math.floor(v + 0.5);
}

export function quantizePosition(v: number): number {
  const q = roundHalfUp(v * POSITION_SCALE);
  return clamp(q, -(2 ** (POSITION_BITS - 1)), 2 ** (POSITION_BITS - 1) - 1);
}

export function dequantizePosition(q: number): number {
  return q / POSITION_SCALE;
}

export function quantizeVelocity(v: number): number {
  const q = roundHalfUp(v * VELOCITY_SCALE);
  return clamp(q, -(2 ** (VELOCITY_BITS - 1)), 2 ** (VELOCITY_BITS - 1) - 1);
}

export function dequantizeVelocity(q: number): number {
  return q / VELOCITY_SCALE;
}

export function quantizeMove(v: number): number {
  const q = roundHalfUp(clamp(v, -1, 1) * MOVE_SCALE);
  return clamp(q, -127, 127);
}

export function dequantizeMove(q: number): number {
  return q / MOVE_SCALE;
}

export function normalizeYaw(yaw: number): number {
  let y = yaw % TWO_PI;
  if (y < 0) {
    y += TWO_PI;
  }
  return y;
}

export function encodeYaw(yaw: number): number {
  const y = normalizeYaw(yaw);
  const q = roundHalfUp((y / TWO_PI) * YAW_STEPS);
  return q % YAW_STEPS;
}

export function decodeYaw(q: number): number {
  let y = (q / YAW_STEPS) * TWO_PI;
  if (y >= Math.PI) {
    y -= TWO_PI;
  }
  return y;
}

export function encodePitch(pitch: number): number {
  const p = clamp(pitch, -MAX_PITCH, MAX_PITCH);
  const q = roundHalfUp(((p + MAX_PITCH) / (2 * MAX_PITCH)) * PITCH_STEPS);
  return clamp(q, 0, PITCH_STEPS);
}

export function decodePitch(q: number): number {
  return -MAX_PITCH + (q / PITCH_STEPS) * (2 * MAX_PITCH);
}
