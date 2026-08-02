import { describe, expect, it } from 'vitest';
import { WEAPONS } from './weapons';

describe('weapons config（武器参数校验）', () => {
  it('三种武器定义完整', () => {
    expect(WEAPONS.rifle).toBeDefined();
    expect(WEAPONS.smg).toBeDefined();
    expect(WEAPONS.pistol).toBeDefined();
  });

  it('步枪 TTK 大约 0.3s（对 100 血目标，3 发命中）', () => {
    // 34 dmg × 0.75 (护甲减伤) = 25.5/发，4 发毙命（实际第 3 发后 76.5 伤害，第 4 发致死）
    // fireRate=10/s → 3 发间隔 = 3/10 = 0.3s
    const r = WEAPONS.rifle;
    const effDmg = r.damage * 0.75;
    const shots = Math.ceil(100 / effDmg);
    expect(shots).toBe(4);
    const ttk = (shots - 1) / r.fireRate;
    expect(ttk).toBeCloseTo(0.3, 1);
  });

  it('冲锋枪射速最高但单发伤害最低', () => {
    expect(WEAPONS.smg.fireRate).toBeGreaterThan(WEAPONS.rifle.fireRate);
    expect(WEAPONS.smg.damage).toBeLessThan(WEAPONS.rifle.damage);
  });

  it('换弹时间为正值', () => {
    for (const w of Object.values(WEAPONS)) {
      expect(w.reloadTime).toBeGreaterThan(0);
    }
  });

  it('ADS 散布小于腰射', () => {
    for (const w of Object.values(WEAPONS)) {
      expect(w.spread.ads).toBeLessThan(w.spread.hip);
    }
  });
});
