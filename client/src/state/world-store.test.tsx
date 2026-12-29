import { act, render, screen } from '@testing-library/react';
import { CommandBus } from './command-bus';
import { WorldStore } from './world-store';
import { useWorldStore, useWorldStoreSelector } from './use-world-store';

describe('WorldStore throttled subscription (10Hz)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps high-frequency latest outside published snapshot', () => {
    const store = new WorldStore({ n: 0 });
    expect(store.intervalMs).toBe(100);
    store.update({ n: 1 });
    store.update({ n: 2 });
    expect(store.getLatest().n).toBe(2);
    expect(store.getSnapshot().n).toBe(0);
    store.flushNow();
    expect(store.getSnapshot().n).toBe(2);
    store.dispose();
  });

  it('publishes at most 10 times per second under 100Hz updates', () => {
    const store = new WorldStore({ n: 0 });
    const listener = vi.fn();
    store.subscribe(listener);
    for (let i = 1; i <= 100; i += 1) {
      store.update({ n: i });
      vi.advanceTimersByTime(10);
    }
    expect(listener).toHaveBeenCalledTimes(10);
    expect(store.publishCount).toBe(10);
    expect(store.getSnapshot().n).toBe(100);
    store.dispose();
  });

  it('supports configurable interval and unsubscribe', () => {
    const store = new WorldStore({ n: 0 }, { intervalMs: 50 });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    for (let i = 1; i <= 50; i += 1) {
      store.update({ n: i });
      vi.advanceTimersByTime(10);
    }
    // 50ms 间隔（20Hz）：500ms 更新窗口内发布 10 次
    expect(listener).toHaveBeenCalledTimes(10);
    expect(store.getSnapshot().n).toBe(50);
    unsubscribe();
    for (let i = 51; i <= 60; i += 1) {
      store.update({ n: i });
      vi.advanceTimersByTime(10);
    }
    expect(listener).toHaveBeenCalledTimes(10);
    store.dispose();
  });

  it('collapses a synchronous burst into one trailing publish', () => {
    const store = new WorldStore({ n: 0 });
    const listener = vi.fn();
    store.subscribe(listener);
    for (let i = 1; i <= 100; i += 1) store.update({ n: i });
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().n).toBe(100);
    store.dispose();
  });

  it('does not re-render React component on every high-frequency update', () => {
    const store = new WorldStore({ n: 0 });
    let renders = 0;
    function View() {
      renders += 1;
      const snapshot = useWorldStore(store);
      return <div data-testid="value">{snapshot.n}</div>;
    }
    render(<View />);
    expect(renders).toBe(1);

    act(() => {
      for (let i = 1; i <= 100; i += 1) store.update({ n: i });
    });
    // 同步高频更新不进入 React 状态树
    expect(renders).toBe(1);
    expect(screen.getByTestId('value')).toHaveTextContent('0');

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(renders).toBe(2);
    expect(screen.getByTestId('value')).toHaveTextContent('100');

    act(() => {
      for (let i = 101; i <= 150; i += 1) store.update({ n: i });
      vi.advanceTimersByTime(100);
    });
    expect(renders).toBe(3);
    expect(screen.getByTestId('value')).toHaveTextContent('150');
    store.dispose();
  });
});

describe('WorldStore fine-grained selectors', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('only re-renders components whose selected slice changed', () => {
    const store = new WorldStore({ status: 'ready', stats: 0, debug: null as string | null });
    let summaryRenders = 0;
    let statsRenders = 0;
    function Summary() {
      summaryRenders += 1;
      const status = useWorldStoreSelector(store, (s) => s.status);
      return <div data-testid="summary">{status}</div>;
    }
    function Stats() {
      statsRenders += 1;
      const stats = useWorldStoreSelector(store, (s) => s.stats);
      return <div data-testid="stats">{stats}</div>;
    }
    render(<><Summary /><Stats /></>);
    expect(summaryRenders).toBe(1);
    expect(statsRenders).toBe(1);

    act(() => {
      for (let i = 1; i <= 5; i += 1) store.update({ status: 'ready', stats: i, debug: null });
      vi.advanceTimersByTime(100);
    });
    // status 未变化：Summary 不重渲染；Stats 随节流快照更新一次。
    expect(summaryRenders).toBe(1);
    expect(statsRenders).toBe(2);
    expect(screen.getByTestId('stats')).toHaveTextContent('5');

    act(() => {
      store.update({ status: 'error', stats: 5, debug: 'x' });
      vi.advanceTimersByTime(100);
    });
    expect(summaryRenders).toBe(2);
    expect(statsRenders).toBe(2);
    expect(screen.getByTestId('summary')).toHaveTextContent('error');
    store.dispose();
  });
});

describe('CommandBus', () => {
  it('registers, executes and unregisters UI -> renderer commands', () => {
    const bus = new CommandBus();
    const calls: string[] = [];
    const off = bus.register<string>('camera.setPreset', (id) => calls.push(id));
    expect(bus.has('camera.setPreset')).toBe(true);
    expect(bus.names()).toEqual(['camera.setPreset']);
    expect(bus.execute('camera.setPreset', 'overview')).toBe(1);
    expect(bus.execute('camera.setPreset', 'cp-a')).toBe(1);
    expect(calls).toEqual(['overview', 'cp-a']);
    off();
    expect(bus.has('camera.setPreset')).toBe(false);
    expect(bus.execute('camera.setPreset', 'x')).toBe(0);
  });
});
