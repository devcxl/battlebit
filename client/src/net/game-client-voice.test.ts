import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  EventKind,
  VoiceChannel,
  decodeVoiceFrame,
  decodeVoiceWsMessage,
  encodeEvent,
  encodeHandshakeAck,
  encodeVoiceFrame,
  type VoiceFrame,
} from '../protocol';
import { CombatEffects } from '../combat/effects';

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

function voiceFrame(overrides: Partial<VoiceFrame> = {}): VoiceFrame {
  return {
    channel: VoiceChannel.Spatial,
    frameType: 0,
    seq: 1,
    timestamp: 960,
    speakerId: 42,
    payload: Uint8Array.from([1, 2, 3]),
    ...overrides,
  };
}

describe('GameSession gateway voice integration (WS fallback link)', () => {
  it('sends VoiceFrame binary messages and dispatches received voice frames', async () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    const session = new GameSession({
      token: 'test-token',
      url: 'ws://test',
      world: minimalWorld(),
      attachKeyboard: false,
      effects: new CombatEffects({}),
    });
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

      // PlayerJoined event exposes the local player id for voice speakerId binding.
      const playerIds: number[] = [];
      session.onPlayerIdChange((id) => playerIds.push(id));
      ws.deliver(
        encodeEvent({
          kind: EventKind.PlayerJoined,
          tick: 1,
          actorId: 42,
          targetId: 0,
          text: '',
          param1: 0,
          param2: 0,
          value: 0,
          posX: 0,
          posY: 0,
          posZ: 0,
          dirX: 0,
          dirY: 0,
          dirZ: 0,
        }),
      );
      expect(playerIds).toEqual([42]);
      expect(session.getPlayerId()).toBe(42);

      // Outgoing: one binary WS message carrying the protocol voice frame.
      const out = voiceFrame({ channel: VoiceChannel.Squad, seq: 5 });
      expect(session.sendVoiceFrame(out)).toBe(true);
      const sentVoice = ws.sent.find((b) => b[0] === 9);
      expect(sentVoice).toBeDefined();
      expect(decodeVoiceWsMessage(sentVoice!)).toEqual(out);

      // Incoming: decoded and delivered to subscribers.
      const received: Array<{ frame: VoiceFrame; kind: string }> = [];
      session.onVoiceFrame((frame, kind) => received.push({ frame, kind }));
      const incoming = voiceFrame({ speakerId: 7, seq: 9, channel: VoiceChannel.Spatial });
      ws.deliver(encodeVoiceFrame(incoming));
      expect(received).toHaveLength(1);
      expect(received[0].frame).toEqual(decodeVoiceFrame(encodeVoiceFrame(incoming)));
      expect(received[0].kind).toBe('ws-fallback');
      expect(session.getDebug().voiceFramesReceived).toBe(1);

      // Gateway link used by VoiceTransport.
      const link = session.createVoiceGatewayLink();
      expect(link.kind()).toBe('ws-fallback');
      expect(link.isOpen()).toBe(true);
      let linkFrames = 0;
      const unsub = link.onVoiceFrame(() => {
        linkFrames += 1;
      });
      ws.deliver(encodeVoiceFrame(voiceFrame({ speakerId: 8, seq: 10 })));
      expect(linkFrames).toBe(1);
      unsub();
      const linkOut = encodeVoiceFrame(voiceFrame({ seq: 11 }));
      expect(link.sendFrameBytes(linkOut, 'ws-fallback')).toBe(true);
      const lastVoice = ws.sent.filter((b) => b[0] === 9).at(-1)!;
      expect(decodeVoiceFrame(lastVoice).seq).toBe(11);
    } finally {
      session.disconnect();
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
