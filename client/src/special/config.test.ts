import {
  ammoKitFor,
  loadSpecialClientConfig,
  shieldBlockPercent,
  specialClassAllowed,
  specialReasonLabel,
} from './config';

describe('special equipment client config', () => {
  it('loads shared design parameters and class permissions', () => {
    const cfg = loadSpecialClientConfig();
    expect(cfg.riotShield.gadgetId).toBe('riot_shield');
    expect(cfg.riotShield.frontDamageReduction).toBeGreaterThan(0);
    expect(shieldBlockPercent(cfg)).toBe(Math.round(cfg.riotShield.frontDamageReduction * 100));
    expect(specialClassAllowed('assault', cfg.classes.riot_shield)).toBe(true);
    expect(specialClassAllowed('support', cfg.classes.riot_shield)).toBe(false);
    expect(cfg.tools.sledge_hammer.partTypeMultipliers.wall).toBeGreaterThan(1);
    expect(cfg.tools.pickaxe.gadgetId).toBe('sledge_hammer');
    expect(cfg.toolOrder).toEqual(['pickaxe', 'sledge_hammer']);
    expect(cfg.grapplingHook.maxDistance).toBeGreaterThan(cfg.grapplingHook.minDistance);
    expect(cfg.grapplingHook.maxUses).toBeGreaterThan(0);
    const heavy = ammoKitFor(cfg, 'heavy_ammo_kit');
    expect(heavy?.throwablesAmount).toBeGreaterThan(0);
    expect(heavy?.explosivesAmount).toBeGreaterThan(0);
    expect(cfg.largeHescoWall.fortificationKind).toBe('large_hesco_wall');
    expect(cfg.largeHescoWall.requiredClass).toBe('support');
  });

  it('maps rejection reasons to readable labels', () => {
    expect(specialReasonLabel('cooldown')).toContain('冷却');
    expect(specialReasonLabel('no_uses')).toContain('次数');
    expect(specialReasonLabel('invalid_equipment')).toContain('配装');
    expect(specialReasonLabel('custom')).toBe('custom');
  });
});
