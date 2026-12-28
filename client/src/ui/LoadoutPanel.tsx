import { useMemo, useState } from 'react';
import type { LoadoutState } from '../protocol';
import {
  WEAPON_CATEGORY_ORDER,
  getWeaponById,
  officialWeapons,
  weaponCategoryLabel,
  type WeaponConfig,
} from '../combat/weapons';
import {
  attachmentCompatible,
  attachmentLabel,
  computeEffectiveWeapon,
  formatAttachmentSelection,
  getAttachmentById,
  getAttachmentSlots,
  getAttachmentsData,
  legalAttachmentsForWeapon,
  parseAttachmentSelection,
  validateAttachmentsForWeapon,
} from '../combat/attachments';
import {
  diffEffectiveWeaponStats,
  effectiveWeaponStatsFromConfig,
  parseEffectiveStats,
  type EffectiveWeaponStats,
} from '../combat/effective-stats';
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
  loadoutReasonLabel,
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
  /** Latest server-authoritative LoadoutState (used to override local preview). */
  serverState?: LoadoutState | null;
}

function formatNumber(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return String(rounded);
}

function formatFalloff(falloff: EffectiveWeaponStats['falloff']): string {
  return falloff
    .map((p) => `${formatNumber(p.distance, 0)}m×${formatNumber(p.multiplier, 2)}`)
    .join(' → ');
}

interface EffectiveStatsDisplayProps {
  slot: 'primary' | 'secondary';
  label: string;
  stats: EffectiveWeaponStats;
  source: 'server' | 'local';
  attachmentNames: string[];
  mismatch: string[];
}

function EffectiveStatsDisplay({
  slot,
  label,
  stats,
  source,
  attachmentNames,
  mismatch,
}: EffectiveStatsDisplayProps) {
  const sourceLabel = source === 'server' ? '服务器权威' : '本地预览';
  const rows: Array<[string, string, number | string]> = [
    ['damage', '伤害', stats.damage],
    ['fireRate', '射速', stats.fireRate],
    ['recoilPitch', '后坐（垂直）', stats.recoil.pitch],
    ['recoilYaw', '后坐（水平）', stats.recoil.yaw],
    ['spreadHip', '腰射散布', stats.spread.hip],
    ['spreadAds', '开镜散布', stats.spread.ads],
    ['adsTime', 'ADS 时间', stats.adsTime],
    ['reloadTime', '换弹时间', stats.reloadTime],
    ['switchTime', '切枪时间', stats.switchTime],
    ['magazineSize', '弹匣容量', stats.magazineSize],
    ['reserveAmmo', '备弹', stats.reserveAmmo],
    ['muzzleVelocity', '初速', stats.muzzleVelocity],
    ['headshotMultiplier', '爆头倍率', stats.headshotMultiplier],
    ['armorDamageMultiplier', '护甲伤害倍率', stats.armorDamageMultiplier],
    ['lightArmorDamage', '轻载具伤害', stats.lightArmorDamage],
    ['heavyArmorDamage', '重载具伤害', stats.heavyArmorDamage],
    ['soundSpread', '音效传播', stats.soundSpread],
  ];
  return (
    <div
      className="loadout-effective"
      data-testid={`loadout-effective-${slot}`}
      data-source={source}
      data-weapon-id={stats.id}
    >
      <p className="hint">
        {label}有效参数（{sourceLabel}）：伤害 {formatNumber(stats.damage)} · 射速{' '}
        {(stats.fireRate * 60).toFixed(0)} RPM · 后坐 {formatNumber(stats.recoil.pitch, 4)}/
        {formatNumber(stats.recoil.yaw, 4)} · 散布 {formatNumber(stats.spread.hip, 4)}/
        {formatNumber(stats.spread.ads, 4)} · ADS {stats.adsTime.toFixed(2)}s · 换弹{' '}
        {stats.reloadTime.toFixed(2)}s · 弹匣 {stats.magazineSize} · 备弹 {stats.reserveAmmo} ·
        初速 {stats.muzzleVelocity.toFixed(0)} · 爆头 ×{formatNumber(stats.headshotMultiplier, 2)} ·
        衰减 {formatFalloff(stats.falloff)} · 音效 {stats.audioSlot}
        {attachmentNames.length > 0 ? ` · 附件 ${attachmentNames.join(' / ')}` : ' · 无附件'}
      </p>
      <dl data-testid={`loadout-effective-${slot}-stats`}>
        <dt>数据源</dt>
        <dd data-testid={`loadout-effective-source-${slot}`}>{sourceLabel}</dd>
        {rows.map(([key, name, value]) => (
          <div key={key} className="loadout-stat-row">
            <dt>{name}</dt>
            <dd
              data-testid={`loadout-stat-${slot}-${key}`}
              data-value={String(value)}
              data-source={source}
            >
              {typeof value === 'number' ? formatNumber(value, key === 'recoilPitch' || key === 'recoilYaw' || key === 'spreadHip' || key === 'spreadAds' ? 4 : 2) : value}
            </dd>
          </div>
        ))}
        <dt>衰减曲线</dt>
        <dd data-testid={`loadout-stat-${slot}-falloff`} data-source={source}>
          {formatFalloff(stats.falloff)}
        </dd>
        <dt>音效槽位</dt>
        <dd data-testid={`loadout-stat-${slot}-audioSlot`} data-value={stats.audioSlot} data-source={source}>
          {stats.audioSlot}
        </dd>
      </dl>
      {mismatch.length > 0 && (
        <p className="notice" data-testid={`loadout-effective-mismatch-${slot}`}>
          本地预览与服务器确认不一致，已采用服务器权威数值：{mismatch.join('；')}
        </p>
      )}
    </div>
  );
}

