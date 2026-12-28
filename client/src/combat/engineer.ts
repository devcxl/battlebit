import engineerJson from '../../../shared/data/engineer.json';
import vehiclesDamageJson from '../../../shared/data/vehicles-damage.json';

export interface EngineerFalloffPoint {
  fraction: number;
  multiplier: number;
}

export interface RPGVariantConfig {
  id: string;
  name: string;
  ammoType: string;
  magazineSize: number;
  reserveAmmo: number;
  muzzleVelocity: number;
  gravity: number;
  lifetime: number;
  maxRange: number;
  explosionRadius: number;
  explosionFalloff: EngineerFalloffPoint[];
  playerDamage: number;
  structureDamage: number;
  vehicleDamage: number;
  notes?: string;
}

export interface RPG7Config {
  id: string;
  name: string;
  numericId: number;
  requiredClass: string;
  slot: string;
  audioSlot: string;
  fireRate: number;
  reloadTime: number;
  switchTime: number;
  spread: number;
  defaultVariant: string;
  variantOrder: string[];
  variants: RPGVariantConfig[];
}

export interface RepairToolConfig {
  id: string;
  name: string;
  requiredClass: string;
  slot: string;
  range: number;
  ratePerSecond: number;
  intervalSeconds: number;
  targets: string[];
  audioSlot: string;
}

export interface EngineerConfig {
  formatVersion: number;
  comment?: string;
  source?: string;
  designParameters: string[];
  rpg7: RPG7Config;
  repairTool: RepairToolConfig;
}

export interface VehiclesDamageConfig {
  formatVersion: number;
  comment?: string;
  source?: string;
  designParameters: string[];
  armorClasses: Record<string, { damageMultiplier: number }>;
  ammoTypes: Record<string, Record<string, number>>;
}

const engineerData = engineerJson as unknown as EngineerConfig;
const vehiclesDamageData = vehiclesDamageJson as unknown as VehiclesDamageConfig;

export const RPG_VARIANT_LABELS: Record<string, string> = {
  heat: 'HEAT（破甲）',
  frag: 'FRAG（破片）',
  tandem: 'TANDEM（串联破甲）',
};

export function getEngineerConfig(): EngineerConfig {
  return engineerData;
}

export function getRPGConfig(): RPG7Config {
  return engineerData.rpg7;
}

export function getRepairToolConfig(): RepairToolConfig {
  return engineerData.repairTool;
}

export function getVehiclesDamageConfig(): VehiclesDamageConfig {
  return vehiclesDamageData;
}

export function getRPGVariant(id: string | null | undefined): RPGVariantConfig | undefined {
  if (!id) return undefined;
  return engineerData.rpg7.variants.find((v) => v.id === id);
}

export function defaultRPGVariant(): RPGVariantConfig {
  return getRPGVariant(engineerData.rpg7.defaultVariant) ?? engineerData.rpg7.variants[0];
}

export function rpgVariantLabel(id: string): string {
  return RPG_VARIANT_LABELS[id] ?? id.toUpperCase();
}

export function rpgNumericId(): number {
  return engineerData.rpg7.numericId;
}

export function repairIntervalTicks(intervalSeconds: number, tickRate: number): number {
  if (intervalSeconds <= 0 || tickRate <= 0) return 1;
  return Math.max(1, Math.ceil(intervalSeconds * tickRate));
}

/** Client-side preview of the generic L/H armor damage formula (server authoritative). */
export function previewVehicleDamage(
  baseDamage: number,
  ammoType: string,
  armorClass: string,
): number {
  if (!Number.isFinite(baseDamage) || baseDamage <= 0) return 0;
  const armor = vehiclesDamageData.armorClasses[armorClass];
  if (!armor) return 0;
  const table = vehiclesDamageData.ammoTypes[ammoType] ?? vehiclesDamageData.ammoTypes.default;
  const ammoMult = table?.[armorClass];
  if (ammoMult === undefined) return 0;
  return Math.round(baseDamage * ammoMult * armor.damageMultiplier);
}

export interface ToolRejectLabels {
  [reason: string]: string;
}

export const TOOL_REJECT_LABELS: ToolRejectLabels = {
  dead: '已阵亡',
  invalid_action: '非法操作',
  invalid_equipment: '当前兵种/装备无法使用该工具',
  invalid_ammo: '未知弹药类型',
  cooldown: '冷却中',
  reloading: '装填中',
  no_ammo: '弹药耗尽',
  no_reserve: '无备弹',
  reload_full: '已装填',
  invalid_target: '无效目标',
  too_far: '超出维修范围',
  enemy_target: '无法维修敌方载具',
  full_health: '目标状态已满',
};

export function toolRejectReasonLabel(reason: string): string {
  return TOOL_REJECT_LABELS[reason] ?? reason;
}
