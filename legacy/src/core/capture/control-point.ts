/**
 * 据点占领逻辑（技术方案 §1）。
 * 通用 unit 范围判定，玩家和 Bot 均适用。
 */

import { Vec3 } from '../engine/math';

export interface UnitLike {
  team: 'blue' | 'red';
  pos: Vec3;
  alive: boolean;
}

export class ControlPoint {
  id: string;
  pos: Vec3;
  radius: number;
  owner: 'blue' | 'red' | null = null;
  progress = 0;

  constructor(id: string, pos: Vec3, radius = 8) {
    this.id = id;
    this.pos = pos;
    this.radius = radius;
  }

  update(units: UnitLike[], dt: number): void {
    let blue = 0;
    let red = 0;

    for (const u of units) {
      if (!u.alive) continue;
      const dx = u.pos.x - this.pos.x;
      const dz = u.pos.z - this.pos.z;
      if (Math.hypot(dx, dz) <= this.radius) {
        if (u.team === 'blue') blue++;
        else red++;
      }
    }

    // 仅单方在场才推进
    if (blue > 0 && red === 0) {
      this.progress += (this.owner === 'blue' ? 40 : 20) * dt;
      if (this.progress >= 100) {
        this.progress = 100;
        this.owner = 'blue';
      }
    } else if (red > 0 && blue === 0) {
      this.progress += (this.owner === 'red' ? 40 : 20) * dt;
      if (this.progress >= 100) {
        this.progress = 100;
        this.owner = 'red';
      }
    }
    // 双方在场或无人则冻结
  }

  reset(): void {
    this.owner = null;
    this.progress = 0;
  }
}
