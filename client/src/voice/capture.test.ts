import { startAudioCapture } from './capture';

interface FakeNode {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function node(): FakeNode {
  return { connect: vi.fn(), disconnect: vi.fn() };
}

function fakeAudioContext(options: { worklet?: boolean; addModuleFails?: boolean; noScriptProcessor?: boolean } = {}) {
  const source = node();
  const destination = {};
  const processor = {
    ...node(),
    onaudioprocess: null as ((event: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null,
  };
  const addModule = vi.fn(async () => {
    if (options.addModuleFails) throw new Error('worklet load failed');
  });
  const context: Record<string, unknown> = {
    destination,
    createMediaStreamSource: vi.fn(() => source),
  };
  if (options.worklet !== false) {
    context.audioWorklet = { addModule };
  }
  if (!options.noScriptProcessor) {
    context.createScriptProcessor = vi.fn(() => processor);
  }
  return { context, source, processor, addModule };
}

describe('startAudioCapture', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads AudioWorklet, posts PCM frames to onFrame and stubs silence output', async () => {
    const created: Array<{ name: string; options: Record<string, unknown>; port: { onmessage: ((e: { data: unknown }) => void) | null }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
    class FakeAudioWorkletNode {
      port: { onmessage: ((e: { data: unknown }) => void) | null } = { onmessage: null };
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(readonly ctx: unknown, readonly name: string, readonly options: Record<string, unknown>) {
        created.push(this);
      }
    }
    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
    const fake = fakeAudioContext();
    const frames: Float32Array[] = [];
    const handle = await startAudioCapture({
      context: fake.context,
      stream: {},
      workletUrl: '/worklet.js',
      onFrame: (frame) => frames.push(frame),
    });
    expect(handle.mode).toBe('audioworklet');
    expect(fake.addModule).toHaveBeenCalledWith('/worklet.js');
    expect(created).toHaveLength(1);
    expect(created[0].name).toBe('battlebit-voice-capture');
    expect(fake.source.connect).toHaveBeenCalledWith(created[0]);
    expect(created[0].port.onmessage).not.toBeNull();
    const pcm = new Float32Array(960).fill(0.25);
    created[0].port.onmessage?.({ data: pcm });
    created[0].port.onmessage?.({ data: 'ignored' });
    expect(frames).toEqual([pcm]);
    handle.stop();
    expect(created[0].port.onmessage).toBeNull();
    expect(fake.source.disconnect).toHaveBeenCalled();
  });

  it('falls back to ScriptProcessor and chunks 960-sample frames', async () => {
    class FakeAudioWorkletNode {
      port = { onmessage: null };
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
    const fake = fakeAudioContext({ addModuleFails: true });
    const frames: Float32Array[] = [];
    const errors: Error[] = [];
    const handle = await startAudioCapture({
      context: fake.context,
      stream: {},
      workletUrl: '/worklet.js',
      onFrame: (frame) => frames.push(frame),
      onError: (err) => errors.push(err),
    });
    expect(handle.mode).toBe('scriptprocessor');
    expect(errors).toHaveLength(1);
    expect(fake.addModule).toHaveBeenCalledWith('/worklet.js');
    const input = new Float32Array(1920).fill(0.5);
    input[1919] = 0.75;
    fake.processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => input },
    });
    expect(frames).toHaveLength(2);
    expect(frames[0]).toHaveLength(960);
    expect(frames[1][959]).toBe(0.75);
    handle.stop();
    expect(fake.processor.onaudioprocess).toBeNull();
  });

  it('throws when neither AudioWorklet nor ScriptProcessor is available', async () => {
    const fake = fakeAudioContext({ noScriptProcessor: true });
    await expect(
      startAudioCapture({ context: fake.context, stream: {}, onFrame: () => undefined }),
    ).rejects.toThrow(/无法采集/);
  });
});
