import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AudioControls } from './AudioControls';
import { FakeAudioContext } from './fake-context';

class TestAudioContext extends FakeAudioContext {
  constructor() {
    super();
  }
}

describe('AudioControls lazy audio loading', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not fetch WAV assets before the first unlock gesture', async () => {
    vi.stubGlobal('AudioContext', TestAudioContext);
    const wavFetches: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      wavFetches.push(url);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(8),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<AudioControls />);
    await screen.findByTestId('audio-panel');
    // Let effects settle; no audio assets should be requested on mount.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wavFetches).toHaveLength(0);
    expect(screen.getByTestId('audio-status')).toHaveTextContent('关键音 0/5');

    fireEvent.click(screen.getByTestId('audio-unlock'));
    await waitFor(() => expect(wavFetches.length).toBeGreaterThan(0));
    expect(wavFetches.some((url) => url.includes('weapon_fire_rifle'))).toBe(true);
  });
});

describe('AudioControls runtime mixer controls (#169)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    try {
      localStorage.clear();
    } catch {
      // ignore
    }
  });

  it('persists bus sliders with gain²→dB mapping and restores after remount', async () => {
    vi.stubGlobal('AudioContext', TestAudioContext);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) })),
    );
    try {
      localStorage.clear();
    } catch {
      // ignore
    }
    const { unmount } = render(<AudioControls />);
    await screen.findByTestId('audio-panel');
    const sfx = screen.getByTestId('audio-bus-sfx') as HTMLInputElement;
    const master = screen.getByTestId('audio-master-volume') as HTMLInputElement;
    fireEvent.change(sfx, { target: { value: '0.5' } });
    fireEvent.change(master, { target: { value: '0.8' } });
    fireEvent.change(screen.getByTestId('audio-bus-voice'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('audio-mute'));
    const stored = JSON.parse(localStorage.getItem('battlebit.audio.settings.v1') ?? '{}');
    expect(stored).toMatchObject({ master: 0.8, sfx: 0.5, voice: 0, muted: true });
    expect(screen.getByTestId('audio-bus-sfx-value')).toHaveTextContent('50%');
    // 50% slider = 0.25 linear = -12.0 dB
    expect(screen.getByTestId('audio-bus-sfx-value').parentElement?.textContent).toContain('-12.0 dB');
    expect(screen.getByTestId('audio-bus-voice-value').parentElement?.textContent).toContain('静音');
    unmount();

    render(<AudioControls />);
    await screen.findByTestId('audio-panel');
    expect(screen.getByTestId('audio-bus-sfx')).toHaveValue('0.5');
    expect(screen.getByTestId('audio-master-volume')).toHaveValue('0.8');
    expect(screen.getByTestId('audio-bus-voice')).toHaveValue('0');
    expect(screen.getByTestId('audio-mute')).toBeChecked();
  });

  it('shows a clear degradation alert when Web Audio is unavailable', async () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    render(<AudioControls />);
    await screen.findByTestId('audio-panel');
    expect(screen.queryByTestId('audio-degraded')).toBeNull();
    fireEvent.click(screen.getByTestId('audio-unlock'));
    await waitFor(() =>
      expect(screen.getByTestId('audio-degraded')).toHaveTextContent('Web Audio 不可用'),
    );
    expect(screen.getByTestId('audio-degraded')).toHaveTextContent('降级');
    expect(screen.getByTestId('audio-unlock')).toBeEnabled();
  });

  it('exposes runtime ducking/feedback/listener/peak debug API', async () => {
    vi.stubGlobal('AudioContext', TestAudioContext);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) })),
    );
    render(<AudioControls />);
    await screen.findByTestId('audio-panel');
    const api = (window as unknown as {
      __battlebitAudio: {
        getDebugState: () => {
          voiceDucking: boolean;
          feedbackScale: number;
          busVolumes: { sfx: number };
          analyserAvailable: boolean;
        };
        unlock: () => Promise<boolean>;
        setVoiceActivity: (active: boolean) => void;
        setFeedbackIntensity: (patch: { reducedMotion?: boolean; shakeIntensity?: number }) => void;
        setListener: (pos: { x: number; y: number; z: number }, yaw?: number) => void;
        sampleMasterPeak: () => number | null;
        setBusVolume: (bus: string, volume: number) => void;
        playEvent?: (key: string) => boolean;
      };
    }).__battlebitAudio;
    expect(api).toBeDefined();
    await api.unlock();
    api.setVoiceActivity(true);
    expect(api.getDebugState().voiceDucking).toBe(true);
    api.setVoiceActivity(false);
    expect(api.getDebugState().voiceDucking).toBe(false);
    api.setFeedbackIntensity({ reducedMotion: true, shakeIntensity: 0 });
    expect(api.getDebugState().feedbackScale).toBeLessThan(1);
    api.setListener({ x: 1, y: 2, z: 3 }, 0.5);
    api.setBusVolume('sfx', 0.5);
    expect(api.getDebugState().busVolumes.sfx).toBe(0.5);
    expect(api.sampleMasterPeak()).toBeNull();
    expect(api.getDebugState().analyserAvailable).toBe(false);
  });
});
