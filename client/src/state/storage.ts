/**
 * 客户端持久化 key 的唯一注册表。
 * 各设置/进度模块只从这里引用 key，保持既有 key 字符串不变以兼容已有本地存储；
 * 模块自身继续导出原常量（如 GAME_SETTINGS_KEY）供调用方与测试使用。
 */
export const STORAGE_KEYS = {
  authSessionHint: 'battlebit.auth.hasSession',
  gameSettings: 'battlebit.game.settings.v1',
  audioSettings: 'battlebit.audio.settings.v1',
  voiceSettings: 'battlebit.voice.settings.v1',
  quality: 'battlebit.quality',
  loadout: 'battlebit.loadout.v1',
  onboarding: 'battlebit.onboarding.v1',
  markerShortcut: 'bb_marker_shortcut',
} as const;

export type StorageKeyName = keyof typeof STORAGE_KEYS;

/** 安全获取浏览器 localStorage；SSR/隐私模式/禁用存储时返回 null。 */
export function getBrowserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
