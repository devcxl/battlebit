export const VOICE_SAMPLE_RATE = 48000;
export const VOICE_FRAME_SAMPLES = 960; // 20ms at 48kHz
export const VOICE_FRAME_DURATION_US = 20000;

export interface EncodedVoiceChunk {
  payload: Uint8Array;
  /** Microseconds, as reported by WebCodecs. */
  timestampUs: number;
}

export interface EncoderHooks {
  onChunk: (chunk: EncodedVoiceChunk) => void;
  onError: (err: Error) => void;
}

export interface VoiceEncoder {
  configure(bitrate: number): Promise<void>;
  encode(samples: Float32Array, timestampSamples: number): void;
  flush?(): Promise<void>;
  close(): void;
}

export interface DecodedVoiceSamples {
  samples: Float32Array;
  sampleRate: number;
  timestampUs: number;
}

export interface DecoderHooks {
  onSamples: (frame: DecodedVoiceSamples) => void;
  onError: (err: Error) => void;
}

export interface VoiceDecoder {
  configure(): Promise<void>;
  decode(payload: Uint8Array, timestampSamples: number): void;
  close(): void;
}

export type VoiceEncoderFactory = (hooks: EncoderHooks) => VoiceEncoder;
export type VoiceDecoderFactory = (hooks: DecoderHooks) => VoiceDecoder;

export function opusEncoderConfig(bitrate: number): AudioEncoderConfig {
  return {
    codec: 'opus',
    sampleRate: VOICE_SAMPLE_RATE,
    numberOfChannels: 1,
    bitrate,
  };
}

export function opusDecoderConfig(): AudioDecoderConfig {
  return {
    codec: 'opus',
    sampleRate: VOICE_SAMPLE_RATE,
    numberOfChannels: 1,
  };
}

export function samplesToMicros(timestampSamples: number): number {
  return Math.round((timestampSamples * 1_000_000) / VOICE_SAMPLE_RATE);
}

export function microsToSamples(timestampUs: number): number {
  return Math.round((timestampUs * VOICE_SAMPLE_RATE) / 1_000_000);
}

/** WebCodecs AudioEncoder('opus') wrapper, one 20ms mono 48kHz AudioData per frame. */
export class WebCodecsOpusEncoder implements VoiceEncoder {
  private encoder: AudioEncoder | null = null;
  private closed = false;

  constructor(private readonly hooks: EncoderHooks) {}

  async configure(bitrate: number): Promise<void> {
    const config = opusEncoderConfig(bitrate);
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) {
      throw new Error('WebCodecs Opus encoder config is not supported');
    }
    this.encoder = new AudioEncoder({
      output: (chunk) => {
        if (this.closed) return;
        const payload = new Uint8Array(chunk.byteLength);
        chunk.copyTo(payload);
        this.hooks.onChunk({ payload, timestampUs: chunk.timestamp });
      },
      error: (err) => {
        this.hooks.onError(err instanceof Error ? err : new Error(String(err)));
      },
    });
    this.encoder.configure(config);
  }

  encode(samples: Float32Array, timestampSamples: number): void {
    if (!this.encoder || this.closed) return;
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: VOICE_SAMPLE_RATE,
      numberOfFrames: samples.length,
      numberOfChannels: 1,
      timestamp: samplesToMicros(timestampSamples),
      data: samples as unknown as BufferSource,
    });
    try {
      this.encoder.encode(audioData);
    } finally {
      audioData.close();
    }
  }

  async flush(): Promise<void> {
    if (this.encoder && !this.closed) {
      await this.encoder.flush();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.encoder && this.encoder.state !== 'closed') {
      try {
        this.encoder.close();
      } catch {
        // Already closed/errored.
      }
    }
    this.encoder = null;
  }
}

/** WebCodecs AudioDecoder('opus') wrapper producing mono float32 PCM. */
export class WebCodecsOpusDecoder implements VoiceDecoder {
  private decoder: AudioDecoder | null = null;
  private closed = false;

  constructor(private readonly hooks: DecoderHooks) {}

  async configure(): Promise<void> {
    const config = opusDecoderConfig();
    const support = await AudioDecoder.isConfigSupported(config);
    if (!support.supported) {
      throw new Error('WebCodecs Opus decoder config is not supported');
    }
    this.decoder = new AudioDecoder({
      output: (audioData) => {
        try {
          if (this.closed) return;
          const frames = audioData.numberOfFrames;
          const channels = audioData.numberOfChannels;
          const mono = new Float32Array(frames);
          if (channels === 1) {
            audioData.copyTo(mono, { planeIndex: 0, format: 'f32-planar' });
          } else {
            const scratch = new Float32Array(frames);
            for (let ch = 0; ch < channels; ch++) {
              audioData.copyTo(scratch, { planeIndex: ch, format: 'f32-planar' });
              for (let i = 0; i < frames; i++) mono[i] += scratch[i] / channels;
            }
          }
          this.hooks.onSamples({
            samples: mono,
            sampleRate: audioData.sampleRate,
            timestampUs: audioData.timestamp,
          });
        } finally {
          audioData.close();
        }
      },
      error: (err) => {
        this.hooks.onError(err instanceof Error ? err : new Error(String(err)));
      },
    });
    this.decoder.configure(config);
  }

  decode(payload: Uint8Array, timestampSamples: number): void {
    if (!this.decoder || this.closed) return;
    const chunk = new EncodedAudioChunk({
      type: 'key',
      timestamp: samplesToMicros(timestampSamples),
      duration: VOICE_FRAME_DURATION_US,
      data: payload,
    });
    this.decoder.decode(chunk);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.decoder && this.decoder.state !== 'closed') {
      try {
        this.decoder.close();
      } catch {
        // Already closed/errored.
      }
    }
    this.decoder = null;
  }
}
