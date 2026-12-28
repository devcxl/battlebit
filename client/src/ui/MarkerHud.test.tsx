import { fireEvent, render, screen } from '@testing-library/react';
import { MarkerHud } from './MarkerHud';
import { buildMarkerModel, markerReasonLabel, shortcutLabel } from './social-model';
import { MarkerScope, MarkerType, type Marker, type MarkerState, type SquadState } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';

function marker(overrides: Partial<Marker> = {}): Marker {
  return {
    id: 1,
    ownerId: 1,
    team: 1,
    squadId: '',
    type: MarkerType.Enemy,
    scope: MarkerScope.Team,
    posX: 12,
    posY: 0,
    posZ: 0,
    yaw: 0,
    createdTick: 100,
    expireTick: 100 + 15 * 60,
    ...overrides,
  };
}

function state(markers: Marker[], tick = 100): MarkerState {
  return { tick, markers };
}

function squad(squadId: string): SquadState {
  return { tick: 100, squadId, team: 1, leaderId: 1, members: [], squads: [] };
}

function debug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 100,
    lastProcessedSeq: 1,
    nextSeq: 2,
    pendingInputs: 0,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 10,
    entities: 1,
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
    squad: null,
    feed: [],
    roomId: 'room-1',
    chatMessages: [],
    chatRejected: null,
    markers: state([]),
    markerRejected: null,
    ...overrides,
  };
}

describe('MarkerHud', () => {
  it('selects marker type/scope and places with shortcut or button', () => {
    const onPlace = vi.fn();
    render(<MarkerHud debug={debug()} onPlace={onPlace} />);
    fireEvent.click(screen.getByTestId(`marker-type-${MarkerType.Attack}`));
    fireEvent.click(screen.getByTestId('marker-place'));
    expect(onPlace).toHaveBeenLastCalledWith(MarkerType.Attack, MarkerScope.Team);

    // Default shortcut KeyZ places a marker.
    fireEvent.keyDown(window, { code: 'KeyZ' });
    expect(onPlace).toHaveBeenLastCalledWith(MarkerType.Attack, MarkerScope.Team);

    // Typing in an input does not trigger marker shortcut.
    const input = document.createElement('input');
    document.body.appendChild(input);
    onPlace.mockClear();
    fireEvent.keyDown(input, { code: 'KeyZ' });
    expect(onPlace).not.toHaveBeenCalled();
    input.remove();
  });

  it('squad scope is disabled without a squad and enabled when in one', () => {
    const onPlace = vi.fn();
    const { rerender } = render(<MarkerHud debug={debug()} onPlace={onPlace} />);
    expect(screen.getByTestId('marker-scope-squad')).toBeDisabled();
    rerender(<MarkerHud debug={debug({ squad: squad('blue-1') })} onPlace={onPlace} />);
    expect(screen.getByTestId('marker-scope-squad')).toBeEnabled();
    fireEvent.click(screen.getByTestId('marker-scope-squad'));
    fireEvent.click(screen.getByTestId('marker-place'));
    expect(onPlace).toHaveBeenLastCalledWith(MarkerType.Enemy, MarkerScope.Squad);
  });

  it('lists visible markers with type/owner/scope/distance/countdown and deletes own markers', () => {
    const onDelete = vi.fn();
    const markers = [
      marker({ id: 3, ownerId: 1, type: MarkerType.Defend, scope: MarkerScope.Squad, squadId: 'blue-1', expireTick: 100 + 10 * 60 }),
      marker({ id: 4, ownerId: 2, type: MarkerType.Enemy, scope: MarkerScope.Team, posX: 30, expireTick: 100 + 5 * 60 }),
      marker({ id: 5, ownerId: 2, type: MarkerType.Enemy, scope: MarkerScope.Team, expireTick: 100 }),
    ];
    render(
      <MarkerHud
        debug={debug({ markers: state(markers), squad: squad('blue-1') })}
        onDelete={onDelete}
      />,
    );
    const row3 = screen.getByTestId('marker-row-3');
    expect(row3).toHaveTextContent('防守');
    expect(row3).toHaveTextContent('你');
    expect(row3).toHaveTextContent('小队');
    expect(screen.getByTestId('marker-remaining-3')).toHaveTextContent('10s');
    expect(screen.getByTestId('marker-row-4')).toHaveTextContent('玩家#2');
    expect(screen.getByTestId('marker-row-4')).toHaveTextContent('30m');
    expect(screen.getByTestId('marker-remaining-4')).toHaveTextContent('5s');
    // Expired marker (expireTick <= state.tick) is hidden locally as well.
    expect(screen.queryByTestId('marker-row-5')).not.toBeInTheDocument();

    expect(screen.getByTestId('marker-delete-3')).toBeInTheDocument();
    expect(screen.queryByTestId('marker-delete-4')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('marker-delete-3'));
    expect(onDelete).toHaveBeenCalledWith(3);
  });

  it('shows server rejection and supports rebinding the shortcut key', () => {
    const onPlace = vi.fn();
    render(
      <MarkerHud
        debug={debug({ markerRejected: { reason: 'cooldown', action: 0, markerType: 1, tick: 1 } })}
        onPlace={onPlace}
      />,
    );
    expect(screen.getByTestId('marker-error')).toHaveTextContent('冷却');
    expect(markerReasonLabel('not_owner')).toContain('只能删除自己的标记');
    expect(shortcutLabel('KeyZ')).toBe('Z');

    fireEvent.click(screen.getByTestId('marker-rebind'));
    fireEvent.keyDown(window, { code: 'KeyX' });
    expect(screen.getByTestId('marker-shortcut')).toHaveTextContent('X');
    onPlace.mockClear();
    fireEvent.keyDown(window, { code: 'KeyZ' });
    expect(onPlace).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { code: 'KeyX' });
    expect(onPlace).toHaveBeenCalledTimes(1);
  });

  it('builds marker model with TTL countdown from server tick', () => {
    const model = buildMarkerModel(
      debug({
        markers: state([marker({ expireTick: 100 + 90 })], 100),
        displayedPos: { x: 0, y: 0, z: 0 },
      }),
    );
    expect(model.markers).toHaveLength(1);
    // Ceil(90/60)=2 seconds remaining.
    expect(model.markers[0].remainingSeconds).toBe(2);
    expect(model.markers[0].remainingText).toBe('2s');
    expect(model.markers[0].distanceText).toBe('12m');
  });
});
