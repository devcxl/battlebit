import { VoiceChannel } from '../protocol';
import {
  BroadcastChannelVoiceTransport,
  LoopbackVoiceTransport,
  VoiceLoopbackHub,
  receiveVoiceDatagram,
  receiveVoiceFromWebSocket,
  sendVoiceDatagram,
  sendVoiceOverWebSocket,
} from './transport';
import { makeVoiceFrame } from './testing/fakes';

describe('loopback transports', () => {
  it('delivers wire-encoded frames between endpoints and respects echo', () => {
    const hub = new VoiceLoopbackHub();
    const a = new LoopbackVoiceTransport({ hub, echo: false });
    const b = new LoopbackVoiceTransport({ hub, echo: false });
    const aFrames: unknown[] = [];
    const bFrames: Array<{ frame: unknown; transport: string }> = [];
    a.onFrame((frame, meta) => aFrames.push({ frame, transport: meta.transport }));
    b.onFrame((frame, meta) => bFrames.push({ frame, transport: meta.transport }));

    const frame = makeVoiceFrame({ seq: 7, channel: VoiceChannel.Squad });
    a.send(frame, 'ws-fallback');
    expect(aFrames).toHaveLength(0);
    expect(bFrames).toHaveLength(1);
    expect(bFrames[0].transport).toBe('ws-fallback');
    expect(bFrames[0].frame).toEqual(frame);

    a.setEcho(true);
    a.send(frame, 'wt-datagram');
    expect(aFrames).toHaveLength(1);
    expect((aFrames[0] as { transport: string }).transport).toBe('wt-datagram');

    a.close();
    b.send(frame);
    expect(aFrames).toHaveLength(1);
  });

  it('crosses BroadcastChannel instances in WS fallback and datagram modes', () => {
    const channels: FakeBroadcastChannel[] = [];
    class FakeBroadcastChannel {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      closed = false;
      constructor(readonly name: string) {
        channels.push(this);
      }
      postMessage(data: unknown): void {
        for (const ch of channels) {
          if (ch !== this && ch.name === this.name && !ch.closed) {
            ch.onmessage?.({ data });
          }
        }
      }
      close(): void {
        this.closed = true;
      }
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    const sender = new BroadcastChannelVoiceTransport({ channelName: 'voice-test', echo: true });
    const receiver = new BroadcastChannelVoiceTransport({ channelName: 'voice-test' });
    const senderSeen: unknown[] = [];
    const receiverSeen: Array<{ frame: unknown; transport: string }> = [];
    sender.onFrame((frame) => senderSeen.push(frame));
    receiver.onFrame((frame, meta) => receiverSeen.push({ frame, transport: meta.transport }));

    const frame = makeVoiceFrame({ seq: 12, channel: VoiceChannel.Spatial });
    sender.send(frame, 'ws-fallback');
    expect(senderSeen).toEqual([frame]);
    expect(receiverSeen).toHaveLength(1);
    expect(receiverSeen[0]).toEqual({ frame, transport: 'ws-fallback' });

    sender.send(frame);
    expect(receiverSeen).toHaveLength(2);
    expect(receiverSeen[1].transport).toBe('wt-datagram');

    sender.close();
    receiver.close();
    vi.unstubAllGlobals();
  });

  it('falls back to in-process hub when BroadcastChannel is missing', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const a = new BroadcastChannelVoiceTransport({ channelName: 'fallback', echo: false });
    const b = new BroadcastChannelVoiceTransport({ channelName: 'fallback', echo: false });
    const seen: unknown[] = [];
    b.onFrame((frame) => seen.push(frame));
    const frame = makeVoiceFrame({ seq: 3 });
    a.send(frame);
    expect(seen).toEqual([frame]);
    a.close();
    b.close();
    vi.unstubAllGlobals();
  });
});

describe('WebTransport datagram / WS fallback helpers', () => {
  it('sends and receives datagram envelopes', () => {
    const sent: Uint8Array[] = [];
    const frame = makeVoiceFrame({ seq: 55 });
    sendVoiceDatagram(
      {
        sendDatagram: (data) => {
          sent.push(data);
        },
      },
      frame,
    );
    expect(sent).toHaveLength(1);
    expect(receiveVoiceDatagram(sent[0])).toEqual(frame);
  });

  it('wraps voice frame as one WS binary message and decodes it', () => {
    const sent: Array<ArrayBuffer | Uint8Array> = [];
    const frame = makeVoiceFrame({ seq: 56, channel: VoiceChannel.Squad });
    sendVoiceOverWebSocket(
      {
        send: (data) => {
          sent.push(data);
        },
      },
      frame,
    );
    expect(sent).toHaveLength(1);
    const bytes = sent[0] instanceof Uint8Array ? sent[0] : new Uint8Array(sent[0]);
    expect(bytes[0]).toBe(8);
    expect(receiveVoiceFromWebSocket(new Uint8Array(bytes).buffer as ArrayBuffer)).toEqual(frame);
    expect(receiveVoiceFromWebSocket(bytes)).toEqual(frame);
  });
});
