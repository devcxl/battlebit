import { MatchStatus, SpawnKind, type MatchState } from '../protocol';

import {
  formatClock,
  formatTickets,
  ownerLabel,
  reasonLabel,
  teamLabel,
} from './hud-model';

export function spawnLabel(id: string, kind: number, name?: string): string {
  if (kind === SpawnKind.Base || id === 'base') return '基地出生点';
  if (kind === SpawnKind.ControlPoint || id.startsWith('cp:')) return `据点 ${id.slice(3)} 出生点`;
  if (kind === SpawnKind.SquadMember || id.startsWith('squad:')) {
    return name ? `${name} 出生点` : `队友 #${id.slice(6)} 出生点`;
  }
  if (kind === SpawnKind.Beacon || id.startsWith('beacon:')) {
    return name ? `${name} 出生点` : `信标 ${id.slice(7)} 出生点`;
  }
  if (kind === SpawnKind.Vehicle || id.startsWith('vehicle:')) {
    return name ? `${name} 出生点` : `载具 ${id.slice(8)} 出生点`;
  }
  return name || id;
}

function spawnUnavailableReason(reason?: string): string {
  switch (reason) {
    case 'spawn_locked':
      return '重生锁定';
    case 'member_dead':
      return '队友已阵亡';
    case 'member_downed':
      return '队友已倒地';
    case 'member_busy':
      return '队友正忙';
    case 'member_in_combat':
      return '队友正在交战';
    case 'beacon_destroyed':
      return '信标已被摧毁';
    case 'beacon_expired':
      return '信标已过期';
    case 'beacon_not_owned':
      return '信标不属于你的小队';
    case 'not_squad_member':
      return '不是你的小队成员';
    case 'vehicle_unavailable':
      return '载具不可用';
    default:
      return reason || '';
  }
}

export interface MatchDeathInfo {
  killerLabel: string;
  weaponName?: string;
  headshot: boolean;
}

export interface MatchHudProps {
  match: MatchState | null;
  onRespawn?: (spawnId: string) => void;
  /** 本地玩家最近一次阵亡的击杀者/武器/爆头信息（来自服务器事件）。 */
  deathInfo?: MatchDeathInfo | null;
  /** 紧凑模式：只保留票数/计时/状态/重生面板，据点明细由据点条承载。 */
  compact?: boolean;
  /** 当前模式/目标说明（含 Bot 补位提示）。 */
  modeNote?: string;
  /** 重生时的关键提示（选择出生点/目标方向）。 */
  respawnHint?: string;
}

/**
 * Standalone Conquest HUD: tickets, timer, control points, match result,
 * death/respawn countdown and spawn selection. All data comes from the
 * authoritative MatchState frames sent by the server.
 */
export function MatchHud({
  match,
  onRespawn,
  deathInfo = null,
  compact = false,
  modeNote,
  respawnHint,
}: MatchHudProps) {
  if (!match) return null;
  const finished = match.status === MatchStatus.Finished;
  const respawnSeconds = (match.respawnRemainingMs / 1000).toFixed(1);
  return (
    <div className={`match-hud${compact ? ' compact' : ''}`} data-testid="match-hud">
      {!compact && <h3>征服模式</h3>}
      <div className="match-score" data-testid="match-score">
        <span className="match-team-blue">
          <span className="team-shape ally" aria-hidden="true" />
          <span className="sr-only">蓝队票数：</span>
          <strong data-testid="match-tickets-blue">{formatTickets(match.blueTickets)}</strong>
        </span>
        <span className="match-timer-wrap">
          <span className="sr-only">剩余时间：</span>
          <strong className="match-timer" data-testid="match-timer">
            {finished ? '0:00' : formatClock(match.timeRemainingMs)}
          </strong>
        </span>
        <span className="match-team-red">
          <span className="sr-only">红队票数：</span>
          <strong data-testid="match-tickets-red">{formatTickets(match.redTickets)}</strong>
          <span className="team-shape enemy" aria-hidden="true" />
        </span>
      </div>
      <p
        className={compact ? 'sr-only match-status-row' : 'hint match-status-row'}
        data-testid="match-status"
      >
        {finished ? '对局已结束' : '对局进行中'} · {teamLabel(match.team)}
        {modeNote && (
          <>
            {' · '}
            <span data-testid="match-mode-note">{modeNote}</span>
          </>
        )}
      </p>
      {finished && (
        <p className="match-result" data-testid="match-result">
          结果：{match.winner === 0 ? '平局' : `${teamLabel(match.winner)}获胜`} · 原因：{reasonLabel(match.reason)}
        </p>
      )}

      {!compact && (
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
      )}

      {match.dead && (
        <div className="respawn-panel" data-testid="respawn-panel">
          <p className="error" data-testid="respawn-status">
            {match.canRespawn
              ? '已阵亡 · 可重生，请选择出生点'
              : `已阵亡 · 重生倒计时 ${respawnSeconds}s`}
          </p>
          {deathInfo && (
            <p className="hint respawn-death-reason" data-testid="respawn-death-reason">
              击杀者：{deathInfo.killerLabel}
              {deathInfo.weaponName ? ` · ${deathInfo.weaponName}` : ''}
              {deathInfo.headshot ? ' · 爆头' : ''}
            </p>
          )}
          {respawnHint && (
            <p className="hint respawn-hint" data-testid="respawn-hint">
              {respawnHint}
            </p>
          )}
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
                {spawnLabel(sp.id, sp.kind, sp.name)}
                {sp.locked
                  ? '（重生锁定）'
                  : !sp.available
                    ? `（${spawnUnavailableReason(sp.reason) || '不可用'}）`
                    : ''}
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
