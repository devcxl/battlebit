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

export const ChatChannel = {
  All: 0,
  Team: 1,
  Squad: 2,
} as const;

export type ChatChannelValue = (typeof ChatChannel)[keyof typeof ChatChannel];

export const MarkerAction = {
  Place: 0,
  Delete: 1,
} as const;

export const MarkerScope = {
  Team: 0,
  Squad: 1,
} as const;

export const MarkerType = {
  Enemy: 1,
  Location: 2,
  Attack: 3,
  Defend: 4,
} as const;

export interface ChatSend {
  channel: number;
  text: string;
}

export interface ChatMessage {
  tick: number;
  channel: number;
  senderId: number;
  text: string;
  team: number;
  squadId: string;
  timestampMs: number;
}

export interface MarkerRequest {
  action: number;
  markerType: number;
  scope: number;
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  markerId: number;
}

export interface Marker {
  id: number;
  ownerId: number;
  team: number;
  squadId: string;
  type: number;
  scope: number;
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  createdTick: number;
  expireTick: number;
  bonus?: boolean;
}

export interface MarkerState {
  tick: number;
  markers: Marker[];
}

export function encodeChatSend(req: ChatSend): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, req.channel);
  w.string(2, req.text);
  return frame(MessageType.ChatSend, w.finish());
}

export function decodeChatSend(data: Uint8Array): ChatSend {
  const payload = unframe(data, MessageType.ChatSend);
  const out: ChatSend = { channel: 0, text: '' };
  const r = new ProtoReader(payload);
  while (!r.done) {
    const { field, wire } = r.readTag();
    switch (field) {
      case 1:
        expectWire(field, wire, WIRE_VARINT);
        out.channel = r.readVarint();
        break;
      case 2:
        expectWire(field, wire, WIRE_BYTES);
        out.text = r.readString();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeChatMessage(msg: ChatMessage): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, msg.tick);
  w.uint32(2, msg.channel);
  w.uint32(3, msg.senderId);
  w.string(4, msg.text);
  w.uint32(5, msg.team);
  w.string(6, msg.squadId);
  w.uint64(7, msg.timestampMs);
  return frame(MessageType.ChatMessage, w.finish());
}

export function decodeChatMessage(data: Uint8Array): ChatMessage {
  const payload = unframe(data, MessageType.ChatMessage);
  const out: ChatMessage = {
    tick: 0,
    channel: 0,
    senderId: 0,
    text: '',
    team: 0,
    squadId: '',
    timestampMs: 0,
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
        out.channel = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.senderId = r.readVarint();
        break;
      case 4:
        expectWire(field, wire, WIRE_BYTES);
        out.text = r.readString();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.team = r.readVarint();
        break;
      case 6:
        expectWire(field, wire, WIRE_BYTES);
        out.squadId = r.readString();
        break;
      case 7:
        expectWire(field, wire, WIRE_VARINT);
        out.timestampMs = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeMarkerRequest(req: MarkerRequest): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, req.action);
  w.uint32(2, req.markerType);
  w.uint32(3, req.scope);
  w.double(4, req.posX);
  w.double(5, req.posY);
  w.double(6, req.posZ);
  w.double(7, req.yaw);
  w.uint32(8, req.markerId);
  return frame(MessageType.MarkerRequest, w.finish());
}

export function decodeMarkerRequest(data: Uint8Array): MarkerRequest {
  const payload = unframe(data, MessageType.MarkerRequest);
  const out: MarkerRequest = {
    action: 0,
    markerType: 0,
    scope: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    yaw: 0,
    markerId: 0,
  };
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
        out.markerType = r.readVarint();
        break;
      case 3:
        expectWire(field, wire, WIRE_VARINT);
        out.scope = r.readVarint();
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
        expectWire(field, wire, WIRE_VARINT);
        out.markerId = r.readVarint();
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

function encodeMarker(m: Marker): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, m.id);
  w.uint32(2, m.ownerId);
  w.uint32(3, m.team);
  w.string(4, m.squadId);
  w.uint32(5, m.type);
  w.uint32(6, m.scope);
  w.double(7, m.posX);
  w.double(8, m.posY);
  w.double(9, m.posZ);
  w.double(10, m.yaw);
  w.uint32(11, m.createdTick);
  w.uint32(12, m.expireTick);
  if (m.bonus) w.bool(13, true);
  return w.finish();
}

function decodeMarker(data: Uint8Array): Marker {
  const out: Marker = {
    id: 0,
    ownerId: 0,
    team: 0,
    squadId: '',
    type: 0,
    scope: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    yaw: 0,
    createdTick: 0,
    expireTick: 0,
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
        expectWire(field, wire, WIRE_BYTES);
        out.squadId = r.readString();
        break;
      case 5:
        expectWire(field, wire, WIRE_VARINT);
        out.type = r.readVarint();
        break;
      case 6:
        expectWire(field, wire, WIRE_VARINT);
        out.scope = r.readVarint();
        break;
      case 7:
        expectWire(field, wire, WIRE_FIXED64);
        out.posX = r.readDouble();
        break;
      case 8:
        expectWire(field, wire, WIRE_FIXED64);
        out.posY = r.readDouble();
        break;
      case 9:
        expectWire(field, wire, WIRE_FIXED64);
        out.posZ = r.readDouble();
        break;
      case 10:
        expectWire(field, wire, WIRE_FIXED64);
        out.yaw = r.readDouble();
        break;
      case 11:
        expectWire(field, wire, WIRE_VARINT);
        out.createdTick = r.readVarint();
        break;
      case 12:
        expectWire(field, wire, WIRE_VARINT);
        out.expireTick = r.readVarint();
        break;
      case 13:
        expectWire(field, wire, WIRE_VARINT);
        out.bonus = r.readVarint() !== 0;
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}

export function encodeMarkerState(s: MarkerState): Uint8Array {
  const w = new ProtoWriter();
  w.uint32(1, s.tick);
  for (const m of s.markers) w.message(2, encodeMarker(m));
  return frame(MessageType.MarkerState, w.finish());
}

export function decodeMarkerState(data: Uint8Array): MarkerState {
  const payload = unframe(data, MessageType.MarkerState);
  const out: MarkerState = { tick: 0, markers: [] };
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
        out.markers.push(decodeMarker(r.readBytes()));
        break;
      default:
        r.skip(wire);
    }
  }
  return out;
}
