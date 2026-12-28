import type { BakedModel } from './types';
import type { ModelCatalog } from './catalog';

/** The 5 playable classes (Squad Leader is a role, not a class). */
export const CHARACTER_CLASS_IDS = [
  'assault',
  'medic',
  'engineer',
  'support',
  'recon',
] as const;
export type CharacterClassId = (typeof CHARACTER_CLASS_IDS)[number];

/** The 3 first-edition vehicle types. */
export const VEHICLE_TYPE_IDS = ['apc', 'truck', 'helicopter'] as const;
export type VehicleTypeId = (typeof VEHICLE_TYPE_IDS)[number];

/** The 9 weapon categories from spec §7.2. */
export const WEAPON_CATEGORY_IDS = [
  'ar',
  'carbine',
  'pdw',
  'smg',
  'lsg',
  'lmg',
  'dmr',
  'sniper',
  'pistol',
] as const;
export type WeaponCategoryId = (typeof WEAPON_CATEGORY_IDS)[number];

/** The 47 weapon ids in roster order (matches server/internal/modelgen). */
export const WEAPON_IDS = [
  'acr', 'ak15', 'ak5c', 'ak74', 'aug_a3', 'f2000', 'fal', 'famas', 'g36c', 'hk419', 'm4a1', 'scar_h', 'sg550',
  'as_val', 'scorpion_evo',
  'groza', 'honey_badger', 'p90',
  'kriss_vector', 'mp5', 'mp7', 'pp19', 'pp2000', 'ump45',
  'l86a1', 'mg36',
  'm249', 'ultimax_100',
  'g3', 'm110', 'mk14_ebr', 'mk20', 'svd',
  'l96', 'm200', 'msr', 'r700', 'rem700', 'ssg69', 'sv98',
  'desert_eagle', 'glock18', 'm9', 'mp443', 'rsh12', 'unica', 'usp',
] as const;
export type WeaponId = (typeof WEAPON_IDS)[number];

export const DEFAULT_CHARACTER_CLASS: CharacterClassId = 'assault';
export const DEFAULT_VEHICLE_TYPE: VehicleTypeId = 'apc';
export const DEFAULT_WEAPON_ID: WeaponId = 'm4a1';

const CLASS_SET: ReadonlySet<string> = new Set(CHARACTER_CLASS_IDS);
const VEHICLE_SET: ReadonlySet<string> = new Set(VEHICLE_TYPE_IDS);
const WEAPON_SET: ReadonlySet<string> = new Set(WEAPON_IDS);

const WEAPON_ALIASES: Record<string, WeaponId> = {
  ak_74: 'ak74',
  ak_15: 'ak15',
  ak_5c: 'ak5c',
  aug: 'aug_a3',
  auga3: 'aug_a3',
  scarh: 'scar_h',
  mp_443: 'mp443',
  mp_7: 'mp7',
  mp_5: 'mp5',
  ump: 'ump45',
  ump_45: 'ump45',
  asval: 'as_val',
  as_val_: 'as_val',
  scorpion: 'scorpion_evo',
  scorpionevo: 'scorpion_evo',
  honeybadger: 'honey_badger',
  vector: 'kriss_vector',
  krissvector: 'kriss_vector',
  ultimax: 'ultimax_100',
  ultimax100: 'ultimax_100',
  mk_14_ebr: 'mk14_ebr',
  mk14: 'mk14_ebr',
  mk_14: 'mk14_ebr',
  rem_700: 'rem700',
  r_700: 'r700',
  ssg_69: 'ssg69',
  sv_98: 'sv98',
  desert_eagle: 'desert_eagle',
  deagle: 'desert_eagle',
  glock_18: 'glock18',
  glock: 'glock18',
  rsh_12: 'rsh12',
  rsh: 'rsh12',
};

export function normalizeWeaponId(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const key = id.trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/_+/g, '_');
  const compact = key.replace(/_/g, '');
  if (WEAPON_SET.has(key)) return key;
  if (WEAPON_SET.has(compact)) return compact;
  const alias = WEAPON_ALIASES[key] ?? WEAPON_ALIASES[compact];
  if (alias) return alias;
  return null;
}

