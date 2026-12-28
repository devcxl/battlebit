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
import type { Vec3 } from './snapshot';
import { MessageType } from './version';

export const AuthorityFlags = {
  Grounded: 1 << 0,
  Sprinting: 1 << 1,
  // Appended T13 combat flags (shared by AuthorityState and Snapshot entities).
  Dead: 1 << 2,
  ADS: 1 << 3,
  Reloading: 1 << 4,
  Switching: 1 << 5,
  Riding: 1 << 6,
  Downed: 1 << 7,
  Shield: 1 << 8,
  Grapple: 1 << 9,
} as const;

export const EntityFlags = AuthorityFlags;

export interface AuthorityState {
  tick: number;
  playerId: number;
  lastProcessedSeq: number;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  flags: number;
  stamina: number;
}

/**
 * Wire layout (280 bits, LSB-first):
 * type 8 | tick 32 | playerId 32 | lastProcessedSeq 32
 * | posX 24 | posY 24 | posZ 24 | velX 16 | velY 16 | velZ 16
 * | yaw 16 | pitch 16 | flags 16 | stamina 8
 */
export function encodeAuthorityState(s: AuthorityState): Uint8Array {
  const w = new BitWriter();
  w.writeBits(MessageType.AuthorityState, 8);
  w.writeBits(s.tick >>> 0, 32);
  w.writeBits(s.playerId >>> 0, 32);
  w.writeBits(s.lastProcessedSeq >>> 0, 32);
  w.writeSigned(quantizePosition(s.pos.x), POSITION_BITS);
  w.writeSigned(quantizePosition(s.pos.y), POSITION_BITS);
  w.writeSigned(quantizePosition(s.pos.z), POSITION_BITS);
  w.writeSigned(quantizeVelocity(s.vel.x), VELOCITY_BITS);
  w.writeSigned(quantizeVelocity(s.vel.y), VELOCITY_BITS);
  w.writeSigned(quantizeVelocity(s.vel.z), VELOCITY_BITS);
  w.writeBits(encodeYaw(s.yaw), ANGLE_BITS);
  w.writeBits(encodePitch(s.pitch), ANGLE_BITS);
  w.writeBits(s.flags & 0xffff, 16);
  w.writeBits(s.stamina & 0xff, 8);
  return w.finish();
}

export function decodeAuthorityState(data: Uint8Array): AuthorityState {
  if (data.length === 0 || data[0] !== MessageType.AuthorityState) {
    throw new Error('not an authority state message');
  }
  const r = new BitReader(data);
  r.readBits(8);
  const tick = r.readBits(32);
  const playerId = r.readBits(32);
  const lastProcessedSeq = r.readBits(32);
  const pos = {
    x: dequantizePosition(r.readSigned(POSITION_BITS)),
    y: dequantizePosition(r.readSigned(POSITION_BITS)),
    z: dequantizePosition(r.readSigned(POSITION_BITS)),
  };
  const vel = {
    x: dequantizeVelocity(r.readSigned(VELOCITY_BITS)),
    y: dequantizeVelocity(r.readSigned(VELOCITY_BITS)),
    z: dequantizeVelocity(r.readSigned(VELOCITY_BITS)),
  };
  const yaw = decodeYaw(r.readBits(ANGLE_BITS));
  const pitch = decodePitch(r.readBits(ANGLE_BITS));
  const flags = r.readBits(16);
  const stamina = r.readBits(8);
  if (r.position !== r.totalBits) {
    throw new Error(`trailing ${r.totalBits - r.position} bits in authority state`);
  }
  return { tick, playerId, lastProcessedSeq, pos, vel, yaw, pitch, flags, stamina };
}
