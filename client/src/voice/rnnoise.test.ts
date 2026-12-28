import { RnnoiseProcessor, tryCreateRnnoise } from './rnnoise';
import { createFakeRnnoise } from './testing/fakes';

describe('RnnoiseProcessor', () => {
  it('processes 960-sample frames as two 480-sample RNNoise frames with 16-bit scaling', async () => {
    const spy = createFakeRnnoise();
    const runtime = await spy.loader();
    const processor = new RnnoiseProcessor(runtime, { frameSize: 960 });
    expect(processor.frameSize).toBe(960);
    const input = new Float32Array(960).fill(0.5);
    const out = processor.process(input);
    expect(spy.processCalls).toHaveLength(2);
    expect(spy.processCalls[0]).toHaveLength(480);
    // Input was scaled into 16-bit PCM range before processing.
    expect(spy.processCalls[0][0]).toBeCloseTo(0.5 * 32767, 1);
    // Fake denoiser halves the signal; output scaled back to [-1, 1].
    expect(out[0]).toBeCloseTo(0.25, 2);
    expect(processor.vad).toBe(0.9);
    processor.destroy();
    expect(spy.destroyed).toBe(1);
  });

  it('rejects wrong frame sizes and use after destroy', async () => {
    const spy = createFakeRnnoise();
    const processor = new RnnoiseProcessor(await spy.loader(), { frameSize: 960 });
    expect(() => processor.process(new Float32Array(480))).toThrow();
    processor.destroy();
    expect(() => processor.process(new Float32Array(960))).toThrow(/destroyed/);
  });

  it('tryCreateRnnoise returns error instead of throwing on load failure', async () => {
    const result = await tryCreateRnnoise(async () => {
      throw new Error('wasm failed');
    });
    expect(result.processor).toBeNull();
    expect(result.error?.message).toBe('wasm failed');
  });

  it('tryCreateRnnoise creates processor on success', async () => {
    const spy = createFakeRnnoise();
    const result = await tryCreateRnnoise(spy.loader);
    expect(result.error).toBeNull();
    expect(result.processor).not.toBeNull();
    result.processor?.destroy();
  });
});
