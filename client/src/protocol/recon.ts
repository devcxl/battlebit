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

export const ReconAction = {
  Deploy: 0,
  Control: 1,
  Detonate: 2,
  Recall: 3,
} as const;

export interface ReconCommand {
  action: number;
  moveX?: number;
  moveZ?: number;
  vertical?: number;
  yaw?: number;
}

export interface DroneDetectionState {
  playerId: number;
  team: number;
  posX: number;
  posY: number;
  posZ: number;
  distance: number;
  lastSeenTick: number;
}

export interface DroneState {
  id: number;
  ownerId: number;
  team: number;
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  health: number;
  maxHealth: number;
  expireMs: number;
  detected: DroneDetectionState[];
}

export interface ReconState {
  accepted: boolean;
  reason: string;
  classId: string;
  droneActive: boolean;
  droneId: number;
  droneX: number;
  droneY: number;
  droneZ: number;
  droneYaw: number;
  droneHealth: number;
  droneMaxHealth: number;
  droneExpireMs: number;
  droneCooldown: number;
  droneUses: number;
  droneMaxUses: number;
  droneMaxActive: number;
  droneScanRadius: number;
  droneScanEnabled: boolean;
  droneDetonateEnabled: boolean;
  droneAutoMark: boolean;
  detected: DroneDetectionState[];
  markerBonus: boolean;
  markerTtlMultiplier: number;
  markerCooldownMultiplier: number;
  markerMaxPerPlayer: number;
  markerRangeMultiplier: number;
  drones: DroneState[];
}

function encodeDetection(d: DroneDetectionState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, d.playerId);
  w.uint32(2, d.team);
  w.double(3, d.posX);
  w.double(4, d.posY);
  w.double(5, d.posZ);
  w.double(6, d.distance);
  w.uint32(7, d.lastSeenTick);
  return w.finish();
}

function decodeDetection(data: Uint8Array): DroneDetectionState {
  const out: DroneDetectionState = {
    playerId: 0, team: 0, posX: 0, posY: 0, posZ: 0, distance: 0, lastSeenTick: 0,
  };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1: expectWire(field, wire, WIRE_VARINT); out.playerId = r.readVarint(); break;
      case 2: expectWire(field, wire, WIRE_VARINT); out.team = r.readVarint(); break;
      case 3: expectWire(field, wire, WIRE_FIXED64); out.posX = r.readDouble(); break;
      case 4: expectWire(field, wire, WIRE_FIXED64); out.posY = r.readDouble(); break;
      case 5: expectWire(field, wire, WIRE_FIXED64); out.posZ = r.readDouble(); break;
      case 6: expectWire(field, wire, WIRE_FIXED64); out.distance = r.readDouble(); break;
      case 7: expectWire(field, wire, WIRE_VARINT); out.lastSeenTick = r.readVarint(); break;
      default: r.skip(wire);
    }
  }
  return out;
}

function encodeDroneState(d: DroneState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, d.id);
  w.uint32(2, d.ownerId);
  w.uint32(3, d.team);
  w.double(4, d.posX);
  w.double(5, d.posY);
  w.double(6, d.posZ);
  w.double(7, d.yaw);
  w.uint32(8, d.health);
  w.uint32(9, d.maxHealth);
  w.uint32(10, d.expireMs);
  for (const det of d.detected) w.message(11, encodeDetection(det));
  return w.finish();
}

