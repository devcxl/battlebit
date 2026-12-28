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

export const SpecialAction = {
  ShieldSet: 0,
  MeleeSwing: 1,
  GrappleFire: 2,
  GrappleRelease: 3,
  AmmoKitPlace: 4,
} as const;

export interface SpecialCommand {
  action: number;
  variant?: string;
  active?: boolean;
  targetId?: number;
}

export interface AmmoKitStateData {
  id: number;
  kind: string;
  ownerId: number;
  team: number;
  posX: number;
  posY: number;
  posZ: number;
  radius: number;
  charges: number;
  maxCharges: number;
  remainingMs: number;
}

export interface SpecialState {
  accepted: boolean;
  reason: string;
  classId: string;
  gadget: string;
  shieldActive: boolean;
  shieldCooldown: number;
  swingCooldown: number;
  swingTool: string;
  grappleActive: boolean;
  grappleAnchorX: number;
  grappleAnchorY: number;
  grappleAnchorZ: number;
  grappleCooldown: number;
  grappleUses: number;
  grappleMaxUses: number;
  ammoKitKind: string;
  ammoKitUses: number;
  ammoKitMaxUses: number;
  ammoKitCooldown: number;
  ammoKits: AmmoKitStateData[];
  grenades: number;
  maxGrenades: number;
  explosives: number;
  maxExplosives: number;
  ammoReserve: number;
}

function encodeAmmoKitState(k: AmmoKitStateData): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, k.id);
  w.string(2, k.kind);
  w.uint32(3, k.ownerId);
  w.uint32(4, k.team);
  w.double(5, k.posX);
  w.double(6, k.posY);
  w.double(7, k.posZ);
  w.double(8, k.radius);
  w.uint32(9, k.charges);
  w.uint32(10, k.maxCharges);
  w.uint32(11, k.remainingMs);
  return w.finish();
}

function decodeAmmoKitState(data: Uint8Array): AmmoKitStateData {
  const out: AmmoKitStateData = {
    id: 0,
    kind: '',
    ownerId: 0,
    team: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    radius: 0,
    charges: 0,
    maxCharges: 0,
    remainingMs: 0,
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
        out.radius = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_VARINT);
        out.charges = r.readVarint();
        break;
      case 10:
        expectWire(field, wire, WIRE_VARINT);
        out.maxCharges = r.readVarint();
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

export function encodeSpecialCommand(cmd: SpecialCommand): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, cmd.action);
  w.string(2, cmd.variant ?? '');
  w.bool(3, cmd.active ?? false);
  w.uint32(4, cmd.targetId ?? 0);
  return frame(MessageType.SpecialCommand, w.finish());
}

