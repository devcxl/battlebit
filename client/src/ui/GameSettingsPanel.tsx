import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  ADS_SENSITIVITY_MAX,
  ADS_SENSITIVITY_MIN,
  FOV_MAX,
  FOV_MIN,
  GAME_ACTIONS,
  PTT_KEYS_EVENT,
  formatBindingKey,
  getGameSettings,
  getGameSettingsStore,
  readVoicePttKeys,
  subscribeGameSettings,
  type GameActionId,
} from '../input/settings';
import { getActiveVoiceStatus } from '../voice/gateway-bridge';
import { KeyHelp } from './KeyHelp';

const CAPTURE_IGNORED_KEYS = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
]);

interface BindingConflictState {
  action: GameActionId;
  code: string;
  withAction: GameActionId;
}

function actionLabel(action: GameActionId): string {
  return GAME_ACTIONS.find((a) => a.id === action)?.label ?? action;
}

/**
 * 设置中心「游戏设置」页：FOV、鼠标灵敏度、开镜灵敏度倍率、Y 轴反转、
 * 减少动态/震屏强度与按键重绑定（含语音 PTT）。全部持久化到 localStorage，
 * 即时作用于 GameSession 输入与 WorldRenderer 相机。
 */
export function GameSettingsPanel({
  active = true,
  onReplayOnboarding,
}: {
  active?: boolean;
  onReplayOnboarding?: () => void;
}) {
  const settings = useSyncExternalStore(
    subscribeGameSettings,
    getGameSettings,
    getGameSettings,
  );
  const [capturing, setCapturing] = useState<GameActionId | null>(null);
  const [conflict, setConflict] = useState<BindingConflictState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 打开/切换到此页时与语音 PTT 设置同步（VoicePanel 也能改键）。
  useEffect(() => {
    if (!active) return;
    const syncFromVoice = () => {
      const status = getActiveVoiceStatus();
      const stored = readVoicePttKeys();
      const spatial = status?.settings.pttSpatialKey ?? stored?.pttSpatialKey;
      const squad = status?.settings.pttSquadKey ?? stored?.pttSquadKey;
      if (spatial && squad) {
        getGameSettingsStore().syncVoiceBindings(spatial, squad);
      }
    };
    syncFromVoice();
    if (typeof window !== 'undefined') {
      window.addEventListener(PTT_KEYS_EVENT, syncFromVoice);
      return () => window.removeEventListener(PTT_KEYS_EVENT, syncFromVoice);
    }
    return undefined;
  }, [active]);

  // 捕获下一个按键/鼠标键用于重绑定；Esc 取消。
  useEffect(() => {
    if (!capturing || typeof window === 'undefined') return undefined;
    const action = capturing;
    const store = getGameSettingsStore();
    const finish = (code: string) => {
      const result = store.setBinding(action, code);
      setCapturing(null);
      if (!result.ok && result.conflict) {
        setConflict({
          action,
          code,
          withAction: result.conflict.action,
        });
        setNotice(null);
        return;
      }
      setConflict(null);
      const label = actionLabel(action);
      setNotice(
        action === 'voiceSpatial' || action === 'voiceSquad'
          ? `「${label}」已绑定到 ${formatBindingKey(code)}`
          : `「${label}」已绑定到 ${formatBindingKey(code)}`,
      );
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') {
        setCapturing(null);
        setNotice('已取消改键');
        return;
      }
      if (CAPTURE_IGNORED_KEYS.has(event.code)) return;
      finish(event.code);
    };
    const onMouseDown = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      finish(`Mouse${event.button}`);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [capturing]);

  const store = getGameSettingsStore();

  const groups: Array<{ title: string; actions: typeof GAME_ACTIONS }> = [];
  for (const group of ['移动', '战斗', '战地与支援', '语音'] as const) {
    groups.push({
      title: group,
      actions: GAME_ACTIONS.filter((a) => a.group === group),
    });
  }

  return (
    <div className="settings-placeholder game-settings-panel" data-testid="settings-game-panel">
      <h3>游戏设置</h3>
      <p className="hint">
        调整视角、瞄准与按键；改动会立即生效并自动保存到当前浏览器。开镜灵敏度会按瞄准镜视野比例自动换算后再乘以下方倍率。
      </p>

      <fieldset className="settings-slots">
        <legend>视角与鼠标</legend>
        <label>
          视野 FOV（水平 {FOV_MIN}–{FOV_MAX}°，当前 {settings.fov}°）
          <input
            type="range"
            min={FOV_MIN}
            max={FOV_MAX}
            step={1}
            value={settings.fov}
            data-testid="settings-fov"
            aria-label="视野 FOV"
            onChange={(e) => store.update({ fov: Number(e.target.value) })}
          />
        </label>
        <label>
          鼠标灵敏度（×{settings.sensitivity.toFixed(2)}）
          <input
            type="range"
            min={0.2}
            max={3}
            step={0.05}
            value={settings.sensitivity}
            data-testid="settings-sensitivity"
            aria-label="鼠标灵敏度"
            onChange={(e) => store.update({ sensitivity: Number(e.target.value) })}
          />
        </label>
        <label>
          开镜灵敏度倍率（×{settings.adsSensitivity.toFixed(2)}）
          <input
            type="range"
            min={ADS_SENSITIVITY_MIN}
            max={ADS_SENSITIVITY_MAX}
            step={0.05}
            value={settings.adsSensitivity}
            data-testid="settings-ads-sensitivity"
            aria-label="开镜灵敏度倍率"
            onChange={(e) => store.update({ adsSensitivity: Number(e.target.value) })}
          />
        </label>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.invertY}
            data-testid="settings-invert-y"
            aria-label="反转鼠标 Y 轴"
            onChange={(e) => store.update({ invertY: e.target.checked })}
          />
          反转鼠标 Y 轴（上推鼠标向下看）
        </label>
      </fieldset>

      <fieldset className="settings-slots">
        <legend>镜头与动态效果</legend>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.reducedMotion}
            data-testid="settings-reduced-motion"
            aria-label="减少动态效果"
            onChange={(e) => store.update({ reducedMotion: e.target.checked })}
          />
          减少动态效果（减弱动画、冲刺视野变化、落地镜头与震屏）
        </label>
        <label>
          震屏强度（{Math.round(settings.shakeIntensity * 100)}%）
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.shakeIntensity}
            data-testid="settings-shake-intensity"
            aria-label="震屏强度"
            onChange={(e) => store.update({ shakeIntensity: Number(e.target.value) })}
          />
        </label>
        <label>
          命中停顿强度（{Math.round(settings.hitStopScale * 100)}%）
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.hitStopScale}
            data-testid="settings-hit-stop-scale"
            aria-label="命中停顿强度"
            onChange={(e) => store.update({ hitStopScale: Number(e.target.value) })}
          />
        </label>
        <p className="hint">
          调为 0% 可完全关闭镜头震动/命中停顿；系统“减少动态”偏好也会在浏览器层面生效。
        </p>
      </fieldset>

      <fieldset className="settings-slots">
        <legend>按键绑定</legend>
        <p className="hint">
          点击动作后的按键按钮，再按下新的键盘按键或鼠标键；Esc 取消。
        </p>
        {groups.map((group) => (
          <div className="binding-group" key={group.title} data-testid={`binding-group-${group.title}`}>
            <h4>{group.title}</h4>
            <ul className="binding-list">
              {group.actions.map((action) => (
                <li key={action.id}>
                  <span>{action.label}</span>
                  <button
                    type="button"
                    className={`btn secondary small binding-button${
                      capturing === action.id ? ' capturing' : ''
                    }`}
                    data-testid={`binding-${action.id}`}
                    aria-label={`${action.label} 绑定按键`}
                    onClick={() => {
                      setConflict(null);
                      setNotice(null);
                      setCapturing((current) => (current === action.id ? null : action.id));
                    }}
                  >
                    {capturing === action.id
                      ? '按下新按键…（Esc 取消）'
                      : formatBindingKey(settings.bindings[action.id])}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {conflict && (
          <div className="binding-conflict" role="alert" data-testid="binding-conflict">
            <p>
              按键 {formatBindingKey(conflict.code)} 已用于「{actionLabel(conflict.withAction)}」。
            </p>
            <div className="binding-conflict-actions">
              <button
                type="button"
                className="btn small"
                data-testid="binding-swap"
                onClick={() => {
                  const previous = settings.bindings[conflict.action];
                  const result = store.swapBinding(conflict.action, conflict.code);
                  setConflict(null);
                  if (result.ok) {
                    setNotice(
                      `已交换：「${actionLabel(conflict.action)}」=${formatBindingKey(
                        conflict.code,
                      )}，「${actionLabel(conflict.withAction)}」=${formatBindingKey(previous)}`,
                    );
                  }
                }}
              >
                交换按键
              </button>
              <button
                type="button"
                className="btn secondary small"
                data-testid="binding-cancel"
                onClick={() => setConflict(null)}
              >
                保留原按键
              </button>
            </div>
          </div>
        )}
        <div className="binding-actions">
          <button
            type="button"
            className="btn secondary small"
            data-testid="reset-bindings"
            onClick={() => {
              store.resetBindings();
              setConflict(null);
              setNotice('已恢复默认按键');
            }}
          >
            恢复默认按键
          </button>
          <button
            type="button"
            className="btn secondary small"
            data-testid="reset-all-settings"
            onClick={() => {
              store.resetAll();
              setConflict(null);
              setNotice('已恢复全部默认设置');
            }}
          >
            恢复全部默认设置
          </button>
          {onReplayOnboarding && (
            <button
              type="button"
              className="btn secondary small"
              data-testid="settings-onboarding-replay"
              onClick={onReplayOnboarding}
            >
              重看新手引导
            </button>
          )}
        </div>
        {notice && (
          <p className="notice" role="status" data-testid="settings-game-notice">
            {notice}
          </p>
        )}
      </fieldset>

      <section className="settings-key-help" aria-label="按键说明">
        <h4>当前按键一览</h4>
        <KeyHelp />
      </section>
    </div>
  );
}
