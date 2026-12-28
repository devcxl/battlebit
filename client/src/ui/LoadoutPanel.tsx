import { useMemo, useState } from 'react';
import { getWeaponById } from '../combat/weapons';
import {
  attachmentCompatible,
  attachmentLabel,
  computeEffectiveWeapon,
  formatAttachmentSelection,
  getAttachmentById,
  getAttachmentSlots,
  legalAttachmentsForWeapon,
  parseAttachmentSelection,
  validateAttachmentsForWeapon,
} from '../combat/attachments';
import {
  CLASS_IDS,
  classColor,
  classLabel,
  classShortLabel,
  defaultLoadoutForClass,
  gadgetLabel,
  getClassDefinition,
  getClassesData,
  loadInitialLoadoutState,
  passiveSummary,
  saveLoadout,
  validateLoadout,
  weaponsForClass,
  type PlayerLoadout,
} from '../classes/loadout';

export interface LoadoutPanelProps {
  onChange?: (loadout: PlayerLoadout) => void;
  compact?: boolean;
  heading?: string;
}

/**
 * 五兵种与合法配装选择组件（独立封装，不依赖 App 状态）。
 * 选项按兵种武器池/装备池/护甲池过滤；本地校验通过后保存到 localStorage
 * 并通过 onChange 通知（联机时由 NetPanel 发送 LoadoutRequest）。
 */
