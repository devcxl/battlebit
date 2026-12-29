import { describe, expect, it } from 'vitest';
import { STORAGE_KEYS, getBrowserStorage } from './storage';
import { AUTH_SESSION_HINT_KEY } from '../auth/api';
import { GAME_SETTINGS_KEY } from '../input/settings';
import { AUDIO_SETTINGS_KEY } from '../audio/settings';
import { VOICE_SETTINGS_KEY } from '../voice/settings';
import { QUALITY_STORAGE_KEY } from '../render/quality';
import { LOADOUT_STORAGE_KEY } from '../classes/loadout';
import { ONBOARDING_STORAGE_KEY } from '../ui/onboarding-model';
import { MARKER_SHORTCUT_STORAGE_KEY } from '../ui/social-model';

describe('storage key registry', () => {
  it('keeps existing localStorage key strings for backward compatibility', () => {
    expect(STORAGE_KEYS).toEqual({
      authSessionHint: 'battlebit.auth.hasSession',
      gameSettings: 'battlebit.game.settings.v1',
      audioSettings: 'battlebit.audio.settings.v1',
      voiceSettings: 'battlebit.voice.settings.v1',
      quality: 'battlebit.quality',
      loadout: 'battlebit.loadout.v1',
      onboarding: 'battlebit.onboarding.v1',
      markerShortcut: 'bb_marker_shortcut',
    });
  });

  it('module constants resolve to the same shared keys', () => {
    expect(AUTH_SESSION_HINT_KEY).toBe(STORAGE_KEYS.authSessionHint);
    expect(GAME_SETTINGS_KEY).toBe(STORAGE_KEYS.gameSettings);
    expect(AUDIO_SETTINGS_KEY).toBe(STORAGE_KEYS.audioSettings);
    expect(VOICE_SETTINGS_KEY).toBe(STORAGE_KEYS.voiceSettings);
    expect(QUALITY_STORAGE_KEY).toBe(STORAGE_KEYS.quality);
    expect(LOADOUT_STORAGE_KEY).toBe(STORAGE_KEYS.loadout);
    expect(ONBOARDING_STORAGE_KEY).toBe(STORAGE_KEYS.onboarding);
    expect(MARKER_SHORTCUT_STORAGE_KEY).toBe(STORAGE_KEYS.markerShortcut);
  });

  it('has no duplicate keys and survives missing/blocked localStorage', () => {
    const values = Object.values(STORAGE_KEYS);
    expect(new Set(values).size).toBe(values.length);
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('storage disabled');
        },
      });
      expect(getBrowserStorage()).toBeNull();
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