export function normalizeClassId(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const key = id.trim().toLowerCase();
  return CLASS_SET.has(key) ? key : null;
}

export function normalizeVehicleType(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const key = id.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const aliases: Record<string, string> = {
    armored_car: 'apc',
    armored: 'apc',
    lorry: 'truck',
    heli: 'helicopter',
    chopper: 'helicopter',
  };
  const mapped = aliases[key] ?? key;
  return VEHICLE_SET.has(mapped) ? mapped : null;
}

export function characterModelKey(classId: string | null | undefined): string {
  const normalized = normalizeClassId(classId);
  return normalized ? `character:${normalized}` : 'character';
}

export function vehicleModelKey(vehicleType: string | null | undefined): string {
  const normalized = normalizeVehicleType(vehicleType);
  return normalized ? `vehicle:${normalized}` : 'vehicle';
}

export function weaponModelKey(weaponId: string | null | undefined): string {
  const normalized = normalizeWeaponId(weaponId);
  return normalized ? `weapon:${normalized}` : 'weapon';
}

/** Resolve a model key with fallback to the legacy generic slot. Never throws. */
export function resolveCatalogModel(
  catalog: ModelCatalog,
  preferredKey: string,
  legacyKey?: string,
): BakedModel | null {
  const keys = [preferredKey];
  if (legacyKey && legacyKey !== preferredKey) keys.push(legacyKey);
  for (const key of keys) {
    try {
      const model = catalog.get(key);
      if (model) return model;
    } catch {
      // fall through to the next fallback key
    }
  }
  return null;
}

export interface ModelAssignmentEntity {
  id: number;
  classId?: string;
  vehicleType?: string;
  weaponId?: string;
}

export function classIdForEntity(entity: ModelAssignmentEntity): CharacterClassId {
  const explicit = normalizeClassId(entity.classId);
  if (explicit) return explicit as CharacterClassId;
  const idx = Math.abs(Math.floor(entity.id)) % CHARACTER_CLASS_IDS.length;
  return CHARACTER_CLASS_IDS[idx];
}

export function vehicleTypeForEntity(entity: ModelAssignmentEntity): VehicleTypeId {
  const explicit = normalizeVehicleType(entity.vehicleType);
  if (explicit) return explicit as VehicleTypeId;
  const idx = Math.abs(Math.floor(entity.id)) % VEHICLE_TYPE_IDS.length;
  return VEHICLE_TYPE_IDS[idx];
}

export function weaponIdForEntity(entity: ModelAssignmentEntity): WeaponId {
  const normalized = normalizeWeaponId(entity.weaponId);
  if (normalized) return normalized as WeaponId;
  const idx = Math.abs(Math.floor(entity.id)) % WEAPON_IDS.length;
  return WEAPON_IDS[idx];
}

export interface ModelInventorySummary {
  classes: string[];
  weapons: string[];
  vehicles: string[];
  legacy: string[];
  missingClassModels: string[];
  missingWeaponModels: string[];
  missingVehicleModels: string[];
  bakedKeys: string[];
}

/** Audit the baked catalog against the expected 5/47/3 inventory. */
export function auditModelInventory(catalog: ModelCatalog): ModelInventorySummary {
  const bakedKeys = catalog.keys();
  const missing = (kind: 'character' | 'weapon' | 'vehicle', ids: readonly string[]) =>
    ids.filter((id) => !catalog.has(`${kind}:${id}`));
  return {
    classes: [...CHARACTER_CLASS_IDS],
    weapons: [...WEAPON_IDS],
    vehicles: [...VEHICLE_TYPE_IDS],
    legacy: bakedKeys.filter((k) => !k.includes(':')),
    missingClassModels: missing('character', CHARACTER_CLASS_IDS),
    missingWeaponModels: missing('weapon', WEAPON_IDS),
    missingVehicleModels: missing('vehicle', VEHICLE_TYPE_IDS),
    bakedKeys,
  };
}
