/**
 * GameCore 生命周期与主循环。
 *
 * 持有 fixed timestep 时钟 + 事件总线，提供 start/stop/restart。
 * 逻辑层纯 TS，不依赖 React / Three.js（headless 可测）。
 * 后续任务在此聚合 world/entities/combat/ai/capture/match。
 */

import { FixedTimestepClock } from './clock';
import { EventBus } from './events';

export class GameCore {
  readonly clock = new FixedTimestepClock();
  readonly events = new EventBus();

  private running = false;
  private rafId = 0;

  /** 装配后调用的 tick 回调（后续任务注入 entity/match step） */
  onTick: ((dt: number) => void) | null = null;

  /** 装配后调用的每帧渲染回调 */
  onRender: (() => void) | null = null;

  start(): void {
    if (this.running) return;
    this.running = true;

    const loop = () => {
      if (!this.running) return;
      const ticks = this.clock.update();
      for (let i = 0; i < ticks; i++) {
        this.onTick?.(1 / 60);
      }
      this.onRender?.();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  /** restart 前需先 start（stop 后调用 start 即重启） */
  restart(): void {
    this.stop();
    this.clock.reset();
    this.start();
  }

  get isRunning(): boolean {
    return this.running;
  }

  dispose(): void {
    this.stop();
    this.events.removeAll();
  }
}
