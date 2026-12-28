import { probeWebCodecsOpus } from './capabilities';

function fakeCtor(handler: (config: unknown) => Promise<{ supported: boolean }>): unknown {
  const ctor = function () {};
  (ctor as unknown as { isConfigSupported: typeof handler }).isConfigSupported = handler;
  return ctor;
}

function fakeEnv(options: {
  encoder?: unknown;
  decoder?: unknown;
  encoderSupported?: boolean;
  decoderSupported?: boolean;
}): { AudioEncoder?: unknown; AudioDecoder?: unknown } {
  return {
    AudioEncoder:
      'encoder' in options
        ? options.encoder
        : fakeCtor(async () => ({ supported: options.encoderSupported ?? true })),
    AudioDecoder:
      'decoder' in options
        ? options.decoder
        : fakeCtor(async () => ({ supported: options.decoderSupported ?? true })),
  };
}

describe('probeWebCodecsOpus', () => {
  it('detects supported Opus encoder and decoder with 48kHz mono config', async () => {
    const configs: unknown[] = [];
    const env = {
      AudioEncoder: fakeCtor(async (config: unknown) => {
        configs.push(config);
        return { supported: true };
      }),
      AudioDecoder: fakeCtor(async (config: unknown) => {
        configs.push(config);
        return { supported: true };
      }),
    };
    const result = await probeWebCodecsOpus(env, 30000);
    expect(result.supported).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.config).toEqual({
      codec: 'opus',
      sampleRate: 48000,
      numberOfChannels: 1,
      bitrate: 30000,
    });
    expect(configs[0]).toMatchObject({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
  });

  it('reports missing WebCodecs APIs with a clear disable message', async () => {
    const result = await probeWebCodecsOpus({});
    expect(result.supported).toBe(false);
    expect(result.encoderSupported).toBe(false);
    expect(result.reason).toContain('语音已禁用');
  });

  it('disables voice when Opus config is unsupported or missing probes', async () => {
    const unsupported = await probeWebCodecsOpus(fakeEnv({ decoderSupported: false }));
    expect(unsupported.supported).toBe(false);
    expect(unsupported.decoderSupported).toBe(false);
    expect(unsupported.reason).toContain('WebCodecs Opus');

    const noProbe = await probeWebCodecsOpus(fakeEnv({ encoder: {}, decoder: {} }));
    expect(noProbe.supported).toBe(false);
  });

  it('turns thrown probe errors into unsupported result', async () => {
    const env = {
      AudioEncoder: fakeCtor(async () => {
        throw new Error('boom');
      }),
      AudioDecoder: fakeCtor(async () => ({ supported: true })),
    };
    const result = await probeWebCodecsOpus(env);
    expect(result.supported).toBe(false);
    expect(result.reason).toContain('boom');
  });
});
