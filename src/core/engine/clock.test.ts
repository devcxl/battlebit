import { describe, expect, it } from 'vitest';
import {
  FixedTimestepClock,
  FIXED_STEP,
  MAX_FRAME_DELTA,
  type ClockDriver,
} from './clock';

/** 可手动推进的模拟时钟驱动（毫秒），用于确定性测试 */
class FakeClock implements ClockDriver {
  private t = 0;

  now(): number {
    return this.t;
  }

  advance(ms: number): void {
    this.t += ms;
  }
}

function createClock(): { driver: FakeClock; clock: FixedTimestepClock } {
  const driver = new FakeClock();
  const clock = new FixedTimestepClock(FIXED_STEP, driver);
  return { driver, clock };
}

describe('FixedTimestepClock（fixed timestep 累加器）', () => {
  it('模拟时钟分帧推进 1 秒恰好执行 60 次逻辑 tick（每帧 ≤250ms 防死亡螺旋）', () => {
    const { driver, clock } = createClock();
    clock.update();
    let total = 0;
    for (let i = 0; i < 4; i++) {
      driver.advance(250);
      total += clock.update();
    }
    expect(total).toBe(60);
  });

  it('多帧累加：10 帧 × 100ms 累计恰好 60 次 tick', () => {
    const { driver, clock } = createClock();
    clock.update();
    let total = 0;
    for (let i = 0; i < 10; i++) {
      driver.advance(100);
      total += clock.update();
    }
    expect(total).toBe(60);
  });

  it('单帧小于 STEP 时不产生 tick', () => {
    const { driver, clock } = createClock();
    clock.update();
    driver.advance(16); // 16ms < 1/60s
    expect(clock.update()).toBe(0);
  });

  it('单帧超过 MAX_FRAME_DELTA 时按钳制上限消费，防死亡螺旋', () => {
    const { driver, clock } = createClock();
    clock.update();
    driver.advance(10_000); // 10s，应被钳制为 0.25s
    expect(clock.update()).toBe(15); // 0.25s / (1/60)s
  });

  it('未消费的剩余时间累积到下一帧（1s 分帧推进仍为 60 tick）', () => {
    const { driver, clock } = createClock();
    clock.update();
    let total = 0;
    // 4×225ms + 1×100ms = 1000ms，每帧 ≤250ms，不触发死亡螺旋钳制
    for (const ms of [225, 225, 225, 225, 100]) {
      driver.advance(ms);
      total += clock.update();
    }
    expect(total).toBe(60);
  });

  it('reset 后重新建立基线，丢弃已累积时间', () => {
    const { driver, clock } = createClock();
    clock.update();
    let total = 0;
    for (let i = 0; i < 4; i++) { driver.advance(250); total += clock.update(); }
    expect(total).toBe(60);
    clock.reset();
    driver.advance(1000);
    expect(clock.update()).toBe(0); // 首帧仅建立基线
    let total2 = 0;
    for (let i = 0; i < 4; i++) { driver.advance(250); total2 += clock.update(); }
    expect(total2).toBe(60);
  });
});
