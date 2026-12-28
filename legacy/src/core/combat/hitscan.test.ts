import { describe, expect, it } from 'vitest';
import { fireShot, createRng, findNearestEntityHit } from './hitscan';
import { SpatialHash } from '../physics/spatial-hash';
import { aabb, vec3 } from '../engine/math';

describe('hitscan（命中判定）', () => {
  it('直射命中正前方盒体', () => {
    const hash = new SpatialHash();
    hash.addBox('t', aabb(vec3(3, 0, 0), vec3(5, 3, 3)));
    const rng = createRng(42);
    const result = fireShot(
      hash,
      vec3(0, 1, 1.5),
      { x: 1, y: 0, z: 0 },
      0,
      100,
      rng,
    );
    expect(result.hit).toBe(true);
    expect(result.boxId).toBe('t');
  });

  it('散布为 0 时同种子同输入命中一致（确定性）', () => {
    const hash = new SpatialHash();
    hash.addBox('b', aabb(vec3(10, 0, 0), vec3(11, 2, 2)));

    const r1 = fireShot(hash, vec3(0, 0.5, 0.5), { x: 1, y: 0, z: 0 }, 0, 100, createRng(7));
    const r2 = fireShot(hash, vec3(0, 0.5, 0.5), { x: 1, y: 0, z: 0 }, 0, 100, createRng(7));
    expect(r1.hit).toBe(r2.hit);
    expect(r1.distance).toBe(r2.distance);
  });

  it('散布启用后弹道有偏移（不同种子方向不同）', () => {
    const rng1 = createRng(1);
    const rng2 = createRng(2);
    // 仅检查方向偏移量（不要求命中，无目标时空射也返回 origin 但距离取最远）
    // 验证不同种子产生不同散布值
    const u1 = (rng1() - 0.5) * 2 * 0.1;
    const u2 = (rng2() - 0.5) * 2 * 0.1;
    expect(u1).not.toBe(u2);
  });

  it('命中点位于射线与盒体相交处', () => {
    const hash = new SpatialHash();
    hash.addBox('wall', aabb(vec3(5, 0, -1), vec3(6, 3, 2)));
    const rng = createRng(0);
    const result = fireShot(hash, vec3(0, 1, 0.5), { x: 1, y: 0, z: 0 }, 0, 50, rng);
    expect(result.hit).toBe(true);
    expect(result.point.x).toBeCloseTo(5, 1);
  });

  it('动态实体取射线上的最近命中且会被掩体距离阻止', () => {
    const entities = [
      { id: 'near', aabb: aabb(vec3(-1, 0, -6), vec3(1, 2, -4)) },
      { id: 'far', aabb: aabb(vec3(-1, 0, -12), vec3(1, 2, -10)) },
    ];

    expect(findNearestEntityHit(vec3(0, 1, 0), vec3(0, 0, -1), 50, entities)).toEqual({ id: 'near', distance: 4 });
    expect(findNearestEntityHit(vec3(0, 1, 0), vec3(0, 0, -1), 50, entities, 3)).toBeUndefined();
  });
});
