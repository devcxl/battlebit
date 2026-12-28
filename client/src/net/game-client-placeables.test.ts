import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  EventKind,
  MessageType,
  PlaceableAction,
  PlaceableStateValue,
  decodePlaceablesCommand,
  encodeAuthorityState,
  encodeEvent,
  encodeHandshakeAck,
  encodePlaceablesState,
  type Event,
  type PlaceablesState,
} from '../protocol';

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

function event(partial: Partial<Event> & { kind: Event['kind'] }): Event {
  return {
    tick: 12,
    actorId: 7,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    ...partial,
  };
}

describe('GameSession placeables protocol dispatch', () => {
  it('decodes keyframes/events, merges state, updates notices and sends commands', async () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    const session = new GameSession({
      token: 'test-token',
      url: 'ws://test',
      world: minimalWorld(),
      attachKeyboard: false,
    });
    const states: PlaceablesState[] = [];
    const events: Event[] = [];
    session.onPlaceables((s) => states.push(s));
    session.onPlaceableEvent((ev) => events.push(ev));
    try {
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
          tick: 12,
          playerId: 7,
          lastProcessedSeq: 0,
          pos: { x: 0, y: 0, z: 0 },
          vel: { x: 0, y: 0, z: 0 },
          yaw: 0,
          pitch: 0,
          flags: 1,
          stamina: 100,
        }),
      );

      const keyframe: PlaceablesState = {
        tick: 12,
        placeables: [
          {
            id: 1,
            kind: 'c4',
            ownerId: 7,
            team: 1,
            posX: 1,
            posY: 0,
            posZ: 1,
            normalX: 0,
            normalY: 1,
            normalZ: 0,
            yaw: 0,
            health: 20,
            maxHealth: 20,
            state: PlaceableStateValue.Active,
            repairing: false,
          },
        ],
      };
      ws.deliver(encodePlaceablesState(keyframe));
      expect(states).toEqual([keyframe]);
      expect(session.getLatestPlaceablesState()?.placeables).toHaveLength(1);

      const placed = event({
        kind: EventKind.PlaceablePlaced,
        tick: 13,
        actorId: 7,
        targetId: 2,
        text: 'sandbag',
        param1: 1,
        param2: 350,
        value: 0.5,
        posX: 5,
        posY: 0,
        posZ: 6,
        dirX: 0,
        dirY: 1,
        dirZ: 0,
      });
      const repaired = event({
        kind: EventKind.PlaceableRepairProgress,
        tick: 14,
        actorId: 7,
        targetId: 2,
        param1: 300,
        param2: 350,
        value: 0.857,
      });
      const denied = event({
        kind: EventKind.PlaceableDenied,
        tick: 15,
        actorId: 7,
        text: 'cooldown',
        param1: PlaceableAction.Place,
      });
      const unrelated = event({ kind: EventKind.ReloadStarted, tick: 16 });
      ws.deliver(encodeEvent(placed));
      ws.deliver(encodeEvent(repaired));
      ws.deliver(encodeEvent(denied));
      ws.deliver(encodeEvent(unrelated));
      expect(events.map((e) => e.kind)).toEqual([
        EventKind.PlaceablePlaced,
        EventKind.PlaceableRepairProgress,
        EventKind.PlaceableDenied,
      ]);
      expect(session.getLatestPlaceablesState()?.placeables).toHaveLength(2);
      expect(session.getDebug().placeableNotice).toContain('冷却');
      expect(session.getDebug().placeables?.placeables.find((p) => p.id === 2)?.health).toBe(300);

      const before = ws.sent.length;
      session.setPlaceableSelection('sandbag');
      expect(session.getPlaceableSelection()).toBe('sandbag');
      expect(session.requestPlacePlaceable('sandbag')).toBe(true);
      expect(session.requestDetonateC4(1)).toBe(true);
      expect(session.requestRepairStart(2)).toBe(true);
      expect(session.requestRepairStop()).toBe(true);
      const commands = ws.sent
        .slice(before)
        .map((bytes) => {
          expect(bytes[0]).toBe(MessageType.PlaceablesCommand);
          return decodePlaceablesCommand(bytes);
        });
      expect(commands).toEqual([
        { action: PlaceableAction.Place, kind: 'sandbag', targetId: 0 },
        { action: PlaceableAction.Detonate, kind: 'c4', targetId: 1 },
        { action: PlaceableAction.RepairStart, kind: '', targetId: 2 },
        { action: PlaceableAction.RepairStop, kind: '', targetId: 0 },
      ]);
    } finally {
      session.disconnect();
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
