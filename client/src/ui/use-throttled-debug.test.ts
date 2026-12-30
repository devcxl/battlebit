import { renderHook, act } from '@testing-library/react';
import type { GameSession, GameSessionDebug } from '../net/game-client';
import { isDebugSnapshotEqual, useThrottledSessionDebug } from './use-throttled-debug';

function fakeDebug(tick: number): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: tick,
    lastProcessedSeq: tick,
    nextSeq: tick,
    pendingInputs: 0,
    predictedPos: null,
    displayedPos: null,
    authoritativePos: null,
    predictedYaw: 0,
    grounded: true,
    latencyMs: 0,
    entities: 0,
    corrections: 0,
    lastCorrection: 0,
    combat: {
      recoilPitch: 0,
      recoilYaw: 0,
      muzzleFlash: 0,
      hitMarker: 0,
      hitHeadshot: false,
      hitKilled: false,
      damageFlash: 0,
      tracers: [],
      decalCapacity: 0,
      decalActive: 0,
      decalSpawned: 0,
      decalReuses: 0,
      hud: {
        health: 100,
        armor: 0,
        dead: false,
        ammo: 30,
        reserve: 120,
        weaponNumericId: 1,
        reloading: false,
        switching: false,
        ads: false,
        kills: 0,
        deaths: 0,
      },
    },
    match: null,
    feed: [],
    roomId: 'room-1',
  };
}

describe('useThrottledSessionDebug', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('samples session debug at ~30 times per second (33ms throttle) for responsive hit/damage feedback', () => {
    let tick = 0;
    const session = {
      getDebug: vi.fn(() => fakeDebug(++tick)),
    } as unknown as GameSession;
    const { result } = renderHook(() => useThrottledSessionDebug(session, true));
    expect(session.getDebug).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(330);
    });
    // 33ms throttle => ~10 additional samples in 330ms; no per-frame subscription.
    expect(session.getDebug).toHaveBeenCalledTimes(11);
    expect(result.current?.serverTick).toBe(11);
  });

  it('keeps the same state object when debug data is unchanged (no wasted re-render)', () => {
    const snapshot = fakeDebug(1);
    const session = {
      getDebug: vi.fn(() => ({ ...snapshot })),
    } as unknown as GameSession;
    const { result } = renderHook(() => useThrottledSessionDebug(session, true));
    const first = result.current;
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current).toBe(first);
    expect(snapshot).toBeDefined();
    expect(isDebugSnapshotEqual(fakeDebug(1), fakeDebug(1))).toBe(true);
    expect(isDebugSnapshotEqual(fakeDebug(1), fakeDebug(2))).toBe(false);
  });

  it('pauses sampling while the document is hidden and resumes on visibilitychange', () => {
    let visibility: DocumentVisibilityState = 'hidden';
    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    try {
      let tick = 0;
      const session = {
        getDebug: vi.fn(() => fakeDebug(++tick)),
      } as unknown as GameSession;
      const { result } = renderHook(() => useThrottledSessionDebug(session, true));
      expect(session.getDebug).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(session.getDebug).not.toHaveBeenCalled();
      expect(result.current).toBeNull();
      visibility = 'visible';
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(session.getDebug).toHaveBeenCalledTimes(1);
      expect(result.current?.serverTick).toBe(1);
    } finally {
      if (original) Object.defineProperty(document, 'visibilityState', original);
      else delete (document as unknown as { visibilityState?: unknown }).visibilityState;
    }
  });

  it('holds short damage flash for HUD sampling across polls without altering raw session debug', () => {
    let tick = 0;
    const session = {
      getDebug: vi.fn(() => {
        tick += 1;
        const snapshot = fakeDebug(tick);
        snapshot.combat.damageFlash = tick === 1 ? 0.25 : 0;
        return snapshot;
      }),
    } as unknown as GameSession;
    const { result } = renderHook(() => useThrottledSessionDebug(session, true));
    expect(result.current?.combat.damageFlash).toBe(0.25);
    act(() => {
      vi.advanceTimersByTime(33);
    });
    // 原始会话已衰减为 0，但 HUD 在保持窗口内仍能看到受击闪屏。
    expect(session.getDebug).toHaveBeenCalledTimes(2);
    expect(result.current?.combat.damageFlash).toBe(0.25);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current?.combat.damageFlash).toBe(0);
  });

  it('does not poll when inactive or without session', () => {
    const session = {
      getDebug: vi.fn(() => fakeDebug(1)),
    } as unknown as GameSession;
    const { result } = renderHook(() => useThrottledSessionDebug(session, false));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(session.getDebug).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });
});
