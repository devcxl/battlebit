import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

type FetchCall = { url: string; init?: RequestInit };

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

describe('App local auth UI', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers, logs in with Bearer token, and logs out', async () => {
    const calls: FetchCall[] = [];
    const user = { id: '1', nickname: 'NickOne', preferredClass: '' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url === '/api/health') return jsonResponse({ status: 'ok', mysql: 'ok' });
        if (url === '/api/auth/refresh') return jsonResponse({ error: 'invalid credentials' }, 401);
        if (url === '/api/auth/register') return jsonResponse({ user }, 201);
        if (url === '/api/auth/login') {
          return jsonResponse({ accessToken: 'tok', tokenType: 'Bearer', expiresIn: 900, user });
        }
        if (url === '/api/me') return jsonResponse(user);
        if (url === '/api/auth/logout') return jsonResponse({ ok: true });
        return jsonResponse({ error: 'not found' }, 404);
      }),
    );

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('tab-register')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('tab-register'));
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'Player_01' } });
    fireEvent.change(screen.getByLabelText('昵称'), { target: { value: 'NickOne' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'Passw0rd123' } });
    fireEvent.click(screen.getByTestId('auth-submit'));

    await waitFor(() => expect(screen.getByTestId('auth-notice')).toHaveTextContent('注册成功'));
    expect(screen.getByTestId('tab-login')).toHaveAttribute('aria-selected', 'true');

    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'Player_01' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'Passw0rd123' } });
    fireEvent.click(screen.getByTestId('auth-submit'));

    await waitFor(() => expect(screen.getByTestId('profile-nickname')).toHaveTextContent('NickOne'));
    const meCall = calls.find((c) => c.url === '/api/me');
    expect(meCall).toBeTruthy();
    expect((meCall?.init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    const loginCall = calls.find((c) => c.url === '/api/auth/login');
    expect(loginCall?.init?.credentials).toBe('include');

    fireEvent.click(screen.getByTestId('logout-button'));
    await waitFor(() => expect(screen.getByTestId('tab-login')).toBeInTheDocument());
    const logoutCall = calls.find((c) => c.url === '/api/auth/logout');
    expect(logoutCall?.init?.method).toBe('POST');
  });

  it('restores a session by refreshing on mount', async () => {
    const calls: FetchCall[] = [];
    const user = { id: '2', nickname: 'Restored', preferredClass: 'Medic' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url === '/api/health') return jsonResponse({ status: 'ok', mysql: 'ok' });
        if (url === '/api/auth/refresh') {
          return jsonResponse({ accessToken: 'tok2', tokenType: 'Bearer', expiresIn: 900, user });
        }
        if (url === '/api/me') return jsonResponse(user);
        return jsonResponse({ error: 'not found' }, 404);
      }),
    );

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('profile-nickname')).toHaveTextContent('Restored'));
    const refreshCall = calls.find((c) => c.url === '/api/auth/refresh');
    expect(refreshCall?.init?.method).toBe('POST');
    const meCall = calls.find((c) => c.url === '/api/me');
    expect((meCall?.init?.headers as Record<string, string>).Authorization).toBe('Bearer tok2');
  });

  it('shows the unified server error for invalid credentials', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/health') return jsonResponse({ status: 'ok', mysql: 'ok' });
        if (url === '/api/auth/refresh') return jsonResponse({ error: 'invalid credentials' }, 401);
        if (url === '/api/auth/login') return jsonResponse({ error: 'invalid credentials' }, 401);
        return jsonResponse({ error: 'not found' }, 404);
      }),
    );

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('tab-login')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'Player_01' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'WrongPass123' } });
    fireEvent.click(screen.getByTestId('auth-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('auth-error')).toHaveTextContent('invalid credentials'),
    );
  });
});
