import { useEffect, useRef, useState } from 'react';
import type { GameSession, GameSessionDebug } from '../net/game-client';
import { HUD_UPDATE_INTERVAL_MS } from './hud-model';

/**
 * React 只以 10Hz（默认 100ms）采样 GameSession 的只读调试快照，
 * 不订阅每帧/每快照的高频数据（T11 React/3D 边界）。
 */
export function useThrottledSessionDebug(
  session: GameSession | null,
  active: boolean,
  intervalMs: number = HUD_UPDATE_INTERVAL_MS,
): GameSessionDebug | null {
  const [debug, setDebug] = useState<GameSessionDebug | null>(null);
  const latestSession = useRef<GameSession | null>(session);
  latestSession.current = session;

  useEffect(() => {
    if (!active || !session) {
      if (!session) setDebug(null);
      return;
    }
    setDebug(session.getDebug());
    const timer = setInterval(() => {
      const current = latestSession.current;
      if (current) setDebug(current.getDebug());
    }, intervalMs);
    return () => clearInterval(timer);
  }, [session, active, intervalMs]);

  return debug;
}
