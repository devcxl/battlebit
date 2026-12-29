import type { CodecProbeResult } from './capabilities';
import { VoiceSettingsStore } from './settings';
import {
  createCodecSpies,
  createFakeCapture,
  createFakeRnnoise,
  createFakeUserMedia,
  FakePlayback,
  RecordingTransport,
} from './testing/fakes';
import { LoopbackVoiceTransport, VoiceLoopbackHub } from './transport';
import { VoiceClient, type VoiceClientDeps } from './VoiceClient';
import {
  getVoiceOutputBusGain,
  registerVoiceClient,
  setVoiceOutputBusGain,
  unregisterVoiceClient,
} from './gateway-bridge';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const supportedProbe = (bitrate: number): CodecProbeResult => ({
  supported: true,
  encoderSupported: true,
  decoderSupported: true,
  reason: null,
  config: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate },
});

function createClient(injected = true) {
  const media = createFakeUserMedia();
  const capture = createFakeCapture();
  const playback = new FakePlayback();
  const codecs = createCodecSpies();
  const rnnoise = createFakeRnnoise();
  const hub = new VoiceLoopbackHub();
  const transport = new RecordingTransport(new LoopbackVoiceTransport({ hub, echo: true }));
  const client = new VoiceClient({
    settingsStore: new VoiceSettingsStore(memoryStorage()),
    probeCodecs: async (bitrate) => supportedProbe(bitrate),
    getUserMedia: media.getUserMedia,
    audioContextFactory: () => ({}) as never,
    playback,
    createEncoder: codecs.createEncoder,
    createDecoder: codecs.createDecoder,
    rnnoiseLoader: rnnoise.loader,
    ...(injected ? { transport } : {}),
    captureFactory: capture.captureFactory,
    clock: () => 0,
    scheduleTick: () => () => undefined,
  } satisfies VoiceClientDeps);
  return { client, playback };
}

describe('voice output bus integration and transport notices (#169)', () => {
  it('multiplies voice playback volume by the shared mixer Voice bus gain', async () => {
    const { client, playback } = createClient();
    await client.enable();
    expect(client.getStatus().lifecycle).toBe('ready');
    expect(playback.masterVolume).toBe(1);

    client.setVolumes({ masterVolume: 0.5 });
    expect(playback.masterVolume).toBeCloseTo(0.5, 6);
    client.setOutputGain(0.5);
    expect(client.getOutputGain()).toBeCloseTo(0.5, 6);
    expect(playback.masterVolume).toBeCloseTo(0.25, 6);
    client.setVolumes({ masterVolume: 0.4 });
    expect(playback.masterVolume).toBeCloseTo(0.2, 6);
    client.setOutputGain(0);
    expect(playback.masterVolume).toBe(0);
    await client.dispose();
  });

  it('applies mixer Voice bus gain through the voice bridge and keeps current gain on register', () => {
    const { client } = createClient();
    const gainSpy = vi.spyOn(client, 'setOutputGain');
    setVoiceOutputBusGain(0.36);
    expect(getVoiceOutputBusGain()).toBeCloseTo(0.36, 6);
    registerVoiceClient(client);
    expect(gainSpy).toHaveBeenCalledWith(0.36);
    setVoiceOutputBusGain(0.25);
    expect(gainSpy).toHaveBeenLastCalledWith(0.25);
    unregisterVoiceClient(client);
    setVoiceOutputBusGain(1);
  });

  it('surfaces friendly reconnect/fallback transport notices', () => {
    const { client } = createClient(false);
    expect(client.getStatus().transportNotice ?? null).toBeNull();
    const fakeTransport = {
      send: () => undefined,
      onFrame: () => () => undefined,
      close: () => undefined,
      getKind: () => 'ws-fallback' as const,
    };
    client.setGatewayTransport(fakeTransport);
    expect(client.getStatus().transportNotice).toContain('WebSocket 回退');
    client.setGatewayTransport(null);
    expect(client.getStatus().transportNotice).toContain('语音链路已断开');
    expect(client.getStatus().transportNotice).toContain('自动恢复');
  });
});
