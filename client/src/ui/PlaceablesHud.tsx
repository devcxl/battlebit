import type { GameSessionDebug } from '../net/game-client';
import {
  classAllowedForPlaceable,
  loadPlaceablesClientConfig,
  placeableKindLabel,
} from '../placeables/config';
import { PlaceableStateValue } from '../protocol';

export interface PlaceablesHudProps {
  debug: GameSessionDebug | null;
  onPlace?: (kind: string) => void;
  onSelect?: (kind: string) => void;
  onDetonate?: (targetId?: number) => void;
  onRepairStart?: (targetId?: number) => void;
  onRepairStop?: () => void;
}

const config = loadPlaceablesClientConfig();

/**
 * T24 placeables/fortifications HUD: class permissions, owned counts/limits,
 * selected placeable, cooldown/denial notices, repair state and interaction
 * buttons (G place / C detonate / F repair).
 */
export function PlaceablesHud({
  debug,
  onPlace,
  onSelect,
  onDetonate,
  onRepairStart,
  onRepairStop,
}: PlaceablesHudProps) {
  const localId = debug?.playerId ?? 0;
  const classId = debug?.loadout?.classId ?? '';
  const entries = debug?.placeables?.placeables ?? [];
  const active = entries.filter((p) => p.state === PlaceableStateValue.Active);
  const c4Count = active.filter((p) => p.kind === config.c4.id && p.ownerId === localId).length;
  const mineCount = active.filter((p) => p.kind === config.mine.id && p.ownerId === localId).length;
  const forts = config.fortifications.map((def) => ({
    def,
    count: active.filter((p) => p.kind === def.kind && p.ownerId === localId).length,
  }));
  const canC4 = classAllowedForPlaceable(classId, config.classes.c4);
  const canMine = classAllowedForPlaceable(classId, config.classes.mine);
  const canFort = classAllowedForPlaceable(classId, config.classes.fortification);
  const canRepair = classAllowedForPlaceable(classId, config.classes.repair);
  const selection = debug?.placeableSelection ?? 'c4';
  const repairingTarget = debug?.placeableRepairingTargetId ?? null;
  const notice = debug?.placeableNotice ?? null;

  const hasRelevantContent =
    canC4 ||
    canMine ||
    canFort ||
    canRepair ||
    entries.length > 0 ||
    repairingTarget !== null ||
    Boolean(notice);
  if (!hasRelevantContent) return null;

  return (
    <div className="placeables-hud" data-testid="placeables-hud">
      <div className="placeables-head">
        <strong>放置物与工事</strong>
        <span data-testid="placeables-selection">当前选择：{placeableKindLabel(config, selection)}</span>
      </div>
      <div className="placeables-counts" data-testid="placeables-counts">
        <span data-testid="placeables-c4-count">
          C4 {c4Count}/{config.c4.maxPerPlayer}
        </span>
        {' · '}
        <span data-testid="placeables-mine-count">
          反载具雷 {mineCount}/{config.mine.maxPerPlayer}
        </span>
        {' · '}
        <span data-testid="placeables-fort-count">
          {forts.map(({ def, count }) => `${def.displayName} ${count}/${def.maxPerPlayer}`).join(' / ')}
        </span>
      </div>
      <div className="placeables-permissions" data-testid="placeables-permissions">
        可用装备：C4/地雷 {canC4 || canMine ? '可用' : '无'} · 工事 {canFort ? '可用' : '无'} ·
        修复 {canRepair ? '可用' : '无'}
      </div>
      <div className="placeables-actions">
        <button
          type="button"
          className={`btn secondary${selection === config.c4.id ? ' active' : ''}`}
          data-testid="placeable-btn-c4"
          disabled={!canC4 || c4Count >= config.c4.maxPerPlayer}
          onClick={() => {
            onSelect?.(config.c4.id);
            onPlace?.(config.c4.id);
          }}
        >
          C4（G）
        </button>
        <button
          type="button"
          className={`btn secondary${selection === config.mine.id ? ' active' : ''}`}
          data-testid="placeable-btn-landmine"
          disabled={!canMine || mineCount >= config.mine.maxPerPlayer}
          onClick={() => {
            onSelect?.(config.mine.id);
            onPlace?.(config.mine.id);
          }}
        >
          反载具雷（G）
        </button>
        {config.fortifications.map((def) => {
          const count = forts.find((f) => f.def.kind === def.kind)?.count ?? 0;
          return (
            <button
              key={def.kind}
              type="button"
              className={`btn secondary${selection === def.kind ? ' active' : ''}`}
              data-testid={`placeable-btn-${def.kind}`}
              disabled={!canFort || count >= def.maxPerPlayer}
              onClick={() => {
                onSelect?.(def.kind);
                onPlace?.(def.kind);
              }}
            >
              {def.displayName}（G）
            </button>
          );
        })}
      </div>
      <div className="placeables-actions">
        <button
          type="button"
          className="btn secondary"
          data-testid="placeable-btn-detonate"
          disabled={!canC4 || c4Count === 0}
          onClick={() => onDetonate?.(0)}
        >
          引爆 C4（C）
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="placeable-btn-repair"
          disabled={!canRepair}
          onClick={() => onRepairStart?.(0)}
        >
          修复工事（F）
        </button>
        {repairingTarget !== null && (
          <button
            type="button"
            className="btn secondary"
            data-testid="placeable-btn-repair-stop"
            onClick={() => onRepairStop?.()}
          >
            停止修复
          </button>
        )}
      </div>
      {entries.length > 0 && (
        <div className="placeables-list" data-testid="placeables-list">
          {entries.map((p) => (
            <div key={p.id} data-testid={`placeable-item-${p.id}`}>
              #{p.id} {placeableKindLabel(config, p.kind)} · HP {p.health}/{p.maxHealth}
              {p.state === PlaceableStateValue.Destroyed ? ' · 已摧毁' : ''}
              {p.repairing ? ' · 修复中' : ''}
              {p.ownerId === localId ? ' · 我方' : ''}
            </div>
          ))}
        </div>
      )}
      {notice && (
        <p className="placeable-notice" data-testid="placeables-notice">
          {notice}
        </p>
      )}
    </div>
  );
}
