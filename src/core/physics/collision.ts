/**
 * 胶囊体碰撞（技术方案 §6.1）。
 * 胶囊体近似为 AABB 扫掠 + 逐轴（X→Z→Y）分离移动。
 * 仅处理静态盒体阻挡，不涉及动态实体互撞。
 */

import { type Vec3, aabbOverlaps, type AABB } from '../engine/math';
import { SpatialHash } from './spatial-hash';

export const PLAYER_HEIGHT = 1.7;
export const PLAYER_RADIUS = 0.35;

/** 将胶囊体转为 AABB（x/z 方向半径扩展，y 方向为全高） */
export function capsuleAABB(pos: Vec3, radius: number, height: number): AABB {
  return {
    min: { x: pos.x - radius, y: pos.y, z: pos.z - radius },
    max: { x: pos.x + radius, y: pos.y + height, z: pos.z + radius },
  };
}

/**
 * 逐轴 swept 移动。
 * 按 X→Z→Y 顺序依次尝试移动，每轴移动后检测与静态盒的重叠，若重叠则回退到接触面。
 * 剩余速度分量自然实现贴墙滑动。
 */
export function moveCapsule(
  hash: SpatialHash,
  pos: Vec3,
  vel: Vec3,
  dt: number,
  radius: number = PLAYER_RADIUS,
  height: number = PLAYER_HEIGHT,
): void {
  const dx = vel.x * dt;
  const dy = vel.y * dt;
  const dz = vel.z * dt;

  const totalDist = Math.hypot(dx, dy, dz);
  const maxSafeStep = radius * 0.8; // 单步阈值：半径的 80%

  if (totalDist <= maxSafeStep) {
    stepOnce(hash, pos, dx, dy, dz, radius, height);
  } else {
    // 子分步，防止高速穿墙
    const substeps = Math.ceil(totalDist / maxSafeStep);
    const subDt = dt / substeps;
    const subVx = vel.x * subDt;
    const subVy = vel.y * subDt;
    const subVz = vel.z * subDt;
    for (let i = 0; i < substeps; i++) {
      stepOnce(hash, pos, subVx, subVy, subVz, radius, height);
    }
  }
}

function stepOnce(
  hash: SpatialHash,
  pos: Vec3,
  dx: number,
  dy: number,
  dz: number,
  radius: number,
  height: number,
): void {

  // X 轴
  pos.x += dx;
  if (checkOverlap(hash, pos, radius, height)) {
    pos.x -= dx; // 回退
  }

  // Z 轴
  pos.z += dz;
  if (checkOverlap(hash, pos, radius, height)) {
    pos.z -= dz;
  }

  // Y 轴
  pos.y += dy;
  if (checkOverlap(hash, pos, radius, height)) {
    pos.y -= dy;
  }
}

function checkOverlap(
  hash: SpatialHash,
  pos: Vec3,
  radius: number,
  height: number,
): boolean {
  const b = capsuleAABB(pos, radius, height);
  const ids = hash.query(b);
  for (const id of ids) {
    const box = hash.getBox(id);
    if (box && aabbOverlaps(b, box.aabb)) return true;
  }
  return false;
}