function decodeDroneState(data: Uint8Array): DroneState {
  const out: DroneState = {
    id: 0, ownerId: 0, team: 0, posX: 0, posY: 0, posZ: 0, yaw: 0,
    health: 0, maxHealth: 0, expireMs: 0, detected: [],
  };
  const r = new ProtoReader(data);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1: expectWire(field, wire, WIRE_VARINT); out.id = r.readVarint(); break;
      case 2: expectWire(field, wire, WIRE_VARINT); out.ownerId = r.readVarint(); break;
      case 3: expectWire(field, wire, WIRE_VARINT); out.team = r.readVarint(); break;
      case 4: expectWire(field, wire, WIRE_FIXED64); out.posX = r.readDouble(); break;
      case 5: expectWire(field, wire, WIRE_FIXED64); out.posY = r.readDouble(); break;
      case 6: expectWire(field, wire, WIRE_FIXED64); out.posZ = r.readDouble(); break;
      case 7: expectWire(field, wire, WIRE_FIXED64); out.yaw = r.readDouble(); break;
      case 8: expectWire(field, wire, WIRE_VARINT); out.health = r.readVarint(); break;
      case 9: expectWire(field, wire, WIRE_VARINT); out.maxHealth = r.readVarint(); break;
      case 10: expectWire(field, wire, WIRE_VARINT); out.expireMs = r.readVarint(); break;
      case 11: {
        expectWire(field, wire, WIRE_BYTES);
        out.detected.push(decodeDetection(r.readBytes()));
        break;
      }
      default: r.skip(wire);
    }
  }
  return out;
}

export function encodeReconCommand(cmd: ReconCommand): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, cmd.action);
  w.double(2, cmd.moveX ?? 0);
  w.double(3, cmd.moveZ ?? 0);
  w.double(4, cmd.vertical ?? 0);
  w.double(5, cmd.yaw ?? 0);
  return frame(MessageType.ReconCommand, w.finish());
}

export function decodeReconCommand(data: Uint8Array): ReconCommand {
  const payload = unframe(data, MessageType.ReconCommand);
  const out: ReconCommand = { action: 0, moveX: 0, moveZ: 0, vertical: 0, yaw: 0 };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1: expectWire(field, wire, WIRE_VARINT); out.action = r.readVarint(); break;
      case 2: expectWire(field, wire, WIRE_FIXED64); out.moveX = r.readDouble(); break;
      case 3: expectWire(field, wire, WIRE_FIXED64); out.moveZ = r.readDouble(); break;
      case 4: expectWire(field, wire, WIRE_FIXED64); out.vertical = r.readDouble(); break;
      case 5: expectWire(field, wire, WIRE_FIXED64); out.yaw = r.readDouble(); break;
      default: r.skip(wire);
    }
  }
  return out;
}

export function encodeReconState(s: ReconState): Uint8Array {
  const w = new ProtoWriter();
  w.bool(1, s.accepted);
  w.string(2, s.reason);
  w.string(3, s.classId);
  w.bool(4, s.droneActive);
  w.uint32(5, s.droneId);
  w.double(6, s.droneX);
  w.double(7, s.droneY);
  w.double(8, s.droneZ);
  w.double(9, s.droneYaw);
  w.uint32(10, s.droneHealth);
  w.uint32(11, s.droneMaxHealth);
  w.uint32(12, s.droneExpireMs);
  w.double(13, s.droneCooldown);
  w.uint32(14, s.droneUses);
  w.uint32(15, s.droneMaxUses);
  w.uint32(16, s.droneMaxActive);
  w.double(17, s.droneScanRadius);
  w.bool(18, s.droneScanEnabled);
  w.bool(19, s.droneDetonateEnabled);
  w.bool(20, s.droneAutoMark);
  for (const d of s.detected) w.message(21, encodeDetection(d));
  w.bool(22, s.markerBonus);
  w.double(23, s.markerTtlMultiplier);
  w.double(24, s.markerCooldownMultiplier);
  w.uint32(25, s.markerMaxPerPlayer);
  w.double(26, s.markerRangeMultiplier);
  for (const d of s.drones) w.message(27, encodeDroneState(d));
  return frame(MessageType.ReconState, w.finish());
}

