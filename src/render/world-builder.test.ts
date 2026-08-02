import { describe, expect, it } from 'vitest';
import { WORLD_LAYOUT } from '../config/world';

describe('WorldBuilder（地图数据/同源校验）', () => {
  it('布局包含据点、出生点和足够盒体', () => {
    expect(WORLD_LAYOUT.controlPoints.length).toBeGreaterThanOrEqual(3);
    expect(WORLD_LAYOUT.spawnPoints.length).toBeGreaterThanOrEqual(4);
    expect(WORLD_LAYOUT.boxes.length).toBeGreaterThanOrEqual(10);
  });

  it('所有盒体尺寸为正值', () => {
    for (const box of WORLD_LAYOUT.boxes) {
      const w = box.aabb.max.x - box.aabb.min.x;
      const h = box.aabb.max.y - box.aabb.min.y;
      const d = box.aabb.max.z - box.aabb.min.z;
      expect(w).toBeGreaterThan(0);
      expect(h).toBeGreaterThan(0);
      expect(d).toBeGreaterThan(0);
    }
  });

  it('地面覆盖全图 400m 范围', () => {
    const g = WORLD_LAYOUT.ground;
    expect(g.max.x - g.min.x).toBe(400);
    expect(g.max.z - g.min.z).toBe(400);
  });

  it('所有盒体中心点在地图范围内', () => {
    const half = WORLD_LAYOUT.size / 2;
    for (const box of WORLD_LAYOUT.boxes) {
      const cx = (box.aabb.min.x + box.aabb.max.x) / 2;
      const cz = (box.aabb.min.z + box.aabb.max.z) / 2;
      expect(Math.abs(cx)).toBeLessThanOrEqual(half);
      expect(Math.abs(cz)).toBeLessThanOrEqual(half);
    }
  });
});
