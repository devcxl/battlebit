import {
  Button,
  ErrorCode,
  ErrorMessage,
  EventKind,
  Handshake,
  HandshakeAck,
  MessageType,
  PROTOCOL_VERSION,
  ProtocolError,
  Snapshot,
  decodeErrorMessage,
  decodeHandshake,
  decodeHandshakeAck,
  decodeLoadoutRequest,
  decodeLoadoutState,
  decodeInput,
  encodeLoadoutRequest,
  encodeLoadoutState,
  decodeMatchState,
  decodeRespawnRequest,
  decodeSquadRequest,
  decodeSquadState,
  decodeBeaconState,
  decodeBeaconRequest,
  encodeBeaconState,
  encodeBeaconRequest,
  encodeMatchState,
  encodeRespawnRequest,
  encodeSquadRequest,
  encodeSquadState,
  decodeSnapshot,
  decodeSnapshotAck,
  decodeSnapshotHeader,
  encodeErrorMessage,
  encodeHandshake,
  encodeHandshakeAck,
  encodeInput,
  encodeSnapshot,
  encodeSnapshotAck,
  encodeSnapshotDelta,
  negotiateHandshake,
  SnapshotAckFlags,
} from './index';
import { encodePitch, encodeYaw, decodePitch, decodeYaw } from './quantization';

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

