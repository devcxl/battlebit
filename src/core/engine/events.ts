/**
 * 类型化事件总线（最小实现）。
 * 供跨模块解耦通信（击杀/伤害/占点事件），不做中间件/优先级扩展。
 */

type Listener<T> = (payload: T) => void;

export class EventBus {
  private listeners = new Map<string, Set<Listener<any>>>();

  on<T>(event: string, listener: Listener<T>): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(listener);
  }

  off<T>(event: string, listener: Listener<T>): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit<T>(event: string, payload: T): void {
    const ls = this.listeners.get(event);
    if (!ls) return;
    for (const fn of ls) {
      fn(payload);
    }
  }

  removeAll(): void {
    this.listeners.clear();
  }
}
