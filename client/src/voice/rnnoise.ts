export interface RnnoiseDenoiser {
  readonly frameSize: number;
  /** In-place processing of 16-bit PCM-range float samples; returns VAD probability. */
  processFrame(frame: Float32Array): number;
  destroy(): void;
}

export interface RnnoiseRuntime {
  createDenoiseState(): RnnoiseDenoiser;
}

export type RnnoiseLoader = () => Promise<RnnoiseRuntime>;

/** Default loader for @shiguredo/rnnoise-wasm (RNNoise BSD-3, packaged under Apache-2.0). */
export async function loadDefaultRnnoise(): Promise<RnnoiseRuntime> {
  const mod = await import('@shiguredo/rnnoise-wasm');
  const runtime = await mod.Rnnoise.load();
  return {
    createDenoiseState: () => {
      const state = runtime.createDenoiseState();
      return {
        frameSize: runtime.frameSize,
        processFrame: (frame: Float32Array) => state.processFrame(frame),
        destroy: () => state.destroy(),
      };
    },
  };
}

export interface RnnoiseProcessorOptions {
  /** Total samples per processed frame; must be a multiple of RNNoise's 480. */
  frameSize?: number;
}

/**
 * Thin RNNoise wrapper operating on 48kHz mono float PCM frames.
 * RNNoise expects 480-sample (10ms) frames scaled to 16-bit PCM range.
 */
export class RnnoiseProcessor {
  private readonly denoiser: RnnoiseDenoiser;
  private destroyed = false;
  private lastVad = 0;
  readonly frameSize: number;

  constructor(runtime: RnnoiseRuntime, options: RnnoiseProcessorOptions = {}) {
    this.denoiser = runtime.createDenoiseState();
    if (this.denoiser.frameSize <= 0) {
      this.denoiser.destroy();
      throw new Error('RNNoise reported an invalid frame size');
    }
    this.frameSize = options.frameSize ?? 960;
    if (this.frameSize % this.denoiser.frameSize !== 0) {
      this.denoiser.destroy();
      throw new Error(
        `frame size ${this.frameSize} is not a multiple of RNNoise frame size ${this.denoiser.frameSize}`,
      );
    }
  }

  get vad(): number {
    return this.lastVad;
  }

  process(frame: Float32Array): Float32Array {
    if (this.destroyed) throw new Error('RNNoise processor has been destroyed');
    if (frame.length !== this.frameSize) {
      throw new Error(`expected ${this.frameSize} samples, got ${frame.length}`);
    }
    const step = this.denoiser.frameSize;
    const output = new Float32Array(frame.length);
    for (let offset = 0; offset < frame.length; offset += step) {
      const sub = frame.slice(offset, offset + step);
      for (let i = 0; i < sub.length; i++) {
        sub[i] *= 32767;
      }
      this.lastVad = this.denoiser.processFrame(sub);
      for (let i = 0; i < sub.length; i++) {
        const v = sub[i] / 32767;
        sub[i] = v > 1 ? 1 : v < -1 ? -1 : v;
      }
      output.set(sub, offset);
    }
    // Commit only after every chunk succeeds so failures leave PCM untouched.
    frame.set(output);
    return frame;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.denoiser.destroy();
  }
}

export type RnnoiseMode = 'rnnoise' | 'native' | 'none';

/** Loads RNNoise and reports failure so the caller can fall back to native suppression. */
export async function tryCreateRnnoise(
  loader: RnnoiseLoader,
  frameSize = 960,
): Promise<{ processor: RnnoiseProcessor | null; error: Error | null }> {
  try {
    const runtime = await loader();
    const processor = new RnnoiseProcessor(runtime, { frameSize });
    return { processor, error: null };
  } catch (err) {
    return { processor: null, error: err instanceof Error ? err : new Error(String(err)) };
  }
}
