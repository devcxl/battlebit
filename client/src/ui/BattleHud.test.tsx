import { render, screen } from '@testing-library/react';
import { BattleHud } from './BattleHud';
import type { GameSessionDebug } from '../net/game-client';
import { MatchStatus, SpawnKind, type MatchState } from '../protocol';

function matchState(overrides: Partial<MatchState> = {}): MatchState {
  return {
    status: MatchStatus.Running,
    blueTickets: 480,
    redTickets: 450.5,
    timeRemainingMs: 61000,
    elapsedMs: 29000,
    durationMs: 90000,
    winner: 0,
    reason: '',
    points: [
      {
        id: 'A',
        name: 'A',
        owner: 1,
        progress: 0.42,
        progressTeam: 1,
        spawnLocked: true,
        posX: 0,
        posY: 0,
        posZ: 0,
        radius: 18,
      },
    ],
    spawns: [{ id: 'base', kind: SpawnKind.Base, available: true, locked: false }],
    dead: false,
    respawnRemainingMs: 0,
    canRespawn: false,
    team: 1,
    tick: 100,
    ...overrides,
  };
}

function debug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 100,
    lastProcessedSeq: 5,
    nextSeq: 6,
    pendingInputs: 1,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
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
      decalCapacity: 32,
      decalActive: 0,
      decalSpawned: 0,
      decalReuses: 0,
      hud: {
        health: 72,
        armor: 30,
        dead: false,
        ammo: 18,
        reserve: 90,
        weaponNumericId: 1,
        reloading: true,
        switching: false,
        ads: true,
        kills: 3,
        deaths: 1,
      },
    },
    match: matchState(),
    feed: [
      {
        id: 1,
        kind: 'kill',
        text: '你 击杀了 玩家#2（爆头）',
        tick: 90,
        actorId: 1,
        targetId: 2,
        weaponNumericId: 1,
        headshot: true,
        team: 0,
        important: true,
      },
      {
        id: 2,
        kind: 'capture',
        text: '蓝队占领了据点 A',
        tick: 80,
        actorId: 1,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: 1,
        important: true,
      },
    ],
    roomId: 'room-1',
    ...overrides,
  };
}

describe('BattleHud', () => {
  it('maps authoritative HUD fields from snapshot/event state', () => {
    render(<BattleHud debug={debug()} />);
    expect(screen.getByTestId('hud-health')).toHaveTextContent('72');
    expect(screen.getByTestId('hud-health-bar')).toHaveStyle({ width: '72%' });
    expect(screen.getByTestId('hud-armor')).toHaveTextContent('30');
    expect(screen.getByTestId('hud-armor-bar')).toHaveStyle({ width: '30%' });
    expect(screen.getByTestId('hud-ammo')).toHaveTextContent('18');
    expect(screen.getByTestId('hud-ammo')).toHaveTextContent('90');
    expect(screen.getByTestId('hud-weapon-name')).toHaveTextContent('试作步枪');
    expect(screen.getByTestId('hud-reload')).toBeInTheDocument();
    expect(screen.getByTestId('hud-ads')).toBeInTheDocument();
    expect(screen.getByTestId('hud-kills')).toHaveTextContent('3');
    expect(screen.getByTestId('hud-deaths')).toHaveTextContent('1');
    expect(screen.getByTestId('hud-points')).toHaveTextContent('300');

    expect(screen.getByTestId('match-tickets-blue')).toHaveTextContent('480');
    expect(screen.getByTestId('match-tickets-red')).toHaveTextContent('450.5');
    expect(screen.getByTestId('match-timer')).toHaveTextContent('1:01');
    expect(screen.getByTestId('hud-point-A')).toHaveAttribute('data-owner', '1');
    expect(screen.getByTestId('hud-point-A')).toHaveAttribute('data-locked', 'true');
    expect(screen.getByTestId('hud-point-A')).toHaveTextContent('蓝方');
    expect(screen.getByTestId('hud-point-A')).toHaveTextContent('重生锁定');
    expect(screen.getByTestId('hud-point-A-progress')).toHaveTextContent('42%');
    expect(screen.getByTestId('match-point-A')).toHaveTextContent('42%');
    expect(screen.getByTestId('hud-feed-1')).toHaveTextContent('你 击杀了 玩家#2');
    expect(screen.getByTestId('hud-announcement')).toHaveTextContent('蓝队占领了据点 A');
  });

  it('shows dynamic crosshair gap shrinking in ADS and hit/kill feedback', () => {
    const hip = debug();
    hip.combat.hud.ads = false;
    hip.combat.hud.reloading = false;
    const { unmount } = render(<BattleHud debug={hip} />);
    const hipGap = Number(screen.getByTestId('hud-crosshair').getAttribute('data-gap'));
    unmount();

    render(<BattleHud debug={debug()} />);
    const adsGap = Number(screen.getByTestId('hud-crosshair').getAttribute('data-gap'));
    expect(adsGap).toBeLessThan(hipGap);
    expect(screen.getByTestId('hud-crosshair')).toHaveAttribute('data-ads', 'true');
  });

  it('renders hit marker, headshot/kill states and damage flash', () => {
    const d = debug();
    d.combat.hitMarker = 0.1;
    d.combat.hitHeadshot = true;
    d.combat.hitKilled = true;
    d.combat.damageFlash = 0.2;
    render(<BattleHud debug={d} />);
    expect(screen.getByTestId('hud-hit-marker')).toHaveTextContent('击杀');
    expect(screen.getByTestId('hud-hit-marker')).toHaveAttribute('data-kill', 'true');
    expect(screen.getByTestId('hud-hit-text')).toHaveTextContent('击杀!');
    expect(screen.getByTestId('hud-damage-flash')).toBeInTheDocument();
  });

  it('can be hidden without clearing session data and shows settlement state', () => {
    const { container, rerender } = render(<BattleHud debug={debug()} visible={false} />);
    expect(container).toBeEmptyDOMElement();
    const finished = debug({
      match: matchState({
        status: MatchStatus.Finished,
        winner: 2,
        reason: 'tickets_depleted',
        blueTickets: 0,
        redTickets: 120,
        timeRemainingMs: 0,
      }),
    });
    rerender(<BattleHud debug={finished} visible />);
    expect(screen.getByTestId('match-status')).toHaveTextContent('对局已结束');
    expect(screen.getByTestId('match-result')).toHaveTextContent('红队获胜');
    expect(screen.getByTestId('match-timer')).toHaveTextContent('0:00');
  });

  it('hides crosshair when dead', () => {
    const d = debug();
    d.combat.hud.dead = true;
    d.combat.hud.health = 0;
    render(<BattleHud debug={d} />);
    expect(screen.queryByTestId('hud-crosshair')).not.toBeInTheDocument();
    expect(screen.getByTestId('hud-alive')).toHaveTextContent('已阵亡');
  });
});
