import { describe, expect, it } from 'vitest';
import { calcDamage, calcIdealTTK } from './damage';
import { WEAPONS } from '../../config/weapons';

describe('damage（伤害计算）', () => {
  it('满护甲步枪伤害：HP 扣 25.5，护甲扣 8.5', () => {
    const { hpDamage, armorDamage } = calcDamage(WEAPONS.rifle, 0, 100);
    expect(hpDamage).toBeCloseTo(25.5, 0);
    expect(armorDamage).toBeCloseTo(8.5, 0);
  });

  it('破损护甲减伤减半', () => {
    const full = calcDamage(WEAPONS.smg, 0, 100);
    const broken = calcDamage(WEAPONS.smg, 0, 30);
    // 破损时 HP 伤害更大（减伤更少）
    expect(broken.hpDamage).toBeGreaterThan(full.hpDamage);
    expect(broken.armorDamage).toBeLessThan(full.armorDamage);
  });

  it('无护甲时护甲伤害为 0', () => {
    const { armorDamage, hpDamage } = calcDamage(WEAPONS.pistol, 0, 0);
    expect(armorDamage).toBe(0);
    expect(hpDamage).toBe(30);
  });

  it('超射程时距离衰减生效，伤害降低', () => {
    const near = calcDamage(WEAPONS.rifle, 10, 100);
    const far = calcDamage(WEAPONS.rifle, 50, 100); // > 40m，衰减 0.6
    expect(far.hpDamage).toBeLessThan(near.hpDamage);
    expect(far.armorDamage).toBeLessThan(near.armorDamage);
  });

  it('理想 TTK 步枪约 0.3s', () => {
    expect(calcIdealTTK(WEAPONS.rifle)).toBeCloseTo(0.3, 1);
  });
});
