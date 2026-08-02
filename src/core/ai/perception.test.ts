import { describe, expect, it } from 'vitest';
import { canSee } from './perception';
import { SpatialHash } from '../physics/spatial-hash';
import { aabb, vec3 } from '../engine/math';

describe('Perception（Bot 感知）', () => {
  it('正面无遮挡的目标可见', () => {
    const hash = new SpatialHash();
    const botPos = vec3(0, 0, 0);
    const targetPos = vec3(0, 1, 10); // 正前方 10m（+Z 方向）
    // yaw=0 → forward=(0,1) 即 +Z → target 在 +Z 方向 → dot=1 → > cos(60°)=0.5
    expect(canSee(hash, botPos, 0, targetPos)).toBe(true);
  });

  it('背对目标不可见（视锥外）', () => {
    const hash = new SpatialHash();
    const botPos = vec3(0, 0, 0);
    const targetPos = vec3(0, 1, -10); // 正后方
    // yaw=0 面向 +Z，target 在 -Z = 正后方 → dot 为负
    expect(canSee(hash, botPos, 0, targetPos)).toBe(false);
  });

  it('隔墙/隔盒体不可见', () => {
    const hash = new SpatialHash();
    hash.addBox('wall', aabb(vec3(-2, 0, 4), vec3(2, 3, 6))); // 在 z=4-6 的墙
    const botPos = vec3(0, 0, 0);
    const targetPos = vec3(0, 1, 10); // wall at z=4-6 blocks line
    expect(canSee(hash, botPos, 0, targetPos)).toBe(false);
  });

  it('超 60m 不可见', () => {
    const hash = new SpatialHash();
    const botPos = vec3(0, 0, 0);
    const targetPos = vec3(0, 1, 61); // 61m > 60m
    expect(canSee(hash, botPos, 0, targetPos)).toBe(false);
  });
});
