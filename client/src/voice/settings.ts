import { STORAGE_KEYS } from '../state/storage';

export interface VoiceSettings {
  enabled: boolean;
  rnnoiseEnabled: boolean;
  bitrate: number;
  inputDeviceId: string;
  inputGain: number;
  agc: boolean;
  pttSpatialKey: string;
  pttSquadKey: string;
  masterVolume: number;
  spatialVolume: number;
  squadVolume: number;
  mutedPlayers: string[];
}

export const VOICE_SETTINGS_KEY = STORAGE_KEYS.voiceSettings;
export const VOICE_BITRATE_MIN = 24000;
export const VOICE_BITRATE_MAX = 32000;

export function defaultVoiceSettings(): VoiceSettings {
  return {
    enabled: true,
    rnnoiseEnabled: true,
    bitrate: 28000,
    inputDeviceId: '',
    inputGain: 1,
    agc: true,
    pttSpatialKey: 'KeyV',
    pttSquadKey: 'KeyB',
    masterVolume: 1,
    spatialVolume: 1,
    squadVolume: 1,
    mutedPlayers: [],
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function sanitizeVoiceSettings(raw: unknown): VoiceSettings {
  const base = defaultVoiceSettings();
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Partial<VoiceSettings>;
  const bitrate = clampNumber(input.bitrate, VOICE_BITRATE_MIN, VOICE_BITRATE_MAX, base.bitrate);
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : base.enabled,
    rnnoiseEnabled:
      typeof input.rnnoiseEnabled === 'boolean' ? input.rnnoiseEnabled : base.rnnoiseEnabled,
    bitrate: Math.round(bitrate),
    inputDeviceId: typeof input.inputDeviceId === 'string' ? input.inputDeviceId : base.inputDeviceId,
    inputGain: clampNumber(input.inputGain, 0, 3, base.inputGain),
    agc: typeof input.agc === 'boolean' ? input.agc : base.agc,
    pttSpatialKey:
      typeof input.pttSpatialKey === 'string' && input.pttSpatialKey
        ? input.pttSpatialKey
        : base.pttSpatialKey,
    pttSquadKey:
      typeof input.pttSquadKey === 'string' && input.pttSquadKey
        ? input.pttSquadKey
        : base.pttSquadKey,
    masterVolume: clampNumber(input.masterVolume, 0, 2, base.masterVolume),
    spatialVolume: clampNumber(input.spatialVolume, 0, 2, base.spatialVolume),
    squadVolume: clampNumber(input.squadVolume, 0, 2, base.squadVolume),
    mutedPlayers: Array.isArray(input.mutedPlayers)
      ? Array.from(
          new Set(
            input.mutedPlayers.filter(
              (id): id is string => typeof id === 'string' || typeof id === 'number',
            ).map(String),
          ),
        )
      : base.mutedPlayers,
  };
}

export class VoiceSettingsStore {
  private settings: VoiceSettings;

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeLocalStorage()) {
    this.settings = defaultVoiceSettings();
    try {
      const raw = this.storage?.getItem(VOICE_SETTINGS_KEY);
      if (raw) this.settings = sanitizeVoiceSettings(JSON.parse(raw));
    } catch {
      this.settings = defaultVoiceSettings();
    }
  }

  get(): VoiceSettings {
    return { ...this.settings, mutedPlayers: [...this.settings.mutedPlayers] };
  }

  update(patch: Partial<VoiceSettings>): VoiceSettings {
    this.settings = sanitizeVoiceSettings({ ...this.settings, ...patch });
    try {
      this.storage?.setItem(VOICE_SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Storage may be unavailable (private mode / quota); keep in-memory settings.
    }
    return this.get();
  }

  isPlayerMuted(playerId: string | number): boolean {
    return this.settings.mutedPlayers.includes(String(playerId));
  }

  setPlayerMuted(playerId: string | number, muted: boolean): VoiceSettings {
    const id = String(playerId);
    const set = new Set(this.settings.mutedPlayers);
    if (muted) set.add(id);
    else set.delete(id);
    return this.update({ mutedPlayers: Array.from(set) });
  }
}

function safeLocalStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
