import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VoiceChannel } from '../protocol';
import { VoicePanel } from './VoicePanel';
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
import type { VoiceClientDeps } from './VoiceClient';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function makeDeps(options: { supported?: boolean; micDenied?: boolean } = {}): VoiceClientDeps & {
  transport: RecordingTransport;
  hub: VoiceLoopbackHub;
  playback: FakePlayback;
} {
  const supported = options.supported ?? true;
  const media = createFakeUserMedia();
  const capture = createFakeCapture();
  const playback = new FakePlayback();
  const codecs = createCodecSpies();
  const rnnoise = createFakeRnnoise();
  const hub = new VoiceLoopbackHub();
  const transport = new RecordingTransport(new LoopbackVoiceTransport({ hub, echo: true }));
  return {
    settingsStore: new VoiceSettingsStore(memoryStorage()),
    probeCodecs: async (bitrate) => ({
      supported,
      encoderSupported: supported,
      decoderSupported: supported,
      reason: supported ? null : '当前浏览器不支持 WebCodecs Opus 编码或解码，语音已禁用',
      config: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate },
    }),
    getUserMedia: options.micDenied
      ? () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
      : media.getUserMedia,
    audioContextFactory: () => ({}) as never,
    playback,
    createEncoder: codecs.createEncoder,
    createDecoder: codecs.createDecoder,
    rnnoiseLoader: rnnoise.loader,
    transport,
    captureFactory: capture.captureFactory,
    clock: () => 0,
    scheduleTick: () => () => undefined,
    hub,
    media,
    capture,
    codecs,
    rnnoise,
  } as VoiceClientDeps & {
    transport: RecordingTransport;
    hub: VoiceLoopbackHub;
    playback: FakePlayback;
    media: ReturnType<typeof createFakeUserMedia>;
    capture: ReturnType<typeof createFakeCapture>;
    codecs: ReturnType<typeof createCodecSpies>;
    rnnoise: ReturnType<typeof createFakeRnnoise>;
  };
}

describe('VoicePanel', () => {
  afterEach(() => {
    delete (window as unknown as { __battlebitVoice?: unknown }).__battlebitVoice;
  });

  it('shows unsupported prompt and disables voice controls when WebCodecs Opus is missing', async () => {
    const deps = makeDeps({ supported: false });
    render(<VoicePanel deps={deps} />);
    await waitFor(() =>
      expect(screen.getByTestId('voice-unsupported')).toHaveTextContent('语音已禁用'),
    );
    expect(screen.getByTestId('voice-status')).toHaveTextContent('语音已禁用');
    expect(screen.getByTestId('voice-enable')).toBeDisabled();
    expect(screen.getByTestId('voice-ptt-spatial')).toBeDisabled();
    expect(deps.getUserMedia).toBeDefined();
  });

  it('enables capture, toggles RNNoise, holds PTT keys and uses window debug API', async () => {
    const deps = makeDeps();
    render(<VoicePanel deps={deps} />);
    await waitFor(() => expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'disabled'));
    const debug = (window as unknown as { __battlebitVoice: { getDebugState: () => { lifecycle: string; rnnoiseActive: boolean; activeChannel: number | null; transmitting: boolean } } }).__battlebitVoice;
    expect(debug).toBeDefined();

    fireEvent.click(screen.getByTestId('voice-enable'));
    await waitFor(() => expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'ready'));
    expect(screen.getByTestId('voice-noise-mode')).toHaveTextContent('RNNoise');
    expect(screen.getByTestId('voice-mic-settings')).toHaveTextContent('回声消除 true');
    expect(debug.getDebugState().rnnoiseActive).toBe(true);

    fireEvent.click(screen.getByTestId('voice-rnnoise'));
    await waitFor(() => expect(debug.getDebugState().rnnoiseActive).toBe(false));
    expect(screen.getByTestId('voice-noise-mode')).toHaveTextContent('原生降噪');

    fireEvent.keyDown(window, { code: 'KeyV' });
    await waitFor(() => expect(debug.getDebugState().transmitting).toBe(true));
    expect(debug.getDebugState().activeChannel).toBe(VoiceChannel.Spatial);
    fireEvent.keyUp(window, { code: 'KeyV' });
    await waitFor(() => expect(debug.getDebugState().transmitting).toBe(false));

    fireEvent.mouseDown(screen.getByTestId('voice-ptt-squad'));
    await waitFor(() => expect(debug.getDebugState().activeChannel).toBe(VoiceChannel.Squad));
    fireEvent.mouseUp(screen.getByTestId('voice-ptt-squad'));
    await waitFor(() => expect(debug.getDebugState().transmitting).toBe(false));

    // PTT key rebinding via capture button.
    fireEvent.click(screen.getByTestId('voice-set-spatial-key'));
    fireEvent.keyDown(window, { code: 'KeyT' });
    await waitFor(() => expect(screen.getByTestId('voice-set-spatial-key')).toHaveTextContent('改空间键（T）'));

    expect(screen.getByTestId('voice-stats')).toHaveTextContent('说话者 0');
  });

  it('shows listen-only notice when microphone permission is denied', async () => {
    const deps = makeDeps({ micDenied: true });
    render(<VoicePanel deps={deps} />);
    await waitFor(() => expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'disabled'));
    fireEvent.click(screen.getByTestId('voice-enable'));
    await waitFor(() => expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'listening-only'));
    expect(screen.getByTestId('voice-status')).toHaveTextContent('仅能收听语音');
    expect(screen.getByTestId('voice-ptt-spatial')).toBeDisabled();
  });
});