/**
 * 五兵种与完整配装选择组件（独立封装，不依赖 App 状态）。
 * 可浏览全部 47 把正式武器（9 大类筛选/搜索、默认解锁）与全部附件，
 * 按兵种武器池过滤；非法组合在 UI 禁用并说明原因，本地校验通过后保存
 * 到 localStorage 并通过 onChange 通知（联机时由 NetPanel 发送 LoadoutRequest）。
 * 展示的有效参数优先采用服务器 LoadoutState.effectiveStats，本地计算仅作预览。
 */
export function LoadoutPanel({
  onChange,
  compact = false,
  heading = '兵种与配装',
  serverState = null,
}: LoadoutPanelProps) {
  const initial = useMemo(() => loadInitialLoadoutState(), []);
  const [loadout, setLoadout] = useState<PlayerLoadout>(initial.loadout);
  const [error, setError] = useState<string | null>(initial.error);
  const [saved, setSaved] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [weaponSearch, setWeaponSearch] = useState('');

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
  const allAttachments = getAttachmentsData().attachments;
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
  const secondaryIds = validateAttachmentsForWeapon(
    secondaryWeapon ?? secondaryOptions[0],
    [...selectedSecondary.values()],
  );
  const effectiveSecondary =
    secondaryWeapon && secondaryIds.ok
      ? computeEffectiveWeapon(secondaryWeapon, secondaryIds.canonicalIds)
      : undefined;

  const serverMatches =
    serverState !== null &&
    serverState !== undefined &&
    serverState.accepted &&
    serverState.classId === loadout.classId &&
    serverState.primary === loadout.primary &&
    serverState.secondary === loadout.secondary &&
    (serverState.attachments ?? '') === (loadout.attachments ?? '');
  const serverStats = serverMatches ? parseEffectiveStats(serverState?.effectiveStats) : null;

  const localPrimaryStats = effectivePrimary
    ? effectiveWeaponStatsFromConfig(effectivePrimary)
    : undefined;
  const localSecondaryStats = effectiveSecondary
    ? effectiveWeaponStatsFromConfig(effectiveSecondary)
    : undefined;
  const primaryStats =
    serverStats?.primary && (!primaryWeapon || serverStats.primary.id === primaryWeapon.id)
      ? serverStats.primary
      : localPrimaryStats;
  const secondaryStats =
    serverStats?.secondary && (!secondaryWeapon || serverStats.secondary.id === secondaryWeapon.id)
      ? serverStats.secondary
      : localSecondaryStats;
  const primarySource: 'server' | 'local' =
    serverStats?.primary && primaryStats === serverStats.primary ? 'server' : 'local';
  const secondarySource: 'server' | 'local' =
    serverStats?.secondary && secondaryStats === serverStats.secondary ? 'server' : 'local';
  const primaryMismatch =
    serverStats?.primary && localPrimaryStats && primaryStats === serverStats.primary
      ? diffEffectiveWeaponStats(localPrimaryStats, serverStats.primary)
      : [];
  const secondaryMismatch =
    serverStats?.secondary && localSecondaryStats && secondaryStats === serverStats.secondary
      ? diffEffectiveWeaponStats(localSecondaryStats, serverStats.secondary)
      : [];

  const weapons = officialWeapons();
  const filteredWeapons = weapons.filter((w) => {
    if (categoryFilter !== 'all' && w.category !== categoryFilter) return false;
    const q = weaponSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      w.name.toLowerCase().includes(q) ||
      w.id.toLowerCase().includes(q) ||
      w.category.toLowerCase().includes(q) ||
      String(w.numericId).includes(q)
    );
  });

  const equipSlotFor = (w: WeaponConfig): 'primary' | 'secondary' | null => {
    if (w.slot === 'secondary' && w.category === 'pistol') return 'secondary';
    if (w.slot === 'primary' && (def.allowedWeapons.includes(w.id) || def.weaponCategories.includes(w.category))) {
      return 'primary';
    }
    return null;
  };

  const illegalWeaponReason = (w: WeaponConfig): string => {
    if (w.slot === 'secondary' && w.category === 'pistol') return '';
    if (w.slot === 'primary') {
      return `无法选择：${weaponCategoryLabel(w.category)}（${w.category}）不在 ${def.displayName} 武器池（${def.weaponCategories.join(' / ')}）内`;
    }
    return `无法选择：${w.name} 不是可装备槽位（类别 ${w.category}）`;
  };

  const equipWeapon = (w: WeaponConfig) => {
    const slot = equipSlotFor(w);
    if (!slot) {
      setError(`非法组合：${illegalWeaponReason(w)}`);
      return;
    }
    if (slot === 'secondary') update({ secondary: w.id });
    else update({ primary: w.id });
  };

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
    const pCheck = primaryWeapon
      ? validateAttachmentsForWeapon(primaryWeapon, primaryAttIds)
      : { ok: false as const, reason: 'unknown_weapon', message: '未知主武器' };
    const sCheck = secondaryWeapon
      ? validateAttachmentsForWeapon(secondaryWeapon, secondaryAttIds)
      : { ok: false as const, reason: 'unknown_weapon', message: '未知副武器' };
    if (!pCheck.ok) {
      setError(`非法附件组合：${loadoutReasonLabel(pCheck.reason)}（${pCheck.message}）`);
      return;
    }
    if (!sCheck.ok) {
      setError(`非法附件组合：${loadoutReasonLabel(sCheck.reason)}（${sCheck.message}）`);
      return;
    }
    const canonical = formatAttachmentSelection(pCheck.canonicalIds, sCheck.canonicalIds);
    update({ attachments: canonical || undefined });
  };

  const apply = (next: PlayerLoadout) => {
    const result = validateLoadout(next);
    if (!result.ok) {
      setError(loadoutReasonLabel(result.reason) + '：' + result.message);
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

  const renderAttachmentCatalog = (
    weaponSlot: 'primary' | 'secondary',
    label: string,
    weapon: WeaponConfig | undefined,
    selected: Map<string, string>,
  ) => {
    if (!weapon) return null;
    return (
      <div
        key={`catalog-${weaponSlot}`}
        className="loadout-attachment-catalog"
        data-testid={`loadout-attachment-catalog-${weaponSlot}`}
        data-weapon-id={weapon.id}
      >
        <h4>
          {label}附件图鉴（{weapon.name} · {weaponCategoryLabel(weapon.category)}）
        </h4>
        {attachmentSlots.map((slot) => {
          const slotAttachments = allAttachments.filter((a) => a.slot === slot.id);
          const legal = legalAttachmentsForWeapon(weapon, slot.id);
          const selectedId = selected.get(slot.id);
          return (
            <div
              key={`${weaponSlot}-${slot.id}`}
              className="loadout-attachment-slot"
              data-testid={`loadout-attachment-catalog-group-${weaponSlot}-${slot.id}`}
            >
              <div className="loadout-attachment-slot-head">
                <strong>{slot.name}</strong>
                {selectedId && (
                  <button
                    type="button"
                    className="btn secondary small"
                    data-testid={`loadout-attachment-remove-${weaponSlot}-${slot.id}`}
                    onClick={() => setAttachment(weaponSlot, slot.id, '')}
                  >
                    卸下 {attachmentLabel(selectedId)}
                  </button>
                )}
              </div>
              {legal.length === 0 && (
                <p
                  className="hint"
                  data-testid={`loadout-attachment-empty-${weaponSlot}-${slot.id}`}
                >
                  无法选择{slot.name}：该武器（{weapon.name}，类别 {weapon.category}）无兼容的{slot.name}
                  附件
                </p>
              )}
              <div className="loadout-attachment-options">
                {slotAttachments.map((a) => {
                  const compatible = attachmentCompatible(a, weapon);
                  const active = selectedId === a.id;
                  if (!compatible) {
                    const reason = `无法选择：${a.name} 不兼容 ${weapon.name}（武器类别 ${weapon.category}，适用类别 ${a.compatibleCategories.join('/')}${
                      a.compatibleWeapons?.length ? ` 或指定武器 ${a.compatibleWeapons.join('/')}` : ''
                    }）`;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className="btn secondary small loadout-attachment-option blocked"
                        data-testid={`loadout-attachment-blocked-${weaponSlot}-${a.id}`}
                        data-reason="attachment_not_compatible"
                        data-attachment-id={a.id}
                        data-slot={a.slot}
                        disabled
                        aria-disabled="true"
                        title={reason}
                      >
                        {a.name}（不可用）
                        <span className="loadout-attachment-reason">{reason}</span>
                      </button>
                    );
                  }
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className={`btn secondary small loadout-attachment-option${active ? ' active' : ''}`}
                      data-testid={`loadout-attachment-pick-${weaponSlot}-${a.id}`}
                      data-attachment-id={a.id}
                      data-slot={a.slot}
                      data-unlocked="true"
                      aria-pressed={active}
                      title={a.notes}
                      onClick={() => setAttachment(weaponSlot, slot.id, a.id)}
                    >
                      {a.name}
                      {active ? '（已装备）' : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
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

      <div className="loadout-weapon-browser" data-testid="loadout-weapon-browser">
        <h4>全部武器（47 把正式武器 · 全部默认解锁，无等级/货币/库存锁定）</h4>
        <div className="loadout-weapon-filters">
          <label>
            类别筛选
            <select
              data-testid="loadout-weapon-category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="all">全部类别（{weapons.length}）</option>
              {WEAPON_CATEGORY_ORDER.map((cat) => (
                <option key={cat} value={cat}>
                  {weaponCategoryLabel(cat)}（{cat} · {weapons.filter((w) => w.category === cat).length}）
                </option>
              ))}
            </select>
          </label>
          <label>
            搜索
            <input
              type="search"
              data-testid="loadout-weapon-search"
              value={weaponSearch}
              placeholder="名称 / id / 类别"
              onChange={(e) => setWeaponSearch(e.target.value)}
            />
          </label>
          <span className="hint" data-testid="loadout-weapon-count">
            显示 {filteredWeapons.length} / {weapons.length} 把
          </span>
        </div>
        <div className="loadout-weapon-grid" role="list">
          {filteredWeapons.map((w) => {
            const slot = equipSlotFor(w);
            const reason = slot ? '' : illegalWeaponReason(w);
            const selected = loadout.primary === w.id || loadout.secondary === w.id;
            const allowedClasses = w.allowedClasses?.length
              ? w.allowedClasses.map((id) => classShortLabel(id)).join(' / ')
              : def.weaponCategories.includes(w.category)
                ? '该兵种可用'
                : '';
            return (
              <button
                key={w.id}
                type="button"
                role="listitem"
                className={`btn secondary small loadout-weapon-option${selected ? ' active' : ''}${
                  slot ? '' : ' blocked'
                }`}
                data-testid={`loadout-weapon-option-${w.id}`}
                data-weapon-id={w.id}
                data-category={w.category}
                data-slot={w.slot}
                data-unlocked="true"
                data-allowed-classes={(w.allowedClasses ?? []).join(',')}
                aria-pressed={selected}
                disabled={!slot}
                aria-disabled={!slot}
                data-reason={slot ? undefined : 'weapon_not_allowed'}
                title={reason || `${w.name}（${w.category}）· 默认解锁 · 可用兵种：${allowedClasses}`}
                onClick={() => equipWeapon(w)}
              >
                <span className="loadout-weapon-name">
                  {w.name} <small>#{w.numericId}</small>
                </span>
                <span className="loadout-weapon-meta">
                  {weaponCategoryLabel(w.category)}（{w.category}） · {w.slot === 'secondary' ? '副武器' : '主武器'} ·
                  默认解锁
                </span>
                <span className="loadout-weapon-classes">兵种：{allowedClasses || '—'}</span>
                {!slot && <span className="loadout-weapon-reason">{reason}</span>}
              </button>
            );
          })}
        </div>
      </div>

      <div className="loadout-attachments" data-testid="loadout-attachments">
        {(
          [
            ['primary', '主武器', primaryWeapon, selectedPrimary],
            ['secondary', '副武器', secondaryWeapon, selectedSecondary],
          ] as const
        ).map(([weaponSlot, label, weapon, selected]) => (
          <div key={`selects-${weaponSlot}`} className="loadout-attachment-group" data-testid={`loadout-attachment-group-${weaponSlot}`}>
            {weapon && (
              <>
                <h4>
                  {label}附件槽位选择（{weapon.name}）
                </h4>
                {attachmentSlots
                  .map((slot) => ({ slot, options: legalAttachmentsForWeapon(weapon, slot.id) }))
                  .filter((row) => row.options.length > 0)
                  .map(({ slot, options }) => (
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
              </>
            )}
            {renderAttachmentCatalog(weaponSlot, label, weapon, selected)}
          </div>
        ))}
      </div>

      {primaryStats && primarySource && primaryWeapon && (
        <EffectiveStatsDisplay
          slot="primary"
          label="主武器"
          stats={primaryStats}
          source={primarySource}
          attachmentNames={[...selectedPrimary.values()].map(attachmentLabel)}
          mismatch={primaryMismatch}
        />
      )}
      {secondaryStats && secondarySource && secondaryWeapon && (
        <EffectiveStatsDisplay
          slot="secondary"
          label="副武器"
          stats={secondaryStats}
          source={secondarySource}
          attachmentNames={[...selectedSecondary.values()].map(attachmentLabel)}
          mismatch={secondaryMismatch}
        />
      )}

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
      {serverState && !serverState.accepted && (
        <p className="error" role="alert" data-testid="loadout-server-rejection">
          服务器拒绝配装：{loadoutReasonLabel(serverState.reason)}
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
