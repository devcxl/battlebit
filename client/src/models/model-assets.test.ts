import registryRaw from '../../../shared/models/registry.json';
import bakedBundleRaw from '../../../shared/models/baked/models.baked.json';
import { validateModelRegistry, validateBakedBundle } from './validate';
import { createModelCatalog } from './catalog';
import {
  CHARACTER_CLASS_IDS,
  VEHICLE_TYPE_IDS,
  WEAPON_IDS,
  WEAPON_CATEGORY_IDS,
  auditModelInventory,
  characterModelKey,
  classIdForEntity,
  normalizeClassId,
  normalizeVehicleType,
  normalizeWeaponId,
  vehicleModelKey,
  vehicleTypeForEntity,
  weaponIdForEntity,
  weaponModelKey,
} from './mappings';
import {
  buildModelAssetReport,
  estimateStress256,
} from './report';

describe('T36 model inventory and mappings', () => {
  it('registers 5 classes + 47 weapons + 3 vehicles and keeps legacy fixtures', () => {
    expect(CHARACTER_CLASS_IDS).toHaveLength(5);
    expect(WEAPON_IDS).toHaveLength(47);
    expect(new Set(WEAPON_IDS).size).toBe(47);
    expect(VEHICLE_TYPE_IDS).toHaveLength(3);
    expect(WEAPON_CATEGORY_IDS).toHaveLength(9);

    const registry = validateModelRegistry(registryRaw);
    expect(Object.keys(registry.models)).toHaveLength(58);
    for (const classId of CHARACTER_CLASS_IDS) {
      expect(registry.models[characterModelKey(classId)]).toBeTruthy();
    }
    for (const weaponId of WEAPON_IDS) {
      expect(registry.models[weaponModelKey(weaponId)]).toBeTruthy();
    }
    for (const type of VEHICLE_TYPE_IDS) {
      expect(registry.models[vehicleModelKey(type)]).toBeTruthy();
    }
    for (const legacy of ['character', 'vehicle', 'weapon']) {
      expect(registry.models[legacy]).toBeTruthy();
    }
  });

  it('maps entities deterministically and normalizes aliases', () => {
    expect(normalizeWeaponId('M4A1')).toBe('m4a1');
    expect(normalizeWeaponId('AK-74')).toBe('ak74');
    expect(normalizeWeaponId('MP 443')).toBe('mp443');
    expect(normalizeWeaponId('UMP-45')).toBe('ump45');
    expect(normalizeWeaponId('SCAR-H')).toBe('scar_h');
    expect(normalizeWeaponId('ultimax100')).toBe('ultimax_100');
    expect(normalizeWeaponId('not_a_weapon')).toBeNull();
    expect(normalizeClassId('Assault')).toBe('assault');
    expect(normalizeVehicleType('heli')).toBe('helicopter');
    expect(characterModelKey('medic')).toBe('character:medic');
    expect(vehicleModelKey('truck')).toBe('vehicle:truck');
    expect(weaponModelKey('AK74')).toBe('weapon:ak74');
    expect(classIdForEntity({ id: 7, classId: 'recon' })).toBe('recon');
    expect(classIdForEntity({ id: 7 })).toBe(CHARACTER_CLASS_IDS[7 % 5]);
    expect(vehicleTypeForEntity({ id: 4, vehicleType: 'helicopter' })).toBe('helicopter');
    expect(vehicleTypeForEntity({ id: 4 })).toBe(VEHICLE_TYPE_IDS[4 % 3]);
    expect(weaponIdForEntity({ id: 9, weaponId: 'MP7' })).toBe('mp7');
    expect(weaponIdForEntity({ id: 9 })).toBe(WEAPON_IDS[9 % 47]);
  });

  it('bakes all 58 models without fallback gaps and reports VRAM/stress estimates', () => {
    const catalog = createModelCatalog(bakedBundleRaw);
    expect(catalog.errors).toEqual([]);
    const inventory = auditModelInventory(catalog);
    expect(inventory.missingClassModels).toEqual([]);
    expect(inventory.missingWeaponModels).toEqual([]);
    expect(inventory.missingVehicleModels).toEqual([]);
    expect(inventory.bakedKeys).toHaveLength(58);
    expect(inventory.legacy.sort()).toEqual(['character', 'vehicle', 'weapon']);

    const bundle = validateBakedBundle(bakedBundleRaw);
    const report = buildModelAssetReport(bundle);
    expect(report.modelCount).toBe(58);
    expect(report.counts.character).toBe(6); // 5 production + synthetic legacy fixture
    expect(report.counts.weapon).toBe(48);
    expect(report.counts.vehicle).toBe(4);
    expect(report.totals.vertices).toBeGreaterThan(1000);
    expect(report.totals.triangles).toBeGreaterThan(1000);
    expect(report.totalVramBytes).toBeGreaterThan(0);
    expect(report.totalVramBytes).toBeLessThan(32 * 1024 * 1024);

    const stress = estimateStress256(bundle);
    expect(stress.characters).toBe(240);
    expect(stress.vehicles).toBe(16);
    expect(stress.weapons).toBe(240);
    expect(stress.characterDrawCalls).toBe(5);
    expect(stress.vehicleDrawCalls).toBe(3);
    expect(stress.weaponDrawCalls).toBe(47);
    expect(stress.totalEntityDrawCalls).toBe(55);
    expect(stress.totalEntityTriangles).toBeGreaterThan(50_000);
    expect(stress.totalEntityTriangles).toBeLessThan(200_000);
    // New partitioned models carry per-vertex colors + team markers while staying
    // within the 256-entity / 600k visible-triangle render budget.
    const assault = bundle.models['character:assault'];
    expect(assault.colors).toBeDefined();
    expect(assault.colors!.length).toBe(assault.vertexCount * 4);
    const teamMaskCount = Array.from({ length: assault.vertexCount }, (_, i) => assault.colors![i * 4 + 3]).filter(
      (a) => a > 0.5,
    ).length;
    expect(teamMaskCount).toBeGreaterThan(0);
    expect(teamMaskCount).toBeLessThan(assault.vertexCount);
    expect(bundle.models['weapon:m4a1'].colors).toBeDefined();
    expect(bundle.models['vehicle:apc'].colors).toBeDefined();
    expect(bundle.models.weapon.colors).toBeUndefined(); // legacy synthetic fixture keeps old path
    expect(stress.totalEntityTriangles).toBeLessThan(400_000);
    // Baked bundle must stay compact even with richer partitioned models
    // (compact numeric arrays + 0.1mm geometry quantization keep raw JSON small).
    expect(JSON.stringify(bakedBundleRaw).length).toBeLessThan(3_000_000);
    expect(report.totalVramBytes).toBeLessThan(16 * 1024 * 1024);
    for (const key of ['character:assault', 'weapon:m4a1', 'vehicle:apc']) {
      const model = bundle.models[key];
      expect(model.triangleCount).toBeGreaterThan(100);
      expect(model.colors).toHaveLength(model.vertexCount * 4);
    }
  });
});
