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

describe('VoicePanel T40 settings, mute list and speaking indicator', () => {
  it('exposes total switch, device selection, gain/AGC, volumes, mute and speaking list', async () => {
    const originalDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: async () => [
          { kind: 'audioinput', deviceId: 'mic-1', label: '内置麦克风' },
          { kind: 'audioinput', deviceId: 'mic-2', label: 'USB 麦克风' },
          { kind: 'audiooutput', deviceId: 'speaker', label: '扬声器' },
        ],
      },
    });
    try {
      const deps = makeDeps();
      const settingsStore = (deps as unknown as { settingsStore: VoiceSettingsStore }).settingsStore;
      render(<VoicePanel deps={deps} />);
      await waitFor(() =>
        expect(screen.getByTestId('voice-input-device').querySelectorAll('option')).toHaveLength(3),
      );
      fireEvent.click(screen.getByTestId('voice-enable'));
      await waitFor(() => expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'ready'));

      fireEvent.change(screen.getByTestId('voice-input-device'), { target: { value: 'mic-2' } });
      await waitFor(() => expect(settingsStore.get().inputDeviceId).toBe('mic-2'));

      fireEvent.change(screen.getByTestId('voice-input-gain'), { target: { value: '0.5' } });
      expect(settingsStore.get().inputGain).toBe(0.5);

      fireEvent.click(screen.getByTestId('voice-agc'));
      await waitFor(() => expect(settingsStore.get().agc).toBe(false));

      fireEvent.change(screen.getByTestId('voice-master-volume'), { target: { value: '0.5' } });
      fireEvent.change(screen.getByTestId('voice-spatial-volume'), { target: { value: '0.7' } });
      fireEvent.change(screen.getByTestId('voice-squad-volume'), { target: { value: '0.9' } });
      expect(settingsStore.get()).toMatchObject({
        masterVolume: 0.5,
        spatialVolume: 0.7,
        squadVolume: 0.9,
      });

      // Receive a remote voice frame and show speaking indicator + mute row.
      const { LoopbackVoiceTransport } = await import('./transport');
      const hub = (deps as unknown as { hub: VoiceLoopbackHub }).hub;
      const remote = new LoopbackVoiceTransport({ hub, echo: false });
      const { makeVoiceFrame } = await import('./testing/fakes');
      remote.send(makeVoiceFrame({ speakerId: 7, channel: VoiceChannel.Spatial }));
      await waitFor(() => expect(screen.getByTestId('voice-speaking-7')).toHaveTextContent('玩家#7'));
      fireEvent.click(screen.getByTestId('voice-mute-7'));
      await waitFor(() => expect(settingsStore.isPlayerMuted(7)).toBe(true));
      expect(screen.getByTestId('voice-player-7')).toHaveAttribute('data-muted', 'true');

      fireEvent.click(screen.getByTestId('voice-enabled-toggle'));
      await waitFor(() => expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'disabled'));
      expect(settingsStore.get().enabled).toBe(false);
      remote.close();
    } finally {
      if (originalDevices) Object.defineProperty(navigator, 'mediaDevices', originalDevices);
      else delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    }
  });
});

describe('VoicePanel #169 PTT status, ducking, reconnect and device hints', () => {
  afterEach(() => {
    delete (window as unknown as { __battlebitVoice?: unknown }).__battlebitVoice;
    delete (window as unknown as { __battlebitAudio?: unknown }).__battlebitAudio;
  });

  it('shows PTT status, forwards voice activity to audio ducking and shows ws-fallback reconnect hint', async () => {
    const setVoiceActivity = vi.fn();
    (window as unknown as { __battlebitAudio?: { setVoiceActivity: (v: boolean) => void } }).__battlebitAudio = {
      setVoiceActivity,
    };
    const deps = makeDeps();
    render(<VoicePanel deps={deps} />);
    await waitFor(() =>
      expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'disabled'),
    );
    // Empty device list hint is shown (jsdom navigator.mediaDevices unavailable).
    expect(await screen.findByTestId('voice-no-device')).toHaveTextContent('未检测到麦克风设备');
    fireEvent.click(screen.getByTestId('voice-enable'));
    await waitFor(() =>
      expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'ready'),
    );
    fireEvent.keyDown(window, { code: 'KeyV' });
    await waitFor(() => {
      expect(screen.getByTestId('voice-ptt-status')).toHaveAttribute('data-transmitting', 'true');
    });
    expect(screen.getByTestId('voice-ptt-status')).toHaveTextContent('正在发送空间语音');
    expect(setVoiceActivity).toHaveBeenLastCalledWith(true);
    fireEvent.keyUp(window, { code: 'KeyV' });
    await waitFor(() => {
      expect(screen.getByTestId('voice-ptt-status')).toHaveAttribute('data-transmitting', 'false');
    });
    expect(setVoiceActivity).toHaveBeenLastCalledWith(false);

    // Weak network / reconnect friendly hint for WS fallback transport.
    const debug = (window as unknown as {
      __battlebitVoice: { setTransportKind: (kind: 'ws-fallback') => void };
    }).__battlebitVoice;
    debug.setTransportKind('ws-fallback');
    await waitFor(() =>
      expect(screen.getByTestId('voice-reconnect-hint')).toHaveTextContent('WebSocket 回退'),
    );
  });

  it('shows listen-only state and clear mic denial alert when permission is denied', async () => {
    const deps = makeDeps({ micDenied: true });
    render(<VoicePanel deps={deps} />);
    await waitFor(() =>
      expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'disabled'),
    );
    fireEvent.click(screen.getByTestId('voice-enable'));
    await waitFor(() =>
      expect(screen.getByTestId('voice-status')).toHaveAttribute('data-lifecycle', 'listening-only'),
    );
    expect(screen.getByTestId('voice-status')).toHaveTextContent('仅能收听语音');
    expect(screen.getByTestId('voice-no-device')).toBeInTheDocument();
  });
});
