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

export interface LoadoutRequest {
  classId: string;
  primary: string;
  secondary: string;
  gadget: string;
  armor: string;
  attachments: string;
}

export interface LoadoutState {
  accepted: boolean;
  reason: string;
  classId: string;
  primary: string;
  secondary: string;
  gadget: string;
  armor: string;
  bandages: number;
  maxArmor: number;
  maxHealth: number;
  moveSpeedMultiplier: number;
  damageReduction: number;
  isCaptain: boolean;
  playerId: number;
  applied: boolean;
  attachments: string;
  /** T19 append-only JSON effective weapon stats (omit when absent). */
  effectiveStats?: string;
}

export function encodeLoadoutRequest(req: LoadoutRequest): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, req.classId);
  w.string(2, req.primary);
  w.string(3, req.secondary);
  w.string(4, req.gadget);
  w.string(5, req.armor);
  w.string(6, req.attachments);
  return frame(MessageType.LoadoutRequest, w.finish());
}

export function decodeLoadoutRequest(data: Uint8Array): LoadoutRequest {
  const payload = unframe(data, MessageType.LoadoutRequest);
  const out: LoadoutRequest = { classId: '', primary: '', secondary: '', gadget: '', armor: '', attachments: '' };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_BYTES);
        out.classId = r.readString();
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.primary = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_BYTES);
        out.secondary = r.readString();
        break;
      case 4:
        expectWire(field, wire, WIRE_BYTES);
        out.gadget = r.readString();
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        out.armor = r.readString();
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.attachments = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeLoadoutState(s: LoadoutState): Uint8Array {
  const w = new ProtoWriter();
  w.bool(1, s.accepted);
  w.string(2, s.reason);
  w.string(3, s.classId);
  w.string(4, s.primary);
  w.string(5, s.secondary);
  w.string(6, s.gadget);
  w.string(7, s.armor);
  w.uint32(8, s.bandages);
  w.uint32(9, s.maxArmor);
  w.uint32(10, s.maxHealth);
  w.double(11, s.moveSpeedMultiplier);
  w.double(12, s.damageReduction);
  w.bool(13, s.isCaptain);
  w.uint32(14, s.playerId);
  w.bool(15, s.applied);
  w.string(16, s.attachments);
  w.string(17, s.effectiveStats ?? '');
  return frame(MessageType.LoadoutState, w.finish());
}

export function decodeLoadoutState(data: Uint8Array): LoadoutState {
  const payload = unframe(data, MessageType.LoadoutState);
  const out: LoadoutState = {
    accepted: false,
    reason: '',
    classId: '',
    primary: '',
    secondary: '',
    gadget: '',
    armor: '',
    bandages: 0,
    maxArmor: 0,
    maxHealth: 0,
    moveSpeedMultiplier: 0,
    damageReduction: 0,
    isCaptain: false,
    playerId: 0,
    applied: false,
    attachments: '',
  };
  let effectiveStats = '';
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
        out.classId = r.readString();
        break;
      case 4:
        expectWire(field, wire, WIRE_BYTES);
        out.primary = r.readString();
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        out.secondary = r.readString();
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.gadget = r.readString();
        break;
      case 7:
        expectWire(field, wire, WIRE_BYTES);
        out.armor = r.readString();
        break;
      case 8:
        expectWire(field, wire, WIRE_VARINT);
        out.bandages = r.readVarint();
        break;
      case 9:
        expectWire(field, wire, WIRE_VARINT);
        out.maxArmor = r.readVarint();
        break;
      case 10:
        expectWire(field, wire, WIRE_VARINT);
        out.maxHealth = r.readVarint();
        break;
      case 11:
        expectWire(field, wire, WIRE_FIXED64);
        out.moveSpeedMultiplier = r.readDouble();
        break;
      case 12:
        expectWire(field, wire, WIRE_FIXED64);
        out.damageReduction = r.readDouble();
        break;
      case 13:
        expectWire(field, wire, WIRE_VARINT);
        out.isCaptain = r.readVarint() !== 0;
        break;
      case 14:
        expectWire(field, wire, WIRE_VARINT);
        out.playerId = r.readVarint();
        break;
      case 15:
        expectWire(field, wire, WIRE_VARINT);
        out.applied = r.readVarint() !== 0;
        break;
      case 16:
        expectWire(field, wire, WIRE_BYTES);
        out.attachments = r.readString();
        break;
      case 17:
        expectWire(field, wire, WIRE_BYTES);
        effectiveStats = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  if (effectiveStats) out.effectiveStats = effectiveStats;
  return out;
}
