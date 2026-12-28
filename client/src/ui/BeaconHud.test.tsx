import { fireEvent, render, screen } from '@testing-library/react';
import { BeaconHud } from './BeaconHud';
import { BattleHud } from './BattleHud';
import { BeaconAction, type BeaconState, type SquadState } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';

function beaconState(overrides: Partial<BeaconState> = {}): BeaconState {
  return {
    tick: 700,
    cooldownRemainingMs: 0,
    cooldownTotalMs: 120000,
    canPlace: true,
    hasActiveBeacon: false,
    activeBeaconId: '',
    beacons: [],
    ...overrides,
  };
}

function squadState(overrides: Partial<SquadState> = {}): SquadState {
  return {
    tick: 700,
    squadId: 'blue-1',
    team: 1,
    leaderId: 1,
    members: [],
    squads: [],
    ...overrides,
  };
}

function debug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 700,
    lastProcessedSeq: 5,
    nextSeq: 6,
    pendingInputs: 0,
    predictedPos: { x: 10, y: 0, z: 0 },
    displayedPos: { x: 10, y: 0, z: 0 },
    authoritativePos: { x: 10, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 20,
    entities: 2,
    corrections: 0,
    lastCorrection: 0,
    combat: {
      recoilPitch: 0,
      recoilYaw: 0,
      muzzleFlash: 0,
      hitMarker: 0,
      hitHeadshot: false,
      hitKilled: false,
      damageFlash: 0,
      tracers: [],
      decalCapacity: 0,
      decalActive: 0,
      decalSpawned: 0,
      decalReuses: 0,
      hud: {
        health: 100,
        armor: 0,
        dead: false,
        ammo: 30,
        reserve: 120,
        weaponNumericId: 1,
        reloading: false,
        switching: false,
        ads: false,
        kills: 0,
        deaths: 0,
      },
    },
    match: null,
    squad: squadState(),
    beacons: beaconState(),
    beaconDenied: null,
    feed: [],
    roomId: 'room-1',
    ...overrides,
  };
}

describe('BeaconHud', () => {
  it('allows only the squad leader to place when ready and sends place action', () => {
    const onRequest = vi.fn();
    render(<BeaconHud debug={debug()} onBeaconRequest={onRequest} />);
    expect(screen.getByTestId('beacon-hud')).toHaveAttribute('data-leader', 'true');
    expect(screen.getByTestId('beacon-status')).toHaveTextContent('就绪');
    const btn = screen.getByTestId('beacon-place');
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onRequest).toHaveBeenCalledWith(BeaconAction.Place);
  });

  it('disables placement for non-leaders and shows leader-only status', () => {
    const onRequest = vi.fn();
    render(
      <BeaconHud
        debug={debug({
          playerId: 2,
          squad: squadState({ leaderId: 1 }),
          beacons: beaconState({ canPlace: false }),
        })}
        onBeaconRequest={onRequest}
      />,
    );
    expect(screen.getByTestId('beacon-hud')).toHaveAttribute('data-leader', 'false');
    expect(screen.getByTestId('beacon-status')).toHaveTextContent('仅小队队长可放置信标');
    const btn = screen.getByTestId('beacon-place');
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onRequest).not.toHaveBeenCalled();
  });

  it('shows cooldown countdown and disables placement until ready', () => {
    render(
      <BeaconHud
        debug={debug({
          beacons: beaconState({
            canPlace: false,
            cooldownRemainingMs: 45300,
            cooldownTotalMs: 120000,
          }),
        })}
      />,
    );
    expect(screen.getByTestId('beacon-status')).toHaveTextContent('冷却中，剩余 45.3s');
    expect(screen.getByTestId('beacon-cooldown')).toHaveTextContent('45.3s / 120.0s');
    expect(screen.getByTestId('beacon-cooldown')).toHaveAttribute('data-remaining-ms', '45300');
    expect(screen.getByTestId('beacon-place')).toBeDisabled();
  });

  it('shows active beacon with HP and all beacons in the list, plus denied reason', () => {
    const state = beaconState({
      canPlace: false,
      hasActiveBeacon: true,
      activeBeaconId: 'blue-1-1',
      cooldownRemainingMs: 90000,
      beacons: [
        {
          id: 'blue-1-1',
          squadId: 'blue-1',
          team: 1,
          ownerId: 1,
          posX: 10,
          posY: 0,
          posZ: 2,
          yaw: 0,
          health: 70,
          maxHealth: 150,
          remainingMs: 0,
        },
        {
          id: 'red-2-2',
          squadId: 'red-2',
          team: 2,
          ownerId: 4,
          posX: -20,
          posY: 0,
          posZ: 8,
          yaw: 0,
          health: 150,
          maxHealth: 150,
          remainingMs: 30000,
        },
      ],
    });
    render(
      <BeaconHud
        debug={debug({
          beacons: state,
          beaconDenied: { reason: 'cooldown', action: 0, tick: 690 },
        })}
      />,
    );
    expect(screen.getByTestId('beacon-status')).toHaveTextContent('小队已有信标 blue-1-1');
    expect(screen.getByTestId('beacon-active')).toHaveTextContent('HP 70/150');
    expect(screen.getByTestId('beacon-blue-1-1')).toHaveTextContent('蓝队 · HP 70/150');
    expect(screen.getByTestId('beacon-red-2-2')).toHaveTextContent('红队 · HP 150/150');
    expect(screen.getByTestId('beacon-red-2-2')).toHaveTextContent('剩余 30.0s');
    expect(screen.getByTestId('beacon-error')).toHaveTextContent('信标冷却中');
    expect(screen.getByTestId('beacon-place')).toBeDisabled();
  });

  it('is embedded in BattleHud and wired to the callback', () => {
    const onBeaconRequest = vi.fn();
    render(<BattleHud debug={debug()} onBeaconRequest={onBeaconRequest} />);
    expect(screen.getByTestId('beacon-hud')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('beacon-place'));
    expect(onBeaconRequest).toHaveBeenCalledWith(BeaconAction.Place);
  });

  it('shows not-in-squad and waiting states', () => {
    const { rerender } = render(
      <BeaconHud debug={debug({ squad: squadState({ squadId: '', leaderId: 0 }), beacons: beaconState({ canPlace: false }) })} />,
    );
    expect(screen.getByTestId('beacon-status')).toHaveTextContent('未加入小队');
    expect(screen.getByTestId('beacon-place')).toBeDisabled();
    rerender(<BeaconHud debug={debug({ beacons: null })} />);
    expect(screen.getByTestId('beacon-hud')).toHaveAttribute('data-has-state', 'false');
    expect(screen.getByTestId('beacon-status')).toHaveTextContent('等待服务器信标状态');
  });
});
