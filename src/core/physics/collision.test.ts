import { describe, expect, it } from 'vitest';
import { SpatialHash } from './spatial-hash';
import { moveCapsule, PLAYER_RADIUS, PLAYER_HEIGHT } from './collision';
import { aabb, vec3 } from '../engine/math';

function buildWall(hash: SpatialHash, x0: number, z0: number, x1: number, z1: number, h = 4): void {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minZ = Math.min(z0, z1);
  const maxZ = Math.max(z0, z1);
  hash.addBox(`wall-${x0}-${z0}`, aabb(vec3(minX, 0, minZ), vec3(maxX, h, maxZ)));
}

describe('collision（胶囊体碰撞）', () => {
  it('水平移动不撞无障碍物时自由通过', () => {
    const hash = new SpatialHash();
    const pos = vec3(0, 0, 0);
    moveCapsule(hash, pos, { x: 1, y: 0, z: 0 }, 1);
    expect(pos.x).toBeCloseTo(1);
  });

  it('正面撞盒体被阻挡', () => {
    const hash = new SpatialHash();
    // 在玩家前方 x=2.5 处放置一堵墙
    buildWall(hash, 2.5, -5, 2.5, 5); // Z 轴方向蔓延的墙，x=2.5

    const pos = vec3(0, 0.5, 0);
    // 用真实步长推进多帧（每帧 1/60s，基础移速 4.5 m/s）
    for (let i = 0; i < 120; i++) {
      moveCapsule(hash, pos, { x: 4.5, y: 0, z: 0 }, 1 / 60);
    }
    // 玩家应在墙前被挡（x 不超过墙位移 + 胶囊半径）
    expect(pos.x).toBeLessThanOrEqual(2.5 + PLAYER_RADIUS + 0.01);
  });

  it('斜向撞墙时沿墙滑动（X/Z 分离滑动）', () => {
    const hash = new SpatialHash();
    buildWall(hash, -1, 5, 1, 5); // Z=5 处的一道 X 轴向墙

    const pos = vec3(0, 0.5, 0);
    // 向斜前方（X+ 且 Z+）移动，Z 方向撞墙后被阻，X 方向继续滑动
    moveCapsule(hash, pos, { x: 2, y: 0, z: 2 }, 1);
    expect(pos.x).toBeGreaterThan(0.5);
    expect(pos.z).toBeLessThanOrEqual(5 + PLAYER_RADIUS);
  });

  it('高速移动不穿墙（子分步防隧道）', () => {
    const hash = new SpatialHash();
    buildWall(hash, 0, -5, 0, 5); // 薄墙在 x=0

    const pos = vec3(-20, 0.5, 0);
    // 高速穿过：40m/s × 1s = 40m，墙在 x=0
    moveCapsule(hash, pos, { x: 40, y: 0, z: 0 }, 1);
    // 不应穿过薄墙（子分步机制确保碰撞检测粒度足够）
    expect(pos.x).toBeLessThanOrEqual(PLAYER_RADIUS + 0.01);
  });

  it('钻过缝隙（两墙之间）可通行', () => {
    const hash = new SpatialHash();
    buildWall(hash, -4, 0.7, -0.7, 10); // Z=0.7 右侧墙
    buildWall(hash, 0.7, -0.7, 4, -0.7); // X 方向延伸...

    // 用足够宽的缝隙测试
    const pos = vec3(0, 0.5, -2);
    moveCapsule(hash, pos, { x: 0, y: 0, z: 3 }, 2);
    // Z 方向可能部分被阻，但不应完全卡住
    expect(pos.z).toBeGreaterThan(-1);
  });
});
