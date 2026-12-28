import { BitReader, BitWriter } from './bitstream';
import {
  ANGLE_BITS,
  POSITION_BITS,
  VELOCITY_BITS,
  decodePitch,
  decodeYaw,
  dequantizePosition,
  dequantizeVelocity,
  encodePitch,
  encodeYaw,
  quantizePosition,
  quantizeVelocity,
} from './quantization';
import { MessageType } from './version';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface EntityState {
  id: number;
  pos: Vec3;
  yaw: number;
  pitch: number;
  vel: Vec3;
  health: number;
  armor: number;
  team: number;
  anim: number;
  flags: number;
}

export interface Snapshot {
  tick: number;
  entities: EntityState[];
  /** Entity IDs removed since baseline; derived on encode, populated on decode. */
  removed: number[];
}

export const Field = {
  Pos: 1 << 0,
  Yaw: 1 << 1,
  Pitch: 1 << 2,
  Vel: 1 << 3,
  Health: 1 << 4,
  Armor: 1 << 5,
  Team: 1 << 6,
  Anim: 1 << 7,
  Flags: 1 << 8,
} as const;

const FIELD_ALL = (1 << 9) - 1;

function sortEntities(entities: EntityState[]): EntityState[] {
  return [...entities].sort((a, b) => a.id - b.id);
}

function writeEntityFields(w: BitWriter, e: EntityState, mask: number): void {
  if (mask & Field.Pos) {
    w.writeSigned(quantizePosition(e.pos.x), POSITION_BITS);
    w.writeSigned(quantizePosition(e.pos.y), POSITION_BITS);
    w.writeSigned(quantizePosition(e.pos.z), POSITION_BITS);
  }
  if (mask & Field.Yaw) {
    w.writeBits(encodeYaw(e.yaw), ANGLE_BITS);
  }
  if (mask & Field.Pitch) {
    w.writeBits(encodePitch(e.pitch), ANGLE_BITS);
  }
  if (mask & Field.Vel) {
    w.writeSigned(quantizeVelocity(e.vel.x), VELOCITY_BITS);
    w.writeSigned(quantizeVelocity(e.vel.y), VELOCITY_BITS);
    w.writeSigned(quantizeVelocity(e.vel.z), VELOCITY_BITS);
  }
  if (mask & Field.Health) w.writeBits(e.health, 8);
  if (mask & Field.Armor) w.writeBits(e.armor, 8);
  if (mask & Field.Team) w.writeBits(e.team, 8);
  if (mask & Field.Anim) w.writeBits(e.anim, 8);
  if (mask & Field.Flags) w.writeBits(e.flags, 16);
}

