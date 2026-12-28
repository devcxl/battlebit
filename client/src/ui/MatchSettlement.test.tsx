import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MatchState } from '../protocol';
import { MatchStatus } from '../protocol';
import type { PlayerStats, RecentMatch } from '../auth/api';
import { MatchSettlement, recordMatchesState } from './MatchSettlement';

function finishedMatch(overrides: Partial<MatchState> = {}): MatchState {
  return {
    status: MatchStatus.Finished,
    blueTickets: 500,
    redTickets: 420,
    timeRemainingMs: 0,
    elapsedMs: 75000,
    durationMs: 75000,
    winner: 1,
    reason: 'time_limit',
    points: [],
    spawns: [],
    dead: false,
    respawnRemainingMs: 0,
    canRespawn: false,
    team: 1,
    tick: 4500,
    ...overrides,
  };
}

function storedRecord(overrides: Partial<RecentMatch> = {}): RecentMatch {
  return {
    matchId: 'room-1-100',
    map: 'training-400m',
    mode: 'conquest',
    winner: 1,
    reason: 'time_limit',
    result: 'win',
    blueTickets: 500,
    redTickets: 420,
    durationMs: 75000,
    startedAt: '2026-12-28T10:00:00Z',
    endedAt: '2026-12-28T10:01:15Z',
    team: 1,
    class: 'assault',
    kills: 7,
    deaths: 2,
    score: 1200,
    captures: 3,
    ...overrides,
  };
}

function statsWith(record: RecentMatch): PlayerStats {
  return {
    userId: '42',
    nickname: 'Nick',
    summary: {
      matches: 1,
      wins: 1,
      losses: 0,
      draws: 0,
      winRate: 1,
      kills: record.kills,
      deaths: record.deaths,
      kd: record.kills / Math.max(1, record.deaths),
      score: record.score,
      captures: record.captures,
    },
    recentMatches: [record],
  };
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('MatchSettlement', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('matches persisted records by result, tickets and duration', () => {
    const match = finishedMatch();
    expect(recordMatchesState(storedRecord(), match)).toBe(true);
    expect(recordMatchesState(storedRecord({ winner: 2 }), match)).toBe(false);
    expect(recordMatchesState(storedRecord({ durationMs: 1000 }), match)).toBe(false);
    expect(recordMatchesState(storedRecord({ redTickets: 10 }), match)).toBe(false);
  });

  it('shows the persisted participant stats and save status once stored', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(statsWith(storedRecord()))));
    render(<MatchSettlement match={finishedMatch()} hud={{ kills: 1, deaths: 0, score: 100 }} localPlayerId={1} />);
    expect(screen.getByTestId('match-settlement')).toBeInTheDocument();
    expect(screen.getByTestId('settlement-result')).toHaveTextContent('蓝队获胜');
    await waitFor(() => expect(screen.getByTestId('settlement-save-status')).toHaveTextContent('战绩已入库'));
    expect(screen.getByTestId('settlement-kills')).toHaveTextContent('7');
    expect(screen.getByTestId('settlement-deaths')).toHaveTextContent('2');
    expect(screen.getByTestId('settlement-score')).toHaveTextContent('1200');
    expect(screen.getByTestId('settlement-captures')).toHaveTextContent('3');
    expect(screen.getByTestId('settlement-duration')).toHaveTextContent('1:15');
    expect(screen.getByTestId('settlement-map-mode')).toHaveTextContent('training-400m / conquest');
    expect(screen.getByTestId('settlement-class')).toHaveTextContent('assault');
  });

  it('polls until the async report is persisted and falls back to live hud values', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ userId: '42', nickname: 'Nick', summary: {}, recentMatches: [] }))
      .mockResolvedValue(jsonResponse(statsWith(storedRecord())));
    vi.stubGlobal('fetch', fetchMock);
    render(<MatchSettlement match={finishedMatch()} hud={{ kills: 1, deaths: 0, score: 100 }} />);
    expect(screen.getByTestId('settlement-save-status')).toHaveTextContent('正在保存战绩');
    expect(screen.getByTestId('settlement-kills')).toHaveTextContent('1');
    await waitFor(() => expect(screen.getByTestId('settlement-save-status')).toHaveTextContent('战绩已入库'), {
      timeout: 3000,
    });
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('settlement-kills')).toHaveTextContent('7');
  });

  it('renders nothing before the match finishes and can be dismissed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(statsWith(storedRecord()))));
    const { rerender } = render(<MatchSettlement match={finishedMatch({ status: MatchStatus.Running })} />);
    expect(screen.queryByTestId('match-settlement')).toBeNull();
    rerender(<MatchSettlement match={finishedMatch()} />);
    expect(screen.getByTestId('match-settlement')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settlement-close'));
    expect(screen.queryByTestId('match-settlement')).toBeNull();
  });
});
