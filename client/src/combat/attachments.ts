import attachmentsJson from '../../../shared/data/attachments.json';
import type { WeaponConfig } from './weapons';

export interface AttachmentSlot {
  id: string;
  name: string;
  nameEn: string;
  note?: string;
}

export interface AttachmentModifier {
  stat: string;
  op: 'add' | 'mul';
  value: number;
}

export interface AttachmentConfig {
  id: string;
  name: string;
  slot: string;
  compatibleCategories: string[];
  compatibleWeapons?: string[];
  modifiers: AttachmentModifier[];
  audioSlot?: string;
  source: string;
  notes: string;
}

export interface AttachmentsData {
  formatVersion: number;
  comment?: string;
  unlocks: { enabled: boolean; allDefaultUnlocked: boolean; note?: string };
  slots: AttachmentSlot[];
  attachments: AttachmentConfig[];
}

export type WeaponSlotId = 'primary' | 'secondary';

export interface ParsedAttachmentEntry {
  weaponSlot: WeaponSlotId;
  attachmentId: string;
}

export type AttachmentParseResult =
  | { ok: true; entries: ParsedAttachmentEntry[] }
  | { ok: false; reason: string; message: string };

export type AttachmentValidationResult =
  | { ok: true; attachments: AttachmentConfig[]; canonicalIds: string[] }
  | { ok: false; reason: string; message: string };

const data = attachmentsJson as unknown as AttachmentsData;
const byId = new Map<string, AttachmentConfig>();
for (const a of data.attachments) byId.set(a.id, a);

export function getAttachmentsData(): AttachmentsData {
  return data;
}

export function getAttachmentById(id: string): AttachmentConfig | undefined {
  return byId.get(id);
}

export function getAttachmentSlots(): AttachmentSlot[] {
  return data.slots;
}

export function attachmentCompatible(attachment: AttachmentConfig, weapon: WeaponConfig): boolean {
  if (attachment.compatibleWeapons?.includes(weapon.id)) return true;
  return attachment.compatibleCategories.includes(weapon.category);
}

/** Returns legal attachments for a weapon, optionally filtered to one slot. */
export function legalAttachmentsForWeapon(weapon: WeaponConfig, slotId?: string): AttachmentConfig[] {
  return data.attachments.filter(
    (a) => (!slotId || a.slot === slotId) && attachmentCompatible(a, weapon),
  );
}

/**
 * Parses the canonical selection string "primary=id,primary=id2,secondary=id"
 * shared with the server protocol. Malformed input is rejected locally.
 */
export function parseAttachmentSelection(encoded?: string | null): AttachmentParseResult {
  if (encoded !== undefined && encoded !== null && typeof encoded !== 'string') {
    return { ok: false, reason: 'invalid_attachment_selection', message: '附件选择格式错误' };
  }
  const value = (encoded ?? '').trim();
  if (!value) return { ok: true, entries: [] };
  const entries: ParsedAttachmentEntry[] = [];
  for (const raw of value.split(',')) {
    const entry = raw.trim();
    if (!entry) {
      return { ok: false, reason: 'invalid_attachment_selection', message: '附件条目为空' };
    }
    const idx = entry.indexOf('=');
    if (idx < 0) {
      return {
        ok: false,
        reason: 'invalid_attachment_selection',
        message: `附件条目格式错误：${entry}`,
      };
    }
    const weaponSlot = entry.slice(0, idx).trim();
    const attachmentId = entry.slice(idx + 1).trim();
    if (weaponSlot !== 'primary' && weaponSlot !== 'secondary') {
      return {
        ok: false,
        reason: 'invalid_attachment_selection',
        message: `未知武器槽位：${weaponSlot || '空'}`,
      };
    }
    if (!attachmentId) {
      return {
        ok: false,
        reason: 'invalid_attachment_selection',
        message: `附件条目缺少附件 id：${entry}`,
      };
    }
    entries.push({ weaponSlot, attachmentId });
  }
  return { ok: true, entries };
}

/** Canonical server-compatible string (sorted lexicographically). */
export function formatAttachmentSelection(primary: string[], secondary: string[]): string {
  const entries = [
    ...primary.map((id) => `primary=${id}`),
    ...secondary.map((id) => `secondary=${id}`),
  ].sort();
  return entries.join(',');
}

