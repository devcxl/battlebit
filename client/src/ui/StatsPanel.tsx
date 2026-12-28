import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  errorText,
  fetchMyStats,
  fetchPlayerStats,
  type PlayerStats,
  type RecentMatch,
} from '../auth/api';
import { formatClock, reasonLabel, teamLabel } from './hud-model';

function resultText(entry: RecentMatch): string {
  if (entry.winner === 0) return '平局';
  const team = teamLabel(entry.team);
  return entry.result === 'win' ? `${team}胜` : entry.result === 'loss' ? `${team}负` : '平局';
}

function percent(v: number): string {
  if (!Number.isFinite(v)) return '0%';
  return `${(v * 100).toFixed(1)}%`;
}

function StatsSummaryView({ stats }: { stats: PlayerStats }) {
  const s = stats.summary;
  return (
    <>
      <dl className="stats-summary" data-testid="stats-summary">
        <dt>总局数</dt>
        <dd data-testid="stats-matches">{s.matches}</dd>
        <dt>胜 / 负 / 平</dt>
        <dd data-testid="stats-record">
          <span data-testid="stats-wins">{s.wins}</span> / <span data-testid="stats-losses">{s.losses}</span> /{' '}
          <span data-testid="stats-draws">{s.draws}</span>
        </dd>
        <dt>胜率</dt>
        <dd data-testid="stats-winrate">{percent(s.winRate)}</dd>
        <dt>击杀 / 死亡</dt>
        <dd data-testid="stats-kd">
          <span data-testid="stats-kills">{s.kills}</span> / <span data-testid="stats-deaths">{s.deaths}</span>
        </dd>
        <dt>K/D</dt>
        <dd data-testid="stats-kd-ratio">{s.kd.toFixed(2)}</dd>
        <dt>得分</dt>
        <dd data-testid="stats-score">{s.score}</dd>
        <dt>占点</dt>
        <dd data-testid="stats-captures">{s.captures}</dd>
      </dl>
      {stats.recentMatches.length === 0 ? (
        <p className="muted" data-testid="stats-empty">
          暂无对局战绩
        </p>
      ) : (
        <ul className="recent-matches" data-testid="recent-matches">
          {stats.recentMatches.map((m, idx) => (
            <li key={m.matchId} data-testid={`recent-match-${idx}`}>
              <div className="recent-match-head">
                <strong>
                  {m.map} / {m.mode}
                </strong>
                <span>{resultText(m)}</span>
              </div>
              <div className="recent-match-meta">
                胜方：{m.winner === 0 ? '平局' : teamLabel(m.winner)} · 原因：{reasonLabel(m.reason)} · 时长{' '}
                {formatClock(m.durationMs)} · 比分 {m.blueTickets}:{m.redTickets}
              </div>
              <div className="recent-match-stats">
                击杀 {m.kills} · 死亡 {m.deaths} · 得分 {m.score} · 占点 {m.captures} · 兵种 {m.class}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Personal match stats and public player stats lookup. */
export function StatsPanel() {
  const [mine, setMine] = useState<PlayerStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playerId, setPlayerId] = useState('');
  const [player, setPlayer] = useState<PlayerStats | null>(null);
  const [playerLoading, setPlayerLoading] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);

  const loadMine = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMine(await fetchMyStats());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMine();
  }, [loadMine]);

  const handleLookup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const id = playerId.trim();
    if (!id) return;
    setPlayerLoading(true);
    setPlayerError(null);
    setPlayer(null);
    try {
      setPlayer(await fetchPlayerStats(id));
    } catch (err) {
      setPlayerError(errorText(err));
    } finally {
      setPlayerLoading(false);
    }
  };

  return (
    <div className="stats-panel" data-testid="stats-panel">
      <div className="stats-header">
        <h2>战绩</h2>
        <button
          type="button"
          className="btn secondary small"
          data-testid="stats-refresh"
          onClick={() => void loadMine()}
          disabled={loading}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>
      <div data-testid="my-stats">
        <h3>我的战绩</h3>
        {loading && !mine && (
          <p className="muted" data-testid="my-stats-loading">
            加载战绩…
          </p>
        )}
        {error && (
          <p className="error" role="alert" data-testid="my-stats-error">
            {error}
          </p>
        )}
        {mine && <StatsSummaryView stats={mine} />}
      </div>
      <form className="player-lookup" data-testid="player-lookup-form" onSubmit={handleLookup}>
        <h3>查看玩家战绩</h3>
        <div className="player-lookup-row">
          <input
            aria-label="玩家 ID"
            data-testid="player-lookup-input"
            placeholder="输入玩家 ID"
            value={playerId}
            onChange={(e) => setPlayerId(e.target.value)}
          />
          <button type="submit" className="btn secondary small" data-testid="player-lookup-submit" disabled={playerLoading}>
            {playerLoading ? '查询中…' : '查询'}
          </button>
        </div>
      </form>
      {playerError && (
        <p className="error" role="alert" data-testid="player-stats-error">
          {playerError}
        </p>
      )}
      {player && (
        <div data-testid="player-stats">
          <h3 data-testid="player-stats-nickname">{player.nickname}</h3>
          <p className="hint" data-testid="player-stats-id">
            玩家 ID：{player.userId}
          </p>
          <StatsSummaryView stats={player} />
        </div>
      )}
    </div>
  );
}
