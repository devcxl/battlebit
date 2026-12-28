import { MatchStatus, SpawnKind, type MatchState } from '../protocol';

function teamLabel(team: number): string {
  if (team === 1) return '蓝队';
  if (team === 2) return '红队';
  return '中立';
}

function ownerLabel(owner: number): string {
  if (owner === 1) return '蓝方';
  if (owner === 2) return '红方';
  return '中立';
}

function reasonLabel(reason: string): string {
  switch (reason) {
    case 'tickets_depleted':
      return '票数耗尽';
    case 'time_limit':
      return '时间到，票数高者胜';
    case 'time_limit_tie':
      return '时间到，票数相同平局';
    case 'overtime_tickets':
      return '加时票数决胜';
    default:
      return reason || '—';
  }
}

function formatTickets(v: number): string {
  return Number.isFinite(v) ? (Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1)) : '—';
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function spawnLabel(id: string, kind: number): string {
  if (kind === SpawnKind.Base || id === 'base') return '基地出生点';
  if (id.startsWith('cp:')) return `据点 ${id.slice(3)} 出生点`;
  return id;
}

export interface MatchHudProps {
  match: MatchState | null;
  onRespawn?: (spawnId: string) => void;
}

/**
 * Standalone Conquest HUD: tickets, timer, control points, match result,
 * death/respawn countdown and spawn selection. All data comes from the
 * authoritative MatchState frames sent by the server.
 */
export function MatchHud({ match, onRespawn }: MatchHudProps) {
  if (!match) return null;
  const finished = match.status === MatchStatus.Finished;
  const respawnSeconds = (match.respawnRemainingMs / 1000).toFixed(1);
  return (
    <div className="match-hud" data-testid="match-hud">
      <h3>征服模式（Conquest）</h3>
      <div className="match-score" data-testid="match-score">
        <span>
          蓝队票数：<strong data-testid="match-tickets-blue">{formatTickets(match.blueTickets)}</strong>
        </span>
        <span>
          红队票数：<strong data-testid="match-tickets-red">{formatTickets(match.redTickets)}</strong>
        </span>
        <span>
          剩余时间：<strong data-testid="match-timer">{finished ? '0:00' : formatClock(match.timeRemainingMs)}</strong>
        </span>
      </div>
      <p className="hint" data-testid="match-status">
        {finished ? '对局已结束' : '对局进行中'} · 你的队伍：{teamLabel(match.team)}
      </p>
      {finished && (
        <p className="match-result" data-testid="match-result">
          结果：{match.winner === 0 ? '平局' : `${teamLabel(match.winner)}获胜`} · 原因：{reasonLabel(match.reason)}
        </p>
      )}

      <ul className="match-points" data-testid="match-points">
        {match.points.map((p) => (
          <li key={p.id} data-testid={`match-point-${p.id}`}>
            <strong>{p.id}</strong> {p.name || ''} · {ownerLabel(p.owner)} · 进度{' '}
            {(p.progress * 100).toFixed(0)}%
            {p.progressTeam !== 0 ? `（${teamLabel(p.progressTeam)}占领中）` : ''}
            {p.spawnLocked ? ' · 重生锁定' : ''}
          </li>
        ))}
      </ul>

      {match.dead && (
        <div className="respawn-panel" data-testid="respawn-panel">
          <p className="error" data-testid="respawn-status">
            {match.canRespawn
              ? '已阵亡 · 可重生，请选择出生点'
              : `已阵亡 · 重生倒计时 ${respawnSeconds}s`}
          </p>
          <div className="respawn-options">
            {match.spawns.map((sp) => (
              <button
                key={sp.id}
                type="button"
                className="btn secondary"
                data-testid={`respawn-option-${sp.id}`}
                disabled={!sp.available}
                onClick={() => onRespawn?.(sp.id)}
              >
                {spawnLabel(sp.id, sp.kind)}
                {sp.locked ? '（重生锁定）' : ''}
                {!sp.available && !sp.locked ? '（不可用）' : ''}
              </button>
            ))}
          </div>
        </div>
      )}
      {finished && (
        <p className="hint" data-testid="match-end-hint">
          对局已结算，等待下一局。
        </p>
      )}
    </div>
  );
}
