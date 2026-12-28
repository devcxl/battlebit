import { type Vec3 } from './math';

/**
 * 与 Three.js PerspectiveCamera 一致的视线方向。
 * 相机局部前方是 -Z，yaw=0、pitch=0 时因此返回 (0, 0, -1)。
 */
export function viewDirection(yaw: number, pitch = 0): Vec3 {
  const horizontal = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * horizontal,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * horizontal,
  };
}
