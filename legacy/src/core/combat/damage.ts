/**
 * 伤害计算（技术方案 §8）。
 * TTK 校准、距离衰减、护甲减伤。
 */

import { WeaponConfig } from '../../config/weapons';

export const ARMOR_FULL_REDUCTION = 0.25;   // 满护甲减伤
export const ARMOR_BROKEN_REDUCTION = 0.125; // 破损护甲减伤
export const ARMOR_BROKEN_THRESHOLD = 50;    // 护甲值 < 此值视为破损

/** 计算单发实际伤害（含距离衰减和护甲减伤） */
export function calcDamage(
  weapon: WeaponConfig,
  distance: number,
  armor: number,
): { hpDamage: number; armorDamage: number } {
  const falloffMultiplier = distance > weapon.falloff.far
    ? weapon.falloff.multiplier
    : 1;
  const baseDamage = weapon.damage * falloffMultiplier;

  if (armor <= 0) {
    return { hpDamage: baseDamage, armorDamage: 0 };
  }

  const reduction = armor >= ARMOR_BROKEN_THRESHOLD
    ? ARMOR_FULL_REDUCTION
    : ARMOR_BROKEN_REDUCTION;

  const hpDamage = baseDamage * (1 - reduction);
  const armorDamage = baseDamage * reduction;

  return { hpDamage, armorDamage };
}

/** 计算理想 TTK（秒），假设全命中、满血满甲、无衰减 */
export function calcIdealTTK(weapon: WeaponConfig, targetHp = 100): number {
  const dmgPerShot = weapon.damage;
  const shotsToKill = Math.ceil(targetHp / (dmgPerShot * (1 - ARMOR_FULL_REDUCTION)));
  return (shotsToKill - 1) / weapon.fireRate;
}
