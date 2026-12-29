import { act, fireEvent, render, screen } from '@testing-library/react';
import { GameSettingsPanel } from './GameSettingsPanel';
import {
  GAME_SETTINGS_KEY,
  defaultGameBindings,
  defaultGameSettings,
  getGameSettingsStore,
  reloadGameSettingsStoreForTests,
} from '../input/settings';
import { VOICE_SETTINGS_KEY, sanitizeVoiceSettings } from '../voice/settings';

function stubStorage() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => map.clear(),
  };
  vi.stubGlobal('localStorage', storage);
  return storage;
}

describe('GameSettingsPanel (#153)', () => {
  beforeEach(() => {
    stubStorage();
    reloadGameSettingsStoreForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    reloadGameSettingsStoreForTests();
  });

  it('shows player-facing controls and persists FOV/sensitivity/ADS/invert/reduced motion/shake', () => {
    const storage = stubStorage();
    reloadGameSettingsStoreForTests();
    render(<GameSettingsPanel active />);
    expect(screen.getByTestId('settings-game-panel')).toBeInTheDocument();
    expect(screen.getByTestId('settings-fov')).toHaveValue('90');
    expect(screen.getByText(/视野 FOV（水平 80–110°，当前 90°）/)).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('settings-fov'), { target: { value: '105' } });
    fireEvent.change(screen.getByTestId('settings-sensitivity'), { target: { value: '1.5' } });
    fireEvent.change(screen.getByTestId('settings-ads-sensitivity'), {
      target: { value: '0.8' },
    });
    fireEvent.click(screen.getByTestId('settings-invert-y'));
    fireEvent.click(screen.getByTestId('settings-reduced-motion'));
    fireEvent.change(screen.getByTestId('settings-shake-intensity'), { target: { value: '0.4' } });
    fireEvent.change(screen.getByTestId('settings-hit-stop-scale'), { target: { value: '0.5' } });

    const stored = JSON.parse(storage.getItem(GAME_SETTINGS_KEY) ?? '{}');
    expect(stored).toMatchObject({
      fov: 105,
      sensitivity: 1.5,
      adsSensitivity: 0.8,
      invertY: true,
      reducedMotion: true,
      shakeIntensity: 0.4,
      hitStopScale: 0.5,
    });
    // 设置变更即时反映在 store（GameSession/WorldRenderer 每帧/事件读取）。
    expect(getGameSettingsStore().get().fov).toBe(105);
    expect(screen.getByText(/当前 105°/)).toBeInTheDocument();

    // 卸载后重新从 localStorage 读取仍保持设置。
    reloadGameSettingsStoreForTests();
    expect(getGameSettingsStore().get()).toMatchObject({
      fov: 105,
      sensitivity: 1.5,
      invertY: true,
      reducedMotion: true,
    });
  });

  it('rebinds a key by capturing the next input, rejects conflicts with swap, and resets defaults', () => {
    const storage = stubStorage();
    reloadGameSettingsStoreForTests();
    render(<GameSettingsPanel active />);

    fireEvent.click(screen.getByTestId('binding-reload'));
    expect(screen.getByTestId('binding-reload')).toHaveTextContent('按下新按键');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', bubbles: true }));
    });
    expect(getGameSettingsStore().get().bindings.reload).toBe('KeyT');
    expect(screen.getByTestId('binding-reload')).toHaveTextContent('T');
    expect(screen.getByTestId('settings-game-notice')).toHaveTextContent('已绑定到 T');
    // 动态按键说明同步更新
    expect(screen.getByTestId('key-help')).toHaveTextContent('T');

    // 冲突：把切枪绑到 W（前进已占用）→ 提示并提供交换。
    fireEvent.click(screen.getByTestId('binding-switchWeapon'));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
    });
    expect(screen.getByTestId('binding-conflict')).toHaveTextContent('已用于「前进」');
    expect(getGameSettingsStore().get().bindings.switchWeapon).toBe('KeyQ');
    fireEvent.click(screen.getByTestId('binding-swap'));
    expect(getGameSettingsStore().get().bindings.switchWeapon).toBe('KeyW');
    expect(getGameSettingsStore().get().bindings.moveForward).toBe('KeyQ');
    expect(screen.getByTestId('settings-game-notice')).toHaveTextContent('已交换');

    // Esc 取消捕获
    fireEvent.click(screen.getByTestId('binding-interact'));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    });
    expect(getGameSettingsStore().get().bindings.interact).toBe('KeyE');

    // 重置按键
    fireEvent.click(screen.getByTestId('reset-bindings'));
    expect(getGameSettingsStore().get().bindings).toEqual(defaultGameBindings());
    expect(screen.getByTestId('settings-game-notice')).toHaveTextContent('已恢复默认按键');

    // 修改其它设置后全部重置
    fireEvent.change(screen.getByTestId('settings-fov'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('reset-all-settings'));
    expect(getGameSettingsStore().get()).toEqual(defaultGameSettings());
    expect(JSON.parse(storage.getItem(GAME_SETTINGS_KEY) ?? '{}').fov).toBe(90);
  });

  it('supports mouse binding capture and syncs PTT keys into voice settings', () => {
    const storage = stubStorage();
    reloadGameSettingsStoreForTests();
    render(<GameSettingsPanel active />);

    fireEvent.click(screen.getByTestId('binding-fire'));
    act(() => {
      window.dispatchEvent(new MouseEvent('mousedown', { button: 1, bubbles: true }));
    });
    expect(getGameSettingsStore().get().bindings.fire).toBe('Mouse1');
    expect(screen.getByTestId('binding-fire')).toHaveTextContent('鼠标中键');

    fireEvent.click(screen.getByTestId('binding-voiceSpatial'));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', bubbles: true }));
    });
    expect(getGameSettingsStore().get().bindings.voiceSpatial).toBe('KeyT');
    const voice = sanitizeVoiceSettings(
      JSON.parse(storage.getItem(VOICE_SETTINGS_KEY) ?? '{}'),
    );
    expect(voice.pttSpatialKey).toBe('KeyT');
  });
});
