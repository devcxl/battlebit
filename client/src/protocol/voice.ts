import { BitReader, BitWriter } from './bitstream';
import { MessageType } from './version';

export enum VoiceChannel {
  Spatial = 0,
  Squad = 1,
}

export const VoiceFrameType = {
  Opus: 0,
} as const;

export const MAX_VOICE_PAYLOAD_BYTES = 1000;
export const VOICE_HEADER_BYTES = 11;

export interface VoiceFrame {
  channel: VoiceChannel;
  frameType: number;
  seq: number;
  /** 48kHz sample timestamp of the first sample; 20ms Opus frames advance by 960. */
  timestamp: number;
  speakerId: number;
  payload: Uint8Array;
}

/**
 * Wire layout (LSB-first, 88-bit header + raw payload):
 * type 8 | channel 2 | frameType 2 | seq 16 | timestamp 32
 * | speakerId 16 | payloadLength 10 | reserved 2 | payload bytes
 */
export function encodeVoiceFrame(frame: VoiceFrame): Uint8Array {
  if (frame.channel !== VoiceChannel.Spatial && frame.channel !== VoiceChannel.Squad) {
    throw new Error(`invalid voice channel ${frame.channel}`);
  }
  if (frame.frameType !== VoiceFrameType.Opus) {
    throw new Error(`unsupported voice frame type ${frame.frameType}`);
  }
  if (frame.payload.length > MAX_VOICE_PAYLOAD_BYTES) {
    throw new Error(`voice payload too large: ${frame.payload.length} > ${MAX_VOICE_PAYLOAD_BYTES}`);
  }
  const w = new BitWriter();
  w.writeBits(MessageType.Voice, 8);
  w.writeBits(frame.channel, 2);
  w.writeBits(frame.frameType, 2);
  w.writeBits(frame.seq & 0xffff, 16);
  w.writeBits(frame.timestamp >>> 0, 32);
  w.writeBits(frame.speakerId & 0xffff, 16);
  w.writeBits(frame.payload.length, 10);
  w.writeBits(0, 2);
  for (const byte of frame.payload) {
    w.writeBits(byte, 8);
  }
  return w.finish();
}

export function decodeVoiceFrame(data: Uint8Array): VoiceFrame {
  if (data.length === 0 || data[0] !== MessageType.Voice) {
    throw new Error('not a voice frame message');
  }
  if (data.length < VOICE_HEADER_BYTES) {
    throw new Error(`voice frame too short: ${data.length} bytes`);
  }
  const r = new BitReader(data);
  r.readBits(8);
  const channel = r.readBits(2);
  const frameType = r.readBits(2);
  const seq = r.readBits(16);
  const timestamp = r.readBits(32);
  const speakerId = r.readBits(16);
  const payloadLength = r.readBits(10);
  const reserved = r.readBits(2);
  if (channel !== VoiceChannel.Spatial && channel !== VoiceChannel.Squad) {
    throw new Error(`invalid voice channel ${channel}`);
  }
  if (frameType !== VoiceFrameType.Opus) {
    throw new Error(`unsupported voice frame type ${frameType}`);
  }
  if (reserved !== 0) {
    throw new Error(`voice reserved bits must be zero, got ${reserved}`);
  }
  if (payloadLength > MAX_VOICE_PAYLOAD_BYTES) {
    throw new Error(`voice payload too large: ${payloadLength}`);
  }
  if (data.length !== VOICE_HEADER_BYTES + payloadLength) {
    throw new Error(
      `voice frame length mismatch: got ${data.length} bytes, header says ${payloadLength} payload`,
    );
  }
  const payload = new Uint8Array(payloadLength);
  for (let i = 0; i < payloadLength; i++) {
    payload[i] = r.readBits(8);
  }
  return {
    channel: channel as VoiceChannel,
    frameType,
    seq,
    timestamp,
    speakerId,
    payload,
  };
}

/**
 * WebTransport datagram and WS fallback use the exact same frame bytes; WS
 * preserves the binary message boundary, one voice frame per message.
 */
export function encodeVoiceDatagram(frame: VoiceFrame): Uint8Array {
  return encodeVoiceFrame(frame);
}

export function decodeVoiceDatagram(data: Uint8Array): VoiceFrame {
  return decodeVoiceFrame(data);
}

export function encodeVoiceWsMessage(frame: VoiceFrame): Uint8Array {
  return encodeVoiceFrame(frame);
}

export function decodeVoiceWsMessage(data: Uint8Array): VoiceFrame {
  return decodeVoiceFrame(data);
}
