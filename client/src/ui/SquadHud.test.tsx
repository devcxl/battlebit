import { fireEvent, render, screen } from '@testing-library/react';
import { SquadHud } from './SquadHud';
import { buildSquadModel } from './squad-model';
import { SquadAction, type SquadState } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';

function squadState(overrides: Partial<SquadState> = {}): SquadState {
  return {
    tick: 120,
    squadId: '',
    team: 1,
    leaderId: 0,
    members: [],
    squads: [
      { id: 'blue-1', team: 1, leaderId: 1, memberCount: 1, maxMembers: 8, full: false },
      { id: 'blue-2', team: 1, leaderId: 9, memberCount: 8, maxMembers: 8, full: true },
    ],
    ...overrides,
  };
}

function debug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 120,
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
    squadDenied: null,
    feed: [],
    roomId: 'room-1',
    ...overrides,
  };
}

describe('SquadHud', () => {
  it('renders nothing without authoritative squad state', () => {
    const { container } = render(<SquadHud debug={debug({ squad: null })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lists team squads with create/join actions and disables full squads', () => {
    const onSquadAction = vi.fn();
    render(<SquadHud debug={debug()} onSquadAction={onSquadAction} />);
    expect(screen.getByTestId('squad-status')).toHaveTextContent('未加入小队');
    expect(screen.getByTestId('squad-create')).toBeInTheDocument();
    expect(screen.queryByTestId('squad-leave')).not.toBeInTheDocument();
    const join = screen.getByTestId('squad-join-blue-1');
    expect(join).toBeEnabled();
    fireEvent.click(join);
    expect(onSquadAction).toHaveBeenCalledWith(SquadAction.Join, 'blue-1');
    fireEvent.click(screen.getByTestId('squad-create'));
    expect(onSquadAction).toHaveBeenCalledWith(SquadAction.Create);
    const full = screen.getByTestId('squad-join-blue-2');
    expect(full).toBeDisabled();
    expect(full).toHaveTextContent('已满');
    expect(screen.getByTestId('squad-row-blue-2')).toHaveAttribute('data-full', 'true');
  });

  it('shows member status, class, position/distance and leader markers', () => {
    const state = squadState({
      squadId: 'blue-1',
      leaderId: 1,
      members: [
        {
          playerId: 1,
          team: 1,
          leader: true,
          alive: true,
          downed: false,
          health: 100,
          posX: 10,
          posY: 0,
          posZ: 0,
          yaw: 0,
          classId: 'medic',
        },
        {
          playerId: 3,
          team: 1,
          leader: false,
          alive: false,
          downed: true,
          health: 0,
          posX: 13,
          posY: 0,
          posZ: -4,
          yaw: 1,
          classId: 'support',
        },
        {
          playerId: 5,
          team: 1,
          leader: false,
          alive: false,
          downed: false,
          health: 0,
          posX: 10,
          posY: 0,
          posZ: 0,
          yaw: 0,
          classId: '',
        },
      ],
      squads: [{ id: 'blue-1', team: 1, leaderId: 1, memberCount: 3, maxMembers: 8, full: false }],
    });
    render(<SquadHud debug={debug({ squad: state })} />);
    expect(screen.getByTestId('squad-status')).toHaveTextContent('当前小队：blue-1');
    expect(screen.getByTestId('squad-status')).toHaveTextContent('小队队长：玩家#1');
    const leader = screen.getByTestId('squad-member-1');
    expect(leader).toHaveAttribute('data-leader', 'true');
    expect(leader).toHaveAttribute('data-status', 'alive');
    expect(leader).toHaveTextContent('玩家#1');
    expect(leader).toHaveTextContent('（你）');
    expect(leader).toHaveTextContent('队长');
    expect(leader).toHaveTextContent('医疗兵');
    expect(leader).toHaveTextContent('存活');
    expect(leader).toHaveTextContent('距离 0m');
    expect(leader).toHaveTextContent('位置 (10.0, 0.0, 0.0)');

    const downed = screen.getByTestId('squad-member-3');
    expect(downed).toHaveAttribute('data-leader', 'false');
    expect(downed).toHaveAttribute('data-status', 'downed');
    expect(downed).toHaveTextContent('支援兵');
    expect(downed).toHaveTextContent('倒地');
    expect(downed).toHaveTextContent('距离 5m');

    const dead = screen.getByTestId('squad-member-5');
    expect(dead).toHaveAttribute('data-status', 'dead');
    expect(dead).toHaveTextContent('死亡');
    expect(dead).toHaveTextContent('通用兵');
  });

  it('renders leave action, disabled join for in-squad players and denial reason', () => {
    const onSquadAction = vi.fn();
    render(
      <SquadHud
        debug={debug({
          squad: squadState({
            squadId: 'blue-1',
            leaderId: 1,
            members: [
              {
                playerId: 1,
                team: 1,
                leader: true,
                alive: true,
                downed: false,
                health: 100,
                posX: 10,
                posY: 0,
                posZ: 0,
                yaw: 0,
                classId: 'assault',
              },
            ],
          }),
          squadDenied: { reason: 'squad_full', action: SquadAction.Join, tick: 120 },
        })}
        onSquadAction={onSquadAction}
      />,
    );
    expect(screen.getByTestId('squad-error')).toHaveTextContent('小队已满员');
    fireEvent.click(screen.getByTestId('squad-leave'));
    expect(onSquadAction).toHaveBeenCalledWith(SquadAction.Leave);
    expect(screen.getByTestId('squad-join-blue-1')).toBeDisabled();
    expect(screen.getByTestId('squad-join-blue-1')).toHaveTextContent('需先离队');
  });

  it('builds a pure view model with null distance when no local position exists', () => {
    const model = buildSquadModel(
      debug({
        displayedPos: null,
        authoritativePos: null,
        squad: squadState({
          squadId: 'blue-1',
          leaderId: 1,
          members: [
            {
              playerId: 1,
              team: 1,
              leader: true,
              alive: true,
              downed: false,
              health: 90,
              posX: 0,
              posY: 0,
              posZ: 0,
              yaw: 0,
              classId: 'assault',
            },
          ],
        }),
      }),
    );
    expect(model).not.toBeNull();
    expect(model?.inSquad).toBe(true);
    expect(model?.members[0].classLabel).toBe('突击兵');
    expect(model?.members[0].distanceText).toBe('—');
    expect(model?.maxMembers).toBe(8);
  });
});

describe('SquadHud 2km map sync', () => {
  it('does not show a self distance of 500m when local and server positions agree', () => {
    const model = buildSquadModel(
      debug({
        displayedPos: { x: -699.95, y: 2.45, z: -89.67 },
        authoritativePos: { x: -699.95, y: 2.45, z: -89.67 },
        squad: squadState({
          squadId: 'blue-1',
          leaderId: 1,
          members: [
            {
              playerId: 1,
              team: 1,
              leader: true,
              alive: true,
              downed: false,
              health: 100,
              posX: -699.95,
              posY: 2.45,
              posZ: -89.67,
              yaw: 0,
              classId: 'assault',
            },
          ],
        }),
      }),
    );
    expect(model?.members[0].isSelf).toBe(true);
    expect(model?.members[0].distanceMeters).toBeLessThan(1);
    expect(model?.members[0].distanceText).toBe('0m');
    expect(model?.members[0].distanceText).not.toBe('500m');
  });
});
