import type { LoadoutState } from '../protocol';
import type {
  WeaponConfig,
  WeaponFalloffPoint,
  WeaponRecoil,
  WeaponSpread,
} from './weapons';

/**
 * Compact authoritative effective weapon stats appended to LoadoutState
 * (field 17). Mirrors server `combat.EffectiveStatsWeapon` JSON exactly.
 */
export interface EffectiveWeaponStats {
  id: string;
  numericId: number;
  name: string;
  category: string;
  slot: string;
  audioSlot: string;
  damage: number;
  fireRate: number;
  magazineSize: number;
  reserveAmmo: number;
  reloadTime: number;
  adsTime: number;
  switchTime: number;
  muzzleVelocity: number;
  lifetime: number;
  maxRange: number;
  gravity: number;
  spread: WeaponSpread;
  recoil: WeaponRecoil;
  armorDamageMultiplier: number;
  headshotMultiplier: number;
  lightArmorDamage: number;
  heavyArmorDamage: number;
  soundSpread: number;
  largeCaliber?: boolean;
  falloff: WeaponFalloffPoint[];
}

export interface EffectiveStatsPayload {
  primary?: EffectiveWeaponStats;
  secondary?: EffectiveWeaponStats;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validWeaponStats(value: unknown): value is EffectiveWeaponStats {
  if (!value || typeof value !== 'object') return false;
  const w = value as Record<string, unknown>;
  if (typeof w.id !== 'string' || typeof w.name !== 'string') return false;
  if (!isFiniteNumber(w.numericId) || !isFiniteNumber(w.damage) || !isFiniteNumber(w.fireRate)) {
    return false;
  }
  const spread = w.spread as Record<string, unknown> | undefined;
  const recoil = w.recoil as Record<string, unknown> | undefined;
  if (!spread || !isFiniteNumber(spread.hip) || !isFiniteNumber(spread.ads)) return false;
  if (!recoil || !isFiniteNumber(recoil.pitch) || !isFiniteNumber(recoil.yaw)) return false;
  return Array.isArray(w.falloff);
}

/** Parses LoadoutState.effectiveStats JSON defensively (server authoritative). */
export function parseEffectiveStats(json?: string | null): EffectiveStatsPayload | null {
  if (!json || typeof json !== 'string') return null;
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const out: EffectiveStatsPayload = {};
    if (validWeaponStats(parsed.primary)) out.primary = parsed.primary;
    if (validWeaponStats(parsed.secondary)) out.secondary = parsed.secondary;
    return out.primary || out.secondary ? out : null;
  } catch {
    return null;
  }
}

export function effectiveWeaponStatsFromConfig(w: WeaponConfig): EffectiveWeaponStats {
  const stats: EffectiveWeaponStats = {
    id: w.id,
    numericId: w.numericId,
    name: w.name,
    category: w.category,
    slot: w.slot,
    audioSlot: w.audioSlot,
    damage: w.damage,
    fireRate: w.fireRate,
    magazineSize: w.magazineSize,
    reserveAmmo: w.reserveAmmo,
    reloadTime: w.reloadTime,
    adsTime: w.adsTime,
    switchTime: w.switchTime,
    muzzleVelocity: w.muzzleVelocity,
    lifetime: w.lifetime,
    maxRange: w.maxRange,
    gravity: w.gravity,
    spread: { hip: w.spread.hip, ads: w.spread.ads },
    recoil: { pitch: w.recoil.pitch, yaw: w.recoil.yaw },
    armorDamageMultiplier: w.armorDamageMultiplier,
    headshotMultiplier: w.headshotMultiplier,
    lightArmorDamage: w.lightArmorDamage,
    heavyArmorDamage: w.heavyArmorDamage,
    soundSpread: w.soundSpread,
    falloff: w.falloff.map((p) => ({ distance: p.distance, multiplier: p.multiplier })),
  };
  if (w.largeCaliber !== undefined) stats.largeCaliber = w.largeCaliber;
  return stats;
}

/** Serializes in the same shape/field order as Go `combat.EffectiveStats`. */
export function serializeEffectiveStats(payload: EffectiveStatsPayload): string {
  const out: EffectiveStatsPayload = {};
  if (payload.primary) out.primary = payload.primary;
  if (payload.secondary) out.secondary = payload.secondary;
  if (!out.primary && !out.secondary) return '';
  return JSON.stringify(out);
}

const COMPARED_NUMBERS: Array<keyof EffectiveWeaponStats> = [
  'numericId',
  'damage',
  'fireRate',
  'magazineSize',
  'reserveAmmo',
  'reloadTime',
  'adsTime',
  'switchTime',
  'muzzleVelocity',
  'lifetime',
  'maxRange',
  'gravity',
  'armorDamageMultiplier',
  'headshotMultiplier',
  'lightArmorDamage',
  'heavyArmorDamage',
  'soundSpread',
];

