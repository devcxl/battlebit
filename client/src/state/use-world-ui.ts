import type { WorldUiState } from '../render/world-renderer';
import { useWorldStoreSelector } from './use-world-store';
import type { WorldStore } from './world-store';

/**
 * 大厅/全局 UI 的世界状态选择器：
 * - 调试面板关闭时只订阅 status/error 摘要字符串与质量提示，不接收 10Hz stats/破坏汇总，
 *   避免无调试面板时整树随渲染统计刷新。
 * - 调试面板开启时（?debug=1 / F3）才订阅完整 WorldUiState 供世界调试面板使用。
 */
export function selectWorldSummaryKey(snapshot: WorldUiState): string {
  return snapshot.status === 'error' ? `error:${snapshot.error ?? ''}` : snapshot.status;
}

export interface WorldUiSnapshot {
  world: WorldUiState | null;
  worldStatus: 'loading' | 'ready' | 'error';
  worldError: string | null;
  qualityNotice: WorldUiState['qualityNotice'];
}

export function useWorldUiSnapshot(
  store: WorldStore<WorldUiState>,
  debugVisible: boolean,
): WorldUiSnapshot {
  const world = useWorldStoreSelector(store, (snapshot) => (debugVisible ? snapshot : null));
  const worldSummaryKey = useWorldStoreSelector(store, selectWorldSummaryKey);
  const qualityNotice = useWorldStoreSelector(store, (snapshot) => snapshot.qualityNotice);
  const worldStatus: 'loading' | 'ready' | 'error' =
    world?.status ??
    (worldSummaryKey.startsWith('error:')
      ? 'error'
      : (worldSummaryKey as 'loading' | 'ready'));
  const worldError =
    world?.error ??
    (worldSummaryKey.startsWith('error:') ? worldSummaryKey.slice('error:'.length) : null);
  return { world, worldStatus, worldError, qualityNotice };
}
