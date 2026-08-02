import { describe, expect, it } from 'vitest';
import { SpatialHash } from './spatial-hash';
import { aabb, vec3 } from '../engine/math';

describe('SpatialHash（空间哈希）', () => {
  it('addBox 后 query 可以找到重叠的 AABB', () => {
    const hash = new SpatialHash();
    const box = aabb(vec3(0, 0, 0), vec3(2, 2, 2));
    hash.addBox('b1', box);
    const result = hash.query(aabb(vec3(1, 1, 1), vec3(3, 3, 3)));
    expect(result).toContain('b1');
  });

  it('不重叠的 AABB 查询为空', () => {
    const hash = new SpatialHash();
    hash.addBox('b1', aabb(vec3(0, 0, 0), vec3(2, 2, 2)));
    const result = hash.query(aabb(vec3(10, 10, 10), vec3(12, 12, 12)));
    expect(result).toHaveLength(0);
  });

  it('removeBox 后不再返回', () => {
    const hash = new SpatialHash();
    hash.addBox('b1', aabb(vec3(0, 0, 0), vec3(2, 2, 2)));
    hash.removeBox('b1');
    expect(hash.query(aabb(vec3(1, 1, 1), vec3(3, 3, 3)))).toHaveLength(0);
  });

  it('boxCount 正确计数', () => {
    const hash = new SpatialHash();
    expect(hash.boxCount).toBe(0);
    hash.addBox('a', aabb(vec3(0, 0, 0), vec3(1, 1, 1)));
    hash.addBox('b', aabb(vec3(2, 0, 0), vec3(3, 1, 1)));
    expect(hash.boxCount).toBe(2);
    hash.removeBox('a');
    expect(hash.boxCount).toBe(1);
  });

  it('queryRay 返回射线方向上的候选盒', () => {
    const hash = new SpatialHash();
    hash.addBox('target', aabb(vec3(5, 0, 0), vec3(6, 2, 2)));
    hash.addBox('elsewhere', aabb(vec3(0, 5, 0), vec3(2, 7, 2)));
    const ids = hash.queryRay(vec3(0, 0.5, 0.5), { x: 1, y: 0, z: 0 }, 10);
    expect(ids).toContain('target');
  });

  it('getBox 返回完整条目', () => {
    const hash = new SpatialHash();
    const box = aabb(vec3(0, 0, 0), vec3(2, 2, 2));
    hash.addBox('x', box, true);
    const entry = hash.getBox('x');
    expect(entry?.id).toBe('x');
    expect(entry?.destructible).toBe(true);
  });
});