/** Returns human-readable field mismatches between local preview and server. */
export function diffEffectiveWeaponStats(
  local: EffectiveWeaponStats,
  server: EffectiveWeaponStats,
  epsilon = 1e-9,
): string[] {
  const diffs: string[] = [];
  if (local.id !== server.id) diffs.push(`id ${local.id} != ${server.id}`);
  if (local.audioSlot !== server.audioSlot) diffs.push(`audioSlot ${local.audioSlot} != ${server.audioSlot}`);
  for (const key of COMPARED_NUMBERS) {
    const a = local[key] as number;
    const b = server[key] as number;
    if (Math.abs(a - b) > epsilon * Math.max(1, Math.abs(a), Math.abs(b))) {
      diffs.push(`${key} ${a} != ${b}`);
    }
  }
  for (const key of ['hip', 'ads'] as const) {
    const a = local.spread[key];
    const b = server.spread[key];
    if (Math.abs(a - b) > epsilon * Math.max(1, Math.abs(a), Math.abs(b))) {
      diffs.push(`spread.${key} ${a} != ${b}`);
    }
  }
  for (const key of ['pitch', 'yaw'] as const) {
    const a = local.recoil[key];
    const b = server.recoil[key];
    if (Math.abs(a - b) > epsilon * Math.max(1, Math.abs(a), Math.abs(b))) {
      diffs.push(`recoil.${key} ${a} != ${b}`);
    }
  }
  if (local.falloff.length !== server.falloff.length) {
    diffs.push(`falloff points ${local.falloff.length} != ${server.falloff.length}`);
  } else {
    for (let i = 0; i < local.falloff.length; i += 1) {
      const a = local.falloff[i];
      const b = server.falloff[i];
      if (
        Math.abs(a.distance - b.distance) > epsilon ||
        Math.abs(a.multiplier - b.multiplier) > epsilon
      ) {
        diffs.push(`falloff[${i}] mismatch`);
      }
    }
  }
  return diffs;
}

export function effectiveStatsEqual(
  local: EffectiveWeaponStats,
  server: EffectiveWeaponStats,
): boolean {
  return diffEffectiveWeaponStats(local, server).length === 0;
}

/** Converts server stats into a full client WeaponConfig using a base record. */
export function effectiveStatsToWeaponConfig(
  stats: EffectiveWeaponStats,
  base: WeaponConfig,
): WeaponConfig {
  return {
    ...base,
    id: stats.id,
    numericId: stats.numericId,
    name: stats.name,
    category: stats.category,
    slot: stats.slot,
    audioSlot: stats.audioSlot,
    damage: stats.damage,
    fireRate: stats.fireRate,
    magazineSize: stats.magazineSize,
    reserveAmmo: stats.reserveAmmo,
    reloadTime: stats.reloadTime,
    adsTime: stats.adsTime,
    switchTime: stats.switchTime,
    muzzleVelocity: stats.muzzleVelocity,
    lifetime: stats.lifetime,
    maxRange: stats.maxRange,
    gravity: stats.gravity,
    spread: { hip: stats.spread.hip, ads: stats.spread.ads },
    recoil: { pitch: stats.recoil.pitch, yaw: stats.recoil.yaw },
    armorDamageMultiplier: stats.armorDamageMultiplier,
    headshotMultiplier: stats.headshotMultiplier,
    lightArmorDamage: stats.lightArmorDamage,
    heavyArmorDamage: stats.heavyArmorDamage,
    soundSpread: stats.soundSpread,
    falloff: stats.falloff.map((p) => ({ distance: p.distance, multiplier: p.multiplier })),
    ...(stats.largeCaliber !== undefined ? { largeCaliber: stats.largeCaliber } : {}),
  };
}

/** Finds the server-confirmed effective stats for a weapon numeric id. */
export function serverEffectiveWeaponStats(
  loadoutState: LoadoutState | null | undefined,
  numericId: number,
): EffectiveWeaponStats | undefined {
  const payload = parseEffectiveStats(loadoutState?.effectiveStats);
  if (!payload) return undefined;
  if (payload.primary?.numericId === numericId) return payload.primary;
  if (payload.secondary?.numericId === numericId) return payload.secondary;
  return undefined;
}

/**
 * Resolves the effective weapon config for a base weapon using the latest
 * server LoadoutState.effectiveStats (authoritative), falling back to base.
 */
export function resolveServerEffectiveWeapon(
  loadoutState: LoadoutState | null | undefined,
  base: WeaponConfig,
): WeaponConfig {
  const stats = serverEffectiveWeaponStats(loadoutState, base.numericId);
  return stats ? effectiveStatsToWeaponConfig(stats, base) : base;
}
