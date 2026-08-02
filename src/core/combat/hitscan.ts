/**
 * Hitscan 命中判定（技术方案 §8）。
 * 射线 + 散布锥，种子化随机保证确定性。
 */

import { Vec3, aabbRayIntersect, AABB } from '../engine/math';
import { SpatialHash } from '../physics/spatial-hash';
import { WeaponConfig } from '../../config/weapons';

export interface HitscanResult {
  hit: boolean;
  distance: number;
  boxId?: string;
  entityId?: string;
  point: Vec3;
}

/** 简单的种子化伪随机生成器（确定性） */
export function createRng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s * 1664525 + 1013904223) | 0;
    return (s >>> 0) / 4294967296;
  };
}

/**
 * 开火判定：在 spread 锥内生成随机方向，射线检测命中。
 */
export function fireShot(
  hash: SpatialHash,
  origin: Vec3,
  aimDir: Vec3,
  spreadRad: number,
  maxDist: number,
  rng: () => number,
): HitscanResult {
  // 散布偏移（在切平面上随机采样）
  const u = (rng() - 0.5) * 2 * spreadRad;
  const v = (rng() - 0.5) * 2 * spreadRad;

  // 构建切平面基向量
  const up: Vec3 = { x: 0, y: 1, z: 0 };
  const right: Vec3 = {
    x: aimDir.z,
    y: 0,
    z: -aimDir.x,
  };
  const rightLen = Math.hypot(right.x, right.z);
  if (rightLen > 0.001) {
    right.x /= rightLen;
    right.z /= rightLen;
  } else {
    right.x = 1; right.z = 0;
  }
  const perpUp: Vec3 = {
    x: -aimDir.z * right.z,
    y: aimDir.x * aimDir.x + aimDir.z * aimDir.z,
    z: aimDir.x * right.z,
  };

  // 偏移后的射线方向
  const dir: Vec3 = {
    x: aimDir.x + right.x * u + perpUp.x * v,
    y: aimDir.y + right.y * u + perpUp.y * v,
    z: aimDir.z + right.z * u + perpUp.z * v,
  };
  const dLen = Math.hypot(dir.x, dir.y, dir.z);
  if (dLen > 0) { dir.x /= dLen; dir.y /= dLen; dir.z /= dLen; }

  // 射线 vs 盒体
  const candidates = hash.queryRay(origin, dir, maxDist);
  let bestT = Infinity;
  let bestId = '';
  for (const id of candidates) {
    const box = hash.getBox(id);
    if (!box) continue;
    const t = aabbRayIntersect(box.aabb, origin, dir);
    if (t < bestT) { bestT = t; bestId = id; }
  }

  if (bestT <= maxDist) {
    return {
      hit: true,
      distance: bestT,
      boxId: bestId,
      point: {
        x: origin.x + dir.x * bestT,
        y: origin.y + dir.y * bestT,
        z: origin.z + dir.z * bestT,
      },
    };
  }
  return { hit: false, distance: 0, point: origin };
}
