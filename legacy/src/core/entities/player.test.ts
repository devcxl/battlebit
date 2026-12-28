import { describe, expect, it } from 'vitest';
import { Player, BASE_MOVE_SPEED } from './player';
import { SpatialHash } from '../physics/spatial-hash';
import { aabb, vec3 } from '../engine/math';

function makeHash(): SpatialHash {
  const hash = new SpatialHash();
  // 地面 + 四周围栏形成"竞技场"
  hash.addBox('ground', aabb(vec3(-50, -2, -50), vec3(50, 0, 50)));
  return hash;
}

describe('Player（玩家实体）', () => {
  it('applyInput 记录输入命令', () => {
    const p = new Player();
    p.applyInput({ forward: 1, strafe: 0 });
    expect(p.input.forward).toBe(1);
  });

  it('W 键向前移动（相机 yaw=0 时沿 -Z）', () => {
    const p = new Player();
    p.yaw = 0; // Three.js 相机默认看向 -Z
    p.pos = vec3(0, 0.5, 0);
    p.applyInput({ forward: 1, strafe: 0 });

    const hash = makeHash();
    p.step(1 / 60, hash);
    expect(p.pos.z).toBeLessThan(0);
  });

  it('A 键向左平移（-X 方向，视角 0）', () => {
    const p = new Player();
    p.yaw = 0;
    p.pos = vec3(0, 0.5, 0);
    p.applyInput({ forward: 0, strafe: -1 });

    const hash = makeHash();
    p.step(1, hash);
    expect(p.pos.x).toBeLessThan(0);
  });

  it('斜向移动时速度不超过 BASE_MOVE_SPEED', () => {
    const p = new Player();
    p.pos = vec3(0, 0.5, 0);
    p.applyInput({ forward: 1, strafe: 1 });

    const hash = makeHash();
    p.step(1, hash);
    const dist = Math.hypot(p.pos.x, p.pos.z);
    expect(dist).toBeLessThanOrEqual(BASE_MOVE_SPEED + 0.01);
  });

  it('死亡后 step 不移动', () => {
    const p = new Player();
    p.alive = false;
    p.pos = vec3(0, 0.5, 0);
    p.applyInput({ forward: 1, strafe: 0 });
    const hash = makeHash();
    p.step(1, hash);
    expect(p.pos.x).toBe(0);
    expect(p.pos.z).toBe(0);
  });

  it('takeDamage 正确扣血护甲', () => {
    const p = new Player();
    p.takeDamage(50);
    expect(p.armor).toBeLessThan(100);   // 护甲被扣
    expect(p.hp).toBeLessThan(100);      // 剩余伤害扣血
  });

  it('濒死时 alive 变 false', () => {
    const p = new Player();
    p.takeDamage(200);
    expect(p.alive).toBe(false);
    expect(p.hp).toBe(0);
  });

  it('respawn 重置位置与属性', () => {
    const p = new Player();
    p.takeDamage(200);
    p.respawn(vec3(10, 0, 20));
    expect(p.alive).toBe(true);
    expect(p.hp).toBe(100);
    expect(p.armor).toBe(100);
    expect(p.pos.x).toBe(10);
    expect(p.pos.z).toBe(20);
  });
});
