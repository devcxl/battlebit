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

export const PlaceableAction = {
  Place: 0,
  Detonate: 1,
  RepairStart: 2,
  RepairStop: 3,
} as const;

export const PlaceableStateValue = {
  Active: 0,
  Destroyed: 1,
} as const;

export interface PlaceableStateData {
  id: number;
  kind: string;
  ownerId: number;
  team: number;
  posX: number;
  posY: number;
  posZ: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  yaw: number;
  health: number;
  maxHealth: number;
  state: number;
  repairing: boolean;
}

export interface PlaceablesState {
  tick: number;
  placeables: PlaceableStateData[];
}

export interface PlaceablesCommand {
  action: number;
  kind: string;
  targetId: number;
}

function encodePlaceableState(p: PlaceableStateData): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, p.id);
  w.string(2, p.kind);
  w.uint32(3, p.ownerId);
  w.uint32(4, p.team);
  w.double(5, p.posX);
  w.double(6, p.posY);
  w.double(7, p.posZ);
  w.double(8, p.normalX);
  w.double(9, p.normalY);
  w.double(10, p.normalZ);
  w.double(11, p.yaw);
  w.uint32(12, p.health);
  w.uint32(13, p.maxHealth);
  w.uint32(14, p.state);
  w.bool(15, p.repairing);
  return w.finish();
}

function decodePlaceableState(data: Uint8Array): PlaceableStateData {
  const out: PlaceableStateData = {
    id: 0,
    kind: '',
    ownerId: 0,
    team: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    normalX: 0,
    normalY: 0,
    normalZ: 0,
    yaw: 0,
    health: 0,
    maxHealth: 0,
    state: 0,
    repairing: false,
  };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.id = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.kind = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.ownerId = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.team = r.readVarint();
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
        out.normalX = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_FIXED64);
        out.normalY = r.readDouble();
        break;
      case 10:
        expectWire(field, wire, WIRE_FIXED64);
        out.normalZ = r.readDouble();
        break;
      case 11:
        expectWire(field, wire, WIRE_FIXED64);
        out.yaw = r.readDouble();
        break;
      case 12:
        expectWire(field, wire, WIRE_VARINT);
        out.health = r.readVarint();
        break;
      case 13:
        expectWire(field, wire, WIRE_VARINT);
        out.maxHealth = r.readVarint();
        break;
      case 14:
        expectWire(field, wire, WIRE_VARINT);
        out.state = r.readVarint();
        break;
      case 15:
        expectWire(field, wire, WIRE_VARINT);
        out.repairing = r.readVarint() !== 0;
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodePlaceablesState(state: PlaceablesState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, state.tick);
  for (const p of state.placeables) w.message(2, encodePlaceableState(p));
  return frame(MessageType.PlaceablesState, w.finish());
}

export function decodePlaceablesState(data: Uint8Array): PlaceablesState {
  const payload = unframe(data, MessageType.PlaceablesState);
  const out: PlaceablesState = { tick: 0, placeables: [] };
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
        out.placeables.push(decodePlaceableState(r.readBytes()));
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodePlaceablesCommand(cmd: PlaceablesCommand): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, cmd.action);
  w.string(2, cmd.kind);
  w.uint32(3, cmd.targetId);
  return frame(MessageType.PlaceablesCommand, w.finish());
}

export function decodePlaceablesCommand(data: Uint8Array): PlaceablesCommand {
  const payload = unframe(data, MessageType.PlaceablesCommand);
  const out: PlaceablesCommand = { action: 0, kind: '', targetId: 0 };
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
        out.kind = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.targetId = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
