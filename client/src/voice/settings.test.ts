import {
  VOICE_BITRATE_MAX,
  VOICE_BITRATE_MIN,
  VoiceSettingsStore,
  defaultVoiceSettings,
  sanitizeVoiceSettings,
} from './settings';

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    map,
  };
}

describe('VoiceSettingsStore', () => {
  it('uses spec defaults including PTT V/B and bitrate 24-32k', () => {
    const store = new VoiceSettingsStore(fakeStorage());
    const settings = store.get();
    expect(settings).toMatchObject({
      enabled: true,
      rnnoiseEnabled: true,
      pttSpatialKey: 'KeyV',
      pttSquadKey: 'KeyB',
      agc: true,
      masterVolume: 1,
      spatialVolume: 1,
      squadVolume: 1,
      mutedPlayers: [],
    });
    expect(settings.bitrate).toBeGreaterThanOrEqual(VOICE_BITRATE_MIN);
    expect(settings.bitrate).toBeLessThanOrEqual(VOICE_BITRATE_MAX);
  });

  it('clamps bitrate and volumes and persists across instances', () => {
    const storage = fakeStorage();
    const store = new VoiceSettingsStore(storage);
    store.update({ bitrate: 10000, masterVolume: 9, inputGain: -1, pttSpatialKey: 'KeyT' });
    expect(store.get().bitrate).toBe(VOICE_BITRATE_MIN);
    expect(store.get().masterVolume).toBe(2);
    expect(store.get().inputGain).toBe(0);
    expect(store.get().pttSpatialKey).toBe('KeyT');

    store.update({ bitrate: 96000 });
    expect(store.get().bitrate).toBe(VOICE_BITRATE_MAX);

    const restored = new VoiceSettingsStore(storage);
    expect(restored.get().bitrate).toBe(VOICE_BITRATE_MAX);
    expect(restored.get().masterVolume).toBe(2);
    expect(restored.get().inputGain).toBe(0);
  });

  it('persists per-player mute list locally', () => {
    const storage = fakeStorage();
    const store = new VoiceSettingsStore(storage);
    expect(store.isPlayerMuted('42')).toBe(false);
    store.setPlayerMuted(42, true);
    expect(store.isPlayerMuted(42)).toBe(true);
    expect(store.isPlayerMuted('42')).toBe(true);
    const restored = new VoiceSettingsStore(storage);
    expect(restored.isPlayerMuted('42')).toBe(true);
    restored.setPlayerMuted('42', false);
    expect(restored.isPlayerMuted('42')).toBe(false);
  });

  it('falls back to defaults on corrupt storage or missing storage', () => {
    const storage = fakeStorage();
    storage.map.set('battlebit.voice.settings.v1', '{not json');
    expect(new VoiceSettingsStore(storage).get()).toEqual(defaultVoiceSettings());
    expect(new VoiceSettingsStore(null).get()).toEqual(defaultVoiceSettings());
  });

  it('sanitizes malformed partial settings', () => {
    const sanitized = sanitizeVoiceSettings({
      rnnoiseEnabled: 'yes',
      bitrate: 'abc',
      mutedPlayers: ['1', 2, 1, null],
    });
    expect(sanitized.rnnoiseEnabled).toBe(true);
    expect(sanitized.bitrate).toBe(defaultVoiceSettings().bitrate);
    expect(sanitized.mutedPlayers).toEqual(['1', '2']);
  });
});
