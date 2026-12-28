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
