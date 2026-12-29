import { buildHudDisclosure, buildObjectiveDirection } from './hud-model';
import type { GameSessionDebug } from '../net/game-client';
import { MatchStatus, type MatchState } from '../protocol';

function baseDebug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 1,
    lastProcessedSeq: 0,
    nextSeq: 0,
    pendingInputs: 0,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 0,
    entities: 1,
    corrections: 0,
    lastCorrection: 0,
    combat: {} as GameSessionDebug['combat'],
    match: null,
    feed: [],
    roomId: 'room-1',
    ...overrides,
  };
}

describe('HUD progressive disclosure model', () => {
  it('hides medical/squad/beacon without relevant state', () => {
    const d = buildHudDisclosure(baseDebug());
    expect(d).toEqual({ medical: false, squad: false, beacon: false });
  });

  it('shows medical for medic class or downed state', () => {
    const debug = baseDebug();
    expect(
      buildHudDisclosure({ ...debug, loadout: { classId: 'medic' } as GameSessionDebug['loadout'] }).medical,
    ).toBe(true);
    expect(
      buildHudDisclosure({
        ...debug,
        medical: { downed: true, dead: false, draggingTargetId: 0, draggedBy: 0, beingRevivedBy: 0, action: 0, medicKitActive: false, kits: [] } as never,
      }).medical,
    ).toBe(true);
    expect(
      buildHudDisclosure({
        ...debug,
        medical: { downed: false, dead: false, draggingTargetId: 0, draggedBy: 0, beingRevivedBy: 0, action: 0, medicKitActive: false, kits: [] } as never,
      }).medical,
    ).toBe(false);
  });
});

describe('objective direction model', () => {
  function match(overrides: Partial<MatchState> = {}): MatchState {
    return {
      status: MatchStatus.Running,
      blueTickets: 500,
      redTickets: 500,
      timeRemainingMs: 60000,
      elapsedMs: 0,
      durationMs: 60000,
      winner: 0,
      reason: '',
      points: [],
      spawns: [],
      dead: false,
      respawnRemainingMs: 0,
      canRespawn: false,
      team: 1,
      tick: 1,
      ...overrides,
    };
  }
  function hudMatch(m: MatchState) {
    return {
      status: m.status,
      running: true,
      finished: false,
      blueTickets: '500',
      redTickets: '500',
      timer: '1:00',
      timeRemainingMs: 60000,
      team: m.team,
      teamLabel: '蓝队',
      winner: 0,
      resultText: null,
      reason: '',
      points: m.points.map((p) => ({
        id: p.id,
        name: p.name,
        owner: p.owner,
        ownerLabel: p.owner === 1 ? '蓝方' : p.owner === 2 ? '红方' : '中立',
        progress: p.progress,
        progressPercent: p.progress * 100,
        progressTeam: p.progressTeam,
        progressTeamLabel: '蓝队',
        spawnLocked: p.spawnLocked,
        posX: p.posX,
        posZ: p.posZ,
        radius: p.radius,
      })),
      dead: false,
      canRespawn: false,
      respawnSeconds: '0.0',
      raw: m,
    };
  }

  it('points toward nearest non-owned point relative to yaw', () => {
    const m = match({
      team: 1,
      points: [
        { id: 'A', name: 'A', owner: 1, progress: 0, progressTeam: 0, spawnLocked: false, posX: 0, posY: 0, posZ: -10, radius: 5 },
        { id: 'B', name: 'B', owner: 2, progress: 0, progressTeam: 0, spawnLocked: false, posX: 30, posY: 0, posZ: 0, radius: 5 },
        { id: 'C', name: 'C', owner: 0, progress: 0, progressTeam: 0, spawnLocked: false, posX: 0, posY: 0, posZ: 100, radius: 5 },
      ],
    });
    const dir = buildObjectiveDirection(baseDebug(), hudMatch(m));
    expect(dir?.pointId).toBe('B');
    expect(dir?.text).toBe('目标 B（红方）· 30 m');
    expect(dir?.angleDeg).toBeCloseTo(90, 5);
  });

  it('returns null when position or match is unavailable', () => {
    const m = match({ points: [{ id: 'A', name: 'A', owner: 0, progress: 0, progressTeam: 0, spawnLocked: false, posX: 0, posY: 0, posZ: 0, radius: 5 }] });
    expect(buildObjectiveDirection(baseDebug({ displayedPos: null, authoritativePos: null, predictedPos: null }), hudMatch(m))).toBeNull();
    expect(buildObjectiveDirection(baseDebug(), null)).toBeNull();
  });
});


