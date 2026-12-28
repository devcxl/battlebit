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

export const BeaconAction = {
  Place: 0,
} as const;

export interface BeaconRequest {
  action: number;
  hasPos: boolean;
  posX: number;
  posY: number;
  posZ: number;
}

export interface BeaconInfo {
  id: string;
  squadId: string;
  team: number;
  ownerId: number;
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  health: number;
  maxHealth: number;
  remainingMs: number;
}

export interface BeaconState {
  tick: number;
  cooldownRemainingMs: number;
  cooldownTotalMs: number;
  canPlace: boolean;
  hasActiveBeacon: boolean;
  activeBeaconId: string;
  beacons: BeaconInfo[];
}

function encodeBeaconInfo(b: BeaconInfo): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, b.id);
  w.string(2, b.squadId);
  w.uint32(3, b.team);
  w.uint32(4, b.ownerId);
  w.double(5, b.posX);
  w.double(6, b.posY);
  w.double(7, b.posZ);
  w.double(8, b.yaw);
  w.uint32(9, b.health);
  w.uint32(10, b.maxHealth);
  w.uint32(11, b.remainingMs);
  return w.finish();
}

function decodeBeaconInfo(data: Uint8Array): BeaconInfo {
  const out: BeaconInfo = {
    id: '',
    squadId: '',
    team: 0,
    ownerId: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    yaw: 0,
    health: 0,
    maxHealth: 0,
    remainingMs: 0,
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
        expectWire(field, wire, WIRE_BYTES);
        out.squadId = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.team = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.ownerId = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_FIXED64);
        out.posX = r.readDouble();
        break;
      case 6:
        expectWire(field, wire, WIRE_FIXED64);
        out.posY = r.readDouble();
        break;
      case 7:
        expectWire(field, wire, WIRE_FIXED64);
        out.posZ = r.readDouble();
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.yaw = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_VARINT);
        out.health = r.readVarint();
        break;
      case 10:
        expectWire(field, wire, WIRE_VARINT);
        out.maxHealth = r.readVarint();
        break;
      case 11:
        expectWire(field, wire, WIRE_VARINT);
        out.remainingMs = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeBeaconRequest(req: BeaconRequest): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, req.action);
  w.bool(2, req.hasPos);
  w.double(3, req.posX);
  w.double(4, req.posY);
  w.double(5, req.posZ);
  return frame(MessageType.BeaconRequest, w.finish());
}

export function decodeBeaconRequest(data: Uint8Array): BeaconRequest {
  const payload = unframe(data, MessageType.BeaconRequest);
  const out: BeaconRequest = { action: 0, hasPos: false, posX: 0, posY: 0, posZ: 0 };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.action = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        out.hasPos = r.readVarint() !== 0;
        break;
      case 3:
        expectWire(field, wire, WIRE_FIXED64);
        out.posX = r.readDouble();
        break;
      case 4:
        expectWire(field, wire, WIRE_FIXED64);
        out.posY = r.readDouble();
        break;
      case 5:
        expectWire(field, wire, WIRE_FIXED64);
        out.posZ = r.readDouble();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeBeaconState(s: BeaconState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, s.tick);
  w.uint32(2, s.cooldownRemainingMs);
  w.uint32(3, s.cooldownTotalMs);
  w.bool(4, s.canPlace);
  w.bool(5, s.hasActiveBeacon);
  w.string(6, s.activeBeaconId);
  for (const b of s.beacons) w.message(7, encodeBeaconInfo(b));
  return frame(MessageType.BeaconState, w.finish());
}

export function decodeBeaconState(data: Uint8Array): BeaconState {
  const payload = unframe(data, MessageType.BeaconState);
  const out: BeaconState = {
    tick: 0,
    cooldownRemainingMs: 0,
    cooldownTotalMs: 0,
    canPlace: false,
    hasActiveBeacon: false,
    activeBeaconId: '',
    beacons: [],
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
        expectWire(field, wire, WIRE_VARINT);
        out.cooldownRemainingMs = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.cooldownTotalMs = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.canPlace = r.readVarint() !== 0;
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.hasActiveBeacon = r.readVarint() !== 0;
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.activeBeaconId = r.readString();
        break;
      case 7:
        expectWire(field, wire, WIRE_BYTES);
        out.beacons.push(decodeBeaconInfo(r.readBytes()));
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
