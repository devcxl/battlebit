import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  EventKind,
  encodeDestructionState,
  encodeEvent,
  encodeHandshakeAck,
  type DestructionState,
  type Event,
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

describe('GameSession destruction protocol dispatch', () => {
  it('decodes DestructionState keyframes and reliable destruction events', async () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    const session = new GameSession({
      token: 'test-token',
      url: 'ws://test',
      world: minimalWorld(),
      attachKeyboard: false,
    });
    const states: DestructionState[] = [];
    const destructionEvents: Event[] = [];
    session.onDestructionState((s) => states.push(s));
    session.onDestructionEvent((ev) => destructionEvents.push(ev));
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
      expect(session.getDebug().status).toBe('connected');

      const keyframe: DestructionState = {
        tick: 5,
        partStates: [0, 1],
        partHP: [100, 40],
        rubble: [],
      };
      ws.deliver(encodeDestructionState(keyframe));
      expect(session.getLatestDestructionState()).toEqual(keyframe);
      expect(states).toEqual([keyframe]);

      const partDestroyed: Event = {
        kind: EventKind.PartDestroyed,
        tick: 8,
        actorId: 3,
        targetId: 0,
        text: 'house/wall-a',
        param1: 0,
        param2: 0,
        value: 60,
      };
      ws.deliver(encodeEvent(partDestroyed));
      const collapse: Event = {
        kind: EventKind.StructureCollapsed,
        tick: 8,
        actorId: 3,
        targetId: 0,
        text: 'house',
        param1: 1,
        param2: 2,
        value: 0.6,
      };
      ws.deliver(encodeEvent(collapse));
      const unrelated: Event = {
        kind: EventKind.ReloadStarted,
        tick: 9,
        actorId: 3,
        targetId: 0,
        text: '',
        param1: 0,
        param2: 0,
        value: 0,
      };
      ws.deliver(encodeEvent(unrelated));
      expect(destructionEvents.map((e) => e.kind)).toEqual([
        EventKind.PartDestroyed,
        EventKind.StructureCollapsed,
      ]);
      expect(destructionEvents[0]).toMatchObject(partDestroyed);
      expect(destructionEvents[1]).toMatchObject(collapse);
    } finally {
      session.disconnect();
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
