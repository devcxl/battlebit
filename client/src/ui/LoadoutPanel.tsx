import { useMemo, useState } from 'react';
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
    apply({ ...loadout, ...patch });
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
