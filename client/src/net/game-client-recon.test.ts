import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  EventKind,
  MessageType,
  ReconAction,
  decodeReconCommand,
  encodeAuthorityState,
  encodeEvent,
  encodeHandshakeAck,
  encodeReconState,
  type Event,
  type ReconState,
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
  constructor(readonly url: string) { FakeWebSocket.last = this; }
  open(): void { this.readyState = 1; this.onopen?.(); }
  send(data: ArrayBuffer | Uint8Array): void {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
    this.sent.push(bytes.slice());
  }
  close(): void { this.readyState = 3; this.onclose?.(); }
  deliver(frame: Uint8Array): void {
    this.onmessage?.({ data: new Uint8Array(frame).buffer } as MessageEvent);
  }
}

function minimalWorld(): CollisionWorld {
  const samples = 3;
  return new CollisionWorld({
    formatVersion: 1,
    mapId: 'test',
    terrain: { size: 100, resolution: 50, samplesPerSide: samples, heights: Array.from({ length: samples * samples }, () => 0) },
    staticBoxes: [],
  });
}

function event(partial: Partial<Event> & { kind: Event['kind'] }): Event {
  return { tick: 12, actorId: 7, targetId: 0, text: '', param1: 0, param2: 0, value: 0, ...partial };
}

function reconState(partial: Partial<ReconState> = {}): ReconState {
  return {
    accepted: true, reason: '', classId: 'recon', droneActive: true, droneId: 4,
    droneX: 1, droneY: 3, droneZ: -2, droneYaw: 0, droneHealth: 60, droneMaxHealth: 60,
    droneExpireMs: 20000, droneCooldown: 0, droneUses: 1, droneMaxUses: 2, droneMaxActive: 1,
    droneScanRadius: 22, droneScanEnabled: true, droneDetonateEnabled: true, droneAutoMark: true,
    detected: [], markerBonus: true, markerTtlMultiplier: 1.5, markerCooldownMultiplier: 0.5,
    markerMaxPerPlayer: 6, markerRangeMultiplier: 1.5, drones: [], ...partial,
  };
}

describe('GameSession recon protocol dispatch', () => {
  it('decodes ReconState/events and sends ReconCommand actions', async () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    const session = new GameSession({ token: 'test-token', url: 'ws://test', world: minimalWorld(), attachKeyboard: false });
    const states: ReconState[] = [];
    const events: Event[] = [];
    session.onReconState((s) => states.push(s));
    session.onReconEvent((ev) => events.push(ev));
    try {
      const connectPromise = session.connect();
      const ws = FakeWebSocket.last!;
      ws.open();
      ws.deliver(encodeHandshakeAck({ accepted: true, errorCode: 0, protocolVersion: 1, message: 'ok', serverTimeMs: 1, roomId: 'room-1', queued: false, queuePosition: 0 }));
      await connectPromise;
      ws.deliver(encodeAuthorityState({ tick: 12, playerId: 7, lastProcessedSeq: 0, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, flags: 1, stamina: 100 }));
      ws.deliver(encodeReconState(reconState()));
      expect(states.length).toBe(1);
      expect(session.getDebug().recon?.droneActive).toBe(true);
      expect(session.getDebug().recon?.markerBonus).toBe(true);

      ws.deliver(encodeEvent(event({ kind: EventKind.DroneDeployed, actorId: 7, targetId: 4, param1: 60 })));
      ws.deliver(encodeEvent(event({ kind: EventKind.DroneDetected, actorId: 7, targetId: 9, value: 12.5 })));
      ws.deliver(encodeEvent(event({ kind: EventKind.DroneDenied, actorId: 7, text: 'cooldown' })));
      expect(events.map((e) => e.kind)).toEqual([EventKind.DroneDeployed, EventKind.DroneDetected, EventKind.DroneDenied]);
      expect(session.getDebug().reconNotice).toContain('冷却');

      ws.sent = [];
      expect(session.deployDrone()).toBe(true);
      expect(session.controlDrone(0.5, -1, 0.25, 1.2)).toBe(true);
      expect(session.detonateDrone()).toBe(true);
      expect(session.recallDrone()).toBe(true);
      const sent = ws.sent.filter((b) => b[0] === MessageType.ReconCommand).map((b) => decodeReconCommand(b));
      expect(sent.map((c) => c.action)).toEqual([ReconAction.Deploy, ReconAction.Control, ReconAction.Detonate, ReconAction.Recall]);
      expect(sent[1].moveZ).toBe(-1);
      expect(sent[1].yaw).toBe(1.2);
    } finally {
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
