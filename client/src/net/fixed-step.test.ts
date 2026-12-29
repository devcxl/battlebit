import { FixedStepAccumulator, LOGIC_STEP_MS } from './fixed-step';

describe('FixedStepAccumulator', () => {
  it('advances steady 60Hz ticks and stays cadence-equivalent across frame rates', () => {
    const acc = new FixedStepAccumulator();
    expect(acc.advance(0)).toBe(0);
    let steps = 0;
    for (let i = 1; i <= 60; i += 1) {
      steps += acc.advance(i * LOGIC_STEP_MS);
    }
    expect(steps).toBe(60);
    expect(acc.getStats().catchUpSteps).toBe(0);
  });

  it('catches up logic steps after a render/main-thread stall', () => {
    const acc = new FixedStepAccumulator({ maxCatchUpSteps: 4 });
    expect(acc.advance(0)).toBe(0);
    // 主线程卡顿 100ms：一次回调补偿 4 步（上限），不会丢失 60Hz 逻辑节奏。
    const steps = acc.advance(100);
    expect(steps).toBe(4);
    expect(acc.getStats().catchUpCallbacks).toBe(1);
    expect(acc.getStats().catchUpSteps).toBe(3);
    expect(acc.getStats().maxSingleAdvanceSteps).toBe(4);
  });

  it('drops excess backlog on long stalls to avoid input flood / spiral of death', () => {
    const acc = new FixedStepAccumulator({ maxCatchUpSteps: 4, maxElapsedMs: 250 });
    acc.advance(0);
    // 暂停 10 秒后恢复：最多 250ms 累计且最多追赶 4 步，其余计入 droppedMs。
    expect(acc.advance(10_000)).toBe(4);
    const stats = acc.getStats();
    expect(stats.droppedMs).toBeGreaterThan(9_000);
    expect(stats.pendingMs).toBe(0);
    // 恢复后的下一个 16.67ms 只推进 1 步。
    expect(acc.advance(10_000 + LOGIC_STEP_MS)).toBe(1);
  });

  it('never returns more than maxCatchUpSteps with fractional intervals', () => {
    const acc = new FixedStepAccumulator({ maxCatchUpSteps: 4 });
    acc.advance(0);
    let total = 0;
    let now = 0;
    for (const delta of [17, 16, 17, 33, 14, 17, 160]) {
      now += delta;
      const steps = acc.advance(now);
      expect(steps).toBeLessThanOrEqual(4);
      total += steps;
    }
    expect(total).toBeGreaterThan(0);
    expect(acc.getStats().totalSteps).toBe(total);
  });
});
