import classesJson from '../../../shared/data/classes.json';
import { getWeaponsData, type WeaponConfig } from '../combat/weapons';
import {
  formatAttachmentSelection,
  parseAttachmentSelection,
  validateAttachmentsForWeapon,
} from '../combat/attachments';
import { STORAGE_KEYS } from '../state/storage';

export interface ArmorOption {
  id: string;
  name: string;
  maxArmor: number;
  damageReduction: number;
}

export interface ClassDefinition {
  id: string;
  name: string;
  displayName: string;
  role: string;
  weaponCategories: string[];
  allowedWeapons: string[];
  bandages: number;
  baseHealth: number;
  moveSpeedMultiplier: number;
  defaultPrimary: string;
  defaultSecondary: string;
  defaultGadget: string;
  defaultArmor: string;
  gadgets: string[];
  armorOptions: ArmorOption[];
  passives: Record<string, number>;
  kit?: string;
  tools?: string[];
  specialEquipment?: string[];
  designNotes?: string;
}

export interface ClassesData {
  formatVersion: number;
  comment?: string;
  classes: ClassDefinition[];
}

export interface PlayerLoadout {
  classId: string;
  primary: string;
  secondary: string;
  gadget: string;
  armor: string;
  /** Canonical selection string "primary=id,secondary=id"; omitted when empty. */
  attachments?: string;
}

export type LoadoutValidation =
  | {
      ok: true;
      loadout: PlayerLoadout;
      classDef: ClassDefinition;
      armor: ArmorOption;
    }
  | { ok: false; reason: string; message: string };

export const CLASS_IDS = ['assault', 'medic', 'engineer', 'support', 'recon'] as const;

export const CLASS_COLORS: Record<string, string> = {
  assault: '#d9774f',
  medic: '#43b581',
  engineer: '#d6a43a',
  support: '#5b8def',
  recon: '#9b7ede',
};

const GADGET_LABELS: Record<string, string> = {
  sledge_hammer: '大锤',
  grappling_hook: '抓钩',
  small_ammo_kit: '小型弹药包',
  riot_shield: '防暴盾',
  medic_kit: '医疗包',
  rpg7: 'RPG-7',
  repair_tool: '维修工具',
  anti_vehicle_grenade: '反载具手雷',
  c4: 'C4',
  landmine: '地雷',
  claymore: '阔剑',
  heavy_ammo_kit: '重型弹药包',
  large_hesco_wall: '大型 Hesco 墙',
  sandbag: '沙袋',
  air_drone: '空中无人机',
  mdx_201_scope: 'MDX-201 反光镜',
};

const PASSIVE_LABELS: Record<string, string> = {
  reloadSpeedMultiplier: '换弹速度',
  adsSpeedMultiplier: '开镜速度',
  switchSpeedMultiplier: '切枪速度',
  bandageUseSpeedMultiplier: '绷带使用速度',
  reviveSpeedMultiplier: '救起速度',
  repairSpeedMultiplier: '维修速度',
  buildSpeedMultiplier: '建造速度',
  markDurationMultiplier: '标记持续时间',
  suppressionResistance: '压制抗性',
  explosiveResistance: '爆炸抗性',
  extraGrenade: '额外手雷',
};

const data = classesJson as unknown as ClassesData;

export function getClassesData(): ClassesData {
  return data;
}

export function getClassDefinition(id: string | null | undefined): ClassDefinition | undefined {
  if (!id) return undefined;
  const key = id.toLowerCase();
  return data.classes.find((c) => c.id === key);
}

export function classLabel(id: string | null | undefined): string {
  const def = getClassDefinition(id);
  return def ? `${def.displayName}（${def.name}）` : id || '—';
}

export function classShortLabel(id: string | null | undefined): string {
  const def = getClassDefinition(id);
  return def ? def.displayName : id || '—';
}

export function classColor(id: string | null | undefined): string {
  return (id && CLASS_COLORS[id]) || '#9ca3af';
}

export function gadgetLabel(id: string): string {
  return GADGET_LABELS[id] ?? id;
}

