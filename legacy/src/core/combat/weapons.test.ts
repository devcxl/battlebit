import { describe, expect, it } from 'vitest';
import { WeaponController } from './weapons';
import { WEAPONS } from '../../config/weapons';

describe('WeaponController（武器状态机）', () => {
  it('按住开火消耗弹药并射出', () => {
    const wc = new WeaponController('rifle');
    const fired = wc.update(1 / 60, true);
    expect(fired).toBe(true);
    expect(wc.magAmmo).toBe(WEAPONS.rifle.magSize - 1);
  });

  it('fireRate 限制射速，短时间内无法连射第二发', () => {
    const wc = new WeaponController('rifle');
    wc.update(1 / 60, true); // 第一发
    const fired2 = wc.update(0.01, true); // 10ms 后，冷却未到
    expect(fired2).toBe(false);
  });

  it('弹匣打空自动换弹', () => {
    const wc = new WeaponController('pistol');
    // 打空弹匣
    for (let i = 0; i < 15; i++) wc.update(1, true);
    expect(wc.magAmmo).toBe(0);
    expect(wc.state).toBe('reloading');
  });

  it('换弹完成弹药回满', () => {
    const wc = new WeaponController('smg');
    wc.magAmmo = 0;
    wc.startReload();
    // 推进换弹时间
    wc.update(WEAPONS.smg.reloadTime, false);
    expect(wc.magAmmo).toBe(WEAPONS.smg.magSize);
    expect(wc.state).toBe('idle');
  });

  it('换弹中切枪打断换弹', () => {
    const wc = new WeaponController('rifle');
    wc.magAmmo = 10;
    wc.startReload();
    wc.cancelReload();
    expect(wc.state).toBe('idle');
    expect(wc.magAmmo).toBe(10); // 未完成
  });

  it('switchWeapon 返回新武器控制器', () => {
    const wc = new WeaponController('rifle');
    const newWc = wc.switchWeapon('pistol');
    expect(newWc.weaponId).toBe('pistol');
  });

  it('ADS 散布小于腰射散布', () => {
    const wc = new WeaponController('rifle');
    expect(wc.spread).toBe(WEAPONS.rifle.spread.hip);
    wc.ads = true;
    expect(wc.spread).toBe(WEAPONS.rifle.spread.ads);
  });

  it('已满弹时 startReload 无操作', () => {
    const wc = new WeaponController('rifle');
    wc.startReload();
    expect(wc.state).toBe('idle');
  });
});
