import { sanitizeVoiceSettings, VOICE_SETTINGS_KEY } from '../voice/settings';
import { STORAGE_KEYS } from '../state/storage';

/**
 * 玩家可调的游戏设置（视角/输入/无障碍/按键绑定），持久化到 localStorage。
 * 纯数据 + 订阅 store，供设置中心、GameSession（输入/灵敏度）与
 * WorldRenderer（FOV/相机/减少动态）共享。
 */

export const GAME_SETTINGS_KEY = STORAGE_KEYS.gameSettings;
export const PTT_KEYS_EVENT = 'battlebit:ptt-keys';

export const FOV_MIN = 80;
export const FOV_MAX = 110;
export const FOV_DEFAULT = 90;
export const SENSITIVITY_MIN = 0.2;
export const SENSITIVITY_MAX = 3;
export const SENSITIVITY_DEFAULT = 1;
export const ADS_SENSITIVITY_MIN = 0.2;
export const ADS_SENSITIVITY_MAX = 2;
export const ADS_SENSITIVITY_DEFAULT = 1;
export const SHAKE_INTENSITY_DEFAULT = 1;
export const HIT_STOP_SCALE_DEFAULT = 1;

export type GameActionId =
  | 'moveForward'
  | 'moveBack'
  | 'moveLeft'
  | 'moveRight'
  | 'jump'
  | 'sprint'
  | 'crouch'
  | 'fire'
  | 'aim'
  | 'reload'
  | 'switchWeapon'
  | 'weaponSlot1'
  | 'weaponSlot2'
  | 'interact'
  | 'gadget'
  | 'bandage'
  | 'dragOrRepair'
  | 'medicKitPlace'
  | 'giveUp'
  | 'beacon'
  | 'detonate'
  | 'vehicleHorn'
  | 'voiceSpatial'
  | 'voiceSquad';

export type GameBindingMap = Record<GameActionId, string>;

export interface GameActionMeta {
  id: GameActionId;
  label: string;
  group: '移动' | '战斗' | '战地与支援' | '语音';
  /** 语音 PTT 由 VoicePanel 监听；其余由 GameSession 输入控制器消费。 */
  voice?: boolean;
}

export const GAME_ACTIONS: GameActionMeta[] = [
  { id: 'moveForward', label: '前进', group: '移动' },
  { id: 'moveBack', label: '后退', group: '移动' },
  { id: 'moveLeft', label: '左移', group: '移动' },
  { id: 'moveRight', label: '右移', group: '移动' },
  { id: 'jump', label: '跳跃', group: '移动' },
  { id: 'sprint', label: '冲刺', group: '移动' },
  { id: 'crouch', label: '下蹲', group: '移动' },
  { id: 'fire', label: '开火', group: '战斗' },
  { id: 'aim', label: '瞄准（开镜）', group: '战斗' },
  { id: 'reload', label: '换弹', group: '战斗' },
  { id: 'switchWeapon', label: '切换武器', group: '战斗' },
  { id: 'weaponSlot1', label: '主武器', group: '战斗' },
  { id: 'weaponSlot2', label: '副武器', group: '战斗' },
  { id: 'interact', label: '交互 / 上下车', group: '战地与支援' },
  { id: 'gadget', label: '使用兵种装备', group: '战地与支援' },
  { id: 'bandage', label: '绷带自疗', group: '战地与支援' },
  { id: 'dragOrRepair', label: '拖拽 / 修复', group: '战地与支援' },
  { id: 'medicKitPlace', label: '放置治疗包', group: '战地与支援' },
  { id: 'giveUp', label: '放弃治疗', group: '战地与支援' },
  { id: 'beacon', label: '放置小队信标', group: '战地与支援' },
  { id: 'detonate', label: '引爆 C4', group: '战地与支援' },
  { id: 'vehicleHorn', label: '载具喇叭（乘车）', group: '战地与支援' },
  { id: 'voiceSpatial', label: '空间语音（按住）', group: '语音', voice: true },
  { id: 'voiceSquad', label: '小队语音（按住）', group: '语音', voice: true },
];

export const GAME_ACTION_IDS = GAME_ACTIONS.map((a) => a.id);