export function decodeReconState(data: Uint8Array): ReconState {
  const payload = unframe(data, MessageType.ReconState);
  const out: ReconState = {
    accepted: false, reason: '', classId: '', droneActive: false, droneId: 0,
    droneX: 0, droneY: 0, droneZ: 0, droneYaw: 0, droneHealth: 0, droneMaxHealth: 0,
    droneExpireMs: 0, droneCooldown: 0, droneUses: 0, droneMaxUses: 0, droneMaxActive: 0,
    droneScanRadius: 0, droneScanEnabled: false, droneDetonateEnabled: false, droneAutoMark: false,
    detected: [], markerBonus: false, markerTtlMultiplier: 0, markerCooldownMultiplier: 0,
    markerMaxPerPlayer: 0, markerRangeMultiplier: 0, drones: [],
  };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1: expectWire(field, wire, WIRE_VARINT); out.accepted = r.readVarint() !== 0; break;
      case 2: expectWire(field, wire, WIRE_BYTES); out.reason = r.readString(); break;
      case 3: expectWire(field, wire, WIRE_BYTES); out.classId = r.readString(); break;
      case 4: expectWire(field, wire, WIRE_VARINT); out.droneActive = r.readVarint() !== 0; break;
      case 5: expectWire(field, wire, WIRE_VARINT); out.droneId = r.readVarint(); break;
      case 6: expectWire(field, wire, WIRE_FIXED64); out.droneX = r.readDouble(); break;
      case 7: expectWire(field, wire, WIRE_FIXED64); out.droneY = r.readDouble(); break;
      case 8: expectWire(field, wire, WIRE_FIXED64); out.droneZ = r.readDouble(); break;
      case 9: expectWire(field, wire, WIRE_FIXED64); out.droneYaw = r.readDouble(); break;
      case 10: expectWire(field, wire, WIRE_VARINT); out.droneHealth = r.readVarint(); break;
      case 11: expectWire(field, wire, WIRE_VARINT); out.droneMaxHealth = r.readVarint(); break;
      case 12: expectWire(field, wire, WIRE_VARINT); out.droneExpireMs = r.readVarint(); break;
      case 13: expectWire(field, wire, WIRE_FIXED64); out.droneCooldown = r.readDouble(); break;
      case 14: expectWire(field, wire, WIRE_VARINT); out.droneUses = r.readVarint(); break;
      case 15: expectWire(field, wire, WIRE_VARINT); out.droneMaxUses = r.readVarint(); break;
      case 16: expectWire(field, wire, WIRE_VARINT); out.droneMaxActive = r.readVarint(); break;
      case 17: expectWire(field, wire, WIRE_FIXED64); out.droneScanRadius = r.readDouble(); break;
      case 18: expectWire(field, wire, WIRE_VARINT); out.droneScanEnabled = r.readVarint() !== 0; break;
      case 19: expectWire(field, wire, WIRE_VARINT); out.droneDetonateEnabled = r.readVarint() !== 0; break;
      case 20: expectWire(field, wire, WIRE_VARINT); out.droneAutoMark = r.readVarint() !== 0; break;
      case 21: {
        expectWire(field, wire, WIRE_BYTES);
        out.detected.push(decodeDetection(r.readBytes()));
        break;
      }
      case 22: expectWire(field, wire, WIRE_VARINT); out.markerBonus = r.readVarint() !== 0; break;
      case 23: expectWire(field, wire, WIRE_FIXED64); out.markerTtlMultiplier = r.readDouble(); break;
      case 24: expectWire(field, wire, WIRE_FIXED64); out.markerCooldownMultiplier = r.readDouble(); break;
      case 25: expectWire(field, wire, WIRE_VARINT); out.markerMaxPerPlayer = r.readVarint(); break;
      case 26: expectWire(field, wire, WIRE_FIXED64); out.markerRangeMultiplier = r.readDouble(); break;
      case 27: {
        expectWire(field, wire, WIRE_BYTES);
        out.drones.push(decodeDroneState(r.readBytes()));
        break;
      }
      default: r.skip(wire);
    }
  }
  return out;
}
