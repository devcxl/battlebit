import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/core/combat/hitscan';
import { calcDamage, calcIdealTTK } from '../../src/core/combat/damage';
import { WEAPONS } from '../../src/config/weapons';

describe('确定性回放回归', () => {
  it('同种子同输入序列 → 随机数序列一致', () => {
    const run1: number[] = [];
    const run2: number[] = [];
    const rng1 = createRng(42);
    const rng2 = createRng(42);
    for (let i = 0; i < 100; i++) {
      run1.push(rng1());
      run2.push(rng2());
    }
    expect(run1).toEqual(run2);
  });

  it('不同种子产生不同序列', () => {
    const run1: number[] = [];
    const run2: number[] = [];
    const rng1 = createRng(42);
    const rng2 = createRng(99);
    for (let i = 0; i < 10; i++) {
      run1.push(rng1());
      run2.push(rng2());
    }
    expect(run1).not.toEqual(run2);
  });

  it('伤害计算是纯函数：同输入 → 同输出', () => {
    const r1 = calcDamage(WEAPONS.rifle, 10, 100);
    const r2 = calcDamage(WEAPONS.rifle, 10, 100);
    expect(r1.hpDamage).toBe(r2.hpDamage);
    expect(r1.armorDamage).toBe(r2.armorDamage);
  });

  it('武器 TTK 计算确定性', () => {
    const t1 = calcIdealTTK(WEAPONS.rifle);
    const t2 = calcIdealTTK(WEAPONS.rifle);
    expect(t1).toBe(t2);
  });
});
