import { useRef, useSyncExternalStore } from 'react';
import type { WorldStore } from './world-store';

/** React 只订阅节流后的低频率快照，不接触高频 latest。 */
export function useWorldStore<T>(store: WorldStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * 细粒度选择器订阅：只有选中的切片变化（按 isEqual，默认 Object.is）才触发重渲染。
 * 例如大厅只订阅渲染状态字符串，避免 10Hz stats/破坏汇总导致整树刷新。
 */
export function useWorldStoreSelector<T, S>(
  store: WorldStore<T>,
  selector: (snapshot: T) => S,
  isEqual: (a: S, b: S) => boolean = Object.is,
): S {
  const cache = useRef<{ value: S; initialized: boolean }>({ value: undefined as S, initialized: false });
  const getSnapshot = (): S => {
    const next = selector(store.getSnapshot());
    if (cache.current.initialized && isEqual(cache.current.value, next)) {
      return cache.current.value;
    }
    cache.current = { value: next, initialized: true };
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
