import { render, screen, waitFor } from '@testing-library/react';
import { App } from './App';

describe('App placeholder shell', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ status: 'ok', mysql: 'ok' }),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders title and reports API health', async () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: /BattleBit Remastered/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('api-health')).toHaveTextContent('正常'));
  });

  it('falls back gracefully when API is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('api-health')).toHaveTextContent('不可用'));
  });
});
