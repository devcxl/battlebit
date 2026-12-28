import { Button, type ClientInput } from '../protocol';
import type { CollisionWorld, Vec3 } from './collision';

/** Client/server shared movement parameters. Keep in sync with Go room.MoveConfig. */
export interface MoveConfig {
  walkSpeed: number;
  sprintSpeed: number;
  jumpVelocity: number;
  gravity: number;
  radius: number;
  height: number;
  maxStep: number;
  staminaMax: number;
  staminaDrain: number;
  staminaRegen: number;
}

export const DEFAULT_MOVE_CONFIG: MoveConfig = {
  walkSpeed: 4.5,
  sprintSpeed: 7.0,
  jumpVelocity: 6.0,
  gravity: 18.0,
  radius: 0.35,
  height: 1.7,
  maxStep: 0.4,
  staminaMax: 100,
  staminaDrain: 25,
  staminaRegen: 15,
};

export const TICK_RATE = 60;
export const FIXED_DT = 1 / TICK_RATE;

export interface PlayerMoveState {
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  grounded: boolean;
  sprinting: boolean;
  stamina: number;
}

export type MovementInput = Pick<ClientInput, 'moveX' | 'moveZ' | 'yaw' | 'pitch' | 'buttons'>;

export function createSpawnState(pos: Vec3, cfg: MoveConfig = DEFAULT_MOVE_CONFIG): PlayerMoveState {
  return {
    pos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    grounded: true,
    sprinting: false,
    stamina: cfg.staminaMax,
  };
}

export function cloneMoveState(st: PlayerMoveState): PlayerMoveState {
  return {
    pos: { ...st.pos },
    vel: { ...st.vel },
    yaw: st.yaw,
    pitch: st.pitch,
    grounded: st.grounded,
    sprinting: st.sprinting,
    stamina: st.stamina,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Advance one player by dt with a client input. Mirrors Go room.StepMovement
 * exactly (yaw=0 faces -Z, positive yaw rotates toward -X).
 */
export function stepMovement(
  world: CollisionWorld,
  cfg: MoveConfig,
  state: PlayerMoveState,
  input: MovementInput,
  dt: number = FIXED_DT,
): PlayerMoveState {
  const st = cloneMoveState(state);
  if (dt <= 0) return st;
  st.yaw = input.yaw;
  st.pitch = input.pitch;

  const forwardX = -Math.sin(st.yaw);
  const forwardZ = -Math.cos(st.yaw);
  const rightX = Math.cos(st.yaw);
  const rightZ = -Math.sin(st.yaw);

  const fwd = -input.moveZ;
  const strafe = input.moveX;
  let mx = forwardX * fwd + rightX * strafe;
  let mz = forwardZ * fwd + rightZ * strafe;
  let mag = Math.hypot(mx, mz);
  if (mag > 1) {
    mx /= mag;
    mz /= mag;
    mag = 1;
  }
  const moving = mag > 1e-6;

  const sprintHeld = (input.buttons & Button.Sprint) !== 0;
  const sprinting = sprintHeld && st.stamina > 0 && st.grounded && moving;
  if (sprinting) {
    st.stamina = Math.max(0, st.stamina - cfg.staminaDrain * dt);
  } else {
    st.stamina = Math.min(cfg.staminaMax, st.stamina + cfg.staminaRegen * dt);
  }
  const speed = sprinting ? cfg.sprintSpeed : cfg.walkSpeed;
  const vx = mx * speed;
  const vz = mz * speed;

  if ((input.buttons & Button.Jump) !== 0 && st.grounded) {
    st.vel.y = cfg.jumpVelocity;
    st.grounded = false;
  }
  if (!st.grounded) {
    st.vel.y -= cfg.gravity * dt;
  } else if (st.vel.y < 0) {
    st.vel.y = 0;
  }

  let dy = st.vel.y * dt;
  if (st.grounded && st.vel.y <= 0) {
    dy = -cfg.maxStep;
  }

  const playable = world.playableSize;
  let minCoord = -playable / 2 + cfg.radius;
  let maxCoord = playable / 2 - cfg.radius;
  if (minCoord > maxCoord) {
    minCoord = 0;
    maxCoord = 0;
  }
  const nextX = clamp(st.pos.x + vx * dt, minCoord, maxCoord);
  const nextZ = clamp(st.pos.z + vz * dt, minCoord, maxCoord);
  const delta = { x: nextX - st.pos.x, y: dy, z: nextZ - st.pos.z };

  const res = world.moveBox(st.pos, cfg.radius, cfg.height, delta, cfg.maxStep);
  st.pos = res.position;

  if (dy < 0 && res.hitY) {
    st.grounded = true;
    st.vel.y = 0;
  } else if (dy > 0 && res.hitY) {
    st.vel.y = 0;
  } else if (dy < 0) {
    st.grounded = false;
  }
  st.sprinting = sprinting;
  return st;
}
