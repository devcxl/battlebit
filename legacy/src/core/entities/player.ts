/**
 * 玩家实体（技术方案 §2.1）。
 * 持有位置/朝向/生命/护甲，通过 applyInput 消费命令队列。
 * W/A/S/D 输入转换为世界坐标系移动方向，由引擎 fixed step 驱动。
 */

import { type Vec3, vec3 } from '../engine/math';
import { viewDirection } from '../engine/view-direction';
import { moveCapsule, PLAYER_RADIUS, PLAYER_HEIGHT } from '../physics/collision';
import type { SpatialHash } from '../physics/spatial-hash';

export const BASE_MOVE_SPEED = 4.5; // m/s
export const SPRINT_SPEED = 7.0;   // m/s

/** 地面 Y 坐标 */
const GROUND_Y = 0;
/** 重力加速度 m/s² */
const GRAVITY = -18;
/** 跳跃初速度 m/s */
const JUMP_VELOCITY = 6;
/** 冲刺耐力消耗速率 /s */
const STAMINA_DRAIN = 25;
/** 耐力恢复速率 /s */
const STAMINA_REGEN = 15;
/** 耐力上限 */
const STAMINA_MAX = 100;

export interface PlayerInput {
  forward: -1 | 0 | 1;
  strafe: -1 | 0 | 1;
}

export class Player {
  team: 'blue' | 'red' = 'blue';
  pos: Vec3 = vec3(0, 0, 0);
  vel: Vec3 = vec3(0, 0, 0);
  yaw = 0;
  pitch = 0;

  hp = 100;
  armor = 100;
  alive = true;
  /** 是否在地面上 */
  grounded = true;
  /** 耐力（冲刺消耗） */
  stamina = STAMINA_MAX;
  /** 是否正在冲刺 */
  sprinting = false;

  input: PlayerInput = { forward: 0, strafe: 0 };
  private jumpQueued = false;
  private sprintHeld = false;

  /** 武器移速倍率（T4 接入） */
  moveSpeedMultiplier = 1;

  /** 死亡回调（由装配层挂接 match.onKill/计分） */
  onDeath: ((killerTeam: 'blue' | 'red') => void) | null = null;

  applyInput(cmd: PlayerInput): void {
    this.input = cmd;
  }

  /** 按下跳跃（由 input-bridge 调用） */
  queueJump(): void {
    this.jumpQueued = true;
  }

  /** 冲刺按住状态 */
  setSprint(held: boolean): void {
    this.sprintHeld = held;
  }

  /** 鼠标视角增量（弧度），由输入桥调用 */
  look(yawDelta: number, pitchDelta: number): void {
    this.yaw += yawDelta;
    this.pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.pitch + pitchDelta));
  }

  step(dt: number, hash: SpatialHash): void {
    if (!this.alive) return;

    // ── 冲刺判定 ──
    this.sprinting = this.sprintHeld && this.stamina > 0 && this.grounded;
    if (this.sprinting) {
      this.stamina = Math.max(0, this.stamina - STAMINA_DRAIN * dt);
    } else {
      this.stamina = Math.min(STAMINA_MAX, this.stamina + STAMINA_REGEN * dt);
    }

    const speed = (this.sprinting ? SPRINT_SPEED : BASE_MOVE_SPEED) * this.moveSpeedMultiplier;

    const forward = viewDirection(this.yaw);
    const strafeX = Math.cos(this.yaw);
    const strafeZ = -Math.sin(this.yaw);

    let vx = (forward.x * this.input.forward + strafeX * this.input.strafe) * speed;
    let vz = (forward.z * this.input.forward + strafeZ * this.input.strafe) * speed;

    // 归一化（对抗斜向加速）
    const mag = Math.hypot(vx, vz);
    if (mag > speed) {
      vx = (vx / mag) * speed;
      vz = (vz / mag) * speed;
    }

    // ── 重力与跳跃 ──
    // 跳跃：仅在地面上时生效
    if (this.jumpQueued && this.grounded) {
      this.vel.y = JUMP_VELOCITY;
      this.grounded = false;
    }
    this.jumpQueued = false;

    // 重力
    if (!this.grounded) {
      this.vel.y += GRAVITY * dt;
    }

    // 地面吸附（防止微小悬空）
    if (this.grounded && this.vel.y <= 0) {
      this.vel.y = 0;
    }

    const vel: Vec3 = { x: vx, y: this.vel.y, z: vz };
    moveCapsule(hash, this.pos, vel, dt, PLAYER_RADIUS, PLAYER_HEIGHT);

    // 落地检测：碰撞后 Y 位置贴地则视为落地
    if (this.pos.y <= GROUND_Y + 0.01 && this.vel.y <= 0) {
      this.pos.y = GROUND_Y;
      this.vel.y = 0;
      this.grounded = true;
    } else if (this.pos.y > GROUND_Y + 0.01) {
      this.grounded = false;
    }
  }

  takeDamage(amount: number): void {
    if (!this.alive) return;

    if (this.armor > 0) {
      const reduction = this.armor >= 50 ? 0.25 : 0.125;
      const armorLoss = amount * reduction;
      const hpLoss = amount * (1 - reduction);
      this.armor = Math.max(0, this.armor - armorLoss);
      this.hp -= hpLoss;
    } else {
      this.hp -= amount;
    }

    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.onDeath?.('red'); // 玩家由敌方（red）击杀
    }
  }

  respawn(spawnPos: Vec3): void {
    this.pos = { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z };
    this.vel = { x: 0, y: 0, z: 0 };
    this.hp = 100;
    this.armor = 100;
    this.alive = true;
    this.grounded = true;
    this.stamina = STAMINA_MAX;
    this.sprinting = false;
    this.jumpQueued = false;
  }
}
