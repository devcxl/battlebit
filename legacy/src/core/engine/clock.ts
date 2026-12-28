/**
 * Fixed timestep 累加器（技术方案 §5）。
 *
 * 逻辑以固定 1/60s 步长推进，与渲染帧率解耦：
 * `update()` 将真实耗时（毫秒）累加到 accumulator，整步消费并返回应执行的 tick 数。
 * 单帧 delta 钳制在 MAX_FRAME_DELTA 内，防止"死亡螺旋"。
 */

/** 固定逻辑步长（秒）：60Hz */
export const FIXED_STEP = 1 / 60;

/** 单帧可消费的最大累计时长（秒）：超长帧按 0.25s 处理，避免追帧雪崩 */
export const MAX_FRAME_DELTA = 0.25;

/** 时钟驱动：返回当前时间（毫秒）。注入模拟时钟可实现确定性测试。 */
export interface ClockDriver {
  now(): number;
}

/** 基于 performance.now 的默认驱动（浏览器 / Node 均可用） */
export const performanceDriver: ClockDriver = { now: () => performance.now() };

export class FixedTimestepClock {
  private accumulator = 0;
  /** null 表示尚未建立时间基线（首帧只记基线，不产生 tick） */
  private last: number | null = null;

  constructor(
    private readonly step: number = FIXED_STEP,
    private readonly driver: ClockDriver = performanceDriver,
  ) {}

  /**
   * 推进时钟到当前（或指定）时间，返回本次应执行的逻辑 tick 数。
   * @param now 可选：显式时间（毫秒），缺省用驱动时钟
   */
  update(now?: number): number {
    const t = now ?? this.driver.now();
    if (this.last === null) {
      this.last = t;
      return 0;
    }
    const delta = Math.min((t - this.last) / 1000, MAX_FRAME_DELTA);
    this.last = t;
    this.accumulator += delta;

    let ticks = 0;
    while (this.accumulator >= this.step) {
      this.accumulator -= this.step;
      ticks += 1;
    }
    return ticks;
  }

  /** 重置累加器与时间基线（start/restart 时调用，丢弃未消费时间） */
  reset(): void {
    this.accumulator = 0;
    this.last = null;
  }
}
