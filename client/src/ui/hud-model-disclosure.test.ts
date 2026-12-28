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
