import { describe, expect, it } from 'vitest';
import { WORLD_LAYOUT, type StaticBox } from './world';

describe('world config（地图数据校验）', () => {
  it('地图尺寸正确', () => {
    expect(WORLD_LAYOUT.size).toBe(400);
  });

  it('至少包含 3 个据点', () => {
    expect(WORLD_LAYOUT.controlPoints.length).toBeGreaterThanOrEqual(3);
  });

  it('蓝红两队出生点各至少 2 个', () => {
    const blue = WORLD_LAYOUT.spawnPoints.filter((s) => s.team === 'blue');
    const red = WORLD_LAYOUT.spawnPoints.filter((s) => s.team === 'red');
    expect(blue.length).toBeGreaterThanOrEqual(2);
    expect(red.length).toBeGreaterThanOrEqual(2);
  });

  it('可破坏盒体都有 fractures 定义', () => {
    for (const box of WORLD_LAYOUT.boxes) {
      if (box.destructible) {
        expect(box.fractures).toBeDefined();
        expect(box.fractures!.length).toBeGreaterThan(0);
      }
    }
  });

  it('所有盒体 id 唯一', () => {
    const ids = new Set<string>();
    for (const box of WORLD_LAYOUT.boxes) {
      expect(ids.has(box.id)).toBe(false);
      ids.add(box.id);
    }
  });

  it('所有盒体在地图范围内', () => {
    const half = WORLD_LAYOUT.size / 2;
    for (const box of WORLD_LAYOUT.boxes) {
      expect(box.aabb.min.x).toBeGreaterThanOrEqual(-half - 1);
      expect(box.aabb.max.x).toBeLessThanOrEqual(half + 1);
      expect(box.aabb.min.z).toBeGreaterThanOrEqual(-half - 1);
      expect(box.aabb.max.z).toBeLessThanOrEqual(half + 1);
    }
  });
});
