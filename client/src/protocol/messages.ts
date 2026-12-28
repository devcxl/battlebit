import {
  WIRE_BYTES,
  WIRE_FIXED64,
  WIRE_VARINT,
  ProtoReader,
  ProtoWriter,
  expectWire,
  frame,
  unframe,
} from './protobuf';
import { ErrorCode, MessageType, PROTOCOL_VERSION, ProtocolError } from './version';

export interface Handshake {
  version: number;
  accessToken: string;
  clientVersion: string;
  capabilities: number;
  nonce: number;
  roomId?: string;
  /** T17 append-only loadout selection (empty fields use class defaults). */
  classId?: string;
  primary?: string;
  secondary?: string;
  gadget?: string;
  armor?: string;
  /** T18 append-only attachment selection string "primary=id,secondary=id". */
  attachments?: string;
}

export interface HandshakeAck {
  accepted: boolean;
  errorCode: ErrorCode;
  protocolVersion: number;
  message: string;
  serverTimeMs: number;
  roomId: string;
  queued: boolean;
  queuePosition: number;
  /** 服务端权威房间地图 id（追加字段，排队/拒绝时为空）。 */
  mapId?: string;
}

export interface ErrorMessage {
  code: ErrorCode;
  message: string;
}

export enum EventKind {
  PlayerJoined = 1,
  PlayerLeft = 2,
  PlayerDied = 3,
  PlayerSpawned = 4,
  ShotFired = 5,
  ReloadStarted = 6,
  WeaponSwitched = 7,
  GrenadeThrown = 8,
  PartDestroyed = 9,
  CaptureProgress = 10,
  Chat = 11,
  KillFeed = 12,
  RoomAssigned = 13,
  CombatDamage = 14,
  BulletImpact = 15,
  ReloadFinished = 16,
  MatchEnded = 17,
  RespawnDenied = 18,
  PartDamaged = 19,
  StructureCollapsed = 20,
  PlayerLoadoutChanged = 21,
  SquadJoined = 22,
  SquadLeft = 23,
  SquadLeaderChanged = 24,
  SquadRequestDenied = 25,
  VehicleEntered = 26,
  VehicleExited = 27,
  VehicleSeatChanged = 28,
  VehicleDamaged = 29,
  VehicleDestroyed = 30,
  VehicleDenied = 31,
  VehicleSpawned = 32,
  ChatRejected = 33,
  MarkerRejected = 34,
  RPGExploded = 35,
  AmmoVariantChanged = 36,
  RepairState = 37,
  ToolDenied = 38,
  VehicleGunFired = 39,
  VehicleGunReloadStarted = 40,
  VehicleGunReloadFinished = 41,
  PlayerDowned = 42,
  PlayerRevived = 43,
  BandageUsed = 44,
  DragChanged = 45,
  MedicalHeal = 46,
  MedicKitPlaced = 47,
  MedicKitRemoved = 48,
  MedicalDenied = 49,
  PlaceablePlaced = 50,
  PlaceableDetonated = 51,
  PlaceableTriggered = 52,
  PlaceableDestroyed = 53,
  PlaceableDamaged = 54,
  PlaceableRepairStarted = 55,
  PlaceableRepairProgress = 56,
  PlaceableRepairCompleted = 57,
  PlaceableCleared = 58,
  PlaceableDenied = 59,
  BeaconPlaced = 60,
  BeaconDamaged = 61,
  BeaconDestroyed = 62,
  BeaconRemoved = 63,
  BeaconDenied = 64,
  ShieldState = 65,
  ShieldBlocked = 66,
  MeleeSwing = 67,
  MeleeHit = 68,
  GrappleFired = 69,
  GrappleReleased = 70,
  AmmoKitPlaced = 71,
  AmmoKitResupplied = 72,
  AmmoKitRemoved = 73,
  SpecialDenied = 74,
  VehicleShellExploded = 75,
  DroneDeployed = 76,
  DroneDetected = 77,
  DroneDetonated = 78,
  DroneRemoved = 79,
  DroneDenied = 80,
}