export function LoadoutPanel({ onChange, compact = false, heading = '兵种与配装' }: LoadoutPanelProps) {
  const initial = useMemo(() => loadInitialLoadoutState(), []);
  const [loadout, setLoadout] = useState<PlayerLoadout>(initial.loadout);
  const [error, setError] = useState<string | null>(initial.error);
  const [saved, setSaved] = useState(false);

  const validation = validateLoadout(loadout);
  const def = validation.ok ? validation.classDef : getClassDefinition('assault') ?? getClassesData().classes[0];
  const armor = validation.ok
    ? validation.armor
    : def.armorOptions.find((a) => a.id === loadout.armor) ?? def.armorOptions[0];
  const primaryOptions = weaponsForClass(def, 'primary');
  const secondaryOptions = weaponsForClass(def, 'secondary');
  const passives = passiveSummary(def);
  const primaryWeapon = primaryOptions.find((w) => w.id === loadout.primary) ?? getWeaponById(loadout.primary);
  const secondaryWeapon =
    secondaryOptions.find((w) => w.id === loadout.secondary) ?? getWeaponById(loadout.secondary);
  const parsedSelection = parseAttachmentSelection(loadout.attachments);
  const selectionEntries = parsedSelection.ok ? parsedSelection.entries : [];
  const attachmentSlots = getAttachmentSlots();
  const selectedFor = (weaponSlot: 'primary' | 'secondary') =>
    new Map(
      selectionEntries
        .filter((e) => e.weaponSlot === weaponSlot)
        .map((e) => [getAttachmentById(e.attachmentId)?.slot ?? '', e.attachmentId] as const)
        .filter(([slot]) => slot !== ''),
    );
  const selectedPrimary = selectedFor('primary');
  const selectedSecondary = selectedFor('secondary');
  const primaryIds = validateAttachmentsForWeapon(primaryWeapon ?? primaryOptions[0], [...selectedPrimary.values()]);
  const effectivePrimary =
    primaryWeapon && primaryIds.ok ? computeEffectiveWeapon(primaryWeapon, primaryIds.canonicalIds) : undefined;

  const filterAttachmentsForWeapon = (
    weaponId: string,
    weaponSlot: 'primary' | 'secondary',
  ): string[] => {
    const nextWeapon = getWeaponById(weaponId);
    if (!nextWeapon) return [];
    const ids = selectionEntries
      .filter((e) => e.weaponSlot === weaponSlot)
      .map((e) => e.attachmentId)
      .filter((id) => {
        const a = getAttachmentById(id);
        return a ? attachmentCompatible(a, nextWeapon) : false;
      });
    const valid = validateAttachmentsForWeapon(nextWeapon, ids);
    return valid.ok ? valid.canonicalIds : [];
  };

  const setAttachment = (
    weaponSlot: 'primary' | 'secondary',
    attachSlotId: string,
    attachmentId: string,
  ) => {
    const entries = selectionEntries.filter((e) => {
      if (e.weaponSlot !== weaponSlot) return true;
      if (!attachmentId) return true;
      const existingSlot = getAttachmentById(e.attachmentId)?.slot;
      return existingSlot !== attachSlotId;
    });
    const nextEntries = [...entries];
    if (attachmentId) nextEntries.push({ weaponSlot, attachmentId });
    const primaryAttIds = nextEntries
      .filter((e) => e.weaponSlot === 'primary')
      .map((e) => e.attachmentId);
    const secondaryAttIds = nextEntries
      .filter((e) => e.weaponSlot === 'secondary')
      .map((e) => e.attachmentId);
    // Validate each slot against its current weapon and canonicalize.
    const pCheck = primaryWeapon ? validateAttachmentsForWeapon(primaryWeapon, primaryAttIds) : { ok: false as const, reason: 'unknown_weapon', message: '' };
    const sCheck = secondaryWeapon ? validateAttachmentsForWeapon(secondaryWeapon, secondaryAttIds) : { ok: false as const, reason: 'unknown_weapon', message: '' };
    if (!pCheck.ok || !sCheck.ok) return;
    const canonical = formatAttachmentSelection(pCheck.canonicalIds, sCheck.canonicalIds);
    update({ attachments: canonical || undefined });
  };

  const apply = (next: PlayerLoadout) => {
    const result = validateLoadout(next);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setLoadout(result.loadout);
    setError(null);
    const ok = saveLoadout(result.loadout);
    setSaved(ok);
    onChange?.(result.loadout);
  };

  const selectClass = (classId: string) => {
    apply(defaultLoadoutForClass(classId));
  };

  const update = (patch: Partial<PlayerLoadout>) => {
    const next: PlayerLoadout = { ...loadout, ...patch };
    if (patch.primary || patch.secondary) {
      const nextPrimary = patch.primary ?? loadout.primary;
      const nextSecondary = patch.secondary ?? loadout.secondary;
      const pIds = filterAttachmentsForWeapon(nextPrimary, 'primary');
      const sIds = filterAttachmentsForWeapon(nextSecondary, 'secondary');
      const canonical = formatAttachmentSelection(pIds, sIds);
      if (canonical) next.attachments = canonical;
      else delete next.attachments;
    }
    apply(next);
  };

  return (
    <div
      className={`loadout-panel${compact ? ' compact' : ''}`}
      data-testid="loadout-panel"
      data-class-id={def.id}
    >
      <h3>{heading}</h3>
      <p className="hint" data-testid="loadout-captain-note">
        队长为身份而非兵种，任意兵种均可担任队长。
      </p>

      <div className="loadout-classes" role="group" aria-label="兵种">
        {CLASS_IDS.map((id) => {
          const c = getClassDefinition(id);
          if (!c) return null;
          const active = loadout.classId === id;
          return (
            <button
              key={id}
              type="button"
              className={`btn secondary small loadout-class-btn${active ? ' active' : ''}`}
              data-testid={`loadout-class-${id}`}
              aria-pressed={active}
              style={{ borderColor: active ? classColor(id) : undefined }}
              onClick={() => selectClass(id)}
            >
              <span className="loadout-swatch" style={{ background: classColor(id) }} />
              {c.displayName}
            </button>
          );
        })}
      </div>

      <p className="hint" data-testid="loadout-class-role">
        {def.displayName}（{def.name}）：{def.role}
      </p>

      <div className="loadout-fields">
        <label>
          主武器
          <select
            data-testid="loadout-primary"
            value={loadout.primary}
            onChange={(e) => update({ primary: e.target.value })}
          >
            {primaryOptions.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}（{w.category}）
              </option>
            ))}
          </select>
        </label>
        <label>
          副武器
          <select
            data-testid="loadout-secondary"
            value={loadout.secondary}
            onChange={(e) => update({ secondary: e.target.value })}
          >
            {secondaryOptions.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          装备（Gadget）
          <select
            data-testid="loadout-gadget"
            value={loadout.gadget}
            onChange={(e) => update({ gadget: e.target.value })}
          >
            {def.gadgets.map((g) => (
              <option key={g} value={g}>
                {gadgetLabel(g)}
              </option>
            ))}
          </select>
        </label>
        <label>
          护甲
          <select
            data-testid="loadout-armor"
            value={loadout.armor}
            onChange={(e) => update({ armor: e.target.value })}
          >
            {def.armorOptions.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}（{a.maxArmor} 甲 · 减伤 {(a.damageReduction * 100).toFixed(0)}%）
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="loadout-attachments" data-testid="loadout-attachments">
        {(
          [
            ['primary', '主武器', primaryWeapon, selectedPrimary],
            ['secondary', '副武器', secondaryWeapon, selectedSecondary],
          ] as const
        ).map(([weaponSlot, label, weapon, selected]) => {
          if (!weapon) return null;
          const rows = attachmentSlots
            .map((slot) => ({ slot, options: legalAttachmentsForWeapon(weapon, slot.id) }))
            .filter((row) => row.options.length > 0);
          if (rows.length === 0) return null;
          return (
            <div key={weaponSlot} className="loadout-attachment-group">
              <h4>
                {label}附件（{weapon.name}）
              </h4>
              {rows.map(({ slot, options }) => (
                <label key={`${weaponSlot}-${slot.id}`}>
                  {slot.name}
                  <select
                    data-testid={`loadout-attachment-${weaponSlot}-${slot.id}`}
                    value={selected.get(slot.id) ?? ''}
                    onChange={(e) => setAttachment(weaponSlot, slot.id, e.target.value)}
                  >
                    <option value="">无</option>
                    {options.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          );
        })}
        {effectivePrimary && (
          <p className="hint" data-testid="loadout-effective-primary">
            主武器有效参数（服务器权威）：伤害 {effectivePrimary.damage.toFixed(1)} · 射速{' '}
            {(effectivePrimary.fireRate * 60).toFixed(0)} RPM · 弹匣 {effectivePrimary.magazineSize} ·
            换弹 {effectivePrimary.reloadTime.toFixed(2)}s · ADS {effectivePrimary.adsTime.toFixed(2)}s
            {selectedPrimary.size > 0
              ? ` · 附件 ${[...selectedPrimary.values()].map(attachmentLabel).join(' / ')}`
              : ''}
          </p>
        )}
      </div>

      <div className="loadout-stats" data-testid="loadout-stats">
        <dl>
          <dt>兵种</dt>
          <dd data-testid="loadout-class-label">
            <span className="loadout-swatch" style={{ background: classColor(def.id) }} />
            {classShortLabel(def.id)} · {def.name}
          </dd>
          <dt>绷带数量</dt>
          <dd data-testid="loadout-bandages">{def.bandages}</dd>
          <dt>护甲</dt>
          <dd data-testid="loadout-armor-value">
            {armor.name} · {armor.maxArmor} 甲 · 减伤 {(armor.damageReduction * 100).toFixed(0)}%
          </dd>
          <dt>生命 / 移速</dt>
          <dd data-testid="loadout-vitals">
            {def.baseHealth} HP · 移速 ×{def.moveSpeedMultiplier}
          </dd>
          <dt>武器池类别</dt>
          <dd data-testid="loadout-primary-pool">
            {def.weaponCategories.join(' / ')}（主武器 {primaryOptions.length} 把）
          </dd>
          <dt>基础被动</dt>
          <dd data-testid="loadout-passives">{passives.length ? passives.join(' · ') : '无'}</dd>
          {(def.kit || (def.tools && def.tools.length > 0) || (def.specialEquipment && def.specialEquipment.length > 0)) && (
            <>
              <dt>工具 / 特殊装备</dt>
              <dd data-testid="loadout-equipment">
                {[def.kit, ...(def.tools ?? []), ...(def.specialEquipment ?? [])]
                  .filter((v, i, arr) => v && arr.indexOf(v) === i)
                  .map((v) => gadgetLabel(v as string))
                  .join(' · ')}
              </dd>
            </>
          )}
        </dl>
      </div>

      {error && (
        <p className="error" role="alert" data-testid="loadout-error">
          {error}
        </p>
      )}
      {saved && !error && (
        <p className="notice" data-testid="loadout-saved">
          配装已保存{onChange ? '并提交服务器' : ''}
        </p>
      )}
    </div>
  );
}

export { classLabel };
