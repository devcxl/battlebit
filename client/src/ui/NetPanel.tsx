import { useEffect, useRef, useState } from 'react';
import { getAccessToken } from '../auth/api';
import { GameSession, type GameSessionDebug } from '../net/game-client';
import { getWeaponByNumericId } from '../combat/weapons';
import { MatchHud } from './MatchHud';

function fmt(v: number | undefined | null): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return '—';
  return v.toFixed(2);
}

export function NetPanel({
  authenticated,
  onSessionChange,
}: {
  authenticated: boolean;
  onSessionChange?: (session: GameSession | null) => void;
}) {
  const sessionRef = useRef<GameSession | null>(null);
  const [debug, setDebug] = useState<GameSessionDebug | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState(false);
  const onSessionChangeRef = useRef(onSessionChange);
  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);

  useEffect(() => {
    return () => {
      sessionRef.current?.disconnect();
      sessionRef.current = null;
      onSessionChangeRef.current?.(null);
    };
  }, []);

  useEffect(() => {
    if (!joined) return;
    const timer = setInterval(() => {
      const session = sessionRef.current;
      if (session) {
        const next = session.getDebug();
        setDebug(next);
        if (next.status === 'closed' || next.status === 'error') {
          setJoined(false);
          if (next.error) setError(next.error);
        }
      }
    }, 100);
    return () => clearInterval(timer);
  }, [joined]);

  const handleConnect = async () => {
    setError(null);
    const token = getAccessToken();
    if (!token) {
      setError('缺少登录令牌，请先登录');
      return;
    }
    setBusy(true);
    const session = new GameSession({ token });
    sessionRef.current = session;
    onSessionChangeRef.current?.(session);
    try {
      await session.connect();
      setJoined(true);
      setDebug(session.getDebug());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setDebug(session.getDebug());
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = () => {
    sessionRef.current?.disconnect();
    sessionRef.current = null;
    onSessionChangeRef.current?.(null);
    setDebug(null);
    setJoined(false);
  };

  const pos = debug?.displayedPos ?? null;
  const authPos = debug?.authoritativePos ?? null;
  const predPos = debug?.predictedPos ?? null;
  const combat = debug?.combat;
  const hud = combat?.hud;
  const weapon = hud ? getWeaponByNumericId(hud.weaponNumericId) : undefined;
  const hitText = combat && combat.hitMarker > 0
    ? combat.hitKilled
      ? '击杀!'
      : combat.hitHeadshot
        ? '爆头命中!'
        : '命中!'
    : combat && combat.damageFlash > 0
      ? '受伤!'
      : '—';

  return (
    <div className="net-panel" data-testid="net-panel">
      <h2>联机移动（T8 权威仿真 / 预测和解）</h2>
      {!authenticated && !joined ? (
        <p className="muted">登录后可加入房间，WASD 移动 · Shift 冲刺 · Space 跳跃。</p>
      ) : (
        <>
          <div className="net-actions">
            {!joined ? (
              <button
                type="button"
                className="btn"
                data-testid="net-connect"
                onClick={handleConnect}
                disabled={busy}
              >
                {busy ? '连接中…' : '加入房间'}
              </button>
            ) : (
              <button
                type="button"
                className="btn secondary"
                data-testid="net-disconnect"
                onClick={handleDisconnect}
              >
                离开房间
              </button>
            )}
          </div>
          <p className="hint">WASD 移动 · Shift 冲刺 · Space 跳跃 · 鼠标左键开火 · 右键开镜 · R 换弹 · Q/1/2 切枪</p>
          {error && (
            <p className="error" role="alert" data-testid="net-error">
              {error}
            </p>
          )}
          <MatchHud
            match={debug?.match ?? null}
            onRespawn={(spawnId) => {
              sessionRef.current?.requestRespawn(spawnId);
            }}
          />
          <dl data-testid="net-debug">
            <dt>状态</dt>
            <dd data-testid="net-status">{debug?.status ?? 'idle'}</dd>
            <dt>玩家 / Tick</dt>
            <dd data-testid="net-tick">
              #{debug?.playerId ?? 0} · tick {debug?.serverTick ?? 0}
            </dd>
            <dt>本地预测位置</dt>
            <dd data-testid="net-local-pos">
              {pos ? `${fmt(pos.x)}, ${fmt(pos.y)}, ${fmt(pos.z)}` : '—'}
            </dd>
            <dt>预测/显示误差</dt>
            <dd data-testid="net-pred-pos">
              {predPos && pos
                ? `${fmt(pos.x - predPos.x)}, ${fmt(pos.y - predPos.y)}, ${fmt(pos.z - predPos.z)}`
                : '—'}
            </dd>
            <dt>服务器权威位置</dt>
            <dd data-testid="net-authority-pos">
              {authPos ? `${fmt(authPos.x)}, ${fmt(authPos.y)}, ${fmt(authPos.z)}` : '—'}
            </dd>
            <dt>延迟 / 未确认</dt>
            <dd data-testid="net-latency">
              {debug?.latencyMs ?? 0} ms · {debug?.pendingInputs ?? 0} 输入
            </dd>
            <dt>Ack / 已发送</dt>
            <dd data-testid="net-ack">
              {debug?.lastProcessedSeq ?? 0} / {debug?.nextSeq ?? 0}
            </dd>
            <dt>纠偏 / 实体</dt>
            <dd data-testid="net-corrections">
              {debug?.corrections ?? 0} 次（最近 {fmt(debug?.lastCorrection)} m） ·{' '}
              {debug?.entities ?? 0} 个实体
            </dd>
            <dt>武器 / 弹药</dt>
            <dd data-testid="combat-weapon">
              {hud
                ? `${weapon?.name ?? `#${hud.weaponNumericId}`} · ${hud.ammo}/${hud.reserve}` +
                  (hud.reloading ? ' · 换弹中' : '') +
                  (hud.switching ? ' · 切枪中' : '') +
                  (hud.ads ? ' · 开镜' : '')
                : '—'}
            </dd>
            <dt>生命 / 护甲</dt>
            <dd data-testid="combat-vitals">
              {hud ? `${hud.dead ? '已阵亡' : '存活'} · HP ${hud.health} · 护甲 ${hud.armor}` : '—'}
            </dd>
            <dt>命中反馈</dt>
            <dd data-testid="combat-hit">{hitText}</dd>
            <dt>击杀 / 死亡</dt>
            <dd data-testid="combat-score">
              {hud ? `${hud.kills} / ${hud.deaths}` : '—'}
            </dd>
          </dl>
        </>
      )}
    </div>
  );
}
