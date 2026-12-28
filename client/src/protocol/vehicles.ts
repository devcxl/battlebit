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

export const VehicleAction = {
  Enter: 0,
  Exit: 1,
  SwitchSeat: 2,
} as const;

/** Seat value asking the server to pick the first free seat (driver first). */
export const SEAT_AUTO = 0xffffffff;

export interface VehicleSeat {
  seat: number;
  playerId: number;
}

export interface VehicleStateData {
  id: number;
  type: string;
  team: number;
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  speed: number;
  health: number;
  maxHealth: number;
  alive: boolean;
  seats: VehicleSeat[];
  seatCount: number;
}

export interface VehiclesState {
  tick: number;
  vehicles: VehicleStateData[];
}

export interface VehicleCommand {
  action: number;
  vehicleId: number;
  seat: number;
}

function encodeVehicleSeat(s: VehicleSeat): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, s.seat);
  w.uint32(2, s.playerId);
  return w.finish();
}

function decodeVehicleSeat(data: Uint8Array): VehicleSeat {
  const out: VehicleSeat = { seat: 0, playerId: 0 };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.seat = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        out.playerId = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

function encodeVehicleState(v: VehicleStateData): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, v.id);
  w.string(2, v.type);
  w.uint32(3, v.team);
  w.double(4, v.posX);
  w.double(5, v.posY);
  w.double(6, v.posZ);
  w.double(7, v.yaw);
  w.double(8, v.speed);
  w.uint32(9, v.health);
  w.uint32(10, v.maxHealth);
  w.bool(11, v.alive);
  for (const seat of v.seats ?? []) w.message(12, encodeVehicleSeat(seat));
  w.uint32(13, v.seatCount);
  return w.finish();
}

function decodeVehicleState(data: Uint8Array): VehicleStateData {
  const out: VehicleStateData = {
    id: 0,
    type: '',
    team: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    yaw: 0,
    speed: 0,
    health: 0,
    maxHealth: 0,
    alive: false,
    seats: [],
    seatCount: 0,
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
        out.type = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.team = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_FIXED64);
        out.posX = r.readDouble();
        break;
      case 5:
        expectWire(field, wire, WIRE_FIXED64);
        out.posY = r.readDouble();
        break;
      case 6:
        expectWire(field, wire, WIRE_FIXED64);
        out.posZ = r.readDouble();
        break;
      case 7:
        expectWire(field, wire, WIRE_FIXED64);
        out.yaw = r.readDouble();
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.speed = r.readDouble();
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
        out.alive = r.readVarint() !== 0;
        break;
      case 12:
        expectWire(field, wire, WIRE_BYTES);
        out.seats.push(decodeVehicleSeat(r.readBytes()));
        break;
      case 13:
        expectWire(field, wire, WIRE_VARINT);
        out.seatCount = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeVehiclesState(state: VehiclesState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, state.tick);
  for (const v of state.vehicles) w.message(2, encodeVehicleState(v));
  return frame(MessageType.VehiclesState, w.finish());
}

export function decodeVehiclesState(data: Uint8Array): VehiclesState {
  const payload = unframe(data, MessageType.VehiclesState);
  const out: VehiclesState = { tick: 0, vehicles: [] };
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
        out.vehicles.push(decodeVehicleState(r.readBytes()));
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeVehicleCommand(cmd: VehicleCommand): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, cmd.action);
  w.uint32(2, cmd.vehicleId);
  w.uint32(3, cmd.seat);
  return frame(MessageType.VehicleCommand, w.finish());
}

export function decodeVehicleCommand(data: Uint8Array): VehicleCommand {
  const payload = unframe(data, MessageType.VehicleCommand);
  const out: VehicleCommand = { action: 0, vehicleId: 0, seat: 0 };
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
        out.vehicleId = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.seat = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
