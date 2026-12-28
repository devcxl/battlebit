import { VoiceChannel, decodeVoiceWsMessage } from '../protocol';
import type { CodecProbeResult } from './capabilities';
import { VoiceSettingsStore } from './settings';
import {
  createCodecSpies,
  createFakeCapture,
  createFakeRnnoise,
  createFakeUserMedia,
  FakePlayback,
  makePcm,
  makeVoiceFrame,
  RecordingTransport,
} from './testing/fakes';
import { LoopbackVoiceTransport, VoiceLoopbackHub } from './transport';
import { VoiceClient, type VoiceClientDeps, type VoiceStatus } from './VoiceClient';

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

const unsupportedProbe = (bitrate: number): CodecProbeResult => ({
  supported: false,
  encoderSupported: false,
  decoderSupported: false,
  reason: '当前浏览器不支持 WebCodecs Opus 编码或解码，语音已禁用',
  config: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate },
});

interface HarnessOptions {
  codecSupported?: boolean;
  micDenied?: boolean;
  mediaSettings?: MediaTrackSettings;
  rnnoiseFailLoad?: boolean;
  rnnoiseFailProcess?: boolean;
  rnnoiseEnabled?: boolean;
  overrides?: Partial<VoiceClientDeps>;
}

function createHarness(options: HarnessOptions = {}) {
  let now = 0;
  const settingsStore = new VoiceSettingsStore(memoryStorage());
  if (options.rnnoiseEnabled === false) settingsStore.update({ rnnoiseEnabled: false });
  const media = createFakeUserMedia(options.mediaSettings);
  const getUserMedia = vi.fn(
    options.micDenied
      ? () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
      : media.getUserMedia,
  );
  const capture = createFakeCapture();
  const playback = new FakePlayback();
  const codecs = createCodecSpies();
  const hub = new VoiceLoopbackHub();
  const loopback = new LoopbackVoiceTransport({ hub, echo: true });
  const transport = new RecordingTransport(loopback);
  const rnnoise = createFakeRnnoise({ failProcess: options.rnnoiseFailProcess });
  const probe = vi.fn(async (bitrate: number) =>
    options.codecSupported === false ? unsupportedProbe(bitrate) : supportedProbe(bitrate),
  );
  const deps: VoiceClientDeps = {
    settingsStore,
    probeCodecs: probe,
    getUserMedia,
    audioContextFactory: () => ({}) as never,
    playback,
    createEncoder: codecs.createEncoder,
    createDecoder: codecs.createDecoder,
    rnnoiseLoader: options.rnnoiseFailLoad
      ? () => Promise.reject(new Error('wasm load failed'))
      : rnnoise.loader,
    transport,
    captureFactory: capture.captureFactory,
    clock: () => now,
    scheduleTick: () => () => undefined,
    selfSpeakerId: 42,
    ...options.overrides,
  };
  const client = new VoiceClient(deps);
  return {
    client,
    settingsStore,
    media,
    getUserMedia,
    capture,
    playback,
    codecs,
    hub,
    transport,
    rnnoise,
    probe,
    get now() {
      return now;
    },
    setNow(value: number) {
      now = value;
    },
    advance(ms: number) {
      now += ms;
      return now;
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('VoiceClient capability gating', () => {
  it('disables voice and surfaces a prompt when WebCodecs Opus is missing', async () => {
    const h = createHarness({ codecSupported: false });
    const statuses: VoiceStatus[] = [];
    h.client.subscribe((s) => statuses.push(s));
    expect(await h.client.probe()).toBe(false);
    expect(h.client.getStatus()).toMatchObject({
      lifecycle: 'unsupported',
      voiceSupported: false,
      codecReason: '当前浏览器不支持 WebCodecs Opus 编码或解码，语音已禁用',
    });
    await h.client.enable();
    expect(h.getUserMedia).not.toHaveBeenCalled();
    expect(h.client.pressPTT(VoiceChannel.Spatial)).toBe(false);
    expect(h.client.getStatus().lifecycle).toBe('unsupported');
    expect(h.client.getStatus().message).toContain('语音已禁用');
    expect(statuses.length).toBeGreaterThan(0);
  });

  it('requests mic with EAC/NS/AGC mono constraints and exposes effective getSettings()', async () => {
    const h = createHarness({
      mediaSettings: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        sampleRate: 48000,
        channelCount: 1,
      },
    });
    expect(await h.client.probe()).toBe(true);
    expect(h.client.getStatus().lifecycle).toBe('disabled');
    await h.client.enable();
    const status = h.client.getStatus();
    expect(status.lifecycle).toBe('ready');
    expect(status.micPermission).toBe('granted');
    expect(status.captureMode).toBe('audioworklet');
    expect(status.micSettings).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      sampleRate: 48000,
      channelCount: 1,
    });
    expect(h.getUserMedia).toHaveBeenCalledTimes(1);
    const constraints = h.getUserMedia.mock.calls[0][0] as MediaStreamConstraints;
    expect(constraints.audio).toMatchObject({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    });
    expect(h.playback.resumeCalls).toBe(1);
  });
});