export interface Event {
  kind: EventKind;
  tick: number;
  actorId: number;
  targetId: number;
  text: string;
  param1: number;
  param2: number;
  value: number;
  /** T13 append-only positional fields (protobuf 9..14). */
  posX?: number;
  posY?: number;
  posZ?: number;
  dirX?: number;
  dirY?: number;
  dirZ?: number;
}

export function encodeHandshake(h: Handshake): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, h.version);
  w.string(2, h.accessToken);
  w.string(3, h.clientVersion);
  w.uint64(4, h.capabilities);
  w.uint64(5, h.nonce);
  w.string(6, h.roomId ?? '');
  w.string(7, h.classId ?? '');
  w.string(8, h.primary ?? '');
  w.string(9, h.secondary ?? '');
  w.string(10, h.gadget ?? '');
  w.string(11, h.armor ?? '');
  w.string(12, h.attachments ?? '');
  return frame(MessageType.Handshake, w.finish());
}

export function decodeHandshake(data: Uint8Array): Handshake {
  const payload = unframe(data, MessageType.Handshake);
  const out: Handshake = {
    version: 0,
    accessToken: '',
    clientVersion: '',
    capabilities: 0,
    nonce: 0,
    roomId: '',
    classId: '',
    primary: '',
    secondary: '',
    gadget: '',
    armor: '',
    attachments: '',
  };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.version = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.accessToken = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_BYTES);
        out.clientVersion = r.readString();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.capabilities = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.nonce = r.readVarint();
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.roomId = r.readString();
        break;
      case 7:
        expectWire(field, wire, WIRE_BYTES);
        out.classId = r.readString();
        break;
      case 8:
        expectWire(field, wire, WIRE_BYTES);
        out.primary = r.readString();
        break;
      case 9:
        expectWire(field, wire, WIRE_BYTES);
        out.secondary = r.readString();
        break;
      case 10:
        expectWire(field, wire, WIRE_BYTES);
        out.gadget = r.readString();
        break;
      case 11:
        expectWire(field, wire, WIRE_BYTES);
        out.armor = r.readString();
        break;
      case 12:
        expectWire(field, wire, WIRE_BYTES);
        out.attachments = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeHandshakeAck(a: HandshakeAck): Uint8Array {
  const w = new ProtoWriter();
  w.bool(1, a.accepted);
  w.uint32(2, a.errorCode);
  w.uint32(3, a.protocolVersion);
  w.string(4, a.message);
  w.uint64(5, a.serverTimeMs);
  w.string(6, a.roomId ?? '');
  w.bool(7, a.queued ?? false);
  w.uint32(8, a.queuePosition ?? 0);
  w.string(9, a.mapId ?? '');
  return frame(MessageType.HandshakeAck, w.finish());
}

export function decodeHandshakeAck(data: Uint8Array): HandshakeAck {
  const payload = unframe(data, MessageType.HandshakeAck);
  const out: HandshakeAck = {
    accepted: false,
    errorCode: ErrorCode.OK,
    protocolVersion: 0,
    message: '',
    serverTimeMs: 0,
    roomId: '',
    queued: false,
    queuePosition: 0,
    mapId: '',
  };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.accepted = r.readVarint() !== 0;
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        out.errorCode = r.readVarint() as ErrorCode;
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.protocolVersion = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_BYTES);
        out.message = r.readString();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.serverTimeMs = r.readVarint();
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.roomId = r.readString();
        break;
      case 7:
        expectWire(field, wire, WIRE_VARINT);
        out.queued = r.readVarint() !== 0;
        break;
      case 8:
        expectWire(field, wire, WIRE_VARINT);
        out.queuePosition = r.readVarint();
        break;
      case 9:
        expectWire(field, wire, WIRE_BYTES);
        out.mapId = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeErrorMessage(e: ErrorMessage): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, e.code);
  w.string(2, e.message);
  return frame(MessageType.Error, w.finish());
}

