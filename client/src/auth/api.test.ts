import {
  AUTH_SESSION_HINT_KEY,
  login,
  logout,
  refreshSession,
  setAccessToken,
  setSessionHint,
} from './api';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('auth refresh hint (E4 anonymous 401 noise)', () => {
  beforeEach(() => {
    setAccessToken(null);
    setSessionHint(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips POST /api/auth/refresh entirely on an anonymous first visit', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(refreshSession()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('dedupes concurrent refreshes and clears the hint on expected 401', async () => {
    setSessionHint(true);
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'unauthorized' }, 401));
    vi.stubGlobal('fetch', fetchMock);
    const [a, b] = await Promise.all([refreshSession(), refreshSession()]);
    expect(a).toBeNull();
    expect(b).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(AUTH_SESSION_HINT_KEY)).toBeNull();
    // After the hint is cleared a subsequent anonymous call stays silent.
    await refreshSession();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('records the session hint on login and clears it on logout', async () => {
    const user = { id: '1', nickname: 'N', preferredClass: '' };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/login') {
        return jsonResponse({ accessToken: 'tok', tokenType: 'Bearer', expiresIn: 900, user });
      }
      if (url === '/api/auth/logout') return jsonResponse({ ok: true });
      return jsonResponse({ error: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    await login('u', 'p');
    expect(localStorage.getItem(AUTH_SESSION_HINT_KEY)).toBe('1');
    await logout();
    expect(localStorage.getItem(AUTH_SESSION_HINT_KEY)).toBeNull();
  });
});
