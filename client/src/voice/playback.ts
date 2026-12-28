export interface PlaybackSink {
  play(samples: Float32Array, options?: { volume?: number }): void;
  resume?(): Promise<void>;
  setMasterVolume?(volume: number): void;
  close?(): void;
}

interface SourceLike {
  buffer: AudioBuffer | null;
  connect(destination: AudioNode): unknown;
  disconnect?(): void;
  start(when?: number): void;
  stop(): void;
}

interface ContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNode;
  readonly state: string;
  resume(): Promise<void>;
  close(): Promise<void>;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): SourceLike;
  createGain(): GainNode;
}

export type AudioContextFactory = () => ContextLike;

export function defaultAudioContextFactory(): ContextLike {
  const Ctor = (globalThis as unknown as { AudioContext?: new (options?: { sampleRate?: number }) => ContextLike })
    .AudioContext;
  if (!Ctor) throw new Error('AudioContext is not available');
  try {
    return new Ctor({ sampleRate: 48000 });
  } catch {
    return new Ctor();
  }
}

/**
 * Schedules decoded voice frames back-to-back through Web Audio. Frames are
 * queued near currentTime so gaps/loss concealment remain continuous.
 */
export class WebAudioPlayback implements PlaybackSink {
  private readonly ctx: ContextLike;
  private readonly masterGain: GainNode;
  private nextStartTime = 0;
  private closed = false;
  private active = new Set<SourceLike>();

  constructor(contextFactory: AudioContextFactory = defaultAudioContextFactory) {
    this.ctx = contextFactory();
    this.masterGain = this.ctx.createGain();
    this.masterGain.connect(this.ctx.destination);
  }

  async resume(): Promise<void> {
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  setMasterVolume(volume: number): void {
    this.masterGain.gain.value = Math.max(0, Math.min(2, volume));
  }

  play(samples: Float32Array, options: { volume?: number } = {}): void {
    if (this.closed || samples.length === 0) return;
    const volume = Math.max(0, Math.min(2, options.volume ?? 1));
    if (volume === 0) return;
    const buffer = this.ctx.createBuffer(1, samples.length, 48000);
    buffer.copyToChannel(new Float32Array(samples), 0);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(this.masterGain);
    const now = this.ctx.currentTime;
    const startAt = Math.max(now + 0.01, this.nextStartTime);
    source.start(startAt);
    const duration = samples.length / 48000;
    this.nextStartTime = startAt + duration;
    this.active.add(source);
    const cleanup = () => {
      this.active.delete(source);
      try {
        source.disconnect?.();
        gain.disconnect();
      } catch {
        // Already disconnected.
      }
    };
    // onended is not in the minimal interface; use buffer duration timer fallback.
    const maybeOnEnded = source as unknown as { onended?: (() => void) | null };
    maybeOnEnded.onended = cleanup;
    if (typeof setTimeout === 'function') {
      setTimeout(cleanup, Math.max(0, (startAt - now + duration) * 1000 + 50));
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const source of this.active) {
      try {
        source.stop();
      } catch {
        // Not started yet or already stopped.
      }
    }
    this.active.clear();
    if (this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => undefined);
    }
  }
}