describe('protocol version handshake', () => {
  it('rejects a mismatched protocol version with a recognizable error', () => {
    const req: Handshake = {
      version: PROTOCOL_VERSION + 1,
      accessToken: 'test-access-token',
      clientVersion: '0.2.0',
      capabilities: 0,
      nonce: 0,
    };
    const { ack, error } = negotiateHandshake(req, 1704067200000);
    expect(error).toBeInstanceOf(ProtocolError);
    expect(error?.code).toBe(ErrorCode.ProtocolVersionMismatch);
    expect(ack.accepted).toBe(false);
    expect(ack.errorCode).toBe(ErrorCode.ProtocolVersionMismatch);
    expect(ack.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(ack.message).toBe('protocol version mismatch: client=2 server=1');

    const wire = encodeHandshakeAck(ack);
    expect(wire[0]).toBe(MessageType.HandshakeAck);
    expect(decodeHandshakeAck(wire)).toEqual(ack);
  });

  it('accepts matching version and rejects missing token placeholder', () => {
    const ok = negotiateHandshake(
      {
        version: PROTOCOL_VERSION,
        accessToken: 'test-access-token',
        clientVersion: '0.2.0',
        capabilities: 0,
        nonce: 0,
      },
      1704067200000,
    );
    expect(ok.error).toBeNull();
    expect(ok.ack).toMatchObject({
      accepted: true,
      errorCode: ErrorCode.OK,
      protocolVersion: PROTOCOL_VERSION,
    });

    const noToken = negotiateHandshake(
      {
        version: PROTOCOL_VERSION,
        accessToken: '',
        clientVersion: '0.2.0',
        capabilities: 0,
        nonce: 0,
      },
      0,
    );
    expect(noToken.error?.code).toBe(ErrorCode.AuthenticationFailed);
    expect(noToken.ack.accepted).toBe(false);
    expect(noToken.ack.errorCode).toBe(ErrorCode.AuthenticationFailed);
  });

  it('keeps stable error code values', () => {
    expect(ErrorCode.OK).toBe(0);
    expect(ErrorCode.ProtocolVersionMismatch).toBe(1);
    expect(ErrorCode.AuthenticationFailed).toBe(2);
  });
});

describe('coordinate conventions', () => {
  it('uses yaw=0 facing -Z and round-trips angles idempotently', () => {
    expect(Math.abs(decodeYaw(encodeYaw(0)))).toBeLessThan(1e-4);
    for (const yaw of [0, Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI, 1.25, -2.75]) {
      const q = encodeYaw(yaw);
      const got = decodeYaw(q);
      const diff = Math.abs(decodeYaw(encodeYaw(got - yaw)));
      expect(diff).toBeLessThanOrEqual((2 * Math.PI) / 65536);
      expect(encodeYaw(got)).toBe(q);
      expect(q).toBeGreaterThanOrEqual(0);
      expect(q).toBeLessThan(65536);
    }
  });

  it('clamps pitch to +/-89 degrees and stays idempotent at the limit', () => {
    const maxPitch = (89 * Math.PI) / 180;
    expect(Math.abs(decodePitch(encodePitch(Math.PI / 2)) - maxPitch)).toBeLessThan(1e-4);
    expect(Math.abs(decodePitch(encodePitch(-Math.PI)) + maxPitch)).toBeLessThan(1e-4);
    expect(encodePitch(decodePitch(encodePitch(maxPitch)))).toBe(encodePitch(maxPitch));
  });

  it('quantizes positions in meters and velocities in m/s', () => {
    const input = { seq: 1, clientTick: 2, moveX: 0, moveZ: -1, yaw: 0, pitch: 0, buttons: Button.Fire };
    const decoded = decodeInput(encodeInput(input));
    expect(decoded.moveZ).toBeCloseTo(-1, 6);
    expect(decoded.buttons).toBe(Button.Fire);
  });
});

describe('snapshots', () => {
  it('round-trips keyframe and delta snapshots', () => {
    const base: Snapshot = {
      tick: 10,
      entities: [
        { id: 1, pos: { x: 1, y: 2, z: 3 }, yaw: 0, pitch: 0, vel: { x: 0, y: 0, z: 0 }, health: 100, armor: 0, team: 1, anim: 0, flags: 0 },
        { id: 2, pos: { x: 4, y: 5, z: 6 }, yaw: 0, pitch: 0, vel: { x: 0, y: 0, z: 0 }, health: 80, armor: 0, team: 2, anim: 0, flags: 0 },
      ],
      removed: [],
    };
    const next: Snapshot = {
      tick: 20,
      entities: [
        { id: 1, pos: { x: 1, y: 2, z: 3 }, yaw: 0, pitch: 0, vel: { x: 0, y: 0, z: 0 }, health: 60, armor: 0, team: 1, anim: 0, flags: 0 },
        { id: 3, pos: { x: 7, y: 8, z: 9 }, yaw: 0, pitch: 0, vel: { x: 0, y: 0, z: 0 }, health: 100, armor: 0, team: 1, anim: 0, flags: 0 },
      ],
      removed: [2],
    };
    const delta = encodeSnapshotDelta(base, next);
    expect(delta.length).toBeLessThan(encodeSnapshot(base).length);
    const decoded = decodeSnapshot(delta, base);
    expect(decoded.tick).toBe(20);
    expect(decoded.removed).toEqual([2]);
    expect(decoded.entities.map((e) => e.id)).toEqual([1, 3]);
    expect(decoded.entities[0].health).toBe(60);
    expect(bytesToHex(encodeSnapshotDelta(base, decoded))).toBe(bytesToHex(delta));

    expect(() => decodeSnapshot(delta)).toThrow(/baseline/);
    expect(() => decodeSnapshot(delta, { ...base, tick: 11 })).toThrow(/mismatch/);
  });

  it('encodes snapshot ack and reads snapshot headers', () => {
    const ack = { tick: 1234, flags: SnapshotAckFlags.KeyframeRequest };
    const wire = encodeSnapshotAck(ack);
    expect(wire.length).toBe(6);
    expect(decodeSnapshotAck(wire)).toEqual(ack);
    expect(() => decodeSnapshotAck(wire.slice(0, 5))).toThrow();
    expect(() => decodeSnapshotAck(new Uint8Array([...wire, 0]))).toThrow();

    const keyframe = encodeSnapshot({ tick: 42, entities: [], removed: [] });
    expect(decodeSnapshotHeader(keyframe)).toEqual({ tick: 42, baselineTick: 0 });
    const base: Snapshot = { tick: 42, entities: [], removed: [] };
    const next: Snapshot = { tick: 43, entities: [], removed: [] };
    const delta = encodeSnapshotDelta(base, next);
    expect(decodeSnapshotHeader(delta)).toEqual({ tick: 43, baselineTick: 42 });
  });

  it('rejects wrong message types and truncation', () => {
    const errMsg: ErrorMessage = { code: ErrorCode.ProtocolVersionMismatch, message: 'x' };
    expect(() => decodeInput(encodeHandshake({ version: 1, accessToken: 't', clientVersion: '', capabilities: 0, nonce: 0 }))).toThrow();
    const full = encodeInput({ seq: 1, clientTick: 0, moveX: 0, moveZ: -1, yaw: 0, pitch: 0, buttons: 0 });
    expect(() => decodeInput(full.slice(0, full.length - 1))).toThrow();
    expect(() => decodeSnapshot(new Uint8Array([MessageType.Snapshot, 0]))).toThrow();
    expect(() => decodeErrorMessage(encodeErrorMessage(errMsg).slice(0, 2))).toThrow();
  });
});

describe('room join handshake extensions', () => {
  it('round-trips requested room and queued acknowledgement fields', () => {
    const req: Handshake = {
      version: PROTOCOL_VERSION,
      accessToken: 'test-access-token',
      clientVersion: '0.2.0',
      capabilities: 0,
      nonce: 0,
      roomId: 'room-1',
      classId: '',
      primary: '',
      secondary: '',
      gadget: '',
      armor: '',
      attachments: '',
    };
    expect(decodeHandshake(encodeHandshake(req))).toEqual(req);

    const ack: HandshakeAck = {
      accepted: true,
      errorCode: ErrorCode.OK,
      protocolVersion: PROTOCOL_VERSION,
      message: 'queued',
      serverTimeMs: 1704067200000,
      roomId: '',
      queued: true,
      queuePosition: 3,
      mapId: '',
    };
    expect(decodeHandshakeAck(encodeHandshakeAck(ack))).toEqual(ack);
    expect(EventKind.RoomAssigned).toBe(13);
    expect(ErrorCode.RoomNotFound).toBe(8);
  });
});

describe('conquest match state and respawn protocol', () => {
  it('round-trips MatchState including points and spawn options', () => {
    const state = {
      status: 1,
      blueTickets: 500,
      redTickets: 432.5,
      timeRemainingMs: 1200000,
      elapsedMs: 600000,
      durationMs: 1800000,
      winner: 0,
      reason: '',
      points: [
        {
          id: 'A',
          owner: 1,
          progress: 0.5,
          progressTeam: 2,
          spawnLocked: true,
          posX: -500,
          posY: 1.5,
          posZ: -420,
          radius: 70,
          name: 'Harbor',
        },
      ],
      spawns: [
        { id: 'base', kind: 0, available: true, locked: false },
        { id: 'cp:A', kind: 1, available: false, locked: true },
      ],
      dead: true,
      respawnRemainingMs: 3200,
      canRespawn: false,
      team: 1,
      tick: 1234,
    };
    const wire = encodeMatchState(state);
    expect(wire[0]).toBe(MessageType.MatchState);
    expect(decodeMatchState(wire)).toEqual(state);
    expect(() => decodeMatchState(encodeRespawnRequest({ spawnId: 'base' }))).toThrow();
  });

  it('round-trips RespawnRequest and keeps appended EventKind numbers', () => {
    const wire = encodeRespawnRequest({ spawnId: 'cp:A' });
    expect(wire[0]).toBe(MessageType.RespawnRequest);
    expect(decodeRespawnRequest(wire)).toEqual({ spawnId: 'cp:A' });
    expect(MessageType.MatchState).toBe(10);
    expect(MessageType.RespawnRequest).toBe(11);
    expect(EventKind.MatchEnded).toBe(17);
    expect(EventKind.RespawnDenied).toBe(18);
  });

  it('round-trips SquadState/SquadRequest and keeps append-only numbering', () => {
    const state = {
      tick: 77,
      squadId: 'blue-1',
      team: 1,
      leaderId: 5,
      members: [
        {
          playerId: 5,
          team: 1,
          leader: true,
          alive: true,
          downed: false,
          health: 100,
          posX: 1.5,
          posY: 0.25,
          posZ: -2.5,
          yaw: 0.5,
          classId: 'engineer',
        },
      ],
      squads: [{ id: 'blue-1', team: 1, leaderId: 5, memberCount: 1, maxMembers: 8, full: false }],
    };
    const wire = encodeSquadState(state);
    expect(wire[0]).toBe(MessageType.SquadState);
    expect(decodeSquadState(wire)).toEqual(state);
    const req = { action: 3, squadId: 'blue-1' };
    const reqWire = encodeSquadRequest(req);
    expect(reqWire[0]).toBe(MessageType.SquadRequest);
    expect(decodeSquadRequest(reqWire)).toEqual(req);
    expect(MessageType.DestructionState).toBe(12);
    expect(MessageType.LoadoutRequest).toBe(13);
    expect(MessageType.LoadoutState).toBe(14);
    expect(MessageType.SquadState).toBe(15);
    expect(MessageType.SquadRequest).toBe(16);
    expect(EventKind.StructureCollapsed).toBe(20);
    expect(EventKind.PlayerLoadoutChanged).toBe(21);
    expect(EventKind.SquadJoined).toBe(22);
    expect(EventKind.SquadLeft).toBe(23);
    expect(EventKind.SquadLeaderChanged).toBe(24);
    expect(EventKind.SquadRequestDenied).toBe(25);
  });
});

describe('T17 five-class loadout protocol', () => {
  it('round-trips handshake loadout, LoadoutRequest and LoadoutState', () => {
    const req: Handshake = {
      version: PROTOCOL_VERSION,
      accessToken: 'test-access-token',
      clientVersion: '0.2.0',
      capabilities: 0,
      nonce: 0,
      roomId: 'room-1',
      classId: 'medic',
      primary: 'mp7',
      secondary: 'm9',
      gadget: 'medic_kit',
      armor: 'standard',
      attachments: '',
    };
    expect(decodeHandshake(encodeHandshake(req))).toEqual(req);

    const loadoutReq = {
      classId: 'support',
      primary: 'm249',
      secondary: 'm9',
      gadget: 'heavy_ammo_kit',
      armor: 'heavy',
      attachments: '',
    };
    const reqWire = encodeLoadoutRequest(loadoutReq);
    expect(reqWire[0]).toBe(MessageType.LoadoutRequest);
    expect(decodeLoadoutRequest(reqWire)).toEqual(loadoutReq);

    const state = {
      accepted: true,
      reason: '',
      classId: 'support',
      primary: 'm249',
      secondary: 'm9',
      gadget: 'heavy_ammo_kit',
      armor: 'heavy',
      bandages: 6,
      maxArmor: 50,
      maxHealth: 125,
      moveSpeedMultiplier: 0.92,
      damageReduction: 0.14,
      isCaptain: true,
      playerId: 7,
      applied: false,
      attachments: '',
    };
    const stateWire = encodeLoadoutState(state);
    expect(stateWire[0]).toBe(MessageType.LoadoutState);
    expect(decodeLoadoutState(stateWire)).toEqual(state);
    expect(() => decodeLoadoutState(reqWire)).toThrow();

    expect(MessageType.LoadoutRequest).toBe(13);
    expect(MessageType.LoadoutState).toBe(14);
    expect(ErrorCode.InvalidLoadout).toBe(9);
    expect(EventKind.PlayerLoadoutChanged).toBe(21);
  });
});

describe('T18 attachment selection protocol', () => {
  it('round-trips appended attachment fields for handshake, request and state', () => {
    const req: Handshake = {
      version: PROTOCOL_VERSION,
      accessToken: 'test-access-token',
      clientVersion: '0.2.0',
      capabilities: 0,
      nonce: 0,
      roomId: 'room-1',
      classId: 'assault',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      attachments: 'primary=extended_mag,primary=red_dot,secondary=laser_sight',
    };
    expect(decodeHandshake(encodeHandshake(req))).toEqual(req);

    const loadoutReq = {
      classId: 'assault',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      attachments: 'primary=suppressor',
    };
    expect(decodeLoadoutRequest(encodeLoadoutRequest(loadoutReq))).toEqual(loadoutReq);

    const state = {
      accepted: true,
      reason: '',
      classId: 'assault',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      bandages: 6,
      maxArmor: 50,
      maxHealth: 100,
      moveSpeedMultiplier: 1,
      damageReduction: 0.12,
      isCaptain: false,
      playerId: 8,
      applied: true,
      attachments: 'primary=extended_mag,primary=red_dot,secondary=laser_sight',
    };
    expect(decodeLoadoutState(encodeLoadoutState(state))).toEqual(state);
  });

  it('round-trips T19 effectiveStats appended field 17 and omits it when empty', () => {
    const base = {
      accepted: true,
      reason: '',
      classId: 'assault',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      bandages: 6,
      maxArmor: 50,
      maxHealth: 100,
      moveSpeedMultiplier: 1,
      damageReduction: 0.12,
      isCaptain: false,
      playerId: 8,
      applied: true,
      attachments: 'primary=red_dot',
    };
    const emptyWire = encodeLoadoutState(base);
    const decodedEmpty = decodeLoadoutState(emptyWire);
    expect(decodedEmpty).toEqual(base);
    expect('effectiveStats' in decodedEmpty).toBe(false);
    // Old golden vectors without field 17 stay byte-identical.
    expect(encodeLoadoutState(decodedEmpty)).toEqual(emptyWire);

    const effectiveStats = '{"primary":{"id":"m4a1","numericId":110,"damage":30}}';
    const withStats = { ...base, effectiveStats };
    const wire = encodeLoadoutState(withStats);
    expect(decodeLoadoutState(wire)).toEqual(withStats);
    expect(wire.length).toBeGreaterThan(emptyWire.length);
  });
});

describe('T28 squad spawn beacon protocol', () => {
  it('round-trips BeaconRequest/BeaconState and keeps append-only numbering', () => {
    const req = { action: 0, hasPos: true, posX: 1.5, posY: 0, posZ: -2.25 };
    const reqWire = encodeBeaconRequest(req);
    expect(reqWire[0]).toBe(MessageType.BeaconRequest);
    expect(decodeBeaconRequest(reqWire)).toEqual(req);
    const state = {
      tick: 321,
      cooldownRemainingMs: 60000,
      cooldownTotalMs: 120000,
      canPlace: false,
      hasActiveBeacon: true,
      activeBeaconId: 'blue-1-1',
      beacons: [
        {
          id: 'blue-1-1',
          squadId: 'blue-1',
          team: 1,
          ownerId: 7,
          posX: 1.5,
          posY: 0,
          posZ: -2.25,
          yaw: 0.5,
          health: 120,
          maxHealth: 150,
          remainingMs: 0,
        },
      ],
    };
    const stateWire = encodeBeaconState(state);
    expect(stateWire[0]).toBe(MessageType.BeaconState);
    expect(decodeBeaconState(stateWire)).toEqual(state);
    expect(MessageType.BeaconRequest).toBe(29);
    expect(MessageType.BeaconState).toBe(30);
    expect(EventKind.BeaconPlaced).toBe(60);
    expect(EventKind.BeaconDamaged).toBe(61);
    expect(EventKind.BeaconDestroyed).toBe(62);
    expect(EventKind.BeaconRemoved).toBe(63);
    expect(EventKind.BeaconDenied).toBe(64);
  });
});