export function defaultGameBindings(): GameBindingMap {
  return {
    moveForward: 'KeyW',
    moveBack: 'KeyS',
    moveLeft: 'KeyA',
    moveRight: 'KeyD',
    jump: 'Space',
    sprint: 'ShiftLeft',
    crouch: 'ControlLeft',
    fire: 'Mouse0',
    aim: 'Mouse2',
    reload: 'KeyR',
    switchWeapon: 'KeyQ',
    weaponSlot1: 'Digit1',
    weaponSlot2: 'Digit2',
    interact: 'KeyE',
    gadget: 'KeyG',
    bandage: 'KeyH',
    dragOrRepair: 'KeyF',
    medicKitPlace: 'KeyP',
    giveUp: 'KeyX',
    beacon: 'KeyN',
    detonate: 'KeyC',
    vehicleHorn: 'KeyJ',
    voiceSpatial: 'KeyV',
    voiceSquad: 'KeyB',
  };
}

export interface GameSettings {
  /** 第一人称水平 FOV（度），80–110，默认 90。 */
  fov: number;
  /** 鼠标灵敏度倍率（基础 0.0022 rad/px × 倍率）。 */
  sensitivity: number;
  /** 开镜灵敏度倍率（叠加在 FOV 比例换算之上）。 */
  adsSensitivity: number;
  /** 反转鼠标 Y 轴。 */
  invertY: boolean;
  /** 减少动态效果（影响武器动画、冲刺 FOV、落地镜头与震屏）。 */
  reducedMotion: boolean;
  /** 震屏强度 0–1（0 关闭）。 */
  shakeIntensity: number;
  /** 命中停顿（hit-stop）强度 0–1（0 关闭；减少动态下 ×0.25）。 */
  hitStopScale: number;
  bindings: GameBindingMap;
}