describe('objective guidance (direction, progress and next action)', () => {
  function match(overrides: Partial<MatchState> = {}): MatchState {
    return {
      status: MatchStatus.Running,
      blueTickets: 500,
      redTickets: 500,
      timeRemainingMs: 60000,
      elapsedMs: 0,
      durationMs: 60000,
      winner: 0,
      reason: '',
      points: [],
      spawns: [],
      dead: false,
      respawnRemainingMs: 0,
      canRespawn: false,
      team: 1,
      tick: 1,
      ...overrides,
    };
  }
  function hudMatch(m: MatchState) {
    return {
      status: m.status,
      running: true,
      finished: false,
      blueTickets: '500',
      redTickets: '500',
      timer: '1:00',
      timeRemainingMs: 60000,
      team: m.team,
      teamLabel: '蓝队',
      winner: 0,
      resultText: null,
      reason: '',
      points: m.points.map((p) => ({
        id: p.id,
        name: p.name,
        owner: p.owner,
        ownerLabel: p.owner === 1 ? '蓝方' : p.owner === 2 ? '红方' : '中立',
        progress: p.progress,
        progressPercent: p.progress * 100,
        progressTeam: p.progressTeam,
        progressTeamLabel: '蓝队',
        spawnLocked: p.spawnLocked,
        posX: p.posX,
        posZ: p.posZ,
        radius: p.radius,
      })),
      dead: m.dead,
      canRespawn: false,
      respawnSeconds: '0.0',
      raw: m,
    };
  }

  it('includes target progress and next action even when not facing the point', () => {
    const m = match({
      team: 1,
      points: [
        { id: 'A', name: 'A', owner: 0, progress: 0.25, progressTeam: 1, spawnLocked: false, posX: 0, posY: 0, posZ: -40, radius: 18 },
        { id: 'B', name: 'B', owner: 2, progress: 0, progressTeam: 0, spawnLocked: false, posX: 100, posY: 0, posZ: 0, radius: 18 },
      ],
    });
    // 玩家朝 -z（目标 A 正前方 40m，且在半径外）
    const dir = buildObjectiveDirection(baseDebug(), hudMatch(m));
    expect(dir?.pointId).toBe('A');
    expect(dir?.angleDeg).toBeCloseTo(0, 5);
    expect(dir?.progressPercent).toBeCloseTo(25, 5);
    expect(dir?.progressText).toBe('A 进度 25%（蓝队占领中）');
    expect(dir?.capturing).toBe(true);
    expect(dir?.insideRadius).toBe(false);
    expect(dir?.nextAction).toBe('继续前往 A 并留在圈内（25%）');

    // 背对目标仍返回方向与距离（不依赖是否看向目标）
    const behind = buildObjectiveDirection(baseDebug({ predictedYaw: Math.PI }), hudMatch(m));
    expect(behind?.pointId).toBe('A');
    expect(Math.abs(behind?.angleDeg ?? 0)).toBeGreaterThan(179);
    expect(behind?.text).toBe('目标 A（中立）· 40 m');
  });

  it('guides staying inside radius and supports explicit target selection', () => {
    const m = match({
      team: 1,
      points: [
        { id: 'A', name: 'A', owner: 0, progress: 0.4, progressTeam: 1, spawnLocked: false, posX: 0, posY: 0, posZ: -10, radius: 18 },
        { id: 'B', name: 'B', owner: 2, progress: 0, progressTeam: 0, spawnLocked: false, posX: 200, posY: 0, posZ: 0, radius: 18 },
      ],
    });
    const inside = buildObjectiveDirection(baseDebug(), hudMatch(m));
    expect(inside?.insideRadius).toBe(true);
    expect(inside?.nextAction).toBe('留在圈内占领 A（40%）');

    const selected = buildObjectiveDirection(baseDebug(), hudMatch(m), 'B');
    expect(selected?.pointId).toBe('B');
    expect(selected?.selected).toBe(true);
    expect(selected?.distanceMeters).toBeCloseTo(200, 5);
    expect(selected?.nextAction).toBe('前往 B 并占领');
  });

  it('suggests respawn guidance next action when dead', () => {
    const m = match({
      team: 1,
      dead: true,
      points: [
        { id: 'A', name: 'A', owner: 0, progress: 0, progressTeam: 0, spawnLocked: false, posX: 0, posY: 0, posZ: -30, radius: 18 },
      ],
    });
    const dir = buildObjectiveDirection(baseDebug(), hudMatch(m));
    expect(dir?.nextAction).toBe('重生后前往 A 并占领');
  });
});
