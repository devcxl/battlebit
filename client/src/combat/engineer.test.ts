import {
  defaultRPGVariant,
  getEngineerConfig,
  getRPGConfig,
  getRPGVariant,
  getRepairToolConfig,
  getVehiclesDamageConfig,
  previewVehicleDamage,
  rpgNumericId,
  rpgVariantLabel,
  toolRejectReasonLabel,
} from './engineer';

describe('engineer config (shared/data/engineer.json + vehicles-damage.json)', () => {
  it('loads RPG-7 variants and repair tool design parameters', () => {
    const cfg = getEngineerConfig();
    expect(cfg.formatVersion).toBe(1);
    expect(cfg.designParameters.length).toBeGreaterThan(0);
    const rpg = getRPGConfig();
    expect(rpg.id).toBe('rpg7');
    expect(rpg.numericId).toBe(200);
    expect(rpg.requiredClass).toBe('engineer');
    expect(rpg.variantOrder).toEqual(['heat', 'frag', 'tandem']);
    expect(rpg.variants.map((v) => v.id)).toEqual(['heat', 'frag', 'tandem']);
    expect(defaultRPGVariant().id).toBe('heat');
    expect(rpgNumericId()).toBe(200);
    for (const id of rpg.variantOrder) {
      const v = getRPGVariant(id);
      expect(v).toBeDefined();
      expect(v!.muzzleVelocity).toBeGreaterThan(0);
      expect(v!.gravity).toBeGreaterThanOrEqual(0);
      expect(v!.explosionRadius).toBeGreaterThan(0);
      expect(v!.explosionFalloff.length).toBeGreaterThanOrEqual(2);
      expect(v!.playerDamage).toBeGreaterThan(0);
      expect(v!.structureDamage).toBeGreaterThan(0);
      expect(v!.vehicleDamage).toBeGreaterThan(0);
      expect(v!.magazineSize).toBeGreaterThan(0);
    }
    const repair = getRepairToolConfig();
    expect(repair.id).toBe('repair_tool');
    expect(repair.requiredClass).toBe('engineer');
    expect(repair.range).toBeGreaterThan(0);
    expect(repair.ratePerSecond).toBeGreaterThan(0);
    expect(repair.intervalSeconds).toBeGreaterThan(0);
    expect(repair.targets).toEqual(expect.arrayContaining(['vehicle', 'structure']));
  });

  it('exposes labels and client-side damage preview matrix', () => {
    expect(rpgVariantLabel('heat')).toContain('HEAT');
    expect(rpgVariantLabel('frag')).toContain('FRAG');
    expect(rpgVariantLabel('tandem')).toContain('TANDEM');
    expect(toolRejectReasonLabel('too_far')).toBe('超出维修范围');
    expect(toolRejectReasonLabel('custom_reason')).toBe('custom_reason');
    const dmg = getVehiclesDamageConfig();
    expect(dmg.armorClasses['L-Armor'].damageMultiplier).toBe(1);
    expect(dmg.armorClasses['H-Armor'].damageMultiplier).toBe(0.5);
    // Same matrix as server vehicles/engineer tests.
    expect(previewVehicleDamage(160, 'rpg_heat', 'L-Armor')).toBe(160);
    expect(previewVehicleDamage(160, 'rpg_heat', 'H-Armor')).toBe(128);
    expect(previewVehicleDamage(55, 'rpg_frag', 'L-Armor')).toBe(33);
    expect(previewVehicleDamage(55, 'rpg_frag', 'H-Armor')).toBe(8);
    expect(previewVehicleDamage(220, 'rpg_tandem', 'L-Armor')).toBe(220);
    expect(previewVehicleDamage(220, 'rpg_tandem', 'H-Armor')).toBe(264);
    expect(previewVehicleDamage(100, 'default', 'H-Armor')).toBe(50);
    expect(previewVehicleDamage(0, 'rpg_heat', 'L-Armor')).toBe(0);
    expect(previewVehicleDamage(100, 'rpg_heat', 'X-Armor')).toBe(0);
  });
});
