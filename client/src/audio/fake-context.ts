import type {
  AnalyserNodeLike,
  AudioBufferLike,
  AudioBufferSourceLike,
  AudioContextLike,
  AudioNodeLike,
  AudioParamLike,
  ConvolverNodeLike,
  DynamicsCompressorNodeLike,
  GainNodeLike,
  StereoPannerNodeLike,
} from './types';

export class FakeAudioParam implements AudioParamLike {
  value: number;
  ramps: Array<{ kind: 'linear' | 'target'; value: number; time: number }> = [];
  constructor(value = 0) {
    this.value = value;
  }
  linearRampToValueAtTime(value: number, when: number): void {
    this.ramps.push({ kind: 'linear', value, time: when });
    this.value = value;
  }
  setTargetAtTime(value: number, startTime: number, timeConstant: number): void {
    this.ramps.push({ kind: 'target', value, time: startTime + timeConstant });
    this.value = value;
  }
  cancelScheduledValues(_startTime: number): void {
    this.ramps = [];
  }
}

export class FakeNode implements AudioNodeLike {
  connections: AudioNodeLike[] = [];

  connect(destination: AudioNodeLike): unknown {
    this.connections.push(destination);
    return destination;
  }

  disconnect(): void {
    this.connections = [];
  }
}

export class FakeGainNode extends FakeNode implements GainNodeLike {
  gain = new FakeAudioParam();
}

export class FakeAudioBuffer implements AudioBufferLike {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    const data = this.channels[channel];
    if (!data) throw new Error(`channel ${channel} out of range`);
    return data;
  }
}

export class FakeBufferSource extends FakeNode implements AudioBufferSourceLike {
  buffer: AudioBufferLike | null = null;
  loop = false;
  playbackRate = new FakeAudioParam(1);
  onended: (() => void) | null = null;
  started = false;
  stopCalls = 0;
  startArgs: Array<number | undefined> = [];
  finished = false;

  start(when?: number, offset?: number): void {
    this.started = true;
    this.startArgs = [when, offset];
  }

  stop(_when?: number): void {
    this.stopCalls += 1;
  }

  finish(): void {
    this.finished = true;
    const cb = this.onended;
    if (cb) cb();
  }
}

export class FakeConvolverNode extends FakeNode implements ConvolverNodeLike {
  buffer: AudioBufferLike | null = null;
}

export class FakeStereoPannerNode extends FakeNode implements StereoPannerNodeLike {
  pan = new FakeAudioParam();
}

export class FakeAnalyserNode extends FakeNode implements AnalyserNodeLike {
  fftSize = 2048;
  signal = 0;
  getFloatTimeDomainData(array: Float32Array): void {
    array.fill(this.signal);
  }
}

export class FakeDynamicsCompressorNode extends FakeNode implements DynamicsCompressorNodeLike {
  threshold = new FakeAudioParam(-24);
  knee = new FakeAudioParam(30);
  ratio = new FakeAudioParam(12);
  attack = new FakeAudioParam(0.003);
  release = new FakeAudioParam(0.25);
}

export interface FakeAudioContextOptions {
  sampleRate?: number;
  state?: string;
  withConvolver?: boolean;
  withPanner?: boolean;
  withAnalyser?: boolean;
  withCompressor?: boolean;
}

export class FakeAudioContext implements AudioContextLike {
  state: string;
  readonly currentTime = 0;
  readonly sampleRate: number;
  readonly destination = new FakeNode();
  readonly createdBuffers: FakeAudioBuffer[] = [];
  readonly createdSources: FakeBufferSource[] = [];
  readonly createdGains: FakeGainNode[] = [];
  readonly createdConvolvers: FakeConvolverNode[] = [];
  readonly createdPanners: FakeStereoPannerNode[] = [];
  readonly createdAnalysers: FakeAnalyserNode[] = [];
  readonly createdCompressors: FakeDynamicsCompressorNode[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  createConvolver?: () => ConvolverNodeLike;
  createStereoPanner?: () => StereoPannerNodeLike;
  createAnalyser?: () => AnalyserNodeLike;
  createDynamicsCompressor?: () => DynamicsCompressorNodeLike;

  constructor(options: FakeAudioContextOptions = {}) {
    this.sampleRate = options.sampleRate ?? 22050;
    this.state = options.state ?? 'running';
    if (options.withConvolver !== false) {
      this.createConvolver = () => {
        const convolver = new FakeConvolverNode();
        this.createdConvolvers.push(convolver);
        return convolver;
      };
    }
    if (options.withPanner) {
      this.createStereoPanner = () => {
        const panner = new FakeStereoPannerNode();
        this.createdPanners.push(panner);
        return panner;
      };
    }
    if (options.withAnalyser) {
      this.createAnalyser = () => {
        const analyser = new FakeAnalyserNode();
        this.createdAnalysers.push(analyser);
        return analyser;
      };
    }
    if (options.withCompressor) {
      this.createDynamicsCompressor = () => {
        const compressor = new FakeDynamicsCompressorNode();
        this.createdCompressors.push(compressor);
        return compressor;
      };
    }
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike {
    const buffer = new FakeAudioBuffer(channels, length, sampleRate);
    this.createdBuffers.push(buffer);
    return buffer;
  }

  createBufferSource(): AudioBufferSourceLike {
    const source = new FakeBufferSource();
    this.createdSources.push(source);
    return source;
  }

  createGain(): GainNodeLike {
    const gain = new FakeGainNode();
    this.createdGains.push(gain);
    return gain;
  }

  async decodeAudioData(_audioData: ArrayBuffer): Promise<AudioBufferLike> {
    const buffer = new FakeAudioBuffer(1, Math.max(1, Math.floor(this.sampleRate * 0.1)), this.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = Math.sin((2 * Math.PI * 440 * i) / this.sampleRate) * 0.5;
    }
    return buffer;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.state === 'suspended') this.state = 'running';
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspendCalls += 1;
    if (this.state === 'running') this.state = 'suspended';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }
}