export function decodeSpecialCommand(data: Uint8Array): SpecialCommand {
  const payload = unframe(data, MessageType.SpecialCommand);
  const out: SpecialCommand = { action: 0, variant: '', active: false, targetId: 0 };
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
        out.active = r.readVarint() !== 0;
        break;
      case 4:
        expectWire(field, wire, WIRE_VARINT);
        out.targetId = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeSpecialState(s: SpecialState): Uint8Array {
  const w = new ProtoWriter();
  w.bool(1, s.accepted);
  w.string(2, s.reason);
  w.string(3, s.classId);
  w.string(4, s.gadget);
  w.bool(5, s.shieldActive);
  w.double(6, s.shieldCooldown);
  w.double(7, s.swingCooldown);
  w.string(8, s.swingTool);
  w.bool(9, s.grappleActive);
  w.double(10, s.grappleAnchorX);
  w.double(11, s.grappleAnchorY);
  w.double(12, s.grappleAnchorZ);
  w.double(13, s.grappleCooldown);
  w.uint32(14, s.grappleUses);
  w.uint32(15, s.grappleMaxUses);
  w.string(16, s.ammoKitKind);
  w.uint32(17, s.ammoKitUses);
  w.uint32(18, s.ammoKitMaxUses);
  w.double(19, s.ammoKitCooldown);
  for (const k of s.ammoKits) {
    w.message(20, encodeAmmoKitState(k));
  }
  w.uint32(21, s.grenades);
  w.uint32(22, s.maxGrenades);
  w.uint32(23, s.explosives);
  w.uint32(24, s.maxExplosives);
  w.uint32(25, s.ammoReserve);
  return frame(MessageType.SpecialState, w.finish());
}

export function decodeSpecialState(data: Uint8Array): SpecialState {
  const payload = unframe(data, MessageType.SpecialState);
  const out: SpecialState = {
    accepted: false,
    reason: '',
    classId: '',
    gadget: '',
    shieldActive: false,
    shieldCooldown: 0,
    swingCooldown: 0,
    swingTool: '',
    grappleActive: false,
    grappleAnchorX: 0,
    grappleAnchorY: 0,
    grappleAnchorZ: 0,
    grappleCooldown: 0,
    grappleUses: 0,
    grappleMaxUses: 0,
    ammoKitKind: '',
    ammoKitUses: 0,
    ammoKitMaxUses: 0,
    ammoKitCooldown: 0,
    ammoKits: [],
    grenades: 0,
    maxGrenades: 0,
    explosives: 0,
    maxExplosives: 0,
    ammoReserve: 0,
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
        out.classId = r.readString();
        break;
      case 4:
        expectWire(field, wire, WIRE_BYTES);
        out.gadget = r.readString();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.shieldActive = r.readVarint() !== 0;
        break;
      case 6:
        expectWire(field, wire, WIRE_FIXED64);
        out.shieldCooldown = r.readDouble();
        break;
      case 7:
        expectWire(field, wire, WIRE_FIXED64);
        out.swingCooldown = r.readDouble();
        break;
      case 8:
        expectWire(field, wire, WIRE_BYTES);
        out.swingTool = r.readString();
        break;
      case 9:
        expectWire(field, wire, WIRE_VARINT);
        out.grappleActive = r.readVarint() !== 0;
        break;
      case 10:
        expectWire(field, wire, WIRE_FIXED64);
        out.grappleAnchorX = r.readDouble();
        break;
      case 11:
        expectWire(field, wire, WIRE_FIXED64);
        out.grappleAnchorY = r.readDouble();
        break;
      case 12:
        expectWire(field, wire, WIRE_FIXED64);
        out.grappleAnchorZ = r.readDouble();
        break;
      case 13:
        expectWire(field, wire, WIRE_FIXED64);
        out.grappleCooldown = r.readDouble();
        break;
      case 14:
        expectWire(field, wire, WIRE_VARINT);
        out.grappleUses = r.readVarint();
        break;
      case 15:
        expectWire(field, wire, WIRE_VARINT);
        out.grappleMaxUses = r.readVarint();
        break;
      case 16:
        expectWire(field, wire, WIRE_BYTES);
        out.ammoKitKind = r.readString();
        break;
      case 17:
        expectWire(field, wire, WIRE_VARINT);
        out.ammoKitUses = r.readVarint();
        break;
      case 18:
        expectWire(field, wire, WIRE_VARINT);
        out.ammoKitMaxUses = r.readVarint();
        break;
      case 19:
        expectWire(field, wire, WIRE_FIXED64);
        out.ammoKitCooldown = r.readDouble();
        break;
      case 20:
        expectWire(field, wire, WIRE_BYTES);
        out.ammoKits.push(decodeAmmoKitState(r.readBytes()));
        break;
      case 21:
        expectWire(field, wire, WIRE_VARINT);
        out.grenades = r.readVarint();
        break;
      case 22:
        expectWire(field, wire, WIRE_VARINT);
        out.maxGrenades = r.readVarint();
        break;
      case 23:
        expectWire(field, wire, WIRE_VARINT);
        out.explosives = r.readVarint();
        break;
      case 24:
        expectWire(field, wire, WIRE_VARINT);
        out.maxExplosives = r.readVarint();
        break;
      case 25:
        expectWire(field, wire, WIRE_VARINT);
        out.ammoReserve = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
