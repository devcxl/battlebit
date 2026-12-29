import { officialWeapons, getWeaponById } from './weapons';
import {
  TTK_DISTANCE_BANDS,
  buildTtkTable,
  computeTtk,
  falloffMultiplier,
  shotDamage,
} from './ttk';

describe('TTK table (#154 acceptance)', () => {
  it('evaluates server-identical falloff and rounds damage', () => {
    const trial = getWeaponById('trial_rifle')!;
    expect(falloffMultiplier(trial, 10)).toBeCloseTo(1, 9);
    expect(falloffMultiplier(trial, 80)).toBeCloseTo(0.8, 9);
    expect(falloffMultiplier(trial, 1000)).toBeCloseTo(0.45, 9);
    expect(shotDamage(trial, 80, false)).toBe(27); // round(34*0.8) 与服务器一致
    expect(shotDamage(trial, 10, true)).toBe(51);
  });

  it('generates a finite TTK row for all 47 official weapons across distance bands/HP', () => {
    const table = buildTtkTable(TTK_DISTANCE_BANDS, 100);
    expect(officialWeapons()).toHaveLength(47);
    expect(table).toHaveLength(47 * TTK_DISTANCE_BANDS.length);
    for (const row of table) {
      expect(Number.isFinite(row.ttkSeconds)).toBe(true);
      expect(row.shotsToKill).toBeGreaterThanOrEqual(1);
      expect(row.damagePerShot).toBeGreaterThan(0);
      expect(row.ttkSeconds).toBeGreaterThanOrEqual(0);
    }
  });

  it('keeps fast-tactical TTK bands at CQB (50m) by category and marks design choice', () => {
    // 设计选择：BattleBit fast tactical 带——自动武器/霰弹枪 CQB 约 0.15–0.65s，
    // DMR/狙击更慢（0.2–1.5s），手枪 0.15–0.75s；40m-50m 仍保持一枪爆头优先。
    const cqbBand: Record<string, [number, number]> = {
      ar: [0.15, 0.65],
      carbine: [0.15, 0.65],
      pdw: [0.15, 0.65],
      smg: [0.15, 0.65],
      lsg: [0.15, 0.65],
      lmg: [0.15, 0.65],
      dmr: [0.2, 1.5],
      sniper: [0.3, 1.5],
      pistol: [0.15, 0.75],
    };
    for (const weapon of officialWeapons()) {
      const row = computeTtk(weapon, 50, 100);
      const [min, max] = cqbBand[weapon.category];
      expect(row.ttkSeconds, `${weapon.id} (${weapon.category}) @50m`).toBeGreaterThanOrEqual(min);
      expect(row.ttkSeconds, `${weapon.id} (${weapon.category}) @50m`).toBeLessThanOrEqual(max);
    }
  });

  it('headshots are always at least as fast as body shots and damage never increases in the middle band', () => {
    for (const weapon of officialWeapons()) {
      const body = computeTtk(weapon, 50, 100, false);
      const head = computeTtk(weapon, 50, 100, true);
      expect(head.shotsToKill).toBeLessThanOrEqual(body.shotsToKill);
      expect(head.ttkSeconds).toBeLessThanOrEqual(body.ttkSeconds);
    }
    const ar = getWeaponById('m4a1')!;
    expect(computeTtk(ar, 150, 100).ttkSeconds).toBeGreaterThan(
      computeTtk(ar, 50, 100).ttkSeconds,
    );
  });

  it('supports alternate target HP values in the table generator', () => {
    const ar = getWeaponById('m4a1')!;
    const row150 = computeTtk(ar, 0, 150);
    expect(row150.shotsToKill).toBe(Math.ceil(150 / ar.damage));
    expect(row150.ttkSeconds).toBeCloseTo((row150.shotsToKill - 1) / ar.fireRate, 9);
  });
});
