import { BitReader, BitWriter } from './bitstream';
import {
  ANGLE_BITS,
  decodePitch,
  decodeYaw,
  dequantizeMove,
  encodePitch,
  encodeYaw,
  quantizeMove,
} from './quantization';
import { MessageType } from './version';

export interface ClientInput {
  seq: number;
  clientTick: number;
  /** strafe in [-1, 1] */
  moveX: number;
  /** forward/back in [-1, 1], -1 = forward */
  moveZ: number;
  /** radians, 0 faces -Z */
  yaw: number;
  /** radians, clamped to +/-89 degrees */
  pitch: number;
  buttons: number;
}

export const Button = {
  Fire: 1 << 0,
  ADS: 1 << 1,
  Jump: 1 << 2,
  Crouch: 1 << 3,
  Prone: 1 << 4,
  Reload: 1 << 5,
  SwitchWeapon: 1 << 6,
  Interact: 1 << 7,
  Sprint: 1 << 8,
  UseGadget: 1 << 9,
  // Appended T13 combat actions (same 16-bit buttons field, append-only).
  WeaponSlot1: 1 << 10,
  WeaponSlot2: 1 << 11,
} as const;

/**
 * Wire layout (104 bits, LSB-first):
 * type 8 | seq 32 | clientTick 32 | moveX 8 | moveZ 8 | yaw 16 | pitch 16 | buttons 16
 */
export function encodeInput(input: ClientInput): Uint8Array {
  const w = new BitWriter();
  w.writeBits(MessageType.ClientInput, 8);
  w.writeBits(input.seq >>> 0, 32);
  w.writeBits(input.clientTick >>> 0, 32);
  w.writeSigned(quantizeMove(input.moveX), 8);
  w.writeSigned(quantizeMove(input.moveZ), 8);
  w.writeBits(encodeYaw(input.yaw), ANGLE_BITS);
  w.writeBits(encodePitch(input.pitch), ANGLE_BITS);
  w.writeBits(input.buttons & 0xffff, 16);
  return w.finish();
}

export function decodeInput(data: Uint8Array): ClientInput {
  if (data.length === 0 || data[0] !== MessageType.ClientInput) {
    throw new Error('not a client input message');
  }
  const r = new BitReader(data);
  r.readBits(8);
  const seq = r.readBits(32);
  const clientTick = r.readBits(32);
  const moveX = dequantizeMove(r.readSigned(8));
  const moveZ = dequantizeMove(r.readSigned(8));
  const yaw = decodeYaw(r.readBits(ANGLE_BITS));
  const pitch = decodePitch(r.readBits(ANGLE_BITS));
  const buttons = r.readBits(16);
  if (r.position !== r.totalBits) {
    throw new Error(`trailing ${r.totalBits - r.position} bits in client input`);
  }
  return { seq, clientTick, moveX, moveZ, yaw, pitch, buttons };
}
