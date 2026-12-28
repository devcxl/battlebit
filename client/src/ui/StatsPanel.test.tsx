import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PlayerStats } from '../auth/api';
import { StatsPanel } from './StatsPanel';

function makeStats(userId: string, nickname: string, overrides: Partial<PlayerStats['summary']> = {}): PlayerStats {
  return {
    userId,
    nickname,
    summary: {
      matches: 2,
      wins: 1,
      losses: 1,
      draws: 0,
      winRate: 0.5,
      kills: 7,
      deaths: 4,
      kd: 1.75,
      score: 950,
      captures: 1,
      ...overrides,
    },
    recentMatches: [
      {
        matchId: 'm2',
        map: 'training-400m',
        mode: 'conquest',
        winner: 2,
        reason: 'tickets_depleted',
        result: 'loss',
        blueTickets: 0,
        redTickets: 120,
        durationMs: 30000,
        startedAt: '2026-12-28T10:00:00Z',
        endedAt: '2026-12-28T10:00:30Z',
        team: 1,
        class: 'assault',
        kills: 2,
        deaths: 3,
        score: 200,
        captures: 0,
      },
    ],
  };
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('StatsPanel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads personal stats and looks up a public player', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/me/stats') return jsonResponse(makeStats('42', 'Me'));
        if (url === '/api/players/77/stats') {
          return jsonResponse(makeStats('77', 'Other', { matches: 5, wins: 4, kills: 20 }));
        }
        return jsonResponse({ error: 'not_found' }, 404);
      }),
    );
    render(<StatsPanel />);
    await waitFor(() => expect(screen.getByTestId('stats-matches')).toHaveTextContent('2'));
    expect(screen.getByTestId('stats-winrate')).toHaveTextContent('50.0%');
    expect(screen.getByTestId('stats-kills')).toHaveTextContent('7');
    expect(screen.getByTestId('stats-score')).toHaveTextContent('950');
    expect(screen.getByTestId('recent-match-0')).toHaveTextContent('training-400m / conquest');
    expect(screen.getByTestId('recent-match-0')).toHaveTextContent('票数耗尽');

    fireEvent.change(screen.getByTestId('player-lookup-input'), { target: { value: '77' } });
    fireEvent.click(screen.getByTestId('player-lookup-submit'));
    await waitFor(() => expect(screen.getByTestId('player-stats-nickname')).toHaveTextContent('Other'));
    expect(screen.getByTestId('player-stats')).toHaveTextContent('玩家 ID：77');
    expect(within(screen.getByTestId('my-stats')).getByTestId('stats-kills')).toHaveTextContent('7'); // personal summary unchanged
  });

  it('shows empty and error states', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/me/stats') {
          return jsonResponse({
            userId: '42',
            nickname: 'Empty',
            summary: { matches: 0, wins: 0, losses: 0, draws: 0, winRate: 0, kills: 0, deaths: 0, kd: 0, score: 0, captures: 0 },
            recentMatches: [],
          });
        }
        return jsonResponse({ error: 'not_found' }, 404);
      }),
    );
    render(<StatsPanel />);
    await waitFor(() => expect(screen.getByTestId('stats-empty')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('player-lookup-input'), { target: { value: 'bad' } });
    fireEvent.click(screen.getByTestId('player-lookup-submit'));
    await waitFor(() => expect(screen.getByTestId('player-stats-error')).toHaveTextContent('not_found'));
  });
});