describe('VoiceClient end-to-end loopback pipeline', () => {
  it('captures -> RNNoise -> Opus encode -> transport -> decode -> playback with PTT channels', async () => {
    const h = createHarness();
    await h.client.probe();
    await h.client.enable();
    expect(h.client.getStatus()).toMatchObject({
      lifecycle: 'ready',
      rnnoiseActive: true,
      noiseSuppressionMode: 'rnnoise',
    });
    expect(h.rnnoise.loader).toBeTypeOf('function');

    expect(h.client.handleKeyDown('KeyV')).toBe(true);
    expect(h.client.getStatus()).toMatchObject({
      transmitting: true,
      activeChannel: VoiceChannel.Spatial,
    });
    h.capture.emit(makePcm(0.5));
    expect(h.rnnoise.processCalls).toHaveLength(2);
    expect(h.codecs.encoders[0].encoded).toHaveLength(1);
    expect(h.codecs.encoders[0].encoded[0].samples[0]).toBeCloseTo(0.25, 3);
    expect(h.transport.sent).toHaveLength(1);
    const firstFrame = h.transport.sent[0].frame;
    expect(firstFrame).toMatchObject({
      channel: VoiceChannel.Spatial,
      frameType: 0,
      seq: 0,
      timestamp: 0,
      speakerId: 42,
    });
    expect(Array.from(firstFrame.payload)).toHaveLength(3);

    await flushMicrotasks();
    expect(h.client.getStatus().framesReceived).toBe(1);
    expect(h.client.getStatus().speakers).toHaveLength(1);
    h.setNow(100);
    h.client.tick(100);
    expect(h.codecs.decoders[0].decoded).toHaveLength(1);
    expect(h.playback.played).toHaveLength(1);
    expect(h.playback.played[0].volume).toBe(1);
    expect(h.client.getStatus()).toMatchObject({
      framesSent: 1,
      framesReceived: 1,
      framesDecoded: 1,
      framesPlayed: 1,
    });

    // Squad channel while holding B; releasing V keeps squad active.
    expect(h.client.handleKeyDown('KeyB')).toBe(true);
    expect(h.client.getStatus().activeChannel).toBe(VoiceChannel.Squad);
    h.capture.emit(makePcm(0.5));
    expect(h.transport.sent).toHaveLength(2);
    expect(h.transport.sent[1].frame).toMatchObject({
      channel: VoiceChannel.Squad,
      seq: 1,
      timestamp: 960,
    });
    h.client.handleKeyUp('KeyV');
    expect(h.client.getStatus().transmitting).toBe(true);
    expect(h.client.getStatus().activeChannel).toBe(VoiceChannel.Squad);
    h.client.handleKeyUp('KeyB');
    expect(h.client.getStatus().transmitting).toBe(false);

    // Remappable PTT keys.
    h.client.setPTTKeys('KeyT', 'KeyY');
    expect(h.client.handleKeyDown('KeyV')).toBe(false);
    expect(h.client.handleKeyDown('KeyT')).toBe(true);
    expect(h.client.getStatus().activeChannel).toBe(VoiceChannel.Spatial);
    h.client.handleKeyUp('KeyT');
    expect(h.client.getStatus().transmitting).toBe(false);
  });

  it('does not send when PTT is not held', async () => {
    const h = createHarness();
    await h.client.enable();
    h.capture.emit(makePcm(0.5));
    expect(h.codecs.encoders[0].encoded).toHaveLength(0);
    expect(h.transport.sent).toHaveLength(0);
    expect(h.client.getStatus().framesSent).toBe(0);
  });
});

