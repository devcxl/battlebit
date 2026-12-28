import { useSyncExternalStore } from 'react';
import type { WorldStore } from './world-store';

/** React 只订阅节流后的低频率快照，不接触高频 latest。 */
export function useWorldStore<T>(store: WorldStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
