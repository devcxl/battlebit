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

export const MedicalAction = {
  DragToggle: 0,
  ReleaseDrag: 1,
  BandageSelf: 2,
  Revive: 3,
  GiveUp: 4,
  MedicKitUse: 5,
  MedicKitPlace: 6,
  Cancel: 7,
} as const;

export const MedicalActionState = {
  None: 0,
  Healing: 1,
  Reviving: 2,
} as const;

export interface MedicalRequest {
  action: number;
  targetId: number;
}

export interface MedicalKitState {
  id: number;
  ownerId: number;
  team: number;
  posX: number;
  posY: number;
  posZ: number;
  health: number;
  maxHealth: number;
  remainingMs: number;
  radius: number;
}

export interface MedicalState {
  tick: number;
  playerId: number;
  downed: boolean;
  dead: boolean;
  health: number;
  maxHealth: number;
  bleedingRemainingMs: number;
  bandages: number;
  maxBandages: number;
  bandageCooldownMs: number;
  action: number;
  actionTargetId: number;
  actionProgress: number;
  beingRevivedBy: number;
  reviveProgress: number;
  draggedBy: number;
  draggingTargetId: number;
  medicKitActive: boolean;
  medicKitRemainingMs: number;
  medicKitCooldownMs: number;
  medicKitPlaceCooldownMs: number;
  kits: MedicalKitState[];
  canGiveUp: boolean;
}

function encodeMedicalKit(k: MedicalKitState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, k.id);
  w.uint32(2, k.ownerId);
  w.uint32(3, k.team);
  w.double(4, k.posX);
  w.double(5, k.posY);
  w.double(6, k.posZ);
  w.uint32(7, k.health);
  w.uint32(8, k.maxHealth);
  w.uint32(9, k.remainingMs);
  w.double(10, k.radius);
  return w.finish();
}

function decodeMedicalKit(data: Uint8Array): MedicalKitState {
  const out: MedicalKitState = {
    id: 0,
    ownerId: 0,
    team: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    health: 0,
    maxHealth: 0,
    remainingMs: 0,
    radius: 0,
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
        expectWire(field, wire, WIRE_VARINT);
        out.ownerId = r.readVarint();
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
        expectWire(field, wire, WIRE_VARINT);
        out.health = r.readVarint();
        break;
      case 8:
        expectWire(field, wire, WIRE_VARINT);
        out.maxHealth = r.readVarint();
        break;
      case 9:
        expectWire(field, wire, WIRE_VARINT);
        out.remainingMs = r.readVarint();
        break;
      case 10:
        expectWire(field, wire, WIRE_FIXED64);
        out.radius = r.readDouble();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeMedicalRequest(req: MedicalRequest): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, req.action);
  w.uint32(2, req.targetId);
  return frame(MessageType.MedicalRequest, w.finish());
}

export function decodeMedicalRequest(data: Uint8Array): MedicalRequest {
  const payload = unframe(data, MessageType.MedicalRequest);
  const out: MedicalRequest = { action: 0, targetId: 0 };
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
        out.targetId = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeMedicalState(s: MedicalState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, s.tick);
  w.uint32(2, s.playerId);
  w.bool(3, s.downed);
  w.bool(4, s.dead);
  w.uint32(5, s.health);
  w.uint32(6, s.maxHealth);
  w.uint32(7, s.bleedingRemainingMs);
  w.uint32(8, s.bandages);
  w.uint32(9, s.maxBandages);
  w.uint32(10, s.bandageCooldownMs);
  w.uint32(11, s.action);
  w.uint32(12, s.actionTargetId);
  w.double(13, s.actionProgress);
  w.uint32(14, s.beingRevivedBy);
  w.double(15, s.reviveProgress);
  w.uint32(16, s.draggedBy);
  w.uint32(17, s.draggingTargetId);
  w.bool(18, s.medicKitActive);
  w.uint32(19, s.medicKitRemainingMs);
  w.uint32(20, s.medicKitCooldownMs);
  w.uint32(21, s.medicKitPlaceCooldownMs);
  for (const k of s.kits) w.message(22, encodeMedicalKit(k));
  w.bool(23, s.canGiveUp);
  return frame(MessageType.MedicalState, w.finish());
}

export function decodeMedicalState(data: Uint8Array): MedicalState {
  const payload = unframe(data, MessageType.MedicalState);
  const out: MedicalState = {
    tick: 0,
    playerId: 0,
    downed: false,
    dead: false,
    health: 0,
    maxHealth: 0,
    bleedingRemainingMs: 0,
    bandages: 0,
    maxBandages: 0,
    bandageCooldownMs: 0,
    action: 0,
    actionTargetId: 0,
    actionProgress: 0,
    beingRevivedBy: 0,
    reviveProgress: 0,
    draggedBy: 0,
    draggingTargetId: 0,
    medicKitActive: false,
    medicKitRemainingMs: 0,
    medicKitCooldownMs: 0,
    medicKitPlaceCooldownMs: 0,
    kits: [],
    canGiveUp: false,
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
        out.playerId = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.downed = r.readVarint() !== 0;
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.dead = r.readVarint() !== 0;
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.health = r.readVarint();
        break;
      case 6:
        expectWire(field, wire, WIRE_VARINT);
        out.maxHealth = r.readVarint();
        break;
      case 7:
        expectWire(field, wire, WIRE_VARINT);
        out.bleedingRemainingMs = r.readVarint();
        break;
      case 8:
        expectWire(field, wire, WIRE_VARINT);
        out.bandages = r.readVarint();
        break;
      case 9:
        expectWire(field, wire, WIRE_VARINT);
        out.maxBandages = r.readVarint();
        break;
      case 10:
        expectWire(field, wire, WIRE_VARINT);
        out.bandageCooldownMs = r.readVarint();
        break;
      case 11:
        expectWire(field, wire, WIRE_VARINT);
        out.action = r.readVarint();
        break;
      case 12:
        expectWire(field, wire, WIRE_VARINT);
        out.actionTargetId = r.readVarint();
        break;
      case 13:
        expectWire(field, wire, WIRE_FIXED64);
        out.actionProgress = r.readDouble();
        break;
      case 14:
        expectWire(field, wire, WIRE_VARINT);
        out.beingRevivedBy = r.readVarint();
        break;
      case 15:
        expectWire(field, wire, WIRE_FIXED64);
        out.reviveProgress = r.readDouble();
        break;
      case 16:
        expectWire(field, wire, WIRE_VARINT);
        out.draggedBy = r.readVarint();
        break;
      case 17:
        expectWire(field, wire, WIRE_VARINT);
        out.draggingTargetId = r.readVarint();
        break;
      case 18:
        expectWire(field, wire, WIRE_VARINT);
        out.medicKitActive = r.readVarint() !== 0;
        break;
      case 19:
        expectWire(field, wire, WIRE_VARINT);
        out.medicKitRemainingMs = r.readVarint();
        break;
      case 20:
        expectWire(field, wire, WIRE_VARINT);
        out.medicKitCooldownMs = r.readVarint();
        break;
      case 21:
        expectWire(field, wire, WIRE_VARINT);
        out.medicKitPlaceCooldownMs = r.readVarint();
        break;
      case 22:
        expectWire(field, wire, WIRE_BYTES);
        out.kits.push(decodeMedicalKit(r.readBytes()));
        break;
      case 23:
        expectWire(field, wire, WIRE_VARINT);
        out.canGiveUp = r.readVarint() !== 0;
        break;
      default:
        r.skip(wire);
      }
  }
  return out;
}