function vecEqual(a: Vec3, b: Vec3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

function diffMask(a: EntityState, b: EntityState): number {
  let mask = 0;
  if (!vecEqual(a.pos, b.pos)) mask |= Field.Pos;
  if (a.yaw !== b.yaw) mask |= Field.Yaw;
  if (a.pitch !== b.pitch) mask |= Field.Pitch;
  if (!vecEqual(a.vel, b.vel)) mask |= Field.Vel;
  if (a.health !== b.health) mask |= Field.Health;
  if (a.armor !== b.armor) mask |= Field.Armor;
  if (a.team !== b.team) mask |= Field.Team;
  if (a.anim !== b.anim) mask |= Field.Anim;
  if (a.flags !== b.flags) mask |= Field.Flags;
  return mask;
}

function readEntityFields(r: BitReader, id: number, mask: number): EntityState {
  const e: EntityState = {
    id,
    pos: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    vel: { x: 0, y: 0, z: 0 },
    health: 0,
    armor: 0,
    team: 0,
    anim: 0,
    flags: 0,
  };
  if (mask & Field.Pos) {
    e.pos = {
      x: dequantizePosition(r.readSigned(POSITION_BITS)),
      y: dequantizePosition(r.readSigned(POSITION_BITS)),
      z: dequantizePosition(r.readSigned(POSITION_BITS)),
    };
  }
  if (mask & Field.Yaw) e.yaw = decodeYaw(r.readBits(ANGLE_BITS));
  if (mask & Field.Pitch) e.pitch = decodePitch(r.readBits(ANGLE_BITS));
  if (mask & Field.Vel) {
    e.vel = {
      x: dequantizeVelocity(r.readSigned(VELOCITY_BITS)),
      y: dequantizeVelocity(r.readSigned(VELOCITY_BITS)),
      z: dequantizeVelocity(r.readSigned(VELOCITY_BITS)),
    };
  }
  if (mask & Field.Health) e.health = r.readBits(8);
  if (mask & Field.Armor) e.armor = r.readBits(8);
  if (mask & Field.Team) e.team = r.readBits(8);
  if (mask & Field.Anim) e.anim = r.readBits(8);
  if (mask & Field.Flags) e.flags = r.readBits(16);
  return e;
}

/**
 * Keyframe layout:
 * type 8 | tick 32 | baselineTick 32 (=0) | count 16 |
 * per entity: id 32, pos 3x24, yaw 16, pitch 16, vel 3x16,
 *             health 8, armor 8, team 8, anim 8, flags 16
 */
export function encodeSnapshot(snapshot: Snapshot): Uint8Array {
  const entities = sortEntities(snapshot.entities);
  const w = new BitWriter();
  w.writeBits(MessageType.Snapshot, 8);
  w.writeBits(snapshot.tick >>> 0, 32);
  w.writeBits(0, 32);
  w.writeBits(entities.length, 16);
  for (const e of entities) {
    w.writeBits(e.id >>> 0, 32);
    writeEntityFields(w, e, FIELD_ALL);
  }
  return w.finish();
}

/**
 * Delta layout:
 * type 8 | tick 32 | baselineTick 32 | removedCount 16 | removedID 32...
 * | updatedCount 16 | per updated entity: id 32, mask 16, present fields ascending
 */
export function encodeSnapshotDelta(base: Snapshot, snapshot: Snapshot): Uint8Array {
  if (snapshot.tick === 0 || snapshot.tick <= base.tick) {
    throw new Error(
      `delta snapshot tick ${snapshot.tick} must be greater than baseline tick ${base.tick}`,
    );
  }
  const baseByID = new Map<number, EntityState>();
  for (const e of base.entities) {
    baseByID.set(e.id, e);
  }
  const entities = sortEntities(snapshot.entities);
  const present = new Set<number>();
  for (const e of entities) {
    present.add(e.id);
  }
  const removed: number[] = [];
  for (const id of baseByID.keys()) {
    if (!present.has(id)) {
      removed.push(id);
    }
  }
  removed.sort((a, b) => a - b);

  const updates: Array<{ entity: EntityState; mask: number }> = [];
  for (const e of entities) {
    const prev = baseByID.get(e.id);
    if (!prev) {
      updates.push({ entity: e, mask: FIELD_ALL });
      continue;
    }
    const mask = diffMask(prev, e);
    if (mask !== 0) {
      updates.push({ entity: e, mask });
    }
  }

  const w = new BitWriter();
  w.writeBits(MessageType.Snapshot, 8);
  w.writeBits(snapshot.tick >>> 0, 32);
  w.writeBits(base.tick >>> 0, 32);
  w.writeBits(removed.length, 16);
  for (const id of removed) {
    w.writeBits(id >>> 0, 32);
  }
  w.writeBits(updates.length, 16);
  for (const u of updates) {
    w.writeBits(u.entity.id >>> 0, 32);
    w.writeBits(u.mask, 16);
    writeEntityFields(w, u.entity, u.mask);
  }
  return w.finish();
}

/** Decodes a keyframe or delta snapshot into the full merged state. */
export function decodeSnapshot(data: Uint8Array, base?: Snapshot): Snapshot {
  if (data.length === 0 || data[0] !== MessageType.Snapshot) {
    throw new Error('not a snapshot message');
  }
  const r = new BitReader(data);
  r.readBits(8);
  const tick = r.readBits(32);
  const baseTick = r.readBits(32);
  if (baseTick === 0) {
    const count = r.readBits(16);
    const entities: EntityState[] = [];
    for (let i = 0; i < count; i++) {
      const id = r.readBits(32);
      entities.push(readEntityFields(r, id, FIELD_ALL));
    }
    if (r.position !== r.totalBits) {
      throw new Error(`trailing ${r.totalBits - r.position} bits in snapshot keyframe`);
    }
    entities.sort((a, b) => a.id - b.id);
    return { tick, entities, removed: [] };
  }

  if (!base) {
    throw new Error('delta snapshot requires a baseline');
  }
  if (base.tick !== baseTick) {
    throw new Error(`delta baseline tick mismatch: frame=${baseTick} provided=${base.tick}`);
  }
  const removedCount = r.readBits(16);
  const removedSet = new Set<number>();
  const removed: number[] = [];
  for (let i = 0; i < removedCount; i++) {
    const id = r.readBits(32);
    removedSet.add(id);
    removed.push(id);
  }
  removed.sort((a, b) => a - b);

  const byID = new Map<number, EntityState>();
  for (const e of base.entities) {
    if (!removedSet.has(e.id)) {
      byID.set(e.id, { ...e, pos: { ...e.pos }, vel: { ...e.vel } });
    }
  }
  const updatedCount = r.readBits(16);
  for (let i = 0; i < updatedCount; i++) {
    const id = r.readBits(32);
    const mask = r.readBits(16);
    if (mask & ~FIELD_ALL) {
      throw new Error(`unknown entity field mask bits ${(mask & ~FIELD_ALL).toString(16)}`);
    }
    const prev = byID.get(id);
    if (!prev && mask !== FIELD_ALL) {
      throw new Error(`new entity ${id} must carry all fields, mask=${mask}`);
    }
    const delta = readEntityFields(r, id, mask);
    if (prev) {
      if (mask & Field.Pos) prev.pos = delta.pos;
      if (mask & Field.Yaw) prev.yaw = delta.yaw;
      if (mask & Field.Pitch) prev.pitch = delta.pitch;
      if (mask & Field.Vel) prev.vel = delta.vel;
      if (mask & Field.Health) prev.health = delta.health;
      if (mask & Field.Armor) prev.armor = delta.armor;
      if (mask & Field.Team) prev.team = delta.team;
      if (mask & Field.Anim) prev.anim = delta.anim;
      if (mask & Field.Flags) prev.flags = delta.flags;
    } else {
      byID.set(id, delta);
    }
  }
  if (r.position !== r.totalBits) {
    throw new Error(`trailing ${r.totalBits - r.position} bits in snapshot delta`);
  }
  const entities = [...byID.values()].sort((a, b) => a.id - b.id);
  return { tick, entities, removed };
}

export const SnapshotAckFlags = {
  KeyframeRequest: 1 << 0,
} as const;

export interface SnapshotAck {
  tick: number;
  flags: number;
}

/** SnapshotAck layout (48 bits = 6 bytes): type 8 | tick 32 | flags 8. */
export function encodeSnapshotAck(ack: SnapshotAck): Uint8Array {
  const w = new BitWriter();
  w.writeBits(MessageType.SnapshotAck, 8);
  w.writeBits(ack.tick >>> 0, 32);
  w.writeBits(ack.flags & 0xff, 8);
  return w.finish();
}

export function decodeSnapshotAck(data: Uint8Array): SnapshotAck {
  if (data.length === 0 || data[0] !== MessageType.SnapshotAck) {
    throw new Error('not a snapshot ack message');
  }
  const r = new BitReader(data);
  r.readBits(8);
  const tick = r.readBits(32);
  const flags = r.readBits(8);
  if (r.position !== r.totalBits) {
    throw new Error(`trailing ${r.totalBits - r.position} bits in snapshot ack`);
  }
  return { tick, flags };
}

export interface SnapshotHeader {
  tick: number;
  baselineTick: number;
}

/** Reads only the common snapshot header; baselineTick=0 means keyframe. */
export function decodeSnapshotHeader(data: Uint8Array): SnapshotHeader {
  if (data.length === 0 || data[0] !== MessageType.Snapshot) {
    throw new Error('not a snapshot message');
  }
  const r = new BitReader(data);
  r.readBits(8);
  const tick = r.readBits(32);
  const baselineTick = r.readBits(32);
  return { tick, baselineTick };
}
