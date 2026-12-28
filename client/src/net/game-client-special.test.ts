import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  EventKind,
  MessageType,
  SpecialAction,
  decodeSpecialCommand,
  encodeAuthorityState,
  encodeEvent,
  encodeHandshakeAck,
  encodeSpecialState,
  type Event,
  type SpecialState,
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

describe('GameSession special equipment protocol dispatch', () => {
  it('decodes SpecialState, applies event notices/listeners and sends special commands', async () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    const session = new GameSession({
      token: 'test-token',
      url: 'ws://test',
      world: minimalWorld(),
      attachKeyboard: false,
    });
    const states: SpecialState[] = [];
    const events: Event[] = [];
    session.onSpecialState((s) => states.push(s));
    session.onSpecialEvent((ev) => events.push(ev));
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

      const st: SpecialState = {
        accepted: true,
        reason: '',
        classId: 'assault',
        gadget: 'grappling_hook',
        shieldActive: false,
        shieldCooldown: 0,
        swingCooldown: 0,
        swingTool: 'sledge_hammer',
        grappleActive: true,
        grappleAnchorX: 4.5,
        grappleAnchorY: 6,
        grappleAnchorZ: -8,
        grappleCooldown: 1.5,
        grappleUses: 2,
        grappleMaxUses: 3,
        ammoKitKind: '',
        ammoKitUses: 0,
        ammoKitMaxUses: 0,
        ammoKitCooldown: 0,
        ammoKits: [
          {
            id: 3,
            kind: 'heavy_ammo_kit',
            ownerId: 9,
            team: 2,
            posX: 1,
            posY: 0,
            posZ: 2,
            radius: 5,
            charges: 4,
            maxCharges: 6,
            remainingMs: 7000,
          },
        ],
        grenades: 2,
        maxGrenades: 3,
        explosives: 1,
        maxExplosives: 1,
        ammoReserve: 80,
      };
      ws.deliver(encodeSpecialState(st));
      expect(states).toEqual([st]);
      expect(session.getSpecialState()?.grappleActive).toBe(true);
      expect(session.getDebug().special?.ammoKits).toHaveLength(1);

      const shield = event({
        kind: EventKind.ShieldState,
        tick: 13,
        actorId: 7,
        text: 'activated',
        param1: 1,
        value: 0.75,
      });
      const blocked = event({
        kind: EventKind.ShieldBlocked,
        tick: 14,
        actorId: 9,
        targetId: 7,
        text: 'front',
        param1: 114,
        value: 34,
      });
      const swing = event({
        kind: EventKind.MeleeSwing,
        tick: 15,
        actorId: 7,
        text: 'sledge_hammer',
        param1: 1,
        param2: 2,
        value: 1.8,
      });
      const grapple = event({
        kind: EventKind.GrappleFired,
        tick: 16,
        actorId: 7,
        text: 'grappling_hook',
        param1: 1,
        value: 12.5,
        posX: 4.5,
        posY: 6,
        posZ: -8,
      });
      const resupplied = event({
        kind: EventKind.AmmoKitResupplied,
        tick: 17,
        actorId: 7,
        targetId: 7,
        text: 'heavy_ammo_kit',
        param1: 60,
        param2: 2,
        value: 1,
      });
      const denied = event({
        kind: EventKind.SpecialDenied,
        tick: 18,
        actorId: 7,
        text: 'cooldown',
        param1: SpecialAction.MeleeSwing,
      });
      const unrelated = event({ kind: EventKind.ReloadStarted, tick: 19 });
      for (const ev of [shield, blocked, swing, grapple, resupplied, denied, unrelated]) {
        ws.deliver(encodeEvent(ev));
      }
      expect(events.map((e) => e.kind)).toEqual([
        EventKind.ShieldState,
        EventKind.ShieldBlocked,
        EventKind.MeleeSwing,
        EventKind.GrappleFired,
        EventKind.AmmoKitResupplied,
        EventKind.SpecialDenied,
      ]);
      expect(session.getDebug().specialNotice).toContain('冷却');
      ws.deliver(encodeEvent(resupplied));
      expect(session.getDebug().specialNotice).toContain('补给');
      ws.deliver(encodeEvent(blocked));
      expect(session.getDebug().specialNotice).toContain('格挡');

      const before = ws.sent.length;
      expect(session.setShieldActive(true)).toBe(true);
      expect(session.swingMeleeTool('pickaxe')).toBe(true);
      expect(session.fireGrapple()).toBe(true);
      expect(session.releaseGrapple()).toBe(true);
      expect(session.placeAmmoKit('heavy_ammo_kit')).toBe(true);
      const commands = ws.sent.slice(before).map((bytes) => {
        expect(bytes[0]).toBe(MessageType.SpecialCommand);
        return decodeSpecialCommand(bytes);
      });
      expect(commands).toEqual([
        { action: SpecialAction.ShieldSet, variant: '', active: true, targetId: 0 },
        { action: SpecialAction.MeleeSwing, variant: 'pickaxe', active: false, targetId: 0 },
        { action: SpecialAction.GrappleFire, variant: '', active: false, targetId: 0 },
        { action: SpecialAction.GrappleRelease, variant: '', active: false, targetId: 0 },
        { action: SpecialAction.AmmoKitPlace, variant: 'heavy_ammo_kit', active: false, targetId: 0 },
      ]);
    } finally {
      session.disconnect();
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