export function defaultGameSettings(): GameSettings {
  return {
    fov: FOV_DEFAULT,
    sensitivity: SENSITIVITY_DEFAULT,
    adsSensitivity: ADS_SENSITIVITY_DEFAULT,
    invertY: false,
    reducedMotion: false,
    shakeIntensity: SHAKE_INTENSITY_DEFAULT,
    hitStopScale: HIT_STOP_SCALE_DEFAULT,
    bindings: defaultGameBindings(),
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function sanitizeKeyCode(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 40) return fallback;
  return trimmed;
}

export function sanitizeGameSettings(raw: unknown): GameSettings {
  const base = defaultGameSettings();
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Partial<GameSettings>;
  const rawBindings =
    input.bindings && typeof input.bindings === 'object' ? input.bindings : {};
  const bindings = { ...base.bindings };
  for (const id of GAME_ACTION_IDS) {
    bindings[id] = sanitizeKeyCode(
      (rawBindings as Partial<Record<GameActionId, unknown>>)[id],
      base.bindings[id],
    );
  }
  return {
    fov: Math.round(clampNumber(input.fov, FOV_MIN, FOV_MAX, base.fov)),
    sensitivity: clampNumber(input.sensitivity, SENSITIVITY_MIN, SENSITIVITY_MAX, base.sensitivity),
    adsSensitivity: clampNumber(
      input.adsSensitivity,
      ADS_SENSITIVITY_MIN,
      ADS_SENSITIVITY_MAX,
      base.adsSensitivity,
    ),
    invertY: typeof input.invertY === 'boolean' ? input.invertY : base.invertY,
    reducedMotion:
      typeof input.reducedMotion === 'boolean' ? input.reducedMotion : base.reducedMotion,
    shakeIntensity: clampNumber(
      input.shakeIntensity,
      0,
      1,
      base.shakeIntensity,
    ),
    hitStopScale: clampNumber(
      input.hitStopScale,
      0,
      1,
      base.hitStopScale,
    ),
    bindings,
  };
}

export function formatBindingKey(code: string): string {
  if (!code) return '未绑定';
  if (code.startsWith('Mouse')) {
    const button = Number(code.slice(5));
    if (button === 0) return '鼠标左键';
    if (button === 1) return '鼠标中键';
    if (button === 2) return '鼠标右键';
    return `鼠标键 ${button}`;
  }
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `小键盘 ${code.slice(6)}`;
  switch (code) {
    case 'Space':
      return '空格';
    case 'ShiftLeft':
      return '左 Shift';
    case 'ShiftRight':
      return '右 Shift';
    case 'ControlLeft':
      return '左 Ctrl';
    case 'ControlRight':
      return '右 Ctrl';
    case 'AltLeft':
      return '左 Alt';
    case 'AltRight':
      return '右 Alt';
    case 'ArrowUp':
      return '↑';
    case 'ArrowDown':
      return '↓';
    case 'ArrowLeft':
      return '←';
    case 'ArrowRight':
      return '→';
    case 'Tab':
      return 'Tab';
    case 'Enter':
      return '回车';
    case 'Backspace':
      return '退格';
    case 'CapsLock':
      return '大写锁定';
    default:
      return code;
  }
}

export type BindingConflict = { action: GameActionId } | null;

export function findBindingConflict(
  bindings: GameBindingMap,
  action: GameActionId,
  code: string,
): BindingConflict {
  for (const id of GAME_ACTION_IDS) {
    if (id === action) continue;
    // 语音 PTT 与游戏动作默认 V 键存在历史共用（RPG 弹种切换不在本表），
    // 但游戏动作与语音键之间仍提示冲突，交由玩家决定。
    if (bindings[id] === code) return { action: id };
  }
  return null;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export type GameSettingsListener = () => void;

function readVoicePttFromStorage(storage: StorageLike | null): {
  pttSpatialKey: string;
  pttSquadKey: string;
} | null {
  try {
    const raw = storage?.getItem(VOICE_SETTINGS_KEY);
    if (!raw) return null;
    const parsed = sanitizeVoiceSettings(JSON.parse(raw));
    return { pttSpatialKey: parsed.pttSpatialKey, pttSquadKey: parsed.pttSquadKey };
  } catch {
    return null;
  }
}

function writeVoicePttToStorage(
  storage: StorageLike | null,
  spatial: string,
  squad: string,
): void {
  try {
    const raw = storage?.getItem(VOICE_SETTINGS_KEY);
    const base = raw ? sanitizeVoiceSettings(JSON.parse(raw)) : {};
    const merged = sanitizeVoiceSettings({
      ...base,
      pttSpatialKey: spatial,
      pttSquadKey: squad,
    });
    storage?.setItem(VOICE_SETTINGS_KEY, JSON.stringify(merged));
  } catch {
    // Storage unavailable: in-memory voice client still receives the event.
  }
}

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export class GameSettingsStore {
  private settings: GameSettings;
  private readonly listeners = new Set<GameSettingsListener>();
  private readonly storage: StorageLike | null;

  constructor(storage: StorageLike | null = safeLocalStorage()) {
    this.storage = storage;
    this.settings = defaultGameSettings();
    try {
      const raw = this.storage?.getItem(GAME_SETTINGS_KEY);
      if (raw) {
        this.settings = sanitizeGameSettings(JSON.parse(raw));
      } else {
        const voicePtt = readVoicePttFromStorage(this.storage);
        if (voicePtt) {
          this.settings = sanitizeGameSettings({
            ...this.settings,
            bindings: {
              ...this.settings.bindings,
              voiceSpatial: voicePtt.pttSpatialKey,
              voiceSquad: voicePtt.pttSquadKey,
            },
          });
        }
      }
    } catch {
      this.settings = defaultGameSettings();
    }
  }

  get = (): GameSettings => this.settings;

  getSnapshot = (): GameSettings => this.settings;

  subscribe = (listener: GameSettingsListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private commit(next: GameSettings, syncPtt: boolean): GameSettings {
    const prev = this.settings;
    this.settings = next;
    try {
      this.storage?.setItem(GAME_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // 存储不可用（隐私模式/配额）时保留内存设置。
    }
    if (syncPtt) {
      const spatialChanged = prev.bindings.voiceSpatial !== next.bindings.voiceSpatial;
      const squadChanged = prev.bindings.voiceSquad !== next.bindings.voiceSquad;
      if (spatialChanged || squadChanged) {
        writeVoicePttToStorage(
          this.storage,
          next.bindings.voiceSpatial,
          next.bindings.voiceSquad,
        );
        try {
          if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent(PTT_KEYS_EVENT, {
                detail: {
                  spatial: next.bindings.voiceSpatial,
                  squad: next.bindings.voiceSquad,
                },
              }),
            );
          }
        } catch {
          // CustomEvent unavailable in tests; active voice client syncs on open.
        }
      }
    }
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // Subscriber errors must not break settings persistence.
      }
    }
    return this.settings;
  }

  update(patch: Partial<Omit<GameSettings, 'bindings'>>): GameSettings {
    return this.commit(
      sanitizeGameSettings({ ...this.settings, ...patch }),
      false,
    );
  }

  /**
   * 绑定一个动作到物理按键/鼠标键。若与其他动作冲突则返回冲突信息且不修改，
   * 调用方可提示玩家并调用 swapBinding 交换。
   */
  setBinding(
    action: GameActionId,
    code: string,
    options: { allowConflict?: boolean } = {},
  ): { ok: boolean; conflict: BindingConflict } {
    if (!GAME_ACTION_IDS.includes(action)) return { ok: false, conflict: null };
    const conflict = findBindingConflict(this.settings.bindings, action, code);
    if (conflict && !options.allowConflict) {
      return { ok: false, conflict };
    }
    const bindings = { ...this.settings.bindings, [action]: code };
    this.commit(sanitizeGameSettings({ ...this.settings, bindings }), true);
    return { ok: true, conflict: null };
  }

  /** 将冲突动作与当前动作交换按键（保留两个动作都可用）。 */
  swapBinding(action: GameActionId, code: string): { ok: boolean; swappedWith?: GameActionId } {
    if (!GAME_ACTION_IDS.includes(action)) return { ok: false };
    const conflict = findBindingConflict(this.settings.bindings, action, code);
    if (!conflict) {
      this.setBinding(action, code, { allowConflict: true });
      return { ok: true };
    }
    const previous = this.settings.bindings[action];
    const bindings = {
      ...this.settings.bindings,
      [action]: code,
      [conflict.action]: previous,
    };
    this.commit(sanitizeGameSettings({ ...this.settings, bindings }), true);
    return { ok: true, swappedWith: conflict.action };
  }

  /** 从语音设置（VoicePanel 写入的 localStorage/状态）同步 PTT 键，不反向写回。 */
  syncVoiceBindings(spatialKey: string, squadKey: string): GameSettings {
    if (!spatialKey || !squadKey) return this.settings;
    if (
      this.settings.bindings.voiceSpatial === spatialKey &&
      this.settings.bindings.voiceSquad === squadKey
    ) {
      return this.settings;
    }
    const bindings = {
      ...this.settings.bindings,
      voiceSpatial: spatialKey,
      voiceSquad: squadKey,
    };
    return this.commit(sanitizeGameSettings({ ...this.settings, bindings }), false);
  }

  resetBindings(): GameSettings {
    return this.commit(
      sanitizeGameSettings({ ...this.settings, bindings: defaultGameBindings() }),
      true,
    );
  }

  resetAll(): GameSettings {
    return this.commit(defaultGameSettings(), true);
  }
}

let singleton: GameSettingsStore | null = null;

export function getGameSettingsStore(): GameSettingsStore {
  if (!singleton) singleton = new GameSettingsStore();
  return singleton;
}

export function getGameSettings(): GameSettings {
  return getGameSettingsStore().getSnapshot();
}

export function subscribeGameSettings(listener: GameSettingsListener): () => void {
  return getGameSettingsStore().subscribe(listener);
}

export function updateGameSettings(patch: Partial<Omit<GameSettings, 'bindings'>>): GameSettings {
  return getGameSettingsStore().update(patch);
}

/** 测试专用：重载单例（会重新读取当前 localStorage）。 */
export function reloadGameSettingsStoreForTests(): void {
  singleton = new GameSettingsStore();
}

export function readVoicePttKeys(storage: StorageLike | null = safeLocalStorage()): {
  pttSpatialKey: string;
  pttSquadKey: string;
} | null {
  return readVoicePttFromStorage(storage);
}
