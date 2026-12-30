import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  AuthorityFlags,
  EventKind,
  MatchStatus,
  encodeAuthorityState,
  encodeEvent,
  encodeHandshakeAck,
  encodeMatchState,
  encodeMedicalState,
  encodeSnapshot,
  encodeVehiclesState,
  type EntityState,
  type Event,
  type MatchState,
  type MedicalState,
  type Snapshot,
  type VehicleStateData,
} from '../protocol';
import {
  SoundEventRouter,
  type SoundSink,
} from '../audio/event-mapping';
import type { PlayOptions, PlayResult } from '../audio/types';
import { getWeaponById } from '../combat/weapons';
import { reloadGameSettingsStoreForTests } from '../input/settings';

class FakeWebSocket {
  static last: FakeWebSocket | null = null;
  binaryType = '';
  readyState = 0;
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  sent: Uint8Array[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.last = this;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  send(data: ArrayBuffer | Uint8Array): void {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
    this.sent.push(bytes.slice());
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  deliver(frame: Uint8Array): void {
    const copy = new Uint8Array(frame);
    this.onmessage?.({ data: copy.buffer } as MessageEvent);
  }
}

class CaptureAudioSink implements SoundSink {
  calls: Array<{ slotId: string; options?: PlayOptions }> = [];
  loops = new Map<string, { slotId: string; options?: PlayOptions }>();
  loopUpdates: Array<{ id: string; slotId: string; options?: PlayOptions }> = [];
  stopped: string[] = [];

  play(slotId: string, options?: PlayOptions): PlayResult {
    this.calls.push({ slotId, options });
    return { slotId, played: true, voiceId: this.calls.length };
  }

  setLoop(id: string, slotId: string, options?: PlayOptions): PlayResult {
    this.loopUpdates.push({ id, slotId, options });
    this.loops.set(id, { slotId, options });
    return { slotId, played: true, voiceId: 1000 + this.loopUpdates.length };
  }

  stopLoop(id: string): void {
    this.stopped.push(id);
    this.loops.delete(id);
  }

  slotCalls(slotId: string): Array<{ slotId: string; options?: PlayOptions }> {
    return this.calls.filter((c) => c.slotId === slotId);
  }
}

function minimalWorld(): CollisionWorld {
  const samples = 3;
  return new CollisionWorld({
    formatVersion: 1,
    mapId: 'test',
    terrain: {
      size: 100,
      resolution: 50,
      samplesPerSide: samples,
      heights: Array.from({ length: samples * samples }, () => 0),
    },
    staticBoxes: [],
  });
}

function baseMatch(overrides: Partial<MatchState> = {}): MatchState {
  return {
    status: MatchStatus.Running,
    blueTickets: 500,
    redTickets: 500,
    timeRemainingMs: 120000,
    elapsedMs: 10000,
    durationMs: 1800000,
    winner: 0,
    reason: '',
    points: [],
    spawns: [],
    dead: false,
    respawnRemainingMs: 0,
    canRespawn: false,
    team: 1,
    tick: 100,
    ...overrides,
  };
}

function baseMedical(overrides: Partial<MedicalState> = {}): MedicalState {
  return {
    tick: 10,
    playerId: 7,
    downed: false,
    dead: false,
    health: 100,
    maxHealth: 100,
    bleedingRemainingMs: 0,
    bandages: 2,
    maxBandages: 2,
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
    ...overrides,
  };
}

function truck(overrides: Partial<VehicleStateData> = {}): VehicleStateData {
  return {
    id: 3,
    type: 'truck',
    team: 1,
    posX: 10,
    posY: 0,
    posZ: -4,
    yaw: 0,
    speed: 8,
    health: 300,
    maxHealth: 300,
    alive: true,
    seats: [{ seat: 0, playerId: 7 }],
    seatCount: 6,
    verticalSpeed: 0,
    pitch: 0,
    roll: 0,
    weapons: [],
    ...overrides,
  };
}

function entity(id: number, overrides: Partial<EntityState> = {}): EntityState {
  return {
    id,
    pos: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    vel: { x: 0, y: 0, z: 0 },
    health: 100,
    armor: 0,
    team: id === 7 ? 1 : 2,
    anim: 0,
    flags: AuthorityFlags.Grounded,
    ...overrides,
  };
}

function pageEvent(partial: Partial<Event> & Pick<Event, 'kind'>): Event {
  return {
    tick: 1,
    actorId: 0,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    ...partial,
  };
}

describe('GameSession audio triggers (#184)', () => {
  let cleanup: (() => void) | null = null;
  let now = 0;
  let sink: CaptureAudioSink;
  let router: SoundEventRouter;

  async function connectSession(flags = 1) {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    sink = new CaptureAudioSink();
    now = 1000;
    router = new SoundEventRouter({
      sink,
      now: () => now,
      random: () => 0,
    });
    const session = new GameSession({
      token: 'test-token',
      url: 'ws://test',
      world: minimalWorld(),
      attachKeyboard: false,
      audioRouter: router,
    });
    session.combat.initializeLocalWeapon(getWeaponById('m4a1')!);
    const connectPromise = session.connect();
    const ws = FakeWebSocket.last!;
    ws.open();
    ws.deliver(
      encodeHandshakeAck({
        accepted: true,
        errorCode: 0,
        protocolVersion: 1,
        message: 'ok',
        serverTimeMs: 1,
        roomId: 'room-1',
        queued: false,
        queuePosition: 0,
      }),
    );
    await connectPromise;
    ws.deliver(
      encodeAuthorityState({
        tick: 1,
        playerId: 7,
        lastProcessedSeq: 0,
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
        flags,
        stamina: 100,
      }),
    );
    return {
      session,
      ws,
      restore: () => {
        session.disconnect();
        (globalThis as { WebSocket?: unknown }).WebSocket = original;
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => map.clear(),
    });
    reloadGameSettingsStoreForTests();
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    reloadGameSettingsStoreForTests();
  });

  it('triggers ticket warning, victory/defeat, countdown, announce and score edges', async () => {
    const { ws, restore } = await connectSession();
    cleanup = restore;

    // Match start announcement + low-ticket warning (team from MatchState fallback).
    ws.deliver(encodeMatchState(baseMatch({ blueTickets: 45, team: 1 })));
    expect(sink.slotCalls('ui_announce')).toHaveLength(1);
    expect(sink.slotCalls('ui_ticket_warning')).toHaveLength(1);

    // Same second / latched ticket warning does not retrigger; >60 resets hysteresis.
    now += 1000;
    ws.deliver(encodeMatchState(baseMatch({ blueTickets: 42, team: 1 })));
    expect(sink.slotCalls('ui_ticket_warning')).toHaveLength(1);
    ws.deliver(encodeMatchState(baseMatch({ blueTickets: 61, team: 1 })));
    ws.deliver(encodeMatchState(baseMatch({ blueTickets: 49, team: 1 })));
    expect(sink.slotCalls('ui_ticket_warning')).toHaveLength(2);

    // Final-five-second countdown edge + one-minute announcement.
    now += 1000;
    ws.deliver(encodeMatchState(baseMatch({ blueTickets: 200, timeRemainingMs: 5000, team: 1 })));
    ws.deliver(encodeMatchState(baseMatch({ blueTickets: 200, timeRemainingMs: 4800, team: 1 })));
    expect(sink.slotCalls('ui_countdown')).toHaveLength(1);
    expect(sink.slotCalls('ui_announce').length).toBeGreaterThanOrEqual(2);
    now += 600;
    ws.deliver(encodeMatchState(baseMatch({ blueTickets: 200, timeRemainingMs: 4000, team: 1 })));
    expect(sink.slotCalls('ui_countdown')).toHaveLength(2);

    // Respawn countdown edges (separate from match countdown).
    now += 1000;
    ws.deliver(
      encodeMatchState(
        baseMatch({ blueTickets: 200, timeRemainingMs: 120000, dead: true, respawnRemainingMs: 3000, team: 1 }),
      ),
    );
    ws.deliver(
      encodeMatchState(
        baseMatch({ blueTickets: 200, timeRemainingMs: 120000, dead: true, respawnRemainingMs: 2900, team: 1 }),
      ),
    );
    expect(sink.slotCalls('ui_countdown')).toHaveLength(3);

    // Victory/defeat based on local team (team 1 from MatchState).
    now += 1000;
    ws.deliver(encodeEvent(pageEvent({ kind: EventKind.MatchEnded, actorId: 1, text: 'tickets_depleted' })));
    expect(sink.slotCalls('ui_victory')).toHaveLength(1);
    now += 1000;
    ws.deliver(encodeEvent(pageEvent({ kind: EventKind.MatchEnded, actorId: 2, text: 'time_limit' })));
    expect(sink.slotCalls('ui_defeat')).toHaveLength(1);

    // Local kill increments score -> ui_score chime (in addition to kill_confirm).
    now += 1000;
    ws.deliver(
      encodeEvent(pageEvent({ kind: EventKind.PlayerDied, actorId: 7, targetId: 9, param2: 0 })),
    );
    vi.advanceTimersByTime(20);
    expect(sink.slotCalls('ui_score')).toHaveLength(1);
    expect(sink.slotCalls('kill_confirm').length).toBeGreaterThanOrEqual(1);
  });

  it('triggers rubble_debris from destruction events and manages ambience/vehicle loops, collisions and horn', async () => {
    const { session, ws, restore } = await connectSession(1 | AuthorityFlags.Riding);
    cleanup = restore;

    // Ambient wind starts once in-match and stops on disconnect.
    vi.advanceTimersByTime(20);
    expect(sink.loops.get('ambience_wind')?.slotId).toBe('ambience_wind');
    expect(sink.loops.get('ambience_battlefield')?.slotId).toBe('ambience_battlefield');

    // Destruction events trigger rubble_debris at the event position.
    now += 100;
    ws.deliver(
      encodeEvent(
        pageEvent({ kind: EventKind.PartDestroyed, actorId: 7, posX: 4, posY: 1, posZ: -2 }),
      ),
    );
    expect(sink.slotCalls('part_destroyed')).toHaveLength(1);
    expect(sink.slotCalls('rubble_debris')).toHaveLength(1);
    expect(sink.slotCalls('rubble_debris')[0].options?.position).toEqual({ x: 4, y: 1, z: -2 });

    // Truck engine loop starts with speed-scaled volume and spatial position.
    ws.deliver(encodeVehiclesState({ tick: 1, vehicles: [truck({ speed: 8 })] }));
    vi.advanceTimersByTime(20);
    expect(sink.loops.get('vehicle_engine')?.slotId).toBe('vehicle_engine');
    expect(sink.loops.get('vehicle_engine')?.options?.position).toEqual({ x: 10, y: 0, z: -4 });
    const initialVolume = sink.loops.get('vehicle_engine')?.options?.volume ?? 0;
    expect(initialVolume).toBeGreaterThan(0.4);

    // Hard stop from 10 -> 1 m/s is treated as a vehicle collision and updates loop volume.
    now += 100;
    ws.deliver(encodeVehiclesState({ tick: 2, vehicles: [truck({ speed: 10 })] }));
    vi.advanceTimersByTime(20);
    now += 100;
    ws.deliver(encodeVehiclesState({ tick: 3, vehicles: [truck({ speed: 1 })] }));
    vi.advanceTimersByTime(20);
    expect(sink.slotCalls('vehicle_collision')).toHaveLength(1);
    expect(sink.loops.get('vehicle_engine')?.options?.volume ?? 1).toBeLessThan(initialVolume);

    // Switching to helicopter stops the truck loop and starts the rotor loop.
    ws.deliver(
      encodeVehiclesState({
        tick: 4,
        vehicles: [truck({ type: 'helicopter', speed: 5, verticalSpeed: 2 })],
      }),
    );
    vi.advanceTimersByTime(20);
    expect(sink.loops.has('vehicle_engine')).toBe(false);
    expect(sink.loops.get('vehicle_engine_heli')?.slotId).toBe('vehicle_engine_heli');
    expect(sink.stopped).toContain('vehicle_engine');

    // Horn via input action method uses the local vehicle position.
    now += 100;
    expect(session.triggerVehicleHorn()).toBe(true);
    expect(sink.slotCalls('vehicle_horn')).toHaveLength(1);
    expect(sink.slotCalls('vehicle_horn')[0].options?.position).toEqual({ x: 10, y: 0, z: -4 });

    // Leaving stops the rotor loop.
    ws.deliver(encodeVehiclesState({ tick: 5, vehicles: [truck({ type: 'helicopter', seats: [] })] }));
    vi.advanceTimersByTime(20);
    expect(sink.loops.has('vehicle_engine_heli')).toBe(false);

    // Death stops the engine even if the seat state briefly lingers.
    ws.deliver(encodeVehiclesState({ tick: 6, vehicles: [truck({ speed: 5 })] }));
    vi.advanceTimersByTime(20);
    expect(sink.loops.has('vehicle_engine')).toBe(true);
    ws.deliver(encodeMedicalState(baseMedical({ dead: true })));
    vi.advanceTimersByTime(20);
    expect(sink.loops.has('vehicle_engine')).toBe(false);

    // Disconnect/leave stops ambience as well.
    session.disconnect();
    expect(sink.stopped).toContain('ambience_wind');
    expect(sink.stopped).toContain('ambience_battlefield');
    expect(sink.loops.size).toBe(0);
  });

  it('emits throttled spatial remote footsteps from snapshots while skipping far/dead/riding entities', async () => {
    const { ws, restore } = await connectSession();
    cleanup = restore;
    const base = (tick: number, remoteX: number, farX: number): Snapshot => ({
      tick,
      removed: [],
      entities: [
        entity(7, { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } }),
        entity(8, {
          pos: { x: remoteX, y: 0, z: 0 },
          vel: { x: 4, y: 0, z: 0 },
          flags: AuthorityFlags.Grounded,
        }),
        entity(9, {
          pos: { x: farX, y: 0, z: 0 },
          vel: { x: 4, y: 0, z: 0 },
          flags: AuthorityFlags.Grounded,
        }),
        entity(10, {
          pos: { x: remoteX, y: 0, z: 2 },
          vel: { x: 4, y: 0, z: 0 },
          flags: AuthorityFlags.Grounded | AuthorityFlags.Dead,
        }),
        entity(11, {
          pos: { x: remoteX, y: 0, z: 3 },
          vel: { x: 4, y: 0, z: 0 },
          flags: AuthorityFlags.Grounded | AuthorityFlags.Riding,
        }),
      ],
    });
    ws.deliver(encodeSnapshot(base(1, 1, 100)));
    now += 200;
    ws.deliver(encodeSnapshot(base(2, 3, 102)));
    now += 200;
    ws.deliver(encodeSnapshot(base(3, 5, 104)));
    now += 200;
    ws.deliver(encodeSnapshot(base(4, 7, 106)));

    const footsteps = sink.calls.filter(
      (c) => c.slotId === 'player_footstep' || c.slotId === 'player_footstep_alt' || c.slotId === 'player_sprint',
    );
    expect(footsteps.length).toBeGreaterThanOrEqual(1);
    expect(footsteps.length).toBeLessThanOrEqual(4);
    for (const call of footsteps) {
      const pos = call.options?.position;
      expect(pos).toBeDefined();
      expect(pos!.x).toBeLessThan(30);
      expect(pos!.z).toBe(0);
    }
    // Far/dead/riding entities near same position never produce footsteps at z=2/3 or x>30.
    expect(footsteps.every((c) => c.options?.position?.z === 0)).toBe(true);
  });
});
