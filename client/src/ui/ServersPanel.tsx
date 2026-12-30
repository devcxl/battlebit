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

function mapLabel(map: string): string {
  switch (map) {
    case 'golden-frontline':
      return '黄金前线';
    case 'saltline-2km':
      return '盐线 2km';
    case 'training-400m':
      return '训练场 400m';
    default:
      return map;
  }
}

function modeLabel(mode: string): string {
  switch (mode) {
    case 'golden':
      return '金路径';
    case 'conquest':
      return '征服';
    case 'conquest-256':
      return '征服 256';
    default:
      return mode;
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
        <h3>房间列表</h3>
        <button
          type="button"
          className="servers-refresh"
          data-testid="servers-refresh"
          onClick={() => void load(true)}
          disabled={loading}
          aria-label="刷新房间列表"
          title="刷新"
        >
          {loading ? '…' : '↻'}
        </button>
      </div>

      {error && (
        <p className="error" role="alert" data-testid="servers-error">
          {error}
        </p>
      )}

      {servers === null && !error && (
        <p className="muted" data-testid="servers-loading">
          加载房间列表…
        </p>
      )}

      {servers !== null && servers.length === 0 && (
        <div className="servers-empty">
          <p className="muted" data-testid="servers-empty">
            还没有房间。点上方「快速加入」即可开始一局。
          </p>
        </div>
      )}

      {servers !== null && servers.length > 0 && (
        <ul className="server-list" data-testid="server-list">
          {servers.map((server) => (
            <li key={server.id} className="server-item" data-testid={`server-${server.id}`}>
              <div className="server-info">
                <strong className="server-name">{server.id}</strong>
                <span className="server-meta" title={modeLabel(server.mode)}>
                  {mapLabel(server.map)}
                </span>
              </div>
              <span className="server-count" data-testid={`server-${server.id}-count`}>
                {server.players} / {server.maxPlayers}
              </span>
              <span
                className={`server-status-tag sr-only status-${server.status}`}
                data-testid={`server-${server.id}-status`}
              >
                {statusLabel(server.status)}
              </span>
              {typeof server.bots === 'number' && server.bots > 0 && (
                <span className="sr-only" data-testid={`server-${server.id}-bots`}>
                  AI 补位 {server.bots}
                </span>
              )}
              <button
                type="button"
                className="btn small server-join-btn"
                data-testid={`join-${server.id}`}
                onClick={() => onJoinRoom(server.id)}
                disabled={busy || activeRoomId === server.id}
              >
                {server.status === 'full' ? (server.queue > 0 ? `排队 ${server.queue}` : '排队') : '加入'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
