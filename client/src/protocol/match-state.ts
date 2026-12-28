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
import { MessageType } from './version';

export const MatchStatus = {
  Running: 1,
  Finished: 2,
} as const;

export const SpawnKind = {
  Base: 0,
  ControlPoint: 1,
  SquadMember: 2,
  Beacon: 3,
  Vehicle: 4,
} as const;

export interface CapturePointState {
  id: string;
  owner: number;
  progress: number;
  progressTeam: number;
  spawnLocked: boolean;
  posX: number;
  posY: number;
  posZ: number;
  radius: number;
  name: string;
}

export interface SpawnOption {
  id: string;
  kind: number;
  available: boolean;
  locked: boolean;
  reason?: string;
  name?: string;
}

export interface MatchState {
  status: number;
  blueTickets: number;
  redTickets: number;
  timeRemainingMs: number;
  elapsedMs: number;
  durationMs: number;
  winner: number;
  reason: string;
  points: CapturePointState[];
  spawns: SpawnOption[];
  dead: boolean;
  respawnRemainingMs: number;
  canRespawn: boolean;
  team: number;
  tick: number;
  downed?: boolean;
  bleedRemainingMs?: number;
}

export interface RespawnRequest {
  spawnId: string;
}

function encodeCapturePointState(p: CapturePointState): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, p.id);
  w.uint32(2, p.owner);
  w.double(3, p.progress);
  w.uint32(4, p.progressTeam);
  w.bool(5, p.spawnLocked);
  w.double(6, p.posX);
  w.double(7, p.posY);
  w.double(8, p.posZ);
  w.double(9, p.radius);
  w.string(10, p.name);
  return w.finish();
}

function decodeCapturePointState(data: Uint8Array): CapturePointState {
  const out: CapturePointState = {
    id: '',
    owner: 0,
    progress: 0,
    progressTeam: 0,
    spawnLocked: false,
    posX: 0,
    posY: 0,
    posZ: 0,
    radius: 0,
    name: '',
  };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_BYTES);
        out.id = r.readString();
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        out.owner = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_FIXED64);
        out.progress = r.readDouble();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.progressTeam = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.spawnLocked = r.readVarint() !== 0;
        break;
      case 6:
        expectWire(field, wire, WIRE_FIXED64);
        out.posX = r.readDouble();
        break;
      case 7:
        expectWire(field, wire, WIRE_FIXED64);
        out.posY = r.readDouble();
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.posZ = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_FIXED64);
        out.radius = r.readDouble();
        break;
      case 10:
        expectWire(field, wire, WIRE_BYTES);
        out.name = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

function encodeSpawnOption(s: SpawnOption): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, s.id);
  w.uint32(2, s.kind);
  w.bool(3, s.available);
  w.bool(4, s.locked);
  w.string(5, s.reason ?? '');
  w.string(6, s.name ?? '');
  return w.finish();
}

function decodeSpawnOption(data: Uint8Array): SpawnOption {
  const out: SpawnOption = { id: '', kind: 0, available: false, locked: false };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_BYTES);
        out.id = r.readString();
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        out.kind = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.available = r.readVarint() !== 0;
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.locked = r.readVarint() !== 0;
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        out.reason = r.readString();
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.name = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeMatchState(s: MatchState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, s.status);
  w.double(2, s.blueTickets);
  w.double(3, s.redTickets);
  w.uint32(4, s.timeRemainingMs);
  w.uint32(5, s.elapsedMs);
  w.uint32(6, s.durationMs);
  w.uint32(7, s.winner);
  w.string(8, s.reason);
  for (const p of s.points) w.message(9, encodeCapturePointState(p));
  for (const sp of s.spawns) w.message(10, encodeSpawnOption(sp));
  w.bool(11, s.dead);
  w.uint32(12, s.respawnRemainingMs);
  w.bool(13, s.canRespawn);
  w.uint32(14, s.team);
  w.uint32(15, s.tick);
  w.bool(16, Boolean(s.downed));
  w.uint32(17, s.bleedRemainingMs ?? 0);
  return frame(MessageType.MatchState, w.finish());
}

export function decodeMatchState(data: Uint8Array): MatchState {
  const payload = unframe(data, MessageType.MatchState);
  const out: MatchState = {
    status: 0,
    blueTickets: 0,
    redTickets: 0,
    timeRemainingMs: 0,
    elapsedMs: 0,
    durationMs: 0,
    winner: 0,
    reason: '',
    points: [],
    spawns: [],
    dead: false,
    respawnRemainingMs: 0,
    canRespawn: false,
    team: 0,
    tick: 0,
  };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.status = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_FIXED64);
        out.blueTickets = r.readDouble();
        break;
      case 3:
        expectWire(field, wire, WIRE_FIXED64);
        out.redTickets = r.readDouble();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.timeRemainingMs = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.elapsedMs = r.readVarint();
        break;
      case 6:
        expectWire(field, wire, WIRE_VARINT);
        out.durationMs = r.readVarint();
        break;
      case 7:
        expectWire(field, wire, WIRE_VARINT);
        out.winner = r.readVarint();
        break;
      case 8:
        expectWire(field, wire, WIRE_BYTES);
        out.reason = r.readString();
        break;
      case 9:
        expectWire(field, wire, WIRE_BYTES);
        out.points.push(decodeCapturePointState(r.readBytes()));
        break;
      case 10:
        expectWire(field, wire, WIRE_BYTES);
        out.spawns.push(decodeSpawnOption(r.readBytes()));
        break;
      case 11:
        expectWire(field, wire, WIRE_VARINT);
        out.dead = r.readVarint() !== 0;
        break;
      case 12:
        expectWire(field, wire, WIRE_VARINT);
        out.respawnRemainingMs = r.readVarint();
        break;
      case 13:
        expectWire(field, wire, WIRE_VARINT);
        out.canRespawn = r.readVarint() !== 0;
        break;
      case 14:
        expectWire(field, wire, WIRE_VARINT);
        out.team = r.readVarint();
        break;
      case 15:
        expectWire(field, wire, WIRE_VARINT);
        out.tick = r.readVarint();
        break;
      case 16:
        expectWire(field, wire, WIRE_VARINT);
        out.downed = r.readVarint() !== 0;
        break;
      case 17:
        expectWire(field, wire, WIRE_VARINT);
        out.bleedRemainingMs = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeRespawnRequest(req: RespawnRequest): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, req.spawnId);
  return frame(MessageType.RespawnRequest, w.finish());
}

export function decodeRespawnRequest(data: Uint8Array): RespawnRequest {
  const payload = unframe(data, MessageType.RespawnRequest);
  const out: RespawnRequest = { spawnId: '' };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_BYTES);
        out.spawnId = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
