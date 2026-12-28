import { useState } from 'react';
import {
  CHARACTER_CLASS_IDS,
  DEFAULT_CHARACTER_CLASS,
  DEFAULT_WEAPON_ID,
  VEHICLE_TYPE_IDS,
  WEAPON_IDS,
  weaponModelKey,
  characterModelKey,
  vehicleModelKey,
} from '../models/mappings';

export interface ModelPreviewPanelProps {
  onWeaponChange?: (weaponId: string) => void;
  onClassChange?: (classId: string) => void;
}

/**
 * T36 模型调试选择器：展示兵种→角色模型、武器 id→武器模型、载具类型→模型
 * 的映射，并切换本地第一人称/默认兵种（实际网格全部来自烘焙 JSON 模型）。
 */
export function ModelPreviewPanel({
  onWeaponChange,
  onClassChange,
}: ModelPreviewPanelProps) {
  const [weaponId, setWeaponId] = useState<string>(DEFAULT_WEAPON_ID);
  const [classId, setClassId] = useState<string>(DEFAULT_CHARACTER_CLASS);

  return (
    <div className="model-preview-panel" data-testid="model-preview-panel">
      <h3>模型（T36）</h3>
      <p className="hint" data-testid="model-counts">
        角色 {CHARACTER_CLASS_IDS.length} · 武器 {WEAPON_IDS.length} · 载具{' '}
        {VEHICLE_TYPE_IDS.length}
      </p>
      <label>
        兵种 / 角色模型
        <select
          data-testid="model-class-select"
          value={classId}
          onChange={(event) => {
            setClassId(event.target.value);
            onClassChange?.(event.target.value);
          }}
        >
          {CHARACTER_CLASS_IDS.map((id) => (
            <option key={id} value={id}>
              {id} → {characterModelKey(id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        第一人称武器模型
        <select
          data-testid="model-weapon-select"
          value={weaponId}
          onChange={(event) => {
            setWeaponId(event.target.value);
            onWeaponChange?.(event.target.value);
          }}
        >
          {WEAPON_IDS.map((id) => (
            <option key={id} value={id}>
              {id} → {weaponModelKey(id)}
            </option>
          ))}
        </select>
      </label>
      <p className="hint" data-testid="model-vehicle-mapping">
        载具：{VEHICLE_TYPE_IDS.map((id) => vehicleModelKey(id)).join(' / ')}
      </p>
    </div>
  );
}
