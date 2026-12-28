import type { ReactNode } from 'react';

export type WorldLoadPhase = 'loading' | 'ready' | 'error';

export interface WorldLoadState {
  phase: WorldLoadPhase;
  /** 0..1 overall loading progress. */
  progress: number;
  label: string;
  error: string | null;
  warning: string | null;
}

export function createInitialWorldLoadState(): WorldLoadState {
  return {
    phase: 'loading',
    progress: 0,
    label: '准备加载地图…',
    error: null,
    warning: null,
  };
}

export interface WorldLoadingOverlayProps {
  state: WorldLoadState;
  mapLabel?: string;
  onRetry: () => void;
  /** Optional extra actions rendered next to retry (e.g. switch map). */
  children?: ReactNode;
}

/**
 * Independent world loading/error UI: a lightweight skeleton + progress bar
 * over the scene canvas. It never blocks clicks on the control panel
 * (`pointer-events: none` except the retry button).
 */
export function WorldLoadingOverlay({ state, mapLabel, onRetry, children }: WorldLoadingOverlayProps) {
  if (state.phase === 'ready') return null;
  const percent = Math.round(Math.min(Math.max(state.progress, 0), 1) * 100);
  const loading = state.phase === 'loading';
  return (
    <div
      className={`world-loading-overlay ${loading ? 'is-loading' : 'is-error'}`}
      data-testid="world-loading-overlay"
      data-phase={state.phase}
    >
      <div
        className="world-loading-card"
        role={loading ? 'status' : 'alert'}
        aria-live={loading ? 'polite' : 'assertive'}
        aria-busy={loading}
      >
        <div className="world-loading-title">
          {loading ? (mapLabel ? `正在加载 ${mapLabel}` : '正在加载世界') : '世界加载失败'}
        </div>
        {loading ? (
          <>
            <div
              className="world-loading-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <span style={{ width: `${percent}%` }} />
            </div>
            <p className="world-loading-label" data-testid="world-loading-progress">
              <span data-testid="world-loading-label">{state.label}</span> · {percent}%
            </p>
            <div className="world-loading-skeleton" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          </>
        ) : (
          <>
            <p className="error" data-testid="world-load-error">
              {state.error ?? '未知错误'}
            </p>
            <div className="world-loading-actions">
              <button
                type="button"
                className="btn"
                data-testid="world-load-retry"
                onClick={onRetry}
              >
                重试加载
              </button>
              {children}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export interface WorldLoadWarningProps {
  message: string;
  onRetry?: () => void;
}

/** Non-blocking warning shown when models failed to load and placeholders are used. */
export function WorldLoadWarning({ message, onRetry }: WorldLoadWarningProps) {
  return (
    <div className="world-load-warning" role="status" data-testid="world-load-warning">
      <span>{message}</span>
      {onRetry && (
        <button
          type="button"
          className="btn secondary small"
          data-testid="world-model-retry"
          onClick={onRetry}
        >
          重试加载模型
        </button>
      )}
    </div>
  );
}
