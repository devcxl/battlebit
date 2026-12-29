/**
 * 运行时音频设置（#169）：Master / SFX / UI / Voice / Ambience 音量滑条
 * 0..1 以 gain²→dB 映射，0 为静音，持久化到 localStorage。
 * 只保存滑条值（不是线性增益或 dB），避免读写时因换算舍入漂移。
 */

import { STORAGE_KEYS } from '../state/storage';

export const AUDIO_SETTINGS_KEY = STORAGE_KEYS.audioSettings;

export type AudioBus = 'master' | 'sfx' | 'ui' | 'voice' | 'ambience';

export const AUDIO_BUSES: readonly AudioBus[] = ['master', 'sfx', 'ui', 'voice', 'ambience'];

export interface AudioRuntimeSettings {
  master: number;
  sfx: number;
  ui: number;
  voice: number;
  ambience: number;
  muted: boolean;
}

export function defaultAudioSettings(): AudioRuntimeSettings {
  return { master: 1, sfx: 1, ui: 1, voice: 1, ambience: 1, muted: false };
}

function clamp01(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

export function sanitizeAudioSettings(raw: unknown): AudioRuntimeSettings {
  const base = defaultAudioSettings();
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Partial<Record<keyof AudioRuntimeSettings, unknown>>;
  return {
    master: clamp01(input.master, base.master),
    sfx: clamp01(input.sfx, base.sfx),
    ui: clamp01(input.ui, base.ui),
    voice: clamp01(input.voice, base.voice),
    ambience: clamp01(input.ambience, base.ambience),
    muted: typeof input.muted === 'boolean' ? input.muted : base.muted,
  };
}

/** 滑条 0..1 → 线性增益（gain²）。0 返回 0，由调用方/总线静音。 */
export function sliderToGain(slider: number): number {
  const s = Number.isFinite(slider) ? Math.min(1, Math.max(0, slider)) : 0;
  return s <= 0 ? 0 : s * s;
}

/** 线性增益 → dB；0/非正返回 null（表示静音，避免 -Infinity JSON 序列化问题）。 */
export function gainToDb(gain: number): number | null {
  if (!Number.isFinite(gain) || gain <= 0) return null;
  return 20 * Math.log10(gain);
}

export function dbToGain(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.pow(10, db / 20);
}

export function sliderToDb(slider: number): number | null {
  return gainToDb(sliderToGain(slider));
}

export class AudioSettingsStore {
  private settings: AudioRuntimeSettings;

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeLocalStorage(),
  ) {
    this.settings = defaultAudioSettings();
    try {
      const raw = this.storage?.getItem(AUDIO_SETTINGS_KEY);
      if (raw) this.settings = sanitizeAudioSettings(JSON.parse(raw));
    } catch {
      this.settings = defaultAudioSettings();
    }
  }

  get(): AudioRuntimeSettings {
    return { ...this.settings };
  }

  update(patch: Partial<AudioRuntimeSettings>): AudioRuntimeSettings {
    this.settings = sanitizeAudioSettings({ ...this.settings, ...patch });
    try {
      this.storage?.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Storage unavailable (private mode / quota); keep in-memory values.
    }
    return this.get();
  }

  reset(): AudioRuntimeSettings {
    return this.update(defaultAudioSettings());
  }
}

function safeLocalStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