export function decodeErrorMessage(data: Uint8Array): ErrorMessage {
  const payload = unframe(data, MessageType.Error);
  const out: ErrorMessage = { code: ErrorCode.OK, message: '' };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.code = r.readVarint() as ErrorCode;
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.message = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeEvent(ev: Event): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, ev.kind);
  w.uint32(2, ev.tick);
  w.uint32(3, ev.actorId);
  w.uint32(4, ev.targetId);
  w.string(5, ev.text);
  w.uint32(6, ev.param1);
  w.uint32(7, ev.param2);
  w.double(8, ev.value);
  w.double(9, ev.posX ?? 0);
  w.double(10, ev.posY ?? 0);
  w.double(11, ev.posZ ?? 0);
  w.double(12, ev.dirX ?? 0);
  w.double(13, ev.dirY ?? 0);
  w.double(14, ev.dirZ ?? 0);
  return frame(MessageType.Event, w.finish());
}

export function decodeEvent(data: Uint8Array): Event {
  const payload = unframe(data, MessageType.Event);
  const out: Event = {
    kind: 0 as EventKind,
    tick: 0,
    actorId: 0,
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
  };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.kind = r.readVarint() as EventKind;
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        out.tick = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.actorId = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.targetId = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        out.text = r.readString();
        break;
      case 6:
        expectWire(field, wire, WIRE_VARINT);
        out.param1 = r.readVarint();
        break;
      case 7:
        expectWire(field, wire, WIRE_VARINT);
        out.param2 = r.readVarint();
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.value = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_FIXED64);
        out.posX = r.readDouble();
        break;
      case 10:
        expectWire(field, wire, WIRE_FIXED64);
        out.posY = r.readDouble();
        break;
      case 11:
        expectWire(field, wire, WIRE_FIXED64);
        out.posZ = r.readDouble();
        break;
      case 12:
        expectWire(field, wire, WIRE_FIXED64);
        out.dirX = r.readDouble();
        break;
      case 13:
        expectWire(field, wire, WIRE_FIXED64);
        out.dirY = r.readDouble();
        break;
      case 14:
        expectWire(field, wire, WIRE_FIXED64);
        out.dirZ = r.readDouble();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

/**
 * Strict handshake negotiation: exact protocol version match is required.
 * Authentication token verification is a placeholder (non-empty token).
 */
export function negotiateHandshake(
  req: Handshake,
  serverTimeMs: number,
): { ack: HandshakeAck; error: ProtocolError | null } {
  if (req.version !== PROTOCOL_VERSION) {
    const message = `protocol version mismatch: client=${req.version} server=${PROTOCOL_VERSION}`;
    const ack: HandshakeAck = {
      accepted: false,
      errorCode: ErrorCode.ProtocolVersionMismatch,
      protocolVersion: PROTOCOL_VERSION,
      message,
      serverTimeMs,
      roomId: '',
      queued: false,
      queuePosition: 0,
      mapId: '',
    };
    return { ack, error: new ProtocolError(ErrorCode.ProtocolVersionMismatch, message) };
  }
  if (req.accessToken === '') {
    const message = 'access token required';
    const ack: HandshakeAck = {
      accepted: false,
      errorCode: ErrorCode.AuthenticationFailed,
      protocolVersion: PROTOCOL_VERSION,
      message,
      serverTimeMs,
      roomId: '',
      queued: false,
      queuePosition: 0,
      mapId: '',
    };
    return { ack, error: new ProtocolError(ErrorCode.AuthenticationFailed, message) };
  }
  const ack: HandshakeAck = {
    accepted: true,
    errorCode: ErrorCode.OK,
    protocolVersion: PROTOCOL_VERSION,
    message: 'ok',
    serverTimeMs,
    roomId: '',
    queued: false,
    queuePosition: 0,
    mapId: '',
  };
  return { ack, error: null };
}
