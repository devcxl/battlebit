/**
 * Hitscan 命中判定（技术方案 §8）。
 * 射线 + 散布锥，种子化随机保证确定性。
 */

import { type AABB, type Vec3, aabbRayIntersect } from '../engine/math';
import { SpatialHash } from '../physics/spatial-hash';

export interface HitscanResult {
  hit: boolean;
  distance: number;
  direction: Vec3;
  boxId?: string;
  entityId?: string;
  point: Vec3;
}

export interface RaycastEntity {
  id: string;
  aabb: AABB;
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
      direction: dir,
      boxId: bestId,
      point: {
        x: origin.x + dir.x * bestT,
        y: origin.y + dir.y * bestT,
        z: origin.z + dir.z * bestT,
      },
    };
  }
  return { hit: false, distance: 0, direction: dir, point: origin };
}

/** 在静态掩体距离之前寻找射线命中的最近动态实体。 */
export function findNearestEntityHit(
  origin: Vec3,
  direction: Vec3,
  maxDistance: number,
  entities: RaycastEntity[],
  blockingDistance = Infinity,
): { id: string; distance: number } | undefined {
  let nearest: { id: string; distance: number } | undefined;
  const limit = Math.min(maxDistance, blockingDistance);
  for (const entity of entities) {
    const distance = aabbRayIntersect(entity.aabb, origin, direction);
    if (distance > limit || (nearest && distance >= nearest.distance)) continue;
    nearest = { id: entity.id, distance };
  }
  return nearest;
}
