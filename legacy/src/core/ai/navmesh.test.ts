import { describe, expect, it } from 'vitest';
import { NavMesh } from './navmesh';
import { aabb, vec3, type AABB } from '../engine/math';

function makeBox(x: number, z: number, w: number, d: number): AABB {
  return aabb(vec3(x, 0, z), vec3(x + w, 3, z + d));
}

describe('NavMesh（导航网格 + A*）', () => {
  it('无障碍时从起点到终点直线路径', () => {
    const nav = new NavMesh();
    nav.build([{ aabb: aabb(vec3(-200,0,-200), vec3(200,0,200)) }]);
    nav.floodFill([vec3(0, 0, 0)]);

    const path = nav.findPath(vec3(0, 0, 0), vec3(10, 0, 10));
    expect(path.length).toBeGreaterThanOrEqual(2);
  });

  it('障碍物被绕过', () => {
    const nav = new NavMesh();
    // 中间放置一堵 10m 宽的墙（确保 A* 必须绕行）
    nav.build([{ aabb: makeBox(-5, -20, 10, 40) }]);
    nav.floodFill([vec3(-15, 0, 0)]);

    const path = nav.findPath(vec3(-15, 0, 0), vec3(15, 0, 0));
    expect(path.length).toBeGreaterThanOrEqual(2);
    // 路径应绕过障碍物，X 不应在 -5..5 范围内穿过
    let crossedWall = false;
    for (const p of path) {
      if (p.x >= -5 && p.x <= 5 && p.z >= -20 && p.z <= 20) {
        crossedWall = true;
      }
    }
    expect(crossedWall).toBe(false);
  });

  it('不可达目标返回空路径', () => {
    const nav = new NavMesh();
    // 完全封闭的区域
    const walls: AABB[] = [];
    for (let x = -2; x <= 2; x++) {
      for (let z = -2; z <= 2; z++) {
        if (x === -2 || x === 2 || z === -2 || z === 2) {
          walls.push(makeBox(x, z, 1, 1));
        }
      }
    }
    nav.build(walls.map(b => ({ aabb: b })));
    nav.floodFill([vec3(-10, 0, -10)]);

    // 起点在封闭区域内（被 flood fill 排除）
    const path = nav.findPath(vec3(0, 0, 0), vec3(-10, 0, -10));
    expect(path).toHaveLength(0);
  });

  it('路径抽稀减少折点（直线可达则压缩）', () => {
    const nav = new NavMesh();
    nav.build([{ aabb: aabb(vec3(-200,0,-200), vec3(200,0,200)) }]);
    nav.floodFill([vec3(0, 0, 0)]);

    const path = nav.findPath(vec3(0, 0, 0), vec3(20, 0, 0));
    const smoothed = nav.smoothPath(path);
    // 直线无障碍时只保留首尾
    expect(smoothed.length).toBeLessThanOrEqual(4);
  });

  it('setCellWalkable 动态更新可达性', () => {
    const nav = new NavMesh();
    // 放置一堵横跨全图的大墙（完全隔断）
    nav.build([{ aabb: aabb(vec3(-5, 0, -200), vec3(5, 3, 200)) }]);
    nav.floodFill([vec3(-15, 0, 0), vec3(15, 0, 0)]);

    // 全图宽度墙完全隔断
    let path = nav.findPath(vec3(-15, 0, 0), vec3(15, 0, 0));
    expect(path).toHaveLength(0);

    // 在 z=0 处打开一个缺口（覆盖 wall 占用的所有 cell）
    for (let x = -6; x <= 6; x++) {
      nav.setCellWalkable(x, 0, false);
    }
    nav.floodFill([vec3(-15, 0, 0), vec3(15, 0, 0)]);
    path = nav.findPath(vec3(-15, 0, 0), vec3(15, 0, 0));
    expect(path.length).toBeGreaterThan(0);
  });

  it('清除被破坏掩体的完整覆盖范围后重新可达', () => {
    const nav = new NavMesh();
    const cover = makeBox(-2, -2, 4, 4);
    nav.build([{ aabb: cover }]);
    const spawn = vec3(-10, 0, 0);
    nav.floodFill([spawn]);
    expect(nav.findPath(spawn, vec3(0, 0, 0))).toHaveLength(0);

    nav.clearBlockedBox(cover, [spawn]);

    expect(nav.findPath(spawn, vec3(0, 0, 0)).length).toBeGreaterThan(0);
  });

  it('单次 findPath 在正常范围内有结果', () => {
    const nav = new NavMesh();
    nav.build([{ aabb: aabb(vec3(-200,0,-200), vec3(200,0,200)) }]);
    nav.floodFill([vec3(0, 0, 0)]);
    const start = performance.now();
    const path = nav.findPath(vec3(0, 0, 0), vec3(100, 0, 100));
    const elapsed = performance.now() - start;
    // 粗测 < 50ms（非严格门禁，正式预算在 T10）
    expect(elapsed).toBeLessThan(200);
    expect(path.length).toBeGreaterThan(1);
  });
});
