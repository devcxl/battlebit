import { useEffect, useRef, useState } from 'react';
import { MatchStatus, type MatchState } from '../protocol';
import { errorText, fetchMyStats, type RecentMatch } from '../auth/api';
import { formatClock, formatTickets, reasonLabel, teamLabel } from './hud-model';

export interface SettlementHud {
  kills: number;
  deaths: number;
  score: number;
}

export interface MatchSettlementProps {
  match: MatchState | null;
  hud?: SettlementHud | null;
  localPlayerId?: number;
}

export function recordMatchesState(record: RecentMatch, match: MatchState): boolean {
  if (record.winner !== match.winner || record.reason !== match.reason) return false;
  if (Math.abs(record.blueTickets - match.blueTickets) > 1 || Math.abs(record.redTickets - match.redTickets) > 1) {
    return false;
  }
  return Math.abs(record.durationMs - match.elapsedMs) <= 1500;
}

function resultLabel(winner: number): string {
  if (winner === 0) return '平局';
  return `${teamLabel(winner)}获胜`;
}

function formatDuration(ms: number): string {
  return formatClock(Math.max(0, ms));
}

/**
 * Post-match settlement overlay. Shows the authoritative result immediately
 * and polls /api/me/stats until the game service's async report has been
 * persisted, then displays the stored participant row so the settlement screen
 * is consistent with the match records page.
 */
export function MatchSettlement({ match, hud, localPlayerId }: MatchSettlementProps) {
  const [record, setRecord] = useState<RecentMatch | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'timeout' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const matchRef = useRef<MatchState | null>(match);
  matchRef.current = match;
  const finished = match?.status === MatchStatus.Finished;
  const matchKey = finished ? `${match.reason}:${match.winner}:${match.elapsedMs}:${match.blueTickets}:${match.redTickets}` : '';

  useEffect(() => {
    if (!finished || !matchKey) {
      setRecord(null);
      setStatus('idle');
      setError(null);
      setDismissed(false);
      return;
    }
    setDismissed(false);
    setRecord(null);
    setStatus('saving');
    setError(null);
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      if (cancelled) return;
      try {
        const stats = await fetchMyStats();
        if (cancelled) return;
        const current = matchRef.current;
        const found = current
          ? stats.recentMatches.find((entry) => recordMatchesState(entry, current))
          : undefined;
        if (found) {
          setRecord(found);
          setStatus('saved');
          return;
        }
        attempts += 1;
        if (attempts >= 40) {
          setStatus('timeout');
          return;
        }
        timer = setTimeout(poll, 500);
      } catch (err) {
        if (cancelled) return;
        attempts += 1;
        if (attempts >= 5) {
          setError(errorText(err));
          setStatus('error');
        } else {
          timer = setTimeout(poll, 500);
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [finished, matchKey]);

  if (!finished || !match || dismissed) return null;
  const winner = record?.winner ?? match.winner;
  const blueTickets = record?.blueTickets ?? match.blueTickets;
  const redTickets = record?.redTickets ?? match.redTickets;
  const durationMs = record?.durationMs ?? match.elapsedMs;
  const kills = record?.kills ?? hud?.kills ?? 0;
  const deaths = record?.deaths ?? hud?.deaths ?? 0;
  const score = record?.score ?? hud?.score ?? 0;
  const captures = record?.captures;
  const team = record?.team ?? match.team;
  const playerId = localPlayerId ?? 0;

  return (
    <div className="match-settlement" data-testid="match-settlement" role="dialog" aria-label="对局结算">
      <div className="settlement-card">
        <div className="settlement-head">
          <h2>对局结算</h2>
          <button
            type="button"
            className="btn secondary small"
            data-testid="settlement-close"
            onClick={() => setDismissed(true)}
          >
            关闭
          </button>
        </div>
        <p className="settlement-result" data-testid="settlement-result">
          {resultLabel(winner)} · {reasonLabel(match.reason)}
        </p>
        <dl className="settlement-grid">
          <dt>比分</dt>
          <dd data-testid="settlement-scoreline">
            蓝 <strong data-testid="settlement-blue-tickets">{formatTickets(blueTickets)}</strong> : 红{' '}
            <strong data-testid="settlement-red-tickets">{formatTickets(redTickets)}</strong>
          </dd>
          <dt>对局时长</dt>
          <dd data-testid="settlement-duration">{formatDuration(durationMs)}</dd>
          <dt>地图 / 模式</dt>
          <dd data-testid="settlement-map-mode">
            {record ? `${record.map} / ${record.mode}` : '—'}
          </dd>
          <dt>你的队伍</dt>
          <dd data-testid="settlement-team">
            {teamLabel(team)}
            {playerId > 0 ? ` · 玩家#${playerId}` : ''}
          </dd>
          <dt>击杀</dt>
          <dd data-testid="settlement-kills">{kills}</dd>
          <dt>死亡</dt>
          <dd data-testid="settlement-deaths">{deaths}</dd>
          <dt>得分</dt>
          <dd data-testid="settlement-score">{score}</dd>
          <dt>占点</dt>
          <dd data-testid="settlement-captures">{captures ?? '—'}</dd>
          <dt>兵种</dt>
          <dd data-testid="settlement-class">{record?.class ?? '—'}</dd>
        </dl>
        <p className="settlement-save" data-testid="settlement-save-status">
          {status === 'saved'
            ? `战绩已入库${record ? ` · ${record.matchId}` : ''}`
            : status === 'timeout'
              ? '结算已结束，战绩入库稍后可在战绩页查看'
              : status === 'error'
                ? `战绩读取失败：${error ?? 'request failed'}`
                : '正在保存战绩…'}
        </p>
      </div>
    </div>
  );
}
