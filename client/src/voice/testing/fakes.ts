import { VoiceChannel, VoiceFrameType, type VoiceFrame } from '../../protocol';
import type {
  DecoderHooks,
  EncoderHooks,
  VoiceDecoder,
  VoiceDecoderFactory,
  VoiceEncoder,
  VoiceEncoderFactory,
} from '../codec';
import type { PlaybackSink } from '../playback';
import type { RnnoiseRuntime } from '../rnnoise';
import type { VoiceTransport, VoiceTransportHandler, VoiceTransportKind } from '../transport';
import type {
  CaptureFactory,
  MediaStreamLike,
  UserMediaGetter,
} from '../VoiceClient';

export class FakePlayback implements PlaybackSink {
  played: Array<{ samples: Float32Array; volume: number }> = [];
  resumeCalls = 0;
  masterVolume = 1;
  closed = false;

  async resume(): Promise<void> {
    this.resumeCalls += 1;
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = volume;
  }

  play(samples: Float32Array, options: { volume?: number } = {}): void {
    this.played.push({ samples: samples.slice(), volume: options.volume ?? 1 });
  }

  close(): void {
    this.closed = true;
  }
}

export class FakeEncoder implements VoiceEncoder {
  configuredBitrate: number | null = null;
  encoded: Array<{ samples: Float32Array; timestampSamples: number }> = [];
  closed = false;

  constructor(private readonly hooks: EncoderHooks) {}

  async configure(bitrate: number): Promise<void> {
    this.configuredBitrate = bitrate;
  }

  encode(samples: Float32Array, timestampSamples: number): void {
    this.encoded.push({ samples: samples.slice(), timestampSamples });
    const marker = Math.max(0, Math.min(255, Math.round((samples[0] + 1) * 127)));
    this.hooks.onChunk({
      payload: Uint8Array.from([marker, 0x01, 0x02]),
      timestampUs: Math.round((timestampSamples * 1_000_000) / 48000),
    });
  }

  close(): void {
    this.closed = true;
  }
}

export class FakeDecoder implements VoiceDecoder {
  configured = false;
  decoded: Array<{ payload: Uint8Array; timestampSamples: number }> = [];
  closed = false;

  constructor(private readonly hooks: DecoderHooks) {}

  async configure(): Promise<void> {
    this.configured = true;
  }

  decode(payload: Uint8Array, timestampSamples: number): void {
    this.decoded.push({ payload: payload.slice(), timestampSamples });
    const value = (payload[0] ?? 0) / 127 - 1;
    this.hooks.onSamples({
      samples: new Float32Array(960).fill(value === 0 ? 0.25 : value),
      sampleRate: 48000,
      timestampUs: Math.round((timestampSamples * 1_000_000) / 48000),
    });
  }

  close(): void {
    this.closed = true;
  }
}

export interface EncoderDecoderSpies {
  encoders: FakeEncoder[];
  decoders: FakeDecoder[];
  createEncoder: VoiceEncoderFactory;
  createDecoder: VoiceDecoderFactory;
}

export function createCodecSpies(): EncoderDecoderSpies {
  const encoders: FakeEncoder[] = [];
  const decoders: FakeDecoder[] = [];
  return {
    encoders,
    decoders,
    createEncoder: (hooks) => {
      const enc = new FakeEncoder(hooks);
      encoders.push(enc);
      return enc;
    },
    createDecoder: (hooks) => {
      const dec = new FakeDecoder(hooks);
      decoders.push(dec);
      return dec;
    },
  };
}

export function createFakeMediaStream(settings: MediaTrackSettings = {}): {
  stream: MediaStreamLike;
  stopped: () => boolean;
} {
  let stopped = false;
  const effective: MediaTrackSettings = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    sampleRate: 48000,
    channelCount: 1,
    ...settings,
  };
  return {
    stream: {
      getTracks: () => [
        {
          stop: () => {
            stopped = true;
          },
          getSettings: () => effective,
        },
      ],
    },
    stopped: () => stopped,
  };
}

export function createFakeUserMedia(settings?: MediaTrackSettings): {
  getUserMedia: UserMediaGetter;
  constraints: MediaStreamConstraints[];
  stopped: () => boolean;
} {
  const constraints: MediaStreamConstraints[] = [];
  const media = createFakeMediaStream(settings);
  return {
    constraints,
    stopped: media.stopped,
    getUserMedia: async (requested) => {
      constraints.push(requested);
      return media.stream;
    },
  };
}

export interface FakeCaptureController {
  captureFactory: CaptureFactory;
  emit: (frame: Float32Array) => void;
  stopped: () => boolean;
  mode: () => 'audioworklet' | 'scriptprocessor';
}

export function createFakeCapture(): FakeCaptureController {
  let onFrame: ((frame: Float32Array) => void) | null = null;
  let stopped = false;
  let mode: 'audioworklet' | 'scriptprocessor' = 'audioworklet';
  return {
    captureFactory: async (args) => {
      onFrame = args.onFrame;
      return {
        mode,
        stop: () => {
          stopped = true;
          onFrame = null;
        },
      };
    },
    emit: (frame) => {
      if (!onFrame) throw new Error('capture not started');
      onFrame(frame);
    },
    stopped: () => stopped,
    mode: () => mode,
  };
}

export interface FakeRnnoiseSpy {
  loader: () => Promise<RnnoiseRuntime>;
  processCalls: Float32Array[];
  created: number;
  destroyed: number;
  failProcess: boolean;
}

export function createFakeRnnoise(options: { failProcess?: boolean } = {}): FakeRnnoiseSpy {
  const spy: FakeRnnoiseSpy = {
    processCalls: [],
    created: 0,
    destroyed: 0,
    failProcess: options.failProcess ?? false,
    loader: async () => ({
      createDenoiseState: () => {
        spy.created += 1;
        return {
          frameSize: 480,
          processFrame: (frame: Float32Array) => {
            if (spy.failProcess) throw new Error('rnnoise process boom');
            spy.processCalls.push(frame.slice());
            for (let i = 0; i < frame.length; i++) frame[i] *= 0.5;
            return 0.9;
          },
          destroy: () => {
            spy.destroyed += 1;
          },
        };
      },
    }),
  };
  return spy;
}

export class RecordingTransport implements VoiceTransport {
  sent: Array<{ frame: VoiceFrame; transport: VoiceTransportKind }> = [];
  private handlers = new Set<VoiceTransportHandler>();
  private inner: VoiceTransport;

  constructor(inner: VoiceTransport) {
    this.inner = inner;
    inner.onFrame((frame, meta) => {
      for (const handler of this.handlers) handler(frame, meta);
    });
  }

  send(frame: VoiceFrame, transport?: VoiceTransportKind): void {
    this.sent.push({ frame, transport: transport ?? 'wt-datagram' });
    this.inner.send(frame, transport);
  }

  onFrame(handler: VoiceTransportHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close(): void {
    this.handlers.clear();
    this.inner.close();
  }
}

export function makeVoiceFrame(overrides: Partial<VoiceFrame> = {}): VoiceFrame {
  return {
    channel: VoiceChannel.Spatial,
    frameType: VoiceFrameType.Opus,
    seq: 0,
    timestamp: 0,
    speakerId: 99,
    payload: Uint8Array.from([200, 1, 2]),
    ...overrides,
  };
}

export function makePcm(value = 0.5, length = 960): Float32Array {
  return new Float32Array(length).fill(value);
}
