import { fireEvent, render, screen } from '@testing-library/react';
import { MatchHud } from './MatchHud';
import { MatchStatus, SpawnKind, type MatchState } from '../protocol';

function baseMatch(overrides: Partial<MatchState> = {}): MatchState {
  return {
    status: MatchStatus.Running,
    blueTickets: 500,
    redTickets: 432.5,
    timeRemainingMs: 125000,
    elapsedMs: 60000,
    durationMs: 1800000,
    winner: 0,
    reason: '',
    points: [
      {
        id: 'A',
        name: 'Harbor',
        owner: 1,
        progress: 0.5,
        progressTeam: 2,
        spawnLocked: true,
        posX: -500,
        posY: 1,
        posZ: -420,
        radius: 70,
      },
      {
        id: 'B',
        name: 'Quarry',
        owner: 0,
        progress: 0,
        progressTeam: 0,
        spawnLocked: false,
        posX: -120,
        posY: 0,
        posZ: 120,
        radius: 65,
      },
    ],
    spawns: [
      { id: 'base', kind: SpawnKind.Base, available: true, locked: false },
      { id: 'cp:A', kind: SpawnKind.ControlPoint, available: false, locked: true },
    ],
    dead: false,
    respawnRemainingMs: 0,
    canRespawn: false,
    team: 1,
    tick: 120,
    ...overrides,
  };
}

describe('MatchHud', () => {
  it('renders nothing without match state', () => {
    const { container } = render(<MatchHud match={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows tickets, timer, points and spawn lock from server state', () => {
    render(<MatchHud match={baseMatch()} />);
    expect(screen.getByTestId('match-tickets-blue')).toHaveTextContent('500');
    expect(screen.getByTestId('match-tickets-red')).toHaveTextContent('432.5');
    expect(screen.getByTestId('match-timer')).toHaveTextContent('2:05');
    expect(screen.getByTestId('match-point-A')).toHaveTextContent('蓝方');
    expect(screen.getByTestId('match-point-A')).toHaveTextContent('50%');
    expect(screen.getByTestId('match-point-A')).toHaveTextContent('红队占领中');
    expect(screen.getByTestId('match-point-A')).toHaveTextContent('重生锁定');
    expect(screen.getByTestId('match-status')).toHaveTextContent('对局进行中');
    expect(screen.queryByTestId('respawn-panel')).not.toBeInTheDocument();
  });

  it('shows death countdown and disables locked spawns until ready', () => {
    const onRespawn = vi.fn();
    const { rerender } = render(
      <MatchHud
        match={baseMatch({ dead: true, respawnRemainingMs: 3200, canRespawn: false })}
        onRespawn={onRespawn}
      />,
    );
    expect(screen.getByTestId('respawn-panel')).toBeInTheDocument();
    expect(screen.getByTestId('respawn-status')).toHaveTextContent('3.2s');
    const locked = screen.getByTestId('respawn-option-cp:A');
    expect(locked).toBeDisabled();
    fireEvent.click(locked);
    expect(onRespawn).not.toHaveBeenCalled();

    rerender(
      <MatchHud
        match={baseMatch({ dead: true, respawnRemainingMs: 0, canRespawn: true })}
        onRespawn={onRespawn}
      />,
    );
    expect(screen.getByTestId('respawn-status')).toHaveTextContent('可重生');
    fireEvent.click(screen.getByTestId('respawn-option-base'));
    expect(onRespawn).toHaveBeenCalledWith('base');
  });

  it('shows squad beacon/member spawn options and owner rejection reasons', () => {
    render(
      <MatchHud
        match={baseMatch({
          dead: true,
          canRespawn: true,
          spawns: [
            { id: 'beacon:blue-1-1', kind: SpawnKind.Beacon, available: true, locked: false, name: '信标 blue-1-1' },
            { id: 'beacon:red-1-1', kind: SpawnKind.Beacon, available: false, locked: false, reason: 'beacon_not_owned', name: '信标 red-1-1' },
            { id: 'squad:9', kind: SpawnKind.SquadMember, available: false, locked: false, reason: 'not_squad_member', name: '队友 #9' },
          ],
        })}
      />,
    );
    const good = screen.getByTestId('respawn-option-beacon:blue-1-1');
    expect(good).toBeEnabled();
    expect(good).toHaveTextContent('信标 blue-1-1 出生点');
    const enemyBeacon = screen.getByTestId('respawn-option-beacon:red-1-1');
    expect(enemyBeacon).toBeDisabled();
    expect(enemyBeacon).toHaveTextContent('信标不属于你的小队');
    const squadmate = screen.getByTestId('respawn-option-squad:9');
    expect(squadmate).toBeDisabled();
    expect(squadmate).toHaveTextContent('不是你的小队成员');
  });

  it('shows settlement result and reason', () => {
    render(
      <MatchHud
        match={baseMatch({
          status: MatchStatus.Finished,
          winner: 2,
          reason: 'tickets_depleted',
          blueTickets: 0,
          redTickets: 213,
          timeRemainingMs: 0,
        })}
      />,
    );
    expect(screen.getByTestId('match-status')).toHaveTextContent('对局已结束');
    expect(screen.getByTestId('match-result')).toHaveTextContent('红队获胜');
    expect(screen.getByTestId('match-result')).toHaveTextContent('票数耗尽');
    expect(screen.getByTestId('match-timer')).toHaveTextContent('0:00');
  });

  it('shows draw settlement for time limit tie', () => {
    render(
      <MatchHud
        match={baseMatch({
          status: MatchStatus.Finished,
          winner: 0,
          reason: 'time_limit_tie',
          timeRemainingMs: 0,
        })}
      />,
    );
    expect(screen.getByTestId('match-result')).toHaveTextContent('平局');
    expect(screen.getByTestId('match-result')).toHaveTextContent('票数相同平局');
  });
});