export function passiveSummary(def: ClassDefinition): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(def.passives ?? {})) {
    if (!Number.isFinite(value) || value === 0) continue;
    if (value === 1) continue;
    const label = PASSIVE_LABELS[key] ?? key;
    if (key === 'extraGrenade') {
      out.push(`${label} +${value}`);
    } else if (value < 1 && (key === 'suppressionResistance' || key === 'explosiveResistance')) {
      out.push(`${label} ${(value * 100).toFixed(0)}%`);
    } else if (key.includes('Multiplier')) {
      out.push(`${label} ×${value}`);
    } else {
      out.push(`${label} ${value}`);
    }
  }
  return out;
}

export function weaponsForClass(def: ClassDefinition, slot: 'primary' | 'secondary'): WeaponConfig[] {
  const weapons = getWeaponsData().weapons;
  if (slot === 'secondary') {
    return weapons.filter((w) => w.slot === 'secondary' && w.category === 'pistol');
  }
  return weapons.filter(
    (w) =>
      w.slot === 'primary' &&
      (def.allowedWeapons.includes(w.id) || def.weaponCategories.includes(w.category)),
  );
}

export function defaultLoadoutForClass(classId: string): PlayerLoadout {
  const def = getClassDefinition(classId) ?? getClassDefinition('assault') ?? data.classes[0];
  const primaries = weaponsForClass(def, 'primary');
  const primary =
    primaries.find((w) => w.id === def.defaultPrimary)?.id ?? primaries[0]?.id ?? def.defaultPrimary;
  const secondaries = weaponsForClass(def, 'secondary');
  const secondary =
    secondaries.find((w) => w.id === def.defaultSecondary)?.id ??
    secondaries[0]?.id ??
    def.defaultSecondary;
  return {
    classId: def.id,
    primary,
    secondary,
    gadget: def.gadgets.includes(def.defaultGadget) ? def.defaultGadget : def.gadgets[0] ?? '',
    armor: def.armorOptions.some((a) => a.id === def.defaultArmor)
      ? def.defaultArmor
      : def.armorOptions[0]?.id ?? '',
  };
}

export function validateLoadout(input: PlayerLoadout): LoadoutValidation {
  const def = getClassDefinition(input.classId);
  if (!def) {
    return { ok: false, reason: 'invalid_class', message: `未知兵种：${input.classId || '空'}` };
  }
  const weapons = getWeaponsData().weapons;
  const primary = weapons.find((w) => w.id === input.primary);
  if (!primary) {
    return { ok: false, reason: 'unknown_weapon', message: `未知主武器：${input.primary || '空'}` };
  }
  if (primary.slot !== 'primary') {
    return { ok: false, reason: 'invalid_slot', message: `${primary.name} 不是主武器槽位武器` };
  }
  if (!def.allowedWeapons.includes(primary.id) && !def.weaponCategories.includes(primary.category)) {
    return {
      ok: false,
      reason: 'weapon_not_allowed',
      message: `${primary.name}（${primary.category}）不属于 ${def.displayName} 的武器池`,
    };
  }
  const secondary = weapons.find((w) => w.id === input.secondary);
  if (!secondary) {
    return { ok: false, reason: 'unknown_weapon', message: `未知副武器：${input.secondary || '空'}` };
  }
  if (secondary.slot !== 'secondary' || secondary.category !== 'pistol') {
    return { ok: false, reason: 'invalid_slot', message: `${secondary.name} 不是副武器手枪` };
  }
  const parsedAttachments = parseAttachmentSelection(input.attachments);
  if (!parsedAttachments.ok) {
    return { ok: false, reason: parsedAttachments.reason, message: parsedAttachments.message };
  }
  const primaryAttachmentIds = parsedAttachments.entries
    .filter((e) => e.weaponSlot === 'primary')
    .map((e) => e.attachmentId);
  const secondaryAttachmentIds = parsedAttachments.entries
    .filter((e) => e.weaponSlot === 'secondary')
    .map((e) => e.attachmentId);
  const primaryAtt = validateAttachmentsForWeapon(primary, primaryAttachmentIds);
  if (!primaryAtt.ok) {
    return { ok: false, reason: primaryAtt.reason, message: `主武器：${primaryAtt.message}` };
  }
  const secondaryAtt = validateAttachmentsForWeapon(secondary, secondaryAttachmentIds);
  if (!secondaryAtt.ok) {
    return { ok: false, reason: secondaryAtt.reason, message: `副武器：${secondaryAtt.message}` };
  }
  const canonicalAttachments = formatAttachmentSelection(
    primaryAtt.canonicalIds,
    secondaryAtt.canonicalIds,
  );
  const gadget = input.gadget || def.defaultGadget;
  if (gadget && !def.gadgets.includes(gadget)) {
    return {
      ok: false,
      reason: 'invalid_gadget',
      message: `${gadgetLabel(gadget)} 不是 ${def.displayName} 可用装备`,
    };
  }
  const armorId = input.armor || def.defaultArmor;
  const armor = def.armorOptions.find((a) => a.id === armorId);
  if (!armor) {
    return {
      ok: false,
      reason: 'invalid_armor',
      message: `护甲 ${armorId || '空'} 不是 ${def.displayName} 可用护甲`,
    };
  }
  const loadout: PlayerLoadout = {
    classId: def.id,
    primary: primary.id,
    secondary: secondary.id,
    gadget,
    armor: armor.id,
  };
  if (canonicalAttachments) loadout.attachments = canonicalAttachments;
  return {
    ok: true,
    classDef: def,
    armor,
    loadout,
  };
}

