/**
 * 射线检测（技术方案 §6.2）。
 * 对空间哈希候选盒做 slab 相交，返回最近命中。
 */

import { type Vec3, aabbRayIntersect } from '../engine/math';
import { SpatialHash } from './spatial-hash';

export interface RaycastHit {
  hit: true;
  t: number;
  boxId: string;
  point: Vec3;
}

export interface RaycastResult {
  hit: boolean;
  t?: number;
  boxId?: string;
  point?: Vec3;
}

/** 射线 vs 静态盒（空间哈希加速），返回最近命中 */
export function raycast(
  hash: SpatialHash,
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
): RaycastResult {
  const candidates = hash.queryRay(origin, dir, maxDist);
  let bestT = Infinity;
  let bestId = '';

  for (const id of candidates) {
    const box = hash.getBox(id);
    if (!box) continue;
    const t = aabbRayIntersect(box.aabb, origin, dir);
    if (t < bestT) {
      bestT = t;
      bestId = id;
    }
  }

  if (bestT <= maxDist) {
    return {
      hit: true,
      t: bestT,
      boxId: bestId,
      point: {
        x: origin.x + dir.x * bestT,
        y: origin.y + dir.y * bestT,
        z: origin.z + dir.z * bestT,
      },
    };
  }

  return { hit: false };
}
