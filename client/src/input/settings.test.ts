import {
  FOV_DEFAULT,
  FOV_MAX,
  FOV_MIN,
  GAME_ACTIONS,
  GAME_SETTINGS_KEY,
  GameSettingsStore,
  PTT_KEYS_EVENT,
  defaultGameBindings,
  defaultGameSettings,
  findBindingConflict,
  formatBindingKey,
  sanitizeGameSettings,
} from './settings';
import { VOICE_SETTINGS_KEY, sanitizeVoiceSettings } from '../voice/settings';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe('GameSettingsStore', () => {
  it('uses documented defaults and persists every setting', () => {
    const storage = memoryStorage();
    const store = new GameSettingsStore(storage);
    const defaults = store.get();
    expect(defaults.fov).toBe(FOV_DEFAULT);
    expect(defaults.sensitivity).toBe(1);
    expect(defaults.adsSensitivity).toBe(1);
    expect(defaults.invertY).toBe(false);
    expect(defaults.reducedMotion).toBe(false);
    expect(defaults.shakeIntensity).toBe(1);
    expect(defaults.hitStopScale).toBe(1);
    expect(defaults.bindings).toEqual(defaultGameBindings());

    store.update({
      fov: 105,
      sensitivity: 1.6,
      adsSensitivity: 0.8,
      invertY: true,
      reducedMotion: true,
      shakeIntensity: 0.35,
      hitStopScale: 0.5,
    });
    const reloaded = new GameSettingsStore(storage);
    expect(reloaded.get()).toMatchObject({
      fov: 105,
      sensitivity: 1.6,
      adsSensitivity: 0.8,
      invertY: true,
      reducedMotion: true,
      shakeIntensity: 0.35,
      hitStopScale: 0.5,
    });
  });

  it('clamps out-of-range values and sanitizes corrupt storage', () => {
    const sanitized = sanitizeGameSettings({
      fov: 500,
      sensitivity: 99,
      adsSensitivity: -3,
      shakeIntensity: 9,
      hitStopScale: -5,
      bindings: { reload: 123, jump: '' },
    });
    expect(sanitized.fov).toBe(FOV_MAX);
    expect(sanitized.sensitivity).toBe(3);
    expect(sanitized.adsSensitivity).toBe(0.2);
    expect(sanitized.shakeIntensity).toBe(1);
    expect(sanitized.hitStopScale).toBe(0);
    expect(sanitized.bindings.reload).toBe(defaultGameBindings().reload);
    expect(sanitized.bindings.jump).toBe(defaultGameBindings().jump);

    const low = sanitizeGameSettings({ fov: 20 });
    expect(low.fov).toBe(FOV_MIN);
    const storage = memoryStorage();
    storage.setItem(GAME_SETTINGS_KEY, '{not json');
    expect(new GameSettingsStore(storage).get()).toEqual(defaultGameSettings());
  });

  it('detects binding conflicts, blocks them by default, and supports swap / reset', () => {
    const storage = memoryStorage();
    const store = new GameSettingsStore(storage);
    expect(findBindingConflict(store.get().bindings, 'reload', 'KeyQ')).toEqual({
      action: 'switchWeapon',
    });
    const rejected = store.setBinding('reload', 'KeyQ');
    expect(rejected.ok).toBe(false);
    expect(rejected.conflict).toEqual({ action: 'switchWeapon' });
    expect(store.get().bindings.reload).toBe('KeyR');

    const swapped = store.swapBinding('reload', 'KeyQ');
    expect(swapped.ok).toBe(true);
    expect(swapped.swappedWith).toBe('switchWeapon');
    expect(store.get().bindings.reload).toBe('KeyQ');
    expect(store.get().bindings.switchWeapon).toBe('KeyR');
    // 持久化交换结果
    expect(new GameSettingsStore(storage).get().bindings.reload).toBe('KeyQ');

    store.update({ fov: 100, invertY: true });
    store.resetBindings();
    expect(store.get().bindings).toEqual(defaultGameBindings());
    expect(store.get().fov).toBe(100);
    expect(store.get().invertY).toBe(true);

    store.resetAll();
    expect(store.get()).toEqual(defaultGameSettings());
  });

  it('rebinds PTT keys into voice settings storage and notifies listeners', () => {
    const storage = memoryStorage();
    const store = new GameSettingsStore(storage);
    const events: Event[] = [];
    const handler = (ev: Event) => events.push(ev);
    window.addEventListener(PTT_KEYS_EVENT, handler);
    try {
      const changed = store.setBinding('voiceSpatial', 'KeyT');
      expect(changed.ok).toBe(true);
      expect(store.get().bindings.voiceSpatial).toBe('KeyT');
      const voice = sanitizeVoiceSettings(
        JSON.parse(storage.getItem(VOICE_SETTINGS_KEY) ?? '{}'),
      );
      expect(voice.pttSpatialKey).toBe('KeyT');
      expect(voice.pttSquadKey).toBe('KeyB');
      expect(events).toHaveLength(1);

      // 从语音设置同步回游戏设置（不反向写回）
      store.syncVoiceBindings('KeyU', 'KeyI');
      expect(store.get().bindings.voiceSpatial).toBe('KeyU');
      expect(store.get().bindings.voiceSquad).toBe('KeyI');
    } finally {
      window.removeEventListener(PTT_KEYS_EVENT, handler);
    }
  });

  it('notifies subscribers on changes and stops after unsubscribe', () => {
    const store = new GameSettingsStore(memoryStorage());
    let count = 0;
    const unsubscribe = store.subscribe(() => {
      count += 1;
    });
    store.update({ fov: 95 });
    expect(count).toBe(1);
    unsubscribe();
    store.update({ fov: 96 });
    expect(count).toBe(1);
  });

  it('covers rebindable actions including movement, combat, abilities and voice PTT', () => {
    const ids = GAME_ACTIONS.map((a) => a.id);
    for (const required of [
      'moveForward',
      'fire',
      'reload',
      'switchWeapon',
      'interact',
      'gadget',
      'voiceSpatial',
      'voiceSquad',
    ]) {
      expect(ids).toContain(required);
    }
    expect(formatBindingKey('Mouse0')).toBe('鼠标左键');
    expect(formatBindingKey('KeyR')).toBe('R');
    expect(formatBindingKey('Space')).toBe('空格');
  });
});
