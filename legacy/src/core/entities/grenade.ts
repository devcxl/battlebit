/**
 * 手雷弹道与爆炸（技术方案 §6.3）。
 * 重力积分 + 反弹 + 延时爆炸 + 范围伤害。
 */

import { Vec3, vec3 } from '../engine/math';
import { SpatialHash } from '../physics/spatial-hash';

const GRAVITY = 9.8;
const EXPLOSION_RADIUS = 6;
const EXPLOSION_DAMAGE_CENTER = 100;
const EXPLOSION_DAMAGE_EDGE = 30;
const FUSE_TIME = 3;
const BOUNCE_DAMPING = 0.4;
const THROW_ANGLE = Math.PI / 12;

export class Grenade {
  pos: Vec3;
  vel: Vec3;
  fuseTimer = FUSE_TIME;
  exploded = false;

  constructor(origin: Vec3, direction: Vec3, speed = 25) {
    this.pos = vec3(origin.x, origin.y + 1.5, origin.z);
    const horizontalLength = Math.hypot(direction.x, direction.z) || 1;
    const horizontalSpeed = speed * Math.cos(THROW_ANGLE);
    this.vel = {
      x: (direction.x / horizontalLength) * horizontalSpeed,
      y: speed * Math.sin(THROW_ANGLE),
      z: (direction.z / horizontalLength) * horizontalSpeed,
    };
  }

  step(dt: number, hash: SpatialHash): void {
    if (this.exploded) return;

    this.vel.y -= GRAVITY * dt;

    const newX = this.pos.x + this.vel.x * dt;
    const newY = this.pos.y + this.vel.y * dt;
    const newZ = this.pos.z + this.vel.z * dt;

    // 地面碰撞
    if (newY < 0.1) {
      this.pos.y = 0.1;
      this.vel.y *= -BOUNCE_DAMPING;
      this.vel.x *= 0.8;
      this.vel.z *= 0.8;
    } else {
      this.pos.y = newY;
    }

    // 盒体碰撞（简化：X/Z 分别检测）
    this.pos.x = newX;
    if (this.checkOverlap(hash)) { this.pos.x = this.pos.x - this.vel.x * dt; this.vel.x *= -BOUNCE_DAMPING; }
    this.pos.z = newZ;
    if (this.checkOverlap(hash)) { this.pos.z = this.pos.z - this.vel.z * dt; this.vel.z *= -BOUNCE_DAMPING; }

    this.fuseTimer -= dt;
    if (this.fuseTimer <= 0) this.exploded = true;
  }

  /** 爆炸结算：返回范围内角色伤害 */
  explode(playerPos: Vec3): number {
    const dx = playerPos.x - this.pos.x;
    const dy = playerPos.y - this.pos.y;
    const dz = playerPos.z - this.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > EXPLOSION_RADIUS) return 0;

    const t = dist / EXPLOSION_RADIUS;
    return EXPLOSION_DAMAGE_CENTER + (EXPLOSION_DAMAGE_EDGE - EXPLOSION_DAMAGE_CENTER) * t;
  }

  /** 爆炸半径内指定位置的可破坏盒 id 列表（供装配层调用 removeBox/setCellWalkable） */
  destructibleInRadius(centers: { id: string; x: number; z: number }[], radius = EXPLOSION_RADIUS): string[] {
    const hit: string[] = [];
    for (const c of centers) {
      if (Math.hypot(c.x - this.pos.x, c.z - this.pos.z) <= radius) hit.push(c.id);
    }
    return hit;
  }

  private checkOverlap(hash: SpatialHash): boolean {
    const ids = hash.query({
      min: { x: this.pos.x - 0.2, y: this.pos.y - 0.2, z: this.pos.z - 0.2 },
      max: { x: this.pos.x + 0.2, y: this.pos.y + 0.2, z: this.pos.z + 0.2 },
    });
    return ids.length > 0;
  }
}
