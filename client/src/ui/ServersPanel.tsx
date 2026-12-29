import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, fetchServers, type ServerInfo } from '../auth/api';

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

export interface ServersPanelProps {
  /** 单一加入入口：由上层创建并连接唯一 GameSession。 */
  onJoinRoom: (roomId: string) => void;
  activeRoomId?: string | null;
  busy?: boolean;
}

export function ServersPanel({ onJoinRoom, activeRoomId = null, busy = false }: ServersPanelProps) {
  const [servers, setServers] = useState<ServerInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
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
    };
  }, [load]);

  return (
    <div className="servers" data-testid="servers-panel">
      <div className="servers-header">
        <h3>服务器列表</h3>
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
            暂无可用房间。点击上方“快速加入”即可创建并进入新房间。
          </p>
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
                {typeof server.bots === 'number' && server.bots > 0 && (
                  <span data-testid={`server-${server.id}-bots`}>Bot {server.bots}</span>
                )}
                <span>
                  状态{' '}
                  <span data-testid={`server-${server.id}-status`}>{statusLabel(server.status)}</span>
                  {server.queue > 0 ? ` · 排队 ${server.queue}` : ''}
                </span>
              </div>
              <button
                type="button"
                className="btn small"
                data-testid={`join-${server.id}`}
                onClick={() => onJoinRoom(server.id)}
                disabled={busy || activeRoomId === server.id}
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
