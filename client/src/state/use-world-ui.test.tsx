import { act, render, screen } from '@testing-library/react';
import { WorldStore } from './world-store';
import { selectWorldSummaryKey, useWorldUiSnapshot } from './use-world-ui';
import { createInitialWorldUiState, type WorldUiState } from '../render/world-renderer';

function state(overrides: Partial<WorldUiState> = {}): WorldUiState {
  return { ...createInitialWorldUiState(), status: 'ready', ...overrides };
}

describe('useWorldUiSnapshot selector boundary', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ignores 10Hz stats/quality changes while debug panel is hidden', () => {
    const store = new WorldStore(state({ status: 'ready' }));
    let renders = 0;
    function Lobby() {
      renders += 1;
      const snapshot = useWorldUiSnapshot(store, false);
      return (
        <div data-testid="summary">
          {snapshot.worldStatus}:{snapshot.worldError ?? 'none'}:{snapshot.world ? 'world' : 'no-world'}
        </div>
      );
    }
    render(<Lobby />);
    expect(renders).toBe(1);
    expect(screen.getByTestId('summary')).toHaveTextContent('ready:none:no-world');

    act(() => {
      for (let i = 1; i <= 5; i += 1) {
        store.update(state({ status: 'ready', firstPerson: i % 2 === 0 }));
        vi.advanceTimersByTime(100);
      }
    });
    // 仅 stats/画面状态变化：大厅摘要不变，不触发 React 重渲染。
    expect(renders).toBe(1);

    act(() => {
      store.update(state({ status: 'error', error: 'webgl missing' }));
      vi.advanceTimersByTime(100);
    });
    expect(renders).toBe(2);
    expect(screen.getByTestId('summary')).toHaveTextContent('error:webgl missing:no-world');
    store.dispose();
  });

  it('subscribes to the full snapshot only when debug is visible', () => {
    const store = new WorldStore(state({ status: 'ready', firstPerson: false }));
    let renders = 0;
    function Debug() {
      renders += 1;
      const snapshot = useWorldUiSnapshot(store, true);
      return (
        <div data-testid="debug">
          {String(snapshot.world?.firstPerson)}:{snapshot.world?.status}
        </div>
      );
    }
    render(<Debug />);
    expect(renders).toBe(1);
    act(() => {
      store.update(state({ status: 'ready', firstPerson: true }));
      vi.advanceTimersByTime(100);
    });
    expect(renders).toBe(2);
    expect(screen.getByTestId('debug')).toHaveTextContent('true:ready');
    store.dispose();
  });

  it('summarizes errors with a stable selector key', () => {
    expect(selectWorldSummaryKey(state({ status: 'loading' }))).toBe('loading');
    expect(selectWorldSummaryKey(state({ status: 'error', error: null }))).toBe('error:');
    expect(selectWorldSummaryKey(state({ status: 'error', error: 'boom' }))).toBe('error:boom');
  });
});
