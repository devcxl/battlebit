/**
 * 固定步长逻辑调度累加器（#165）。
 *
 * 渲染/主线程卡顿造成定时器延迟时，按经过的真实时间补偿逻辑步数，
 * 保证 60Hz 输入/预测/网络节奏；单次最多追赶 maxCatchUpSteps 步并丢弃多余
 * 积压，避免死亡螺旋或长时间后台切回后的突发输入洪峰。
 */
export interface FixedStepOptions {
  stepMs?: number;
  maxCatchUpSteps?: number;
  /** 单次回调最多累计的真实时间（毫秒）；超出部分丢弃并计入 droppedMs。 */
  maxElapsedMs?: number;
}

export interface FixedStepStats {
  totalSteps: number;
  catchUpCallbacks: number;
  catchUpSteps: number;
  droppedMs: number;
  maxSingleAdvanceSteps: number;
  pendingMs: number;
}

export const LOGIC_STEP_MS = 1000 / 60;

export class FixedStepAccumulator {
  readonly stepMs: number;
  readonly maxCatchUpSteps: number;
  readonly maxElapsedMs: number;
  private lastMs: number | null = null;
  private accumulator = 0;
  private stats: FixedStepStats = {
    totalSteps: 0,
    catchUpCallbacks: 0,
    catchUpSteps: 0,
    droppedMs: 0,
    maxSingleAdvanceSteps: 0,
    pendingMs: 0,
  };

  constructor(options: FixedStepOptions = {}) {
    this.stepMs = Math.max(1, options.stepMs ?? LOGIC_STEP_MS);
    this.maxCatchUpSteps = Math.max(1, Math.floor(options.maxCatchUpSteps ?? 4));
    this.maxElapsedMs = Math.max(this.stepMs, options.maxElapsedMs ?? 250);
  }

  reset(nowMs?: number): void {
    this.lastMs = nowMs ?? null;
    this.accumulator = 0;
    this.stats = {
      totalSteps: 0,
      catchUpCallbacks: 0,
      catchUpSteps: 0,
      droppedMs: 0,
      maxSingleAdvanceSteps: 0,
      pendingMs: 0,
    };
  }

  /** 返回本次调用应执行的逻辑步数（0..maxCatchUpSteps）。 */
  advance(nowMs: number): number {
    if (this.lastMs === null) {
      this.lastMs = nowMs;
      return 0;
    }
    let elapsed = nowMs - this.lastMs;
    this.lastMs = nowMs;
    if (!Number.isFinite(elapsed) || elapsed < 0) elapsed = 0;
    if (elapsed > this.maxElapsedMs) {
      this.stats.droppedMs += elapsed - this.maxElapsedMs;
      elapsed = this.maxElapsedMs;
    }
    this.accumulator += elapsed;
    let steps = 0;
    while (this.accumulator + 1e-6 >= this.stepMs && steps < this.maxCatchUpSteps) {
      this.accumulator -= this.stepMs;
      steps += 1;
    }
    if (this.accumulator + 1e-6 >= this.stepMs) {
      // 超过单次追赶上限：丢弃多余积压，回到固定步长节奏。
      this.stats.droppedMs += this.accumulator;
      this.accumulator = 0;
    }
    if (this.accumulator < 0) this.accumulator = 0;
    if (steps > 1) {
      this.stats.catchUpCallbacks += 1;
      this.stats.catchUpSteps += steps - 1;
    }
    if (steps > this.stats.maxSingleAdvanceSteps) this.stats.maxSingleAdvanceSteps = steps;
    this.stats.totalSteps += steps;
    this.stats.pendingMs = this.accumulator;
    return steps;
  }

  getStats(): FixedStepStats {
    return { ...this.stats, pendingMs: this.accumulator };
  }
}
