import { describe, expect, it } from 'vitest';
import { SpatialHash } from './spatial-hash';
import { raycast } from './raycast';
import { aabb, vec3 } from '../engine/math';

describe('raycast（射线检测）', () => {
  it('射线命中最近的盒体', () => {
    const hash = new SpatialHash();
    hash.addBox('near', aabb(vec3(3, 0, 0), vec3(5, 2, 2)));
    hash.addBox('far', aabb(vec3(8, 0, 0), vec3(10, 2, 2)));

    const result = raycast(hash, vec3(0, 0.5, 0.5), { x: 1, y: 0, z: 0 }, 100);
    expect(result.hit).toBe(true);
    expect(result.boxId).toBe('near');
  });

  it('射线穿过缝隙无命中', () => {
    const hash = new SpatialHash();
    hash.addBox('left', aabb(vec3(-2, 0, -4), vec3(-0.5, 2, 0)));
    hash.addBox('right', aabb(vec3(0.5, 0, -4), vec3(2, 2, 0)));

    const result = raycast(hash, vec3(0, 0.5, -3), { x: 0, y: 0, z: 1 }, 10);
    expect(result.hit).toBe(false);
  });

  it('射线发射点在盒内时 t 很小（非负）', () => {
    const hash = new SpatialHash();
    hash.addBox('inside', aabb(vec3(-2, 0, -2), vec3(2, 2, 2)));

    const result = raycast(hash, vec3(0, 1, 0), { x: 1, y: 0, z: 0 }, 100);
    expect(result.hit).toBe(true);
    expect(result.t!).toBeGreaterThanOrEqual(0);
  });

  it('返回命中点坐标', () => {
    const hash = new SpatialHash();
    hash.addBox('wall', aabb(vec3(4, 0, 0), vec3(5, 3, 3)));

    const result = raycast(hash, vec3(0, 0, 1.5), { x: 1, y: 0, z: 0 }, 10);
    expect(result.hit).toBe(true);
    expect(result.point!.x).toBeCloseTo(4, 1);
  });
});
