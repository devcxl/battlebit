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
  GunFire: 3,
  GunReload: 4,
} as const;

/** Seat value asking the server to pick the first free seat (driver first). */
export const SEAT_AUTO = 0xffffffff;

export interface VehicleSeat {
  seat: number;
  playerId: number;
}

export interface VehicleWeaponState {
  seat: number;
  slot: string;
  ammo: number;
  reserve: number;
  heat: number;
  overheated: boolean;
  reloading: boolean;
  /** T31 append-only fire-rate cooldown remaining seconds. */
  cooldown?: number;
  /** T31 append-only turret aim yaw relative to vehicle yaw (radians). */
  aimYaw?: number;
  /** T31 append-only turret aim pitch (radians). */
  aimPitch?: number;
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
  /** T32 append-only flight vertical speed (m/s). */
  verticalSpeed: number;
  /** T32 append-only flight nose-down tilt (radians). */
  pitch: number;
  /** T32 append-only flight bank angle (radians). */
  roll: number;
  /** T32 append-only mounted gun states (M134). */
  weapons: VehicleWeaponState[];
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

function encodeVehicleWeaponState(w: VehicleWeaponState): Uint8Array {
  const out = new ProtoWriter();
  out.uint32(1, w.seat);
  out.string(2, w.slot);
  out.uint32(3, w.ammo);
  out.uint32(4, w.reserve);
  out.double(5, w.heat);
  out.bool(6, w.overheated);
  out.bool(7, w.reloading);
  out.double(8, w.cooldown ?? 0);
  out.double(9, w.aimYaw ?? 0);
  out.double(10, w.aimPitch ?? 0);
  return out.finish();
}

function decodeVehicleWeaponState(data: Uint8Array): VehicleWeaponState {
  const out: VehicleWeaponState = {
    seat: 0,
    slot: '',
    ammo: 0,
    reserve: 0,
    heat: 0,
    overheated: false,
    reloading: false,
  };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.seat = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.slot = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.ammo = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.reserve = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_FIXED64);
        out.heat = r.readDouble();
        break;
      case 6:
        expectWire(field, wire, WIRE_VARINT);
        out.overheated = r.readVarint() !== 0;
        break;
      case 7:
        expectWire(field, wire, WIRE_VARINT);
        out.reloading = r.readVarint() !== 0;
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.cooldown = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_FIXED64);
        out.aimYaw = r.readDouble();
        break;
      case 10:
        expectWire(field, wire, WIRE_FIXED64);
        out.aimPitch = r.readDouble();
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
  w.double(14, v.verticalSpeed ?? 0);
  w.double(15, v.pitch ?? 0);
  w.double(16, v.roll ?? 0);
  for (const weapon of v.weapons ?? []) w.message(17, encodeVehicleWeaponState(weapon));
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
    verticalSpeed: 0,
    pitch: 0,
    roll: 0,
    weapons: [],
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
      case 14:
        expectWire(field, wire, WIRE_FIXED64);
        out.verticalSpeed = r.readDouble();
        break;
      case 15:
        expectWire(field, wire, WIRE_FIXED64);
        out.pitch = r.readDouble();
        break;
      case 16:
        expectWire(field, wire, WIRE_FIXED64);
        out.roll = r.readDouble();
        break;
      case 17:
        expectWire(field, wire, WIRE_BYTES);
        out.weapons.push(decodeVehicleWeaponState(r.readBytes()));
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
