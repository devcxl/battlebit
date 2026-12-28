import { describe, expect, it } from 'vitest';
import { Grenade } from './grenade';
import { SpatialHash } from '../physics/spatial-hash';
import { aabb, vec3 } from '../engine/math';

describe('Grenade（手雷弹道/爆炸）', () => {
  it('投出后按重力下落', () => {
    const hash = new SpatialHash();
    const g = new Grenade(vec3(0, 0, 0), { x: 1, y: 0, z: 0 }, 10);
    const initialY = g.pos.y;
    g.step(0.5, hash);
    // 受重力影响，y 应降低（除非反弹）
    g.step(0.5, hash);
    expect(g.pos.y).toBeLessThan(initialY);
  });

  it('以固定约 15° 仰角沿输入水平方向投掷', () => {
    const g = new Grenade(vec3(0, 0, 0), { x: 0, y: 0, z: -1 }, 10);
    const horizontalSpeed = Math.hypot(g.vel.x, g.vel.z);

    expect(g.vel.z).toBeLessThan(0);
    expect(g.vel.y / horizontalSpeed).toBeCloseTo(Math.tan(Math.PI / 12), 4);
  });

  it('3 秒后爆炸', () => {
    const hash = new SpatialHash();
    const g = new Grenade(vec3(0, 0, 0), { x: 1, y: 0, z: 0 }, 1);
    for (let i = 0; i < 301 && !g.exploded; i++) {
      g.step(0.01, hash);
    }
    expect(g.exploded).toBe(true);
  });

  it('爆炸中心伤害大于边缘', () => {
    const g = new Grenade(vec3(0, 0, 0), { x: 1, y: 0, z: 0 }, 1);
    const centerDmg = g.explode(vec3(0, 0, 0));
    const edgeDmg = g.explode(vec3(5, 0, 0));
    expect(centerDmg).toBeGreaterThan(edgeDmg);
  });

  it('爆炸半径外无伤害', () => {
    const g = new Grenade(vec3(0, 0, 0), { x: 1, y: 0, z: 0 }, 1);
    const dmg = g.explode(vec3(10, 0, 0));
    expect(dmg).toBe(0);
  });

  it('碰撞盒体后反弹', () => {
    const hash = new SpatialHash();
    hash.addBox('wall', aabb(vec3(2, 0, -2), vec3(3, 4, 2)));
    const g = new Grenade(vec3(0, 0, 0), { x: 1, y: 0, z: 0 }, 10);
    g.step(0.3, hash);
    // 碰撞后速度方向改变
    g.step(0.1, hash);
    expect(g.pos.x).toBeLessThan(5); // 不应穿透
  });

  it('不可破坏盒不会在 query 中特殊处理', () => {
    const hash = new SpatialHash();
    hash.addBox('indestructible', aabb(vec3(0, 0, 0), vec3(1, 1, 1)), false);
    const ids = hash.query(aabb(vec3(0, -0.5, 0), vec3(1.5, 1.5, 1.5)));
    expect(ids).toContain('indestructible');
  });

  it('爆炸半径内可破坏盒被标记，半径外不受影响', () => {
    const g = new Grenade(vec3(0, 0, 0), { x: 1, y: 0, z: 0 }, 1);
    const boxes = [
      { id: 'near', x: 3, z: 0 },
      { id: 'far', x: 20, z: 0 },
    ];
    const hit = g.destructibleInRadius(boxes);
    expect(hit).toContain('near');
    expect(hit).not.toContain('far');
  });
});