export function loadoutReasonLabel(reason: string): string {
  switch (reason) {
    case 'invalid_class':
      return '兵种不合法';
    case 'unknown_weapon':
      return '武器不存在';
    case 'invalid_slot':
      return '武器槽位不合法';
    case 'weapon_not_allowed':
      return '武器不在该兵种武器池内';
    case 'invalid_gadget':
      return '装备不在该兵种装备池内';
    case 'invalid_armor':
      return '护甲选项不合法';
    case 'invalid_attachment_selection':
      return '附件选择格式不合法';
    case 'unknown_attachment':
      return '附件不存在';
    case 'duplicate_attachment_slot':
      return '同一附件槽位重复选择';
    case 'attachment_not_compatible':
      return '附件不兼容当前武器';
    default:
      return reason || '配装被拒绝';
  }
}

const STORAGE_KEY = STORAGE_KEYS.loadout;

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Access to localStorage can throw in restricted environments.
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch {
    // Ignore and fall back to no persistence.
  }
  return null;
}

export function readStoredLoadoutRaw(): unknown {
  try {
    const store = getStorage();
    if (!store) return null;
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function candidateFromRaw(raw: unknown): PlayerLoadout | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.classId !== 'string' ||
    typeof r.primary !== 'string' ||
    typeof r.secondary !== 'string'
  ) {
    return null;
  }
  return {
    classId: r.classId,
    primary: r.primary,
    secondary: r.secondary,
    gadget: typeof r.gadget === 'string' ? r.gadget : '',
    armor: typeof r.armor === 'string' ? r.armor : '',
    ...(typeof r.attachments === 'string' && r.attachments
      ? { attachments: r.attachments }
      : {}),
  };
}

export interface InitialLoadoutState {
  loadout: PlayerLoadout;
  error: string | null;
}

/** Loads the persisted loadout for UI init, reporting invalid stored data. */
export function loadInitialLoadoutState(): InitialLoadoutState {
  const candidate = candidateFromRaw(readStoredLoadoutRaw());
  if (!candidate) {
    return { loadout: defaultLoadoutForClass('assault'), error: null };
  }
  const result = validateLoadout(candidate);
  if (!result.ok) {
    return {
      loadout: defaultLoadoutForClass('assault'),
      error: `本地保存的配装无效：${result.message}`,
    };
  }
  return { loadout: result.loadout, error: null };
}

/** Loads the persisted loadout only if it still validates; otherwise null. */
export function loadSavedLoadout(): PlayerLoadout | null {
  const candidate = candidateFromRaw(readStoredLoadoutRaw());
  if (!candidate) return null;
  const result = validateLoadout(candidate);
  return result.ok ? result.loadout : null;
}

export function saveLoadout(loadout: PlayerLoadout): boolean {
  try {
    const store = getStorage();
    if (!store) return false;
    store.setItem(STORAGE_KEY, JSON.stringify(loadout));
    return true;
  } catch {
    return false;
  }
}

export const LOADOUT_STORAGE_KEY = STORAGE_KEY;
