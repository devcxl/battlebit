/**
 * Bot 感知（技术方案 §7.2）。
 * 距离 → 视野锥 → 视线遮挡，三关全过才算感知到目标。
 */

import { Vec3, vec3 } from '../engine/math';
import { SpatialHash } from '../physics/spatial-hash';

const MAX_SIGHT_DISTANCE = 60;
const FOV_HALF_ANGLE = Math.PI / 3; // ±60°
const EYE_HEIGHT = 1.5;

/** 检测 Bot 是否能看到目标（三关依次：距离/视锥/视线） */
export function canSee(
  hash: SpatialHash,
  botPos: Vec3,
  botYaw: number,
  targetPos: Vec3,
): boolean {
  // 1. 距离
  const dx = targetPos.x - botPos.x;
  const dy = targetPos.y - (botPos.y + EYE_HEIGHT);
  const dz = targetPos.z - botPos.z;
  const dist = Math.hypot(dx, dz);
  if (dist > MAX_SIGHT_DISTANCE) return false;

  // 2. 视野锥
  const forwardX = Math.sin(botYaw);
  const forwardZ = Math.cos(botYaw);
  const toTargetX = dx / dist;
  const toTargetZ = dz / dist;
  const dot = forwardX * toTargetX + forwardZ * toTargetZ;
  if (dot < Math.cos(FOV_HALF_ANGLE)) return false;

  // 3. 视线遮挡（射线检测）
  const origin = vec3(botPos.x, botPos.y + EYE_HEIGHT, botPos.z);
  const dir = vec3(dx / dist, dy / dist, dz / dist);
  const candidates = hash.queryRay(origin, dir, dist);
  for (const id of candidates) {
    const box = hash.getBox(id);
    if (box) {
      // 有障碍物在 Bot 和目标之间 → 视线被挡
      // 简化为：有候选盒就认为可能被挡，实际射线检测在 Raycast 模块中
      return false;
    }
  }

  // 没有障碍 → 可见
  return true;
}

/** 目标被持续追踪的最短丢失时间（秒） */
export const LOST_TARGET_TIMEOUT = 3;