describe('VoiceClient microphone denial degradation', () => {
  it('degrades to listen-only and still decodes/plays remote frames', async () => {
    const h = createHarness({ micDenied: true });
    await h.client.enable();
    const status = h.client.getStatus();
    expect(status.lifecycle).toBe('listening-only');
    expect(status.micPermission).toBe('denied');
    expect(status.message).toContain('仅能收听语音');
    expect(status.captureMode).toBeNull();
    expect(h.client.pressPTT(VoiceChannel.Spatial)).toBe(false);
    expect(h.client.getStatus().transmitting).toBe(false);
    expect(h.codecs.encoders).toHaveLength(0);

    const remote = new LoopbackVoiceTransport({ hub: h.hub, echo: false });
    h.setNow(0);
    remote.send(makeVoiceFrame({ seq: 0, speakerId: 7, channel: VoiceChannel.Spatial, payload: Uint8Array.from([200, 1, 2]) }), 'ws-fallback');
    await flushMicrotasks();
    expect(h.client.getStatus().framesReceived).toBe(1);
    expect(h.client.getStatus().transportKind).toBe('ws-fallback');
    h.setNow(80);
    h.client.tick(80);
    expect(h.playback.played).toHaveLength(1);
    expect(h.client.getStatus().framesPlayed).toBe(1);
    remote.close();
  });
});

