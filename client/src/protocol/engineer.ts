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

/** T23 engineer tool command action codes. */
export const ToolActionSelectVariant = 0;
export const ToolActionRepair = 1;

/** Repair target kind codes. */
export const RepairTargetVehicle = 0;
export const RepairTargetStructure = 1;

export interface ToolCommand {
  action: number;
  variant: string;
  targetId: number;
  targetKind: number;
  targetText: string;
}

export interface ToolVariantAmmo {
  id: string;
  ammo: number;
  reserve: number;
}

export interface ToolState {
  accepted: boolean;
  reason: string;
  toolId: string;
  variant: string;
  variants: ToolVariantAmmo[];
  cooldown: number;
  repairing: boolean;
  targetId: number;
  targetHealth: number;
  targetMaxHealth: number;
}

export function encodeToolCommand(cmd: ToolCommand): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, cmd.action);
  w.string(2, cmd.variant);
  w.uint32(3, cmd.targetId);
  w.uint32(4, cmd.targetKind);
  w.string(5, cmd.targetText);
  return frame(MessageType.ToolCommand, w.finish());
}

export function decodeToolCommand(data: Uint8Array): ToolCommand {
  const payload = unframe(data, MessageType.ToolCommand);
  const out: ToolCommand = { action: 0, variant: '', targetId: 0, targetKind: 0, targetText: '' };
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
        out.variant = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.targetId = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.targetKind = r.readVarint();
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        out.targetText = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

function encodeToolVariantAmmo(v: ToolVariantAmmo): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, v.id);
  w.uint32(2, v.ammo);
  w.uint32(3, v.reserve);
  return w.finish();
}

function decodeToolVariantAmmo(data: Uint8Array): ToolVariantAmmo {
  const out: ToolVariantAmmo = { id: '', ammo: 0, reserve: 0 };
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
        out.ammo = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.reserve = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeToolState(s: ToolState): Uint8Array {
  const w = new ProtoWriter();
  w.bool(1, s.accepted);
  w.string(2, s.reason);
  w.string(3, s.toolId);
  w.string(4, s.variant);
  for (const v of s.variants ?? []) {
    w.message(5, encodeToolVariantAmmo(v));
  }
  w.double(6, s.cooldown);
  w.bool(7, s.repairing);
  w.uint32(8, s.targetId);
  w.uint32(9, s.targetHealth);
  w.uint32(10, s.targetMaxHealth);
  return frame(MessageType.ToolState, w.finish());
}

export function decodeToolState(data: Uint8Array): ToolState {
  const payload = unframe(data, MessageType.ToolState);
  const out: ToolState = {
    accepted: false,
    reason: '',
    toolId: '',
    variant: '',
    variants: [],
    cooldown: 0,
    repairing: false,
    targetId: 0,
    targetHealth: 0,
    targetMaxHealth: 0,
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
        expectWire(field, wire, WIRE_BYTES);
        out.reason = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_BYTES);
        out.toolId = r.readString();
        break;
      case 4:
        expectWire(field, wire, WIRE_BYTES);
        out.variant = r.readString();
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        out.variants.push(decodeToolVariantAmmo(r.readBytes()));
        break;
      case 6:
        expectWire(field, wire, WIRE_FIXED64);
        out.cooldown = r.readDouble();
        break;
      case 7:
        expectWire(field, wire, WIRE_VARINT);
        out.repairing = r.readVarint() !== 0;
        break;
      case 8:
        expectWire(field, wire, WIRE_VARINT);
        out.targetId = r.readVarint();
        break;
      case 9:
        expectWire(field, wire, WIRE_VARINT);
        out.targetHealth = r.readVarint();
        break;
      case 10:
        expectWire(field, wire, WIRE_VARINT);
        out.targetMaxHealth = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
