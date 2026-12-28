import { renderHook, act } from '@testing-library/react';
import type { GameSession, GameSessionDebug } from '../net/game-client';
import { useThrottledSessionDebug } from './use-throttled-debug';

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

  it('samples session debug at most 10 times per second (100ms throttle)', () => {
    let tick = 0;
    const session = {
      getDebug: vi.fn(() => fakeDebug(++tick)),
    } as unknown as GameSession;
    const { result } = renderHook(() => useThrottledSessionDebug(session, true));
    expect(session.getDebug).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    // 10Hz sampling over one second; no per-frame/high-frequency subscription.
    expect(session.getDebug).toHaveBeenCalledTimes(11);
    expect(result.current?.serverTick).toBe(11);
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