describe('VoiceClient RNNoise toggle and fallback', () => {
  it('toggles RNNoise off/on at runtime and persists the setting', async () => {
    const h = createHarness();
    await h.client.enable();
    expect(h.client.getStatus()).toMatchObject({
      rnnoiseEnabled: true,
      rnnoiseActive: true,
      noiseSuppressionMode: 'rnnoise',
    });
    await h.client.setRnnoiseEnabled(false);
    expect(h.client.getStatus()).toMatchObject({
      rnnoiseEnabled: false,
      rnnoiseActive: false,
      rnnoiseFailed: false,
      noiseSuppressionMode: 'native',
    });
    expect(h.rnnoise.destroyed).toBe(1);
    const callsBefore = h.rnnoise.processCalls.length;
    h.client.pressPTT(VoiceChannel.Spatial);
    h.capture.emit(makePcm(0.5));
    expect(h.rnnoise.processCalls).toHaveLength(callsBefore);
    expect(h.codecs.encoders[0].encoded[0].samples[0]).toBeCloseTo(0.5, 3);
    h.client.releasePTT();

    await h.client.setRnnoiseEnabled(true);
    expect(h.client.getStatus()).toMatchObject({ rnnoiseEnabled: true, rnnoiseActive: true });
    expect(h.settingsStore.get().rnnoiseEnabled).toBe(true);
    h.client.pressPTT(VoiceChannel.Spatial);
    h.capture.emit(makePcm(0.5));
    expect(h.rnnoise.processCalls.length).toBeGreaterThan(callsBefore);
    expect(h.codecs.encoders[0].encoded[1].samples[0]).toBeCloseTo(0.25, 3);
  });

  it('does not load RNNoise when disabled in settings', async () => {
    const loader = vi.fn();
    const h = createHarness({ rnnoiseEnabled: false, overrides: { rnnoiseLoader: loader } });
    await h.client.enable();
    expect(loader).not.toHaveBeenCalled();
    expect(h.client.getStatus()).toMatchObject({
      rnnoiseEnabled: false,
      rnnoiseActive: false,
      rnnoiseFailed: false,
      lifecycle: 'ready',
      noiseSuppressionMode: 'native',
    });
  });

  it('falls back to native noiseSuppression when RNNoise WASM fails to load', async () => {
    const h = createHarness({ rnnoiseFailLoad: true });
    await h.client.enable();
    const status = h.client.getStatus();
    expect(status.lifecycle).toBe('ready');
    expect(status.rnnoiseEnabled).toBe(true);
    expect(status.rnnoiseActive).toBe(false);
    expect(status.rnnoiseFailed).toBe(true);
    expect(status.noiseSuppressionMode).toBe('native');
    expect(status.message).toContain('回退浏览器原生降噪');
    h.client.pressPTT(VoiceChannel.Spatial);
    h.capture.emit(makePcm(0.5));
    expect(h.transport.sent).toHaveLength(1);
    expect(h.codecs.encoders[0].encoded[0].samples[0]).toBeCloseTo(0.5, 3);
  });

  it('falls back at runtime and still sends PCM when RNNoise process throws', async () => {
    const h = createHarness({ rnnoiseFailProcess: true });
    await h.client.enable();
    expect(h.client.getStatus().rnnoiseActive).toBe(true);
    h.client.pressPTT(VoiceChannel.Spatial);
    expect(() => h.capture.emit(makePcm(0.5))).not.toThrow();
    const status = h.client.getStatus();
    expect(status.rnnoiseActive).toBe(false);
    expect(status.rnnoiseFailed).toBe(true);
    expect(status.noiseSuppressionMode).toBe('native');
    expect(status.message).toContain('回退浏览器原生降噪');
    expect(status.framesSent).toBe(1);
    expect(h.codecs.encoders[0].encoded[0].samples[0]).toBeCloseTo(0.5, 3);
  });

  it('reports none when native noiseSuppression is not effective and RNNoise is off', async () => {
    const h = createHarness({
      rnnoiseEnabled: false,
      mediaSettings: { noiseSuppression: false },
    });
    await h.client.enable();
    expect(h.client.getStatus().noiseSuppressionMode).toBe('none');
  });
});

describe('VoiceClient receive jitter, concealment, mute and volume', () => {
  it('plays remote frames, conceals gaps with decay and recovers', async () => {
    const h = createHarness();
    await h.client.enable();
    const remote = new LoopbackVoiceTransport({ hub: h.hub, echo: false });
    h.setNow(0);
    remote.send(makeVoiceFrame({ seq: 0, timestamp: 0, speakerId: 7 }));
    h.setNow(20);
    remote.send(makeVoiceFrame({ seq: 1, timestamp: 960, speakerId: 7 }));
    h.setNow(40);
    remote.send(makeVoiceFrame({ seq: 3, timestamp: 2880, speakerId: 7 }));
    await flushMicrotasks();

    h.setNow(60);
    h.client.tick(60);
    expect(h.playback.played).toHaveLength(1);
    h.setNow(80);
    h.client.tick(80);
    expect(h.playback.played).toHaveLength(2);
    const normalSample = h.playback.played[0].samples[0];

    h.setNow(100);
    h.client.tick(100);
    expect(h.playback.played).toHaveLength(3);
    expect(h.playback.played[2].samples[0]).toBeCloseTo(normalSample * 0.5, 5);
    expect(h.codecs.decoders[0].decoded).toHaveLength(2);
    const speaker = h.client.getStatus().speakers[0];
    expect(speaker.stats.concealedFrames).toBe(1);
    expect(speaker.stats.targetDelayMs).toBeLessThanOrEqual(80);

    h.setNow(120);
    h.client.tick(120);
    expect(h.playback.played).toHaveLength(4);
    remote.close();
  });

  it('drops remote frames from muted players and persists mute', async () => {
    const h = createHarness();
    await h.client.enable();
    h.client.setMutedPlayer(7, true);
    expect(h.settingsStore.isPlayerMuted(7)).toBe(true);
    const remote = new LoopbackVoiceTransport({ hub: h.hub, echo: false });
    remote.send(makeVoiceFrame({ seq: 0, speakerId: 7 }));
    expect(h.client.getStatus().mutedDropped).toBe(1);
    expect(h.client.getStatus().speakers).toHaveLength(0);
    h.setNow(200);
    h.client.tick(100);
    expect(h.playback.played).toHaveLength(0);
    h.client.setMutedPlayer(7, false);
    h.setNow(0);
    remote.send(makeVoiceFrame({ seq: 1, speakerId: 7 }));
    await flushMicrotasks();
    h.setNow(100);
    h.client.tick(100);
    expect(h.playback.played).toHaveLength(1);
    remote.close();
  });

  it('applies master, spatial and squad volume settings', async () => {
    const h = createHarness();
    await h.client.enable();
    h.client.setVolumes({ masterVolume: 0.5, spatialVolume: 0.5, squadVolume: 0.25 });
    const remote = new LoopbackVoiceTransport({ hub: h.hub, echo: false });
    h.setNow(0);
    remote.send(makeVoiceFrame({ seq: 0, speakerId: 7, channel: VoiceChannel.Spatial }));
    await flushMicrotasks();
    h.setNow(100);
    h.client.tick(100);
    expect(h.playback.played[0].volume).toBeCloseTo(0.25, 5);

    h.setNow(200);
    remote.send(makeVoiceFrame({ seq: 0, speakerId: 8, channel: VoiceChannel.Squad }));
    await flushMicrotasks();
    h.setNow(300);
    h.client.tick(300);
    expect(h.playback.played[1].volume).toBeCloseTo(0.125, 5);
    remote.close();
  });
});

