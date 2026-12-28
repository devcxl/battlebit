import { fireEvent, render, screen } from '@testing-library/react';
import { WorldLoadWarning, WorldLoadingOverlay } from './WorldLoadingOverlay';

describe('WorldLoadingOverlay', () => {
  it('shows skeleton, label and progress percentage while loading', () => {
    render(
      <WorldLoadingOverlay
        state={{ phase: 'loading', progress: 0.42, label: '加载地形数据', error: null, warning: null }}
        mapLabel="Saltline 2km"
        onRetry={() => {}}
      />,
    );
    expect(screen.getByTestId('world-loading-overlay')).toHaveAttribute('data-phase', 'loading');
    expect(screen.getByText(/正在加载 Saltline 2km/)).toBeInTheDocument();
    expect(screen.getByTestId('world-loading-progress')).toHaveTextContent('加载地形数据 · 42%');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
  });

  it('renders error message and retries', () => {
    const onRetry = vi.fn();
    render(
      <WorldLoadingOverlay
        state={{ phase: 'error', progress: 0, label: '加载失败', error: '加载资源失败: terrain HTTP 500', warning: null }}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByTestId('world-load-error')).toHaveTextContent('terrain HTTP 500');
    fireEvent.click(screen.getByTestId('world-load-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('hides when ready and renders model fallback warning', () => {
    const { container } = render(
      <WorldLoadingOverlay
        state={{ phase: 'ready', progress: 1, label: '世界就绪', error: null, warning: null }}
        onRetry={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    const onRetry = vi.fn();
    render(
      <WorldLoadWarning message="模型数据加载失败，已使用占位模型" onRetry={onRetry} />,
    );
    expect(screen.getByTestId('world-load-warning')).toHaveTextContent('已使用占位模型');
    fireEvent.click(screen.getByTestId('world-model-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