/** Validates attachment ids for one weapon: unknown, duplicate slot, incompatible. */
export function validateAttachmentsForWeapon(
  weapon: WeaponConfig,
  ids: string[],
): AttachmentValidationResult {
  if (ids.length === 0) return { ok: true, attachments: [], canonicalIds: [] };
  const usedSlots = new Map<string, string>();
  const chosen: AttachmentConfig[] = [];
  for (const id of ids) {
    const attachment = byId.get(id);
    if (!attachment) {
      return { ok: false, reason: 'unknown_attachment', message: `未知附件：${id}` };
    }
    const prev = usedSlots.get(attachment.slot);
    if (prev) {
      return {
        ok: false,
        reason: 'duplicate_attachment_slot',
        message: `附件槽位 ${attachment.slot} 已被 ${prev} 占用，不能同时选择 ${attachment.id}`,
      };
    }
    if (!attachmentCompatible(attachment, weapon)) {
      return {
        ok: false,
        reason: 'attachment_not_compatible',
        message: `${attachment.name} 不兼容 ${weapon.name}（${weapon.category}）`,
      };
    }
    usedSlots.set(attachment.slot, attachment.id);
    chosen.push(attachment);
  }
  const slotOrder = new Map(data.slots.map((s, i) => [s.id, i]));
  chosen.sort((a, b) => {
    const sa = slotOrder.get(a.slot) ?? 999;
    const sb = slotOrder.get(b.slot) ?? 999;
    return sa !== sb ? sa - sb : a.id.localeCompare(b.id);
  });
  return { ok: true, attachments: chosen, canonicalIds: chosen.map((a) => a.id) };
}

function applyModifier(weapon: WeaponConfig, stat: string, op: 'add' | 'mul', value: number): void {
  const next = (current: number): number => (op === 'add' ? current + value : current * value);
  switch (stat) {
    case 'damage':
      weapon.damage = next(weapon.damage);
      break;
    case 'fireRate':
      weapon.fireRate = next(weapon.fireRate);
      break;
    case 'magazineSize':
      weapon.magazineSize = Math.round(next(weapon.magazineSize));
      break;
    case 'reserveAmmo':
      weapon.reserveAmmo = Math.round(next(weapon.reserveAmmo));
      break;
    case 'reloadTime':
      weapon.reloadTime = next(weapon.reloadTime);
      break;
    case 'adsTime':
      weapon.adsTime = next(weapon.adsTime);
      break;
    case 'switchTime':
      weapon.switchTime = next(weapon.switchTime);
      break;
    case 'muzzleVelocity':
      weapon.muzzleVelocity = next(weapon.muzzleVelocity);
      break;
    case 'lifetime':
      weapon.lifetime = next(weapon.lifetime);
      break;
    case 'maxRange':
      weapon.maxRange = next(weapon.maxRange);
      break;
    case 'gravity':
      weapon.gravity = next(weapon.gravity);
      break;
    case 'spreadHip':
      weapon.spread = { ...weapon.spread, hip: next(weapon.spread.hip) };
      break;
    case 'spreadADS':
      weapon.spread = { ...weapon.spread, ads: next(weapon.spread.ads) };
      break;
    case 'recoilPitch':
      weapon.recoil = { ...weapon.recoil, pitch: next(weapon.recoil.pitch) };
      break;
    case 'recoilYaw':
      weapon.recoil = { ...weapon.recoil, yaw: next(weapon.recoil.yaw) };
      break;
    case 'armorDamageMultiplier':
      weapon.armorDamageMultiplier = next(weapon.armorDamageMultiplier);
      break;
    case 'headshotMultiplier':
      weapon.headshotMultiplier = next(weapon.headshotMultiplier);
      break;
    case 'lightArmorDamage':
      weapon.lightArmorDamage = next(weapon.lightArmorDamage);
      break;
    case 'heavyArmorDamage':
      weapon.heavyArmorDamage = next(weapon.heavyArmorDamage);
      break;
    case 'soundSpread':
      weapon.soundSpread = next(weapon.soundSpread);
      break;
    default:
      break;
  }
}

/**
 * Client-side preview/validation computation mirroring the authoritative Go
 * server formula (base weapon + attachment modifiers, deterministic slot order).
 * The server remains authoritative for combat stats.
 */
export function computeEffectiveWeapon(weapon: WeaponConfig, ids: string[]): WeaponConfig {
  const validation = validateAttachmentsForWeapon(weapon, ids);
  if (!validation.ok) {
    throw new Error(`${validation.reason}: ${validation.message}`);
  }
  const eff: WeaponConfig = {
    ...weapon,
    spread: { ...weapon.spread },
    recoil: { ...weapon.recoil },
    falloff: weapon.falloff.map((p) => ({ ...p })),
    allowedClasses: [...weapon.allowedClasses],
    designParameters: [...weapon.designParameters],
  };
  for (const attachment of validation.attachments) {
    for (const m of attachment.modifiers) applyModifier(eff, m.stat, m.op, m.value);
    if (attachment.audioSlot) eff.audioSlot = attachment.audioSlot;
  }
  return eff;
}

export function selectionIdsForWeaponSlot(encoded: string | undefined, slot: WeaponSlotId): string[] {
  const parsed = parseAttachmentSelection(encoded);
  if (!parsed.ok) return [];
  return parsed.entries.filter((e) => e.weaponSlot === slot).map((e) => e.attachmentId);
}

export function attachmentLabel(id: string): string {
  return byId.get(id)?.name ?? id;
}
