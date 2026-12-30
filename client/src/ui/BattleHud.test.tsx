import { act, fireEvent, render, screen } from '@testing-library/react';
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
    expect(screen.getByTestId('hud-objective-direction')).toHaveTextContent('目标 A');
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


describe('BattleHud progressive disclosure and layout contracts', () => {
  it('shows objective direction toward the nearest non-owned control point', () => {
    const d = debug();
    d.displayedPos = { x: 0, y: 0, z: 0 };
    d.predictedYaw = 0;
    d.match = matchState({
      team: 1,
      points: [
        { id: 'A', name: 'A', owner: 1, progress: 0, progressTeam: 0, spawnLocked: false, posX: 0, posY: 0, posZ: -50, radius: 10 },
        { id: 'B', name: 'B', owner: 2, progress: 0, progressTeam: 0, spawnLocked: false, posX: 30, posY: 0, posZ: 0, radius: 10 },
      ],
    });
    render(<BattleHud debug={d} />);
    const dir = screen.getByTestId('hud-objective-direction');
    expect(dir).toHaveTextContent('目标 B');
    expect(dir).toHaveTextContent('30 m');
    expect(dir).toHaveAttribute('data-angle', '90');
  });

  it('hides medical HUD for healthy non-medic and shows it for downed medic states', () => {
    const healthy = debug();
    healthy.medical = {
      tick: 100,
      playerId: 1,
      downed: false,
      dead: false,
      health: 100,
      maxHealth: 100,
      bleedingRemainingMs: 0,
      bandages: 6,
      maxBandages: 6,
      bandageCooldownMs: 0,
      action: 0,
      actionTargetId: 0,
      actionProgress: 0,
      beingRevivedBy: 0,
      reviveProgress: 0,
      draggedBy: 0,
      draggingTargetId: 0,
      medicKitActive: false,
      medicKitRemainingMs: 0,
      medicKitCooldownMs: 0,
      medicKitPlaceCooldownMs: 0,
      kits: [],
      canGiveUp: false,
    };
    const { rerender } = render(<BattleHud debug={healthy} />);
    expect(screen.queryByTestId('medical-hud')).not.toBeInTheDocument();
    rerender(<BattleHud debug={{ ...healthy, medical: { ...healthy.medical!, downed: true } }} />);
    expect(screen.getByTestId('medical-hud')).toBeInTheDocument();
    expect(screen.getByTestId('medical-downed')).toBeInTheDocument();
  });

  it('keeps the social dock collapsed by default and opens it via the toggle while keeping controls reachable', () => {
    render(<BattleHud debug={debug()} />);
    expect(screen.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('chat-hud')).not.toBeVisible();
    fireEvent.click(screen.getByTestId('hud-social-toggle'));
    expect(screen.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('chat-hud')).toBeVisible();
    fireEvent.click(screen.getByTestId('hud-social-toggle'));
    expect(screen.getByTestId('chat-hud')).not.toBeVisible();
    fireEvent.click(screen.getByTestId('hud-social-toggle'));
    fireEvent.click(screen.getByTestId('hud-chat-toggle'));
    expect(screen.getByTestId('chat-hud')).not.toBeVisible();
  });

  it('limits the kill feed to the latest three entries and auto-dismisses announcements', () => {
    vi.useFakeTimers();
    try {
      const d = debug();
      d.feed = Array.from({ length: 8 }, (_, index) => ({
        id: index + 1,
        kind: 'kill',
        text: `玩家#1 击杀了 玩家#${index + 2}`,
        tick: 100 + index,
        actorId: 1,
        targetId: index + 2,
        weaponNumericId: 1,
        headshot: false,
        team: 0,
        important: index === 7,
      }));
      render(<BattleHud debug={d} />);
      const items = screen.getByTestId('hud-feed').querySelectorAll('li');
      expect(items).toHaveLength(3);
      expect(items[0]).toHaveTextContent('玩家#9');
      expect(screen.getByTestId('hud-announcement')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(4300);
      });
      expect(screen.queryByTestId('hud-announcement')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-collapses non-core panels in compact mode', () => {
    const d = debug();
    d.squad = {
      tick: 1,
      squadId: '',
      team: 1,
      leaderId: 0,
      members: [],
      squads: [],
    };
    render(<BattleHud debug={d} compact panelsOpen={false} />);
    expect(screen.getByTestId('battle-hud')).toHaveAttribute('data-compact', 'true');
    expect(screen.queryByTestId('hud-side-left')).not.toBeInTheDocument();
    expect(screen.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not render developer debug meta text', () => {
    render(<BattleHud debug={debug()} />);
    expect(screen.queryByTestId('hud-meta')).not.toBeInTheDocument();
    expect(screen.getByTestId('battle-hud').textContent).not.toContain('准星间距');
  });
});

describe('BattleHud objective navigation, mode note and respawn hint (#162)', () => {
  it('shows direction, distance, target progress and next action without needing to face the point', () => {
    const d = debug();
    d.mapId = 'saltline-2km';
    d.displayedPos = { x: 0, y: 0, z: 0 };
    // 目标在正后方，仍显示方向/距离/进度/下一步。
    d.predictedYaw = Math.PI;
    d.match = matchState({
      team: 1,
      points: [
        { id: 'A', name: 'A', owner: 0, progress: 0.3, progressTeam: 1, spawnLocked: false, posX: 0, posY: 0, posZ: -30, radius: 18 },
        { id: 'B', name: 'B', owner: 2, progress: 0, progressTeam: 0, spawnLocked: false, posX: 200, posY: 0, posZ: 0, radius: 18 },
      ],
      spawns: [{ id: 'base', kind: SpawnKind.Base, available: true, locked: false }],
    });
    render(<BattleHud debug={d} />);
    expect(screen.getByTestId('match-mode-note')).toHaveTextContent('征服 2km');
    const dir = screen.getByTestId('hud-objective-direction');
    expect(dir).toHaveTextContent('目标 A（中立）· 30 m');
    expect(dir).toHaveAttribute('data-angle', '180');
    expect(screen.getByTestId('hud-objective-progress')).toHaveTextContent('30%');
    expect(screen.getByTestId('hud-objective-next')).toHaveTextContent('继续前往 A 并留在圈内（30%）');
    expect(screen.getByTestId('hud-point-A')).toHaveAttribute('data-target', 'true');
    expect(screen.getByTestId('hud-point-B')).toHaveAttribute('data-target', 'false');

    // 切换推荐目标：高亮与方向立即更新，不依赖世界标记/颜色。
    fireEvent.click(screen.getByTestId('hud-objective-cycle'));
    expect(screen.getByTestId('hud-objective-direction')).toHaveAttribute('data-point', 'B');
    expect(screen.getByTestId('hud-point-B')).toHaveAttribute('data-target', 'true');
    expect(screen.getByTestId('hud-objective-next')).toHaveTextContent('前往 B 并占领');
  });

  it('shows respawn guidance with target direction when dead', () => {
    const d = debug();
    d.match = matchState({
      team: 1,
      dead: true,
      canRespawn: true,
      points: [
        { id: 'A', name: 'A', owner: 0, progress: 0, progressTeam: 0, spawnLocked: false, posX: 0, posY: 0, posZ: -40, radius: 18 },
      ],
      spawns: [
        { id: 'base', kind: SpawnKind.Base, available: true, locked: false },
        { id: 'cp:A', kind: SpawnKind.ControlPoint, available: false, locked: true, reason: 'spawn_locked' },
      ],
    });
    render(<BattleHud debug={d} />);
    expect(screen.getByTestId('respawn-status')).toHaveTextContent('可重生');
    expect(screen.getByTestId('respawn-hint')).toHaveTextContent('点击下方出生点按提示重生');
    expect(screen.getByTestId('respawn-hint')).toHaveTextContent('A 方向');
    expect(screen.getByTestId('respawn-hint')).toHaveTextContent('40 m');
  });
});

describe('BattleHud V2 feel feedback (#223)', () => {
  it('shows headshot/kill ring, reload progress and death killer/weapon info', () => {
    const d = debug();
    d.combat.hitMarker = 0.2;
    d.combat.hitHeadshot = true;
    d.combat.hitKilled = false;
    d.combat.reloadProgress = 0.42;
    d.combat.deathInfo = { actorId: 2, weaponNumericId: 1, headshot: true, tick: 99 };
    d.match = matchState({ dead: true, canRespawn: true, respawnRemainingMs: 0 });
    const { rerender } = render(<BattleHud debug={d} />);
    expect(screen.getByTestId('hud-hit-ring')).toBeInTheDocument();
    expect(screen.getByTestId('hud-crosshair')).toHaveAttribute('data-headshot', 'true');
    expect(screen.getByTestId('hud-reload-progress')).toHaveAttribute('data-progress', '42');
    expect(screen.getByTestId('respawn-death-reason')).toHaveTextContent('击杀者：玩家#2');
    expect(screen.getByTestId('respawn-death-reason')).toHaveTextContent('爆头');

    d.combat.hitKilled = true;
    rerender(<BattleHud debug={d} />);
    expect(screen.getByTestId('hud-crosshair')).toHaveClass('kill');
  });

  it('marks low health for the vitals hint', () => {
    const d = debug();
    d.combat.hud.health = 20;
    render(<BattleHud debug={d} />);
    expect(screen.getByTestId('hud-vitals')).toHaveAttribute('data-low', 'true');
  });
});
