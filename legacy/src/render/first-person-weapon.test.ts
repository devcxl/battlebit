import { describe, expect, it } from 'vitest';
import { Group } from 'three';
import { createFirstPersonWeapon, disposeFirstPersonWeapon, setFirstPersonWeaponAsset, setFirstPersonWeaponType, updateFirstPersonWeapon } from './first-person-weapon';

describe('第一人称武器可见物', () => {
  it('包含枪身、枪管与瞄具三个低模部件', () => {
    const weapon = createFirstPersonWeapon();
    const partNames = weapon.children.map((part) => part.name);

    expect(partNames).toEqual(expect.arrayContaining(['receiver', 'barrel', 'sight']));
  });

  it('包含默认隐藏的枪口闪光节点', () => {
    const weapon = createFirstPersonWeapon();
    const muzzleFlash = weapon.getObjectByName('muzzle-flash');

    expect(muzzleFlash).toBeDefined();
    expect(muzzleFlash?.visible).toBe(false);
  });

  it('切换武器规格时记录当前武器并调整整体比例', () => {
    const weapon = createFirstPersonWeapon();
    setFirstPersonWeaponType(weapon, 'pistol');

    expect(weapon.userData.weaponId).toBe('pistol');
    expect(weapon.scale.z).toBeLessThan(1);
  });

  it('销毁时移除全部低模部件', () => {
    const weapon = createFirstPersonWeapon();

    disposeFirstPersonWeapon(weapon);

    expect(weapon.children).toHaveLength(0);
  });

  it('资源模型加载后替换程序化枪身并保留枪口闪光', () => {
    const weapon = createFirstPersonWeapon();
    const source = new Group();

    setFirstPersonWeaponAsset(weapon, source);

    expect(weapon.getObjectByName('asset-weapon')).toBeDefined();
    expect(weapon.getObjectByName('muzzle-flash')?.visible).toBe(false);
  });

  it('ADS 半程处于腰射与瞄准持枪位之间', () => {
    const weapon = createFirstPersonWeapon();
    updateFirstPersonWeapon(weapon, 0, false, 0.5);

    expect(weapon.position.x).toBeCloseTo(0.17, 2);
    expect(weapon.position.z).toBeCloseTo(-0.53, 2);
  });
});
