/**
 * 玩家实体（技术方案 §2.1）。
 * 持有位置/朝向/生命/护甲，通过 applyInput 消费命令队列。
 * W/A/S/D 输入转换为世界坐标系移动方向，由引擎 fixed step 驱动。
 */

import { type Vec3, vec3 } from '../engine/math';
import { moveCapsule, PLAYER_RADIUS, PLAYER_HEIGHT } from '../physics/collision';
import type { SpatialHash } from '../physics/spatial-hash';

export const BASE_MOVE_SPEED = 4.5; // m/s

export interface PlayerInput {
  forward: -1 | 0 | 1;
  strafe: -1 | 0 | 1;
}

export class Player {
  team: 'blue' | 'red' = 'blue';
  pos: Vec3 = vec3(0, 0, 0);
  yaw = 0;
  pitch = 0;

  hp = 100;
  armor = 100;
  alive = true;

  input: PlayerInput = { forward: 0, strafe: 0 };

  /** 武器移速倍率（T4 接入） */
  moveSpeedMultiplier = 1;

  /** 死亡回调（由装配层挂接 match.onKill/计分） */
  onDeath: ((killerTeam: 'blue' | 'red') => void) | null = null;

  applyInput(cmd: PlayerInput): void {
    this.input = cmd;
  }

  /** 鼠标视角增量（弧度），由输入桥调用 */
  look(yawDelta: number, pitchDelta: number): void {
    this.yaw += yawDelta;
    this.pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.pitch + pitchDelta));
  }

  step(dt: number, hash: SpatialHash): void {
    if (!this.alive) return;
    const speed = BASE_MOVE_SPEED * this.moveSpeedMultiplier;

    const forwardX = Math.sin(this.yaw);
    const forwardZ = Math.cos(this.yaw);
    const strafeX = Math.cos(this.yaw);
    const strafeZ = -Math.sin(this.yaw);

    const vel: Vec3 = {
      x: (forwardX * this.input.forward + strafeX * this.input.strafe) * speed,
      y: 0,
      z: (forwardZ * this.input.forward + strafeZ * this.input.strafe) * speed,
    };

    // 归一化（对抗斜向加速）
    const mag = Math.hypot(vel.x, vel.z);
    if (mag > speed) {
      vel.x = (vel.x / mag) * speed;
      vel.z = (vel.z / mag) * speed;
    }

    moveCapsule(hash, this.pos, vel, dt, PLAYER_RADIUS, PLAYER_HEIGHT);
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
    this.hp = 100;
    this.armor = 100;
    this.alive = true;
  }
}
