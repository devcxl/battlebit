import { useCallback, useEffect, useRef, useState } from 'react';
import {
  errorText,
  fetchServers,
  getAccessToken,
  refreshSession,
  type ServerInfo,
} from '../auth/api';
import { GatewayClient } from '../net/gateway';
import { defaultLoadoutForClass, loadSavedLoadout } from '../classes/loadout';

type JoinState =
  | { status: 'idle' }
  | { status: 'connecting'; roomId: string }
  | { status: 'joined'; roomId: string }
  | { status: 'queued'; roomId: string; position: number }
  | { status: 'error'; message: string };

function statusLabel(status: string): string {
  switch (status) {
    case 'empty':
      return '空闲';
    case 'open':
      return '开放';
    case 'full':
      return '满员';
    default:
      return status;
  }
}

export function ServersPanel() {
  const [servers, setServers] = useState<ServerInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [join, setJoin] = useState<JoinState>({ status: 'idle' });
  const gatewayRef = useRef<GatewayClient | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const list = await fetchServers();
      if (!mountedRef.current) return;
      setServers(list);
      setError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(errorText(err));
    } finally {
      if (initial && mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load(true);
    const timer = window.setInterval(() => {
      void load(false);
    }, 3000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      gatewayRef.current?.close();
      gatewayRef.current = null;
    };
  }, [load]);

  const handleJoin = async (server: ServerInfo) => {
    gatewayRef.current?.close();
    const gateway = new GatewayClient();
    gatewayRef.current = gateway;
    setJoin({ status: 'connecting', roomId: server.id });
    try {
      let token = getAccessToken();
      if (!token) {
        const session = await refreshSession();
        token = session?.accessToken ?? null;
      }
      if (!token) {
        throw new Error('请先登录');
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws`;
      const loadout = loadSavedLoadout() ?? defaultLoadoutForClass('assault');
      const ack = await gateway.connect(url, token, server.id, {
        onJoined: (roomId) => {
          if (mountedRef.current && gatewayRef.current === gateway) {
            setJoin({ status: 'joined', roomId });
          }
        },
        onQueued: (position) => {
          if (mountedRef.current && gatewayRef.current === gateway) {
            setJoin({ status: 'queued', roomId: server.id, position });
          }
        },
        onError: (message) => {
          if (mountedRef.current && gatewayRef.current === gateway) {
            setJoin({ status: 'error', message });
          }
        },
        onClose: () => {
          if (mountedRef.current && gatewayRef.current === gateway) {
            gatewayRef.current = null;
            setJoin({ status: 'idle' });
          }
        },
      }, loadout);
      if (!ack.queued) {
        setJoin({ status: 'joined', roomId: ack.roomId || server.id });
      }
      void load(false);
    } catch (err) {
      if (gatewayRef.current === gateway) {
        gatewayRef.current = null;
      }
      if (mountedRef.current) {
        setJoin({ status: 'error', message: errorText(err) });
      }
    }
  };

  const handleLeave = () => {
    gatewayRef.current?.close();
    gatewayRef.current = null;
    setJoin({ status: 'idle' });
    void load(false);
  };

  return (
    <div className="servers" data-testid="servers-panel">
      <div className="servers-header">
        <h2>官方服务器</h2>
        <button
          type="button"
          className="btn secondary small"
          data-testid="servers-refresh"
          onClick={() => void load(true)}
          disabled={loading}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {join.status !== 'idle' && (
        <div className="join-status" data-testid="join-status">
          {join.status === 'connecting' && <p>正在连接 {join.roomId}…</p>}
          {join.status === 'joined' && (
            <>
              <p className="notice" data-testid="join-joined">
                已加入服务器 {join.roomId}
              </p>
              <button type="button" className="btn secondary small" data-testid="leave-room" onClick={handleLeave}>
                离开房间
              </button>
            </>
          )}
          {join.status === 'queued' && (
            <>
              <p className="notice" data-testid="join-queued">
                服务器已满，排队中（第 {join.position} 位）…
              </p>
              <button type="button" className="btn secondary small" data-testid="leave-room" onClick={handleLeave}>
                取消排队
              </button>
            </>
          )}
          {join.status === 'error' && (
            <p className="error" role="alert" data-testid="join-error">
              {join.message}
            </p>
          )}
        </div>
      )}

      {error && (
        <p className="error" role="alert" data-testid="servers-error">
          {error}
        </p>
      )}

      {servers === null && !error && (
        <p className="muted" data-testid="servers-loading">
          加载服务器列表…
        </p>
      )}

      {servers !== null && servers.length === 0 && (
        <div className="servers-empty">
          <p className="muted" data-testid="servers-empty">
            暂无可用房间
          </p>
          <button
            type="button"
            className="btn small"
            data-testid="join-auto"
            onClick={() =>
              void handleJoin({
                id: '',
                map: 'training-400m',
                mode: 'conquest',
                players: 0,
                maxPlayers: 0,
                status: 'empty',
                queue: 0,
              })
            }
          >
            快速加入
          </button>
        </div>
      )}

      {servers !== null && servers.length > 0 && (
        <ul className="server-list" data-testid="server-list">
          {servers.map((server) => (
            <li key={server.id} className="server-item" data-testid={`server-${server.id}`}>
              <div className="server-info">
                <strong>{server.id}</strong>
                <span>
                  {server.map} · {server.mode}
                </span>
                <span data-testid={`server-${server.id}-count`}>
                  人数 {server.players} / {server.maxPlayers}
                </span>
                <span>
                  状态 <span data-testid={`server-${server.id}-status`}>{statusLabel(server.status)}</span>
                  {server.queue > 0 ? ` · 排队 ${server.queue}` : ''}
                </span>
              </div>
              <button
                type="button"
                className="btn small"
                data-testid={`join-${server.id}`}
                onClick={() => void handleJoin(server)}
                disabled={
                  join.status === 'connecting' ||
                  ((join.status === 'joined' || join.status === 'queued') && join.roomId === server.id)
                }
              >
                {server.status === 'full' ? '排队' : '加入'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
