/**
 * 高频世界数据与 React 状态树之间的节流订阅层。
 *
 * - Three.js / 网络层通过 `update()` 以帧率/高频写入最新快照（存于 latest，不触发 React 渲染）。
 * - UI（React）通过 `subscribe()` + `useSyncExternalStore` 只接收默认 10Hz（100ms）节流后的发布快照。
 * - 节流 interval 可配置，便于测试与后续调整；fake timers 可直接验证发布频率。
 */
export type StoreListener = () => void;

export interface WorldStoreOptions {
  /** 发布间隔，默认 100ms（10Hz）。 */
  intervalMs?: number;
}

export const DEFAULT_UI_PUBLISH_HZ = 10;
export const DEFAULT_UI_PUBLISH_INTERVAL_MS = 1000 / DEFAULT_UI_PUBLISH_HZ;

export class WorldStore<T> {
  private latest: T;
  private published: T;
  private readonly listeners = new Set<StoreListener>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  readonly intervalMs: number;
  /** 实际通知订阅者的次数（测试/调试断言用）。 */
  publishCount = 0;

  constructor(initial: T, options: WorldStoreOptions = {}) {
    this.latest = initial;
    this.published = initial;
    const interval = options.intervalMs ?? DEFAULT_UI_PUBLISH_INTERVAL_MS;
    if (!Number.isFinite(interval) || interval <= 0) {
      throw new Error(`WorldStore intervalMs 必须为正数，收到 ${String(interval)}`);
    }
    this.intervalMs = interval;
  }

  /** 供 Three.js/高频层读取最新数据，不用于 React 渲染。 */
  getLatest = (): T => this.latest;

  /** 供 React useSyncExternalStore 使用的稳定快照（每次发布才变化）。 */
  getSnapshot = (): T => this.published;

  subscribe = (listener: StoreListener): (() => void) => {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * 写入高频最新数据。不会立即通知 UI；
   * 若当前没有待发布定时器，则安排 intervalMs 后发布最新值（尾沿节流，10Hz）。
   */
  update(next: T): void {
    if (this.disposed) return;
    this.latest = next;
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.intervalMs);
  }

  /** 立即发布 latest（用于进入就绪/错误等低频状态，或测试手动 flush）。 */
  flushNow(): void {
    if (this.disposed) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.flush();
  }

  private flush(): void {
    if (this.disposed) return;
    if (this.published === this.latest) return;
    this.published = this.latest;
    this.publishCount += 1;
    for (const listener of Array.from(this.listeners)) listener();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }
}
