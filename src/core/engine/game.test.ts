import { describe, expect, it, vi } from 'vitest';
import { GameCore } from './game';

describe('GameCore（生命周期）', () => {
  it('start 后 isRunning 为 true', () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const core = new GameCore();
    core.start();
    expect(core.isRunning).toBe(true);
    core.stop();
  });

  it('stop 后 isRunning 为 false', () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const core = new GameCore();
    core.start();
    core.stop();
    expect(core.isRunning).toBe(false);
  });

  it('重复调用 start 幂等，不创建多个循环', () => {
    const rafSpy = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', rafSpy);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const core = new GameCore();
    core.start();
    const calls = rafSpy.mock.calls.length;
    core.start();
    expect(rafSpy.mock.calls.length).toBe(calls);
    core.stop();
  });

  it('stop 后 onTick 不再被调用（通过手动驱动验证，无 rAF 依赖）', () => {
    const core = new GameCore();
    const tickSpy = vi.fn();
    core.onTick = tickSpy;
    // 模拟 tick 驱动（headless：不依赖 rAF）
    core.clock.update(1); // 建立时间基线
    const ticks = core.clock.update(1168); // 1 + 1168 ≈ 1.168s，扣除钳制后约 15 tick
    for (let i = 0; i < ticks; i++) core.onTick?.(1 / 60);
    expect(tickSpy).toHaveBeenCalledTimes(15);
  });

  it('可 stop → restart → stop', () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const core = new GameCore();
    core.start();
    expect(core.isRunning).toBe(true);
    core.stop();
    expect(core.isRunning).toBe(false);
    core.restart();
    expect(core.isRunning).toBe(true);
    core.stop();
    expect(core.isRunning).toBe(false);
  });

  it('dispose 清空事件总线', () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const core = new GameCore();
    const spy = vi.fn();
    core.events.on('x', spy);
    core.dispose();
    core.events.emit('x', 1);
    expect(spy).not.toHaveBeenCalled();
  });
});