describe('VoiceClient lifecycle cleanup', () => {
  it('stops capture, tracks, decoder and transport on disable', async () => {
    const h = createHarness();
    await h.client.enable();
    const remote = new LoopbackVoiceTransport({ hub: h.hub, echo: false });
    remote.send(makeVoiceFrame({ seq: 0, speakerId: 7 }));
    await flushMicrotasks();
    h.setNow(100);
    h.client.tick(100);
    expect(h.codecs.decoders[0]).toBeDefined();
    h.client.pressPTT(VoiceChannel.Spatial);
    await h.client.disable();
    const status = h.client.getStatus();
    expect(status.lifecycle).toBe('disabled');
    expect(status.transmitting).toBe(false);
    expect(h.capture.stopped()).toBe(true);
    expect(h.media.stopped()).toBe(true);
    expect(h.codecs.encoders[0].closed).toBe(true);
    expect(h.codecs.decoders[0].closed).toBe(true);
    expect(h.playback.closed).toBe(true);
    expect(h.rnnoise.destroyed).toBe(1);
    remote.close();
  });
});

describe('VoiceClient T40 settings, speaking indicators and gateway transport', () => {
  it('selects input device, applies AGC/gain and persists settings', async () => {
    const h = createHarness();
    h.settingsStore.update({ inputDeviceId: 'mic-1', agc: false });
    await h.client.enable();
    const first = h.getUserMedia.mock.calls[0][0] as MediaStreamConstraints;
    expect(first.audio).toMatchObject({
      deviceId: { exact: 'mic-1' },
      autoGainControl: false,
    });

    await h.client.setInputDevice('mic-2');
    expect(h.settingsStore.get().inputDeviceId).toBe('mic-2');
    expect(h.getUserMedia).toHaveBeenCalledTimes(2);
    const second = h.getUserMedia.mock.calls[1][0] as MediaStreamConstraints;
    expect(second.audio).toMatchObject({ deviceId: { exact: 'mic-2' } });

    h.client.setInputGain(0.5);
    expect(h.settingsStore.get().inputGain).toBe(0.5);
    h.client.pressPTT(VoiceChannel.Spatial);
    h.capture.emit(makePcm(0.8));
    expect(h.codecs.encoders.at(-1)!.encoded[0].samples[0]).toBeCloseTo(0.2, 3);

    await h.client.setAgc(true);
    expect(h.settingsStore.get().agc).toBe(true);
    expect(h.getUserMedia).toHaveBeenCalledTimes(3);
    const third = h.getUserMedia.mock.calls[2][0] as MediaStreamConstraints;
    expect(third.audio).toMatchObject({ autoGainControl: true });
  });

  it('tracks active speakers and expires them after the silence timeout', async () => {
    const h = createHarness();
    await h.client.enable();
    const remote = new LoopbackVoiceTransport({ hub: h.hub, echo: false });
    h.setNow(1000);
    remote.send(makeVoiceFrame({ seq: 0, speakerId: 55, channel: VoiceChannel.Squad }));
    await flushMicrotasks();
    let status = h.client.getStatus();
    expect(status.activeSpeakers).toEqual([
      expect.objectContaining({ speakerId: 55, channel: VoiceChannel.Squad }),
    ]);
    expect(status.knownSpeakerIds).toContain(55);

    h.setNow(1000 + 999);
    expect(h.client.getStatus().activeSpeakers).toHaveLength(1);
    h.setNow(1000 + 1001);
    status = h.client.getStatus();
    expect(status.activeSpeakers).toHaveLength(0);
    expect(status.knownSpeakerIds).toContain(55);

    // Muting removes the active speaker and persists.
    h.setNow(3000);
    remote.send(makeVoiceFrame({ seq: 1, speakerId: 56 }));
    await flushMicrotasks();
    expect(h.client.getStatus().activeSpeakers.some((s) => s.speakerId === 56)).toBe(true);
    h.client.setMutedPlayer(56, true);
    expect(h.client.isPlayerMuted(56)).toBe(true);
    expect(h.client.getStatus().activeSpeakers.some((s) => s.speakerId === 56)).toBe(false);
    remote.close();
  });

  it('uses a real gateway VoiceTransport link and falls back when disconnected', async () => {
    const { GatewayVoiceTransport } = await import('./transport');
    const h = createHarness({ overrides: { transport: undefined } });
    const sentBytes: Uint8Array[] = [];
    let emitFrame: ((frame: ReturnType<typeof makeVoiceFrame>, kind: 'ws-fallback') => void) | null = null;
    let open = true;
    const link = {
      sendFrameBytes: (data: Uint8Array) => {
        sentBytes.push(data.slice());
        return open;
      },
      onVoiceFrame: (handler: (frame: ReturnType<typeof makeVoiceFrame>, kind: 'ws-fallback') => void) => {
        emitFrame = handler;
        return () => {
          emitFrame = null;
        };
      },
      isOpen: () => open,
      kind: () => 'ws-fallback' as const,
    };
    h.client.setGatewayTransport(new GatewayVoiceTransport(link));
    await h.client.enable();
    expect(h.client.getStatus().transportKind).toBe('ws-fallback');
    h.client.setSelfSpeakerId(77);
    h.client.pressPTT(VoiceChannel.Squad);
    h.capture.emit(makePcm(0.5));
    expect(sentBytes).toHaveLength(1);
    const decoded = decodeVoiceWsMessage(sentBytes[0]);
    expect(decoded).toMatchObject({ channel: VoiceChannel.Squad, speakerId: 77 });
    expect(h.transport.sent).toHaveLength(0);

    emitFrame!(makeVoiceFrame({ speakerId: 88, channel: VoiceChannel.Spatial, seq: 3 }), 'ws-fallback');
    expect(h.client.getStatus()).toMatchObject({
      framesReceived: 1,
      transportKind: 'ws-fallback',
    });
    expect(h.client.getStatus().activeSpeakers.map((s) => s.speakerId)).toContain(88);

    // Closing the gateway swaps back to the loopback transport.
    h.client.setGatewayTransport(null);
    expect(h.client.getStatus().transportKind).toBe('wt-datagram');
    h.client.setEnabled(false);
    expect(h.client.getStatus().settings.enabled).toBe(false);
    expect(h.client.getStatus().lifecycle).toBe('disabled');
    await h.client.setEnabled(true);
    expect(h.client.getStatus().lifecycle).toBe('ready');
  });
});
