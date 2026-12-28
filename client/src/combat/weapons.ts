import weaponsJson from '../../../shared/data/weapons.json';

export interface WeaponSpread {
  hip: number;
  ads: number;
}

export interface WeaponRecoil {
  pitch: number;
  yaw: number;
}

export interface WeaponFalloffPoint {
  distance: number;
  multiplier: number;
}

export interface WeaponConfig {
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
  allowedClasses: string[];
  source: string;
  designParameters: string[];
  notes: string;
}

export interface WeaponsData {
  formatVersion: number;
  comment?: string;
  officialWeaponCount: number;
  unlocks: { enabled: boolean; allDefaultUnlocked: boolean; note?: string };
  defaultLoadout: string[];
  weapons: WeaponConfig[];
}

export const WEAPON_CATEGORY_ORDER = [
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

export const WEAPON_CATEGORY_LABELS: Record<string, string> = {
  ar: '突击步枪',
  carbine: '卡宾枪',
  pdw: '个人防卫武器',
  smg: '冲锋枪',
  lsg: '霰弹枪',
  lmg: '轻机枪',
  dmr: '精确射手步枪',
  sniper: '狙击步枪',
  pistol: '手枪',
};

export function weaponCategoryLabel(category: string): string {
  return WEAPON_CATEGORY_LABELS[category] ?? category;
}

const data = weaponsJson as unknown as WeaponsData;
const byNumeric = new Map<number, WeaponConfig>();
const byId = new Map<string, WeaponConfig>();
for (const weapon of data.weapons) {
  byNumeric.set(weapon.numericId, weapon);
  byId.set(weapon.id, weapon);
}

export function getWeaponsData(): WeaponsData {
  return data;
}

export function getWeaponByNumericId(numericId: number): WeaponConfig | undefined {
  return byNumeric.get(numericId);
}

export function getWeaponById(id: string): WeaponConfig | undefined {
  return byId.get(id);
}

export function defaultPrimaryWeapon(): WeaponConfig {
  const id = data.defaultLoadout[0];
  return byId.get(id) ?? data.weapons[0];
}

export function weaponAudioSlot(numericId: number): string {
  return getWeaponByNumericId(numericId)?.audioSlot ?? 'weapon_fire_rifle';
}

/** All 47 official T18 weapons (numericId 100–146), excluding trial compat entries. */
export function officialWeapons(): WeaponConfig[] {
  return data.weapons.filter((w) => w.numericId >= 100);
}
