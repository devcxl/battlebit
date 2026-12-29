import { officialWeapons, type WeaponConfig } from './weapons';

/**
 * TTK（击杀时间）表生成：与服务器 `combat.FalloffMultiplier` / `ApplyDamage`
 * 相同的分段线性衰减与四舍五入规则，目标为无护甲 HP（默认 100）。
 * 仅用于验收/文档，不参与客户端命中判定。
 */

export const TTK_DISTANCE_BANDS = [0, 20, 50, 100, 150, 300] as const;

export const TTK_HP_TARGETS = [100] as const;

/** 与服务器 combat.FalloffMultiplier 一致的分段线性衰减。 */
export function falloffMultiplier(weapon: WeaponConfig, distance: number): number {
  const points = weapon.falloff;
  if (!points || points.length === 0) return 1;
  if (distance <= points[0].distance) return points[0].multiplier;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (distance <= b.distance) {
      const span = b.distance - a.distance;
      if (span <= 0) return b.multiplier;
      const t = (distance - a.distance) / span;
      return a.multiplier + (b.multiplier - a.multiplier) * t;
    }
  }
  return points[points.length - 1].multiplier;
}

/** 单发最终伤害（四舍五入，与服务器 int(math.Round(raw)) 一致）。 */
export function shotDamage(
  weapon: WeaponConfig,
  distance: number,
  headshot = false,
): number {
  const raw =
    weapon.damage *
    falloffMultiplier(weapon, distance) *
    (headshot ? weapon.headshotMultiplier : 1);
  return Math.max(0, Math.round(raw));
}

export interface TtkRow {
  weaponId: string;
  numericId: number;
  category: string;
  distance: number;
  targetHp: number;
  shotsToKill: number;
  damagePerShot: number;
  ttkSeconds: number;
}

export function computeTtk(
  weapon: WeaponConfig,
  distance: number,
  targetHp = 100,
  headshot = false,
): TtkRow {
  const damage = shotDamage(weapon, distance, headshot);
  const shots = damage <= 0 ? Infinity : Math.ceil(targetHp / damage);
  const fireRate = weapon.fireRate > 0 ? weapon.fireRate : 1;
  const ttk = Number.isFinite(shots) ? Math.max(0, (shots - 1) / fireRate) : Infinity;
  return {
    weaponId: weapon.id,
    numericId: weapon.numericId,
    category: weapon.category,
    distance,
    targetHp,
    shotsToKill: shots,
    damagePerShot: damage,
    ttkSeconds: ttk,
  };
}

export function buildTtkTable(
  distances: readonly number[] = TTK_DISTANCE_BANDS,
  targetHp = 100,
): TtkRow[] {
  const rows: TtkRow[] = [];
  for (const weapon of officialWeapons()) {
    for (const distance of distances) {
      rows.push(computeTtk(weapon, distance, targetHp));
    }
  }
  return rows;
}
