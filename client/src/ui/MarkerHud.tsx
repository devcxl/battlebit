import { useEffect, useMemo, useState } from 'react';
import { MarkerScope, MarkerType } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';
import {
  buildMarkerModel,
  loadMarkerShortcut,
  markerTypeLabel,
  saveMarkerShortcut,
  shortcutLabel,
} from './social-model';

export interface MarkerHudProps {
  debug: GameSessionDebug | null;
  onPlace?: (markerType: number, scope: number) => void;
  onDelete?: (markerId: number) => void;
}

const MARKER_TYPES = [
  MarkerType.Enemy,
  MarkerType.Location,
  MarkerType.Attack,
  MarkerType.Defend,
];

/**
 * 世界标记 HUD：类型/范围选择、快捷标记按键（默认 Z，可改键；中键亦可）、
 * 当前可见标记列表（类型/发送者/范围/距离/倒计时/删除）与服务器拒绝提示。
 */
export function MarkerHud({ debug, onPlace, onDelete }: MarkerHudProps) {
  const [markerType, setMarkerType] = useState<number>(MarkerType.Enemy);
  const [scope, setScope] = useState<number>(MarkerScope.Team);
  const [shortcut, setShortcut] = useState<string>(() => loadMarkerShortcut());
  const [capturing, setCapturing] = useState(false);
  const model = useMemo(() => buildMarkerModel(debug), [debug]);
  const inSquad = model.inSquad;
  const effectiveScope = scope === MarkerScope.Squad && !inSquad ? MarkerScope.Team : scope;
  const shortcutText = shortcutLabel(shortcut);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (capturing) {
        event.preventDefault();
        const code = event.code || event.key;
        setShortcut(code);
        saveMarkerShortcut(code);
        setCapturing(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable ||
        target?.closest?.('.ui-modal, .game-menu, .settings-modal')
      ) {
        return;
      }
      if (event.code === shortcut) {
        event.preventDefault();
        onPlace?.(markerType, effectiveScope);
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 1) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('.panel, .ui-modal, .game-menu, button, input, select, textarea')) return;
      event.preventDefault();
      onPlace?.(markerType, effectiveScope);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [capturing, shortcut, markerType, effectiveScope, onPlace]);

  return (
    <div className="social-panel marker-hud" data-testid="marker-hud">
      <h3>世界标记</h3>
      <div className="marker-types">
        {MARKER_TYPES.map((t) => (
          <button
            key={t}
            type="button"
            className={`btn secondary${markerType === t ? ' active' : ''}`}
            data-testid={`marker-type-${t}`}
            aria-pressed={markerType === t}
            onClick={() => setMarkerType(t)}
          >
            {markerTypeLabel(t)}
          </button>
        ))}
      </div>
      <div className="marker-scopes">
        <button
          type="button"
          className={`btn secondary${effectiveScope === MarkerScope.Team ? ' active' : ''}`}
          data-testid="marker-scope-team"
          aria-pressed={effectiveScope === MarkerScope.Team}
          onClick={() => setScope(MarkerScope.Team)}
        >
          队伍可见
        </button>
        <button
          type="button"
          className={`btn secondary${effectiveScope === MarkerScope.Squad ? ' active' : ''}`}
          data-testid="marker-scope-squad"
          aria-pressed={effectiveScope === MarkerScope.Squad}
          disabled={!inSquad}
          title={!inSquad ? '加入小队后可放置小队标记' : undefined}
          onClick={() => setScope(MarkerScope.Squad)}
        >
          小队可见
        </button>
      </div>
      <div className="marker-actions">
        <button
          type="button"
          className="btn secondary"
          data-testid="marker-place"
          onClick={() => onPlace?.(markerType, effectiveScope)}
        >
          标记前方
        </button>
        <span className="marker-shortcut" data-testid="marker-shortcut">
          快捷键：{shortcutText}
        </span>
        <button
          type="button"
          className="btn secondary"
          data-testid="marker-rebind"
          onClick={() => setCapturing(true)}
        >
          {capturing ? '按下新按键…' : '改键'}
        </button>
      </div>
      {model.rejectedText && (
        <p className="error" role="alert" data-testid="marker-error">
          {model.rejectedText}
        </p>
      )}
      <ul className="marker-list" data-testid="marker-list">
        {model.markers.length === 0 ? (
          <li className="muted" data-testid="marker-empty">
            暂无标记
          </li>
        ) : (
          model.markers.map((m) => (
            <li
              key={m.id}
              data-testid={`marker-row-${m.id}`}
              data-type={m.type}
              data-scope={m.scope}
              data-owner={m.ownerId}
            >
              <strong>{m.typeLabel}</strong>
              <span> · {m.ownerLabel}</span>
              <span> · {m.scopeLabel}</span>
              <span> · 距离 {m.distanceText}</span>
              {m.bonus && <span data-testid={`marker-bonus-${m.id}`}> · 侦察加成</span>}
              <span data-testid={`marker-remaining-${m.id}`}> · {m.remainingText}</span>
              {m.canDelete && (
                <button
                  type="button"
                  className="btn secondary"
                  data-testid={`marker-delete-${m.id}`}
                  onClick={() => onDelete?.(m.id)}
                >
                  删除
                </button>
              )}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
