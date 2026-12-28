import {
  MAX_VOICE_PAYLOAD_BYTES,
  MessageType,
  VoiceChannel,
  VoiceFrameType,
  decodeVoiceDatagram,
  decodeVoiceFrame,
  decodeVoiceWsMessage,
  encodeVoiceDatagram,
  encodeVoiceFrame,
  encodeVoiceWsMessage,
  type VoiceFrame,
} from './index';

const sample: VoiceFrame = {
  channel: VoiceChannel.Spatial,
  frameType: VoiceFrameType.Opus,
  seq: 900,
  timestamp: 1920,
  speakerId: 12,
  payload: Uint8Array.from([0xaa, 0xbb, 0xcc]),
};

describe('voice frame codec', () => {
  it('round-trips and keeps WT datagram / WS helper bytes identical', () => {
    const datagram = encodeVoiceDatagram(sample);
    const ws = encodeVoiceWsMessage(sample);
    expect(Array.from(ws)).toEqual(Array.from(datagram));
    expect(datagram[0]).toBe(MessageType.Voice);
    expect(datagram.length).toBe(11 + sample.payload.length);
    expect(decodeVoiceDatagram(datagram)).toEqual(sample);
    expect(decodeVoiceWsMessage(ws)).toEqual(sample);
  });

  it('supports empty payload and max seq/timestamp', () => {
    const frame: VoiceFrame = {
      channel: VoiceChannel.Squad,
      frameType: VoiceFrameType.Opus,
      seq: 0xffff,
      timestamp: 0xffffffff,
      speakerId: 0xffff,
      payload: new Uint8Array(0),
    };
    expect(decodeVoiceFrame(encodeVoiceFrame(frame))).toEqual(frame);
  });

  it('rejects invalid frames', () => {
    expect(() => encodeVoiceFrame({ ...sample, channel: 2 as VoiceChannel })).toThrow();
    expect(() => encodeVoiceFrame({ ...sample, frameType: 1 })).toThrow();
    expect(() =>
      encodeVoiceFrame({ ...sample, payload: new Uint8Array(MAX_VOICE_PAYLOAD_BYTES + 1) }),
    ).toThrow();
    const wire = encodeVoiceFrame(sample);
    expect(() => decodeVoiceFrame(new Uint8Array())).toThrow();
    expect(() => decodeVoiceFrame(wire.slice(0, wire.length - 1))).toThrow();
    expect(() => decodeVoiceFrame(Uint8Array.from([...wire, 0]))).toThrow();
    const wrongType = Uint8Array.from(wire);
    wrongType[0] = MessageType.ClientInput;
    expect(() => decodeVoiceFrame(wrongType)).toThrow();
  });
});
