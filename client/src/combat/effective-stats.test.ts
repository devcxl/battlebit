import {
  diffEffectiveWeaponStats,
  effectiveStatsEqual,
  effectiveStatsToWeaponConfig,
  effectiveWeaponStatsFromConfig,
  parseEffectiveStats,
  resolveServerEffectiveWeapon,
  serializeEffectiveStats,
  serverEffectiveWeaponStats,
} from './effective-stats';
import { computeEffectiveWeapon } from './attachments';
import { getWeaponById } from './weapons';
import type { LoadoutState } from '../protocol';

function loadoutStateWith(effectiveStats: string): LoadoutState {
  return {
    accepted: true,
    reason: '',
    classId: 'assault',
    primary: 'm4a1',
    secondary: 'm9',
    gadget: 'sledge_hammer',
    armor: 'heavy',
    bandages: 6,
    maxArmor: 50,
    maxHealth: 100,
    moveSpeedMultiplier: 1,
    damageReduction: 0.12,
    isCaptain: false,
    playerId: 1,
    applied: false,
    attachments: 'primary=extended_mag,primary=red_dot',
    effectiveStats,
  };
}

describe('effective stats (client/server shared wire shape)', () => {
  it('matches the server effective modifier computation for m4a1 + red_dot + extended_mag', () => {
    const m4a1 = getWeaponById('m4a1')!;
    const local = effectiveWeaponStatsFromConfig(
      computeEffectiveWeapon(m4a1, ['red_dot', 'extended_mag']),
    );
    // Server-shaped payload (same JSON keys/tags as Go combat.EffectiveStatsWeapon).
    const server = {
      primary: {
        ...local,
        // static expected values derived from base + attachment modifiers
        damage: m4a1.damage,
        magazineSize: 40,
        reserveAmmo: 140,
        reloadTime: m4a1.reloadTime * 1.08,
        adsTime: m4a1.adsTime * 1.02,
        spread: { hip: m4a1.spread.hip, ads: m4a1.spread.ads * 0.95 },
      },
      secondary: {
        ...effectiveWeaponStatsFromConfig(getWeaponById('m9')!),
        magazineSize: 15,
        reserveAmmo: 45,
      },
    };
    const json = serializeEffectiveStats(server);
    const parsed = parseEffectiveStats(json)!;
    expect(parsed.primary).toBeDefined();
    expect(parsed.secondary?.magazineSize).toBe(15);
    expect(effectiveStatsEqual(local, parsed.primary!)).toBe(true);
    expect(diffEffectiveWeaponStats(local, parsed.primary!)).toEqual([]);
  });

  it('parses invalid/empty payloads safely and rejects malformed entries', () => {
    expect(parseEffectiveStats('')).toBeNull();
    expect(parseEffectiveStats(undefined)).toBeNull();
    expect(parseEffectiveStats('not-json')).toBeNull();
    expect(parseEffectiveStats('{"primary":{"id":"m4a1"}}')).toBeNull();
    expect(serializeEffectiveStats({})).toBe('');
  });

  it('uses server effective stats as authoritative over local base data', () => {
    const base = getWeaponById('m4a1')!;
    const local = effectiveWeaponStatsFromConfig(base);
    const serverStats = {
      ...local,
      damage: local.damage * 1.08,
      recoil: { pitch: local.recoil.pitch * 0.82, yaw: local.recoil.yaw * 0.82 },
      audioSlot: 'weapon_fire_custom',
    };
    const state = loadoutStateWith(serializeEffectiveStats({ primary: serverStats }));
    expect(diffEffectiveWeaponStats(local, serverStats).length).toBeGreaterThan(0);
    const resolved = resolveServerEffectiveWeapon(state, base);
    expect(resolved.damage).toBeCloseTo(base.damage * 1.08, 9);
    expect(resolved.recoil.pitch).toBeCloseTo(base.recoil.pitch * 0.82, 9);
    expect(resolved.audioSlot).toBe('weapon_fire_custom');
    expect(serverEffectiveWeaponStats(state, base.numericId)?.damage).toBeCloseTo(
      base.damage * 1.08,
      9,
    );
    // Base data untouched; missing numeric id falls back to base.
    expect(base.damage).not.toBeCloseTo(resolved.damage, 9);
    expect(resolveServerEffectiveWeapon(state, getWeaponById('ak74')!)).toBe(
      getWeaponById('ak74'),
    );
    const config = effectiveStatsToWeaponConfig(serverStats, base);
    expect(config.id).toBe('m4a1');
    expect(config.allowedClasses).toEqual(base.allowedClasses);
  });
});
