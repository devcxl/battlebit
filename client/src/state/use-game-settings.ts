import { useSyncExternalStore } from 'react';
import { getGameSettings, subscribeGameSettings, type GameSettings } from '../input/settings';

/**
 * React 读取游戏设置的统一入口（FOV/灵敏度/减少动态/按键绑定）。
 * 设置写入仍走 GameSettingsStore（battlebit.game.settings.v1），订阅只在设置变化时触发，
 * 与 10Hz 调试/世界快照无关。
 */
export function useGameSettings(): GameSettings {
  return useSyncExternalStore(subscribeGameSettings, getGameSettings, getGameSettings);
}
