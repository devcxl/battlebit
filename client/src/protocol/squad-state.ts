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

export const SquadAction = {
  AutoJoin: 0,
  Create: 1,
  Join: 2,
  Leave: 3,
} as const;

export interface SquadMember {
  playerId: number;
  team: number;
  leader: boolean;
  alive: boolean;
  downed: boolean;
  health: number;
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  classId: string;
}

export interface SquadSummary {
  id: string;
  team: number;
  leaderId: number;
  memberCount: number;
  maxMembers: number;
  full: boolean;
}

export interface SquadState {
  tick: number;
  squadId: string;
  team: number;
  leaderId: number;
  members: SquadMember[];
  squads: SquadSummary[];
}

export interface SquadRequest {
  action: number;
  squadId: string;
}

function encodeSquadMember(m: SquadMember): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, m.playerId);
  w.uint32(2, m.team);
  w.bool(3, m.leader);
  w.bool(4, m.alive);
  w.bool(5, m.downed);
  w.uint32(6, m.health);
  w.double(7, m.posX);
  w.double(8, m.posY);
  w.double(9, m.posZ);
  w.double(10, m.yaw);
  w.string(11, m.classId);
  return w.finish();
}

function decodeSquadMember(data: Uint8Array): SquadMember {
  const out: SquadMember = {
    playerId: 0,
    team: 0,
    leader: false,
    alive: false,
    downed: false,
    health: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    yaw: 0,
    classId: '',
  };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.playerId = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        out.team = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.leader = r.readVarint() !== 0;
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.alive = r.readVarint() !== 0;
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.downed = r.readVarint() !== 0;
        break;
      case 6:
        expectWire(field, wire, WIRE_VARINT);
        out.health = r.readVarint();
        break;
      case 7:
        expectWire(field, wire, WIRE_FIXED64);
        out.posX = r.readDouble();
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.posY = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_FIXED64);
        out.posZ = r.readDouble();
        break;
      case 10:
        expectWire(field, wire, WIRE_FIXED64);
        out.yaw = r.readDouble();
        break;
      case 11:
        expectWire(field, wire, WIRE_BYTES);
        out.classId = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

function encodeSquadSummary(s: SquadSummary): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, s.id);
  w.uint32(2, s.team);
  w.uint32(3, s.leaderId);
  w.uint32(4, s.memberCount);
  w.uint32(5, s.maxMembers);
  w.bool(6, s.full);
  return w.finish();
}

function decodeSquadSummary(data: Uint8Array): SquadSummary {
  const out: SquadSummary = { id: '', team: 0, leaderId: 0, memberCount: 0, maxMembers: 0, full: false };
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
        out.team = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.leaderId = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.memberCount = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.maxMembers = r.readVarint();
        break;
      case 6:
        expectWire(field, wire, WIRE_VARINT);
        out.full = r.readVarint() !== 0;
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeSquadState(s: SquadState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, s.tick);
  w.string(2, s.squadId);
  w.uint32(3, s.team);
  w.uint32(4, s.leaderId);
  for (const m of s.members) w.message(5, encodeSquadMember(m));
  for (const sm of s.squads) w.message(6, encodeSquadSummary(sm));
  return frame(MessageType.SquadState, w.finish());
}

export function decodeSquadState(data: Uint8Array): SquadState {
  const payload = unframe(data, MessageType.SquadState);
  const out: SquadState = {
    tick: 0,
    squadId: '',
    team: 0,
    leaderId: 0,
    members: [],
    squads: [],
  };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.tick = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.squadId = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.team = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.leaderId = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        out.members.push(decodeSquadMember(r.readBytes()));
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.squads.push(decodeSquadSummary(r.readBytes()));
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeSquadRequest(req: SquadRequest): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, req.action);
  w.string(2, req.squadId);
  return frame(MessageType.SquadRequest, w.finish());
}

export function decodeSquadRequest(data: Uint8Array): SquadRequest {
  const payload = unframe(data, MessageType.SquadRequest);
  const out: SquadRequest = { action: 0, squadId: '' };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.action = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.squadId = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
