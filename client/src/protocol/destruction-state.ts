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

/** 2-bit part state values used by DestructionState.partStates. */
export const PartState = {
  Intact: 0,
  Damaged: 1,
  Destroyed: 2,
  Rubble: 3,
} as const;

export interface RubbleBoxState {
  id: string;
  instanceId: string;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/**
 * Reliable full destruction keyframe (T21).
 *
 * Protobuf fields:
 *  1 tick uint32
 *  2 part_count uint32
 *  3 part_states bytes (2 bits per part, LSB-first)
 *  4 part_hp bytes (little-endian uint32 per part)
 *  5 rubble repeated RubbleBox
 */
export interface DestructionState {
  tick: number;
  partStates: number[];
  partHP: number[];
  rubble: RubbleBoxState[];
  /** T24 append-only protobuf field 6: rubble boxes from destroyed placeable fortifications. */
  placeableRubble?: RubbleBoxState[];
}

function encodeRubbleBox(r: RubbleBoxState): Uint8Array {
  const w = new ProtoWriter();
  w.string(1, r.id);
  w.string(2, r.instanceId);
  w.double(3, r.minX);
  w.double(4, r.minY);
  w.double(5, r.minZ);
  w.double(6, r.maxX);
  w.double(7, r.maxY);
  w.double(8, r.maxZ);
  return w.finish();
}

function decodeRubbleBox(data: Uint8Array): RubbleBoxState {
  const out: RubbleBoxState = {
    id: '',
    instanceId: '',
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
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
        out.instanceId = r.readString();
        break;
      case 3:
        expectWire(field, wire, WIRE_FIXED64);
        out.minX = r.readDouble();
        break;
      case 4:
        expectWire(field, wire, WIRE_FIXED64);
        out.minY = r.readDouble();
        break;
      case 5:
        expectWire(field, wire, WIRE_FIXED64);
        out.minZ = r.readDouble();
        break;
      case 6:
        expectWire(field, wire, WIRE_FIXED64);
        out.maxX = r.readDouble();
        break;
      case 7:
        expectWire(field, wire, WIRE_FIXED64);
        out.maxY = r.readDouble();
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.maxZ = r.readDouble();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeDestructionState(st: DestructionState): Uint8Array {
  if (st.partStates.length !== st.partHP.length) {
    throw new Error(
      `destruction state: partStates len ${st.partStates.length} != partHP len ${st.partHP.length}`,
    );
  }
  const n = st.partStates.length;
  const stateBytes = new Uint8Array(Math.ceil(n / 4));
  for (let i = 0; i < n; i += 1) {
    const s = st.partStates[i];
    if (s < 0 || s > 3) {
      throw new Error(`destruction state: invalid part state ${s} at ${i}`);
    }
    stateBytes[Math.floor(i / 4)] |= (s & 3) << (2 * (i % 4));
  }
  const hpBytes = new Uint8Array(4 * n);
  const view = new DataView(hpBytes.buffer);
  for (let i = 0; i < n; i += 1) {
    view.setUint32(i * 4, st.partHP[i] >>> 0, true);
  }
  const w = new ProtoWriter();
  w.uint32(1, st.tick);
  w.uint32(2, n);
  if (n > 0) {
    w.message(3, stateBytes);
    w.message(4, hpBytes);
  }
  for (const rb of st.rubble) {
    w.message(5, encodeRubbleBox(rb));
  }
  for (const rb of st.placeableRubble ?? []) {
    w.message(6, encodeRubbleBox(rb));
  }
  return frame(MessageType.DestructionState, w.finish());
}

export function decodeDestructionState(data: Uint8Array): DestructionState {
  const payload = unframe(data, MessageType.DestructionState);
  let tick = 0;
  let partCount = 0;
  let stateBytes = new Uint8Array(0);
  let hpBytes = new Uint8Array(0);
  const rubble: RubbleBoxState[] = [];
  const placeableRubble: RubbleBoxState[] = [];
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        tick = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_VARINT);
        partCount = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_BYTES);
        stateBytes = new Uint8Array(r.readBytes());
        break;
      case 4:
        expectWire(field, wire, WIRE_BYTES);
        hpBytes = new Uint8Array(r.readBytes());
        break;
      case 5:
        expectWire(field, wire, WIRE_BYTES);
        rubble.push(decodeRubbleBox(r.readBytes()));
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        placeableRubble.push(decodeRubbleBox(r.readBytes()));
        break;
      default:
        r.skip(wire);
    }
  }
  if (hpBytes.length % 4 !== 0) {
    throw new Error(`destruction state: invalid hp bytes length ${hpBytes.length}`);
  }
  const n = hpBytes.length / 4;
  if (partCount !== n) {
    throw new Error(`destruction state: part count ${partCount} does not match hp payload ${n}`);
  }
  if (n > 0 && stateBytes.length !== Math.ceil(n / 4)) {
    throw new Error(
      `destruction state: state bytes length ${stateBytes.length} does not match part count ${n}`,
    );
  }
  if (n === 0 && stateBytes.length !== 0) {
    throw new Error('destruction state: state bytes present without parts');
  }
  const partStates: number[] = new Array(n);
  const partHP: number[] = new Array(n);
  const view = new DataView(hpBytes.buffer, hpBytes.byteOffset, hpBytes.byteLength);
  for (let i = 0; i < n; i += 1) {
    partStates[i] = (stateBytes[Math.floor(i / 4)] >> (2 * (i % 4))) & 3;
    partHP[i] = view.getUint32(i * 4, true);
  }
  if (placeableRubble.length > 0) {
    return { tick, partStates, partHP, rubble, placeableRubble };
  }
  return { tick, partStates, partHP, rubble };
}
