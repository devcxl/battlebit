import { useEffect, useRef, useState } from 'react';
import type { GameSession, GameSessionDebug } from '../net/game-client';
import { HUD_UPDATE_INTERVAL_MS } from './hud-model';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 深比较调试快照：数据未变化时保留旧状态，避免 10Hz 无效 React 重渲染。 */
export function isDebugSnapshotEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isObject(a) || !isObject(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!isDebugSnapshotEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!isDebugSnapshotEqual(a[key], b[key])) return false;
  }
  return true;
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * React 只以 10Hz（默认 100ms）采样 GameSession 的只读调试快照，
 * 不订阅每帧/每快照的高频数据（T11 React/3D 边界）。
 *
 * #165：深比较去重（数据不变不触发重渲染）与后台标签页暂停采样，
 * 恢复可见时立即补采一次。
 */
/** 10Hz HUD 采样的瞬态反馈保持窗口：避免 0.25s 受击闪屏在低帧/调度抖动下被采样错过。 */
export const HUD_TRANSIENT_HOLD_MS = 400;

export function useThrottledSessionDebug(
  session: GameSession | null,
  active: boolean,
  intervalMs: number = HUD_UPDATE_INTERVAL_MS,
): GameSessionDebug | null {
  const [debug, setDebug] = useState<GameSessionDebug | null>(null);
  const latestSession = useRef<GameSession | null>(session);
  latestSession.current = session;
  const transient = useRef({ damageFlash: 0, expiresAt: 0 });

  useEffect(() => {
    if (!active || !session) {
      if (!session) {
        transient.current = { damageFlash: 0, expiresAt: 0 };
        setDebug(null);
      }
      return;
    }
    transient.current = { damageFlash: 0, expiresAt: 0 };
    const apply = (next: GameSessionDebug) => {
      let effective = next;
      const now = Date.now();
      const incomingFlash = next.combat?.damageFlash ?? 0;
      if (incomingFlash > 0) {
        transient.current = {
          damageFlash: Math.max(incomingFlash, transient.current.damageFlash),
          expiresAt: now + HUD_TRANSIENT_HOLD_MS,
        };
      } else if (transient.current.expiresAt > now && transient.current.damageFlash > 0) {
        // 仅 HUD 显示层保持短暂反馈；不改变 GameSession/CombatFeedback 内部计时与调试 API。
        effective = {
          ...next,
          combat: {
            ...next.combat,
            damageFlash: transient.current.damageFlash,
          },
        };
      } else {
        transient.current = { damageFlash: 0, expiresAt: 0 };
      }
      setDebug((prev) =>
        prev && isDebugSnapshotEqual(prev, effective) ? prev : effective,
      );
    };
    if (!isDocumentHidden()) apply(session.getDebug());
    const timer = setInterval(() => {
      if (isDocumentHidden()) return;
      const current = latestSession.current;
      if (current) apply(current.getDebug());
    }, intervalMs);
    const onVisibilityChange = () => {
      if (isDocumentHidden()) return;
      const current = latestSession.current;
      if (current) apply(current.getDebug());
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [session, active, intervalMs]);

  return debug;
}
