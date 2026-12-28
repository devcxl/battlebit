import { GameSession } from './game-client';
import { CombatEffects } from '../combat/effects';
import {
  AuthorityFlags,
  encodeAuthorityState,
  encodeHandshakeAck,
  type AuthorityState,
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

function authority(overrides: Partial<AuthorityState> = {}): AuthorityState {
  return {
    tick: 1,
    playerId: 7,
    lastProcessedSeq: 0,
    pos: { x: -699.95, y: 2.45, z: -89.67 },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    flags: AuthorityFlags.Grounded,
    stamina: 100,
    ...overrides,
  };
}

describe('GameSession room map collision sync', () => {
  it('loads the handshake map collision before applying authority and keeps 2km positions unclamped', async () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    const session = new GameSession({
      token: 'test-token',
      url: 'ws://test',
      attachKeyboard: false,
      effects: new CombatEffects({}),
    });
    try {
      // Starts on the local default map until the server reports the room map.
      expect(session.world.package.mapId).toBe('training-400m');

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
          mapId: 'saltline-2km',
        }),
      );
      // Authority arrives while the 2km collision package is still loading; it
      // must be buffered and reconciled against saltline, not the 400m map.
      ws.deliver(encodeAuthorityState(authority()));
      await connectPromise;

      expect(session.getRoomMapId()).toBe('saltline-2km');
      expect(session.getMapId()).toBe('saltline-2km');
      expect(session.world.package.mapId).toBe('saltline-2km');
      expect(session.world.playableSize).toBe(1536);

      const debug = session.getDebug();
      expect(debug.mapId).toBe('saltline-2km');
      expect(debug.displayedPos?.x).toBeCloseTo(-699.95, 1);
      expect(Math.abs((debug.displayedPos?.x ?? 0) - (debug.authoritativePos?.x ?? 0))).toBeLessThan(0.1);
      expect(debug.displayedPos?.z).toBeCloseTo(-89.67, 1);
      expect(debug.corrections).toBe(0);
      expect(session.getLocalPose()?.pos.x).toBeCloseTo(-699.95, 1);

      // Repeated authority frames stay in sync without snapping back to ±199.65.
      for (let tick = 2; tick <= 10; tick++) {
        ws.deliver(encodeAuthorityState(authority({ tick })));
      }
      const steady = session.getDebug();
      expect(steady.displayedPos?.x).toBeCloseTo(-699.95, 1);
      expect(steady.corrections).toBe(0);
      expect(steady.lastCorrection).toBe(0);
    } finally {
      session.disconnect();
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
