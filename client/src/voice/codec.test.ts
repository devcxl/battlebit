import {
  WebCodecsOpusDecoder,
  WebCodecsOpusEncoder,
  microsToSamples,
  opusDecoderConfig,
  opusEncoderConfig,
  samplesToMicros,
} from './codec';

interface FakeAudioDataInit {
  format: string;
  sampleRate: number;
  numberOfFrames: number;
  numberOfChannels: number;
  timestamp: number;
  data: Float32Array;
}

class FakeAudioData {
  closed = false;
  readonly format: string;
  readonly sampleRate: number;
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  readonly timestamp: number;
  constructor(init: FakeAudioDataInit) {
    this.format = init.format;
    this.sampleRate = init.sampleRate;
    this.numberOfFrames = init.numberOfFrames;
    this.numberOfChannels = init.numberOfChannels;
    this.timestamp = init.timestamp;
  }
  copyTo(dest: Float32Array): void {
    dest.set([0.25, 0.5, -0.25, 0.75]);
  }
  close(): void {
    this.closed = true;
  }
}

class FakeEncodedAudioChunk {
  readonly timestamp: number;
  readonly duration: number;
  readonly data: Uint8Array;
  readonly type: string;
  constructor(init: { timestamp: number; duration: number; data: Uint8Array; type: string }) {
    this.timestamp = init.timestamp;
    this.duration = init.duration;
    this.data = init.data;
    this.type = init.type;
  }
}

let lastEncoder: FakeAudioEncoder | null = null;
let lastDecoder: FakeAudioDecoder | null = null;
let encoderSupported = true;
let decoderSupported = true;
let decoderChannels = 1;

class FakeAudioEncoder {
  static isConfigSupported = vi.fn(async (config: AudioEncoderConfig) => ({
    supported: encoderSupported && config.codec === 'opus',
  }));
  state = 'unconfigured';
  config: AudioEncoderConfig | null = null;
  closed = false;
  encodedAudioData: FakeAudioData | null = null;
  constructor(private readonly init: { output: (chunk: unknown) => void; error: (err: Error) => void }) {
    lastEncoder = this;
  }
  configure(config: AudioEncoderConfig): void {
    this.config = config;
    this.state = 'configured';
  }
  encode(audioData: FakeAudioData): void {
    this.encodedAudioData = audioData;
    this.init.output({
      byteLength: 3,
      timestamp: audioData.timestamp,
      copyTo: (dest: Uint8Array) => dest.set([9, 8, 7]),
    });
  }
  async flush(): Promise<void> {}
  close(): void {
    this.closed = true;
    this.state = 'closed';
  }
}

class FakeAudioDecoder {
  static isConfigSupported = vi.fn(async (config: AudioDecoderConfig) => ({
    supported: decoderSupported && config.codec === 'opus',
  }));
  state = 'unconfigured';
  config: AudioDecoderConfig | null = null;
  closed = false;
  decodedChunks: FakeEncodedAudioChunk[] = [];
  constructor(private readonly init: { output: (data: unknown) => void; error: (err: Error) => void }) {
    lastDecoder = this;
  }
  configure(config: AudioDecoderConfig): void {
    this.config = config;
    this.state = 'configured';
  }
  decode(chunk: FakeEncodedAudioChunk): void {
    this.decodedChunks.push(chunk);
    const channels = decoderChannels;
    const frames = 4;
    const output = {
      numberOfFrames: frames,
      numberOfChannels: channels,
      sampleRate: 48000,
      timestamp: chunk.timestamp,
      closed: false,
      copyTo(dest: Float32Array, options: { planeIndex: number }): void {
        if (channels === 1) dest.set([0.25, 0.5, -0.25, 0.75]);
        else dest.set(options.planeIndex === 0 ? [1, 1, 1, 1] : [0, 0, 0, 0]);
      },
      close(): void {
        this.closed = true;
      },
    };
    this.init.output(output);
  }
  close(): void {
    this.closed = true;
    this.state = 'closed';
  }
}

describe('WebCodecs Opus wrappers', () => {
  beforeEach(() => {
    lastEncoder = null;
    lastDecoder = null;
    encoderSupported = true;
    decoderSupported = true;
    decoderChannels = 1;
    vi.stubGlobal('AudioEncoder', FakeAudioEncoder);
    vi.stubGlobal('AudioDecoder', FakeAudioDecoder);
    vi.stubGlobal('AudioData', FakeAudioData);
    vi.stubGlobal('EncodedAudioChunk', FakeEncodedAudioChunk);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds 48kHz mono 24-32kbps opus configs and converts timestamps', () => {
    expect(opusEncoderConfig(26000)).toMatchObject({
      codec: 'opus',
      sampleRate: 48000,
      numberOfChannels: 1,
      bitrate: 26000,
    });
    expect(opusDecoderConfig()).toMatchObject({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
    expect(samplesToMicros(960)).toBe(20000);
    expect(microsToSamples(20000)).toBe(960);
  });

  it('encodes AudioData frames and emits payload chunks', async () => {
    const chunks: Array<{ payload: Uint8Array; timestampUs: number }> = [];
    const errors: Error[] = [];
    const encoder = new WebCodecsOpusEncoder({
      onChunk: (chunk) => chunks.push(chunk),
      onError: (err) => errors.push(err),
    });
    await encoder.configure(28000);
    expect(lastEncoder?.config).toEqual(opusEncoderConfig(28000));
    encoder.encode(new Float32Array(960).fill(0.1), 960);
    expect(lastEncoder?.encodedAudioData?.closed).toBe(true);
    expect(chunks).toHaveLength(1);
    expect(Array.from(chunks[0].payload)).toEqual([9, 8, 7]);
    expect(chunks[0].timestampUs).toBe(20000);
    expect(errors).toEqual([]);
    await encoder.flush();
    encoder.close();
    expect(lastEncoder?.closed).toBe(true);
  });

  it('rejects unsupported encoder config', async () => {
    encoderSupported = false;
    const encoder = new WebCodecsOpusEncoder({ onChunk: () => undefined, onError: () => undefined });
    await expect(encoder.configure(28000)).rejects.toThrow(/not supported/);
  });

  it('decodes chunks into mono float32 samples', async () => {
    const decoded: Array<{ samples: Float32Array; timestampUs: number }> = [];
    const decoder = new WebCodecsOpusDecoder({
      onSamples: (frame) => decoded.push(frame),
      onError: () => undefined,
    });
    await decoder.configure();
    expect(lastDecoder?.config).toEqual(opusDecoderConfig());
    decoder.decode(Uint8Array.from([1, 2, 3]), 960);
    expect(decoded).toHaveLength(1);
    expect(Array.from(decoded[0].samples)).toEqual([0.25, 0.5, -0.25, 0.75]);
    expect(decoded[0].timestampUs).toBe(20000);
    expect(lastDecoder?.decodedChunks[0].type).toBe('key');
    decoder.close();
    expect(lastDecoder?.closed).toBe(true);
  });

  it('mixes multichannel decoded output down to mono', async () => {
    decoderChannels = 2;
    const decoded: Float32Array[] = [];
    const decoder = new WebCodecsOpusDecoder({
      onSamples: (frame) => decoded.push(frame.samples),
      onError: () => undefined,
    });
    await decoder.configure();
    decoder.decode(Uint8Array.from([1]), 0);
    expect(Array.from(decoded[0])).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it('rejects unsupported decoder config', async () => {
    decoderSupported = false;
    const decoder = new WebCodecsOpusDecoder({ onSamples: () => undefined, onError: () => undefined });
    await expect(decoder.configure()).rejects.toThrow(/not supported/);
  });
});
