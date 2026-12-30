import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';
import { ONBOARDING_STORAGE_KEY, reloadOnboardingStoreForTests } from './onboarding-model';

const fakeState = vi.hoisted(() => ({
  instances: [] as Array<{
    options: { roomId?: string; token?: string; loadout?: unknown };
    debug: Record<string, unknown>;
    disconnected: boolean;
    inputBlockedCalls: boolean[];
  }>,
  connectDeferred: false,
  resolvers: [] as Array<() => void>,
}));

function makeFakeDebug(options: { roomId?: string }) {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 100,
    lastProcessedSeq: 5,
    nextSeq: 6,
    pendingInputs: 1,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 20,
    entities: 2,
    corrections: 0,
    lastCorrection: 0,
    combat: {
      recoilPitch: 0,
      recoilYaw: 0,
      muzzleFlash: 0,
      hitMarker: 0,
      hitHeadshot: false,
      hitKilled: false,
      damageFlash: 0,
      tracers: [],
      decalCapacity: 32,
      decalActive: 0,
      decalSpawned: 0,
      decalReuses: 0,
      hud: {
        health: 100,
        armor: 100,
        dead: false,
        ammo: 30,
        reserve: 120,
        weaponNumericId: 1,
        reloading: false,
        switching: false,
        ads: false,
        kills: 0,
        deaths: 0,
      },
    },
    match: null,
    loadout: {
      playerId: 1,
      classId: 'assault',
      maxHealth: 100,
      maxArmor: 100,
      bandages: 6,
      isCaptain: true,
      applied: true,
      accepted: true,
      reason: '',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      attachments: '',
      effectiveStats: '',
    },
    feed: [],
    medical: null,
    squad: null,
    beacons: null,
    markers: null,
    roomId: options.roomId || 'room-quick',
    mapId: 'training-400m',
    queued: false,
    queuePosition: 0,
  };
}

vi.mock('../net/game-client', () => {
  class FakeGameSession {
    options: { roomId?: string; token?: string; loadout?: unknown };
    debug: Record<string, unknown>;
    disconnected = false;
    inputBlockedCalls: boolean[] = [];
    constructor(options: { roomId?: string; token?: string; loadout?: unknown }) {
      this.options = options;
      this.debug = makeFakeDebug(options);
      fakeState.instances.push(this);
    }
    connect() {
      if (fakeState.connectDeferred) {
        return new Promise<void>((resolve) => {
          fakeState.resolvers.push(resolve);
        });
      }
      return Promise.resolve();
    }
    disconnect() {
      this.disconnected = true;
      (this.debug as { status: string }).status = 'closed';
    }
    getDebug() {
      return { ...this.debug };
    }
    getRoomMapId() {
      return 'training-400m';
    }
    getPlayerId() {
      return 1;
    }
    onPlayerIdChange() {
      return () => {};
    }
    createVoiceGatewayLink() {
      return {
        sendFrameBytes: () => false,
        onVoiceFrame: () => () => {},
        isOpen: () => false,
        kind: () => 'ws-fallback',
      };
    }
    sendLoadout() {
      return true;
    }
    setInputBlocked(blocked: boolean) {
      this.inputBlockedCalls.push(blocked);
    }
    requestRespawn() {}
    sendSquadRequest() {}
    sendBeaconRequest() {}
    sendMedicalRequest() {}
    sendChat() {
      return true;
    }
    placeMarker() {
      return true;
    }
    deleteMarker() {
      return true;
    }
  }
  return { GameSession: FakeGameSession };
});

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

type FetchCall = { url: string; init?: RequestInit };

function stubAuthenticatedFetch(calls: FetchCall[] = []) {
  localStorage.setItem('battlebit.auth.hasSession', '1');
  const user = { id: '1', nickname: 'NickOne', preferredClass: '' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === '/api/health') return jsonResponse({ status: 'ok', mysql: 'ok' });
      if (url === '/api/auth/refresh') {
        return jsonResponse({ accessToken: 'tok', tokenType: 'Bearer', expiresIn: 900, user });
      }
      if (url === '/api/me') return jsonResponse(user);
      if (url === '/api/me/identities') {
        return jsonResponse({
          identities: [{ provider: 'local', hasPassword: true }],
        });
      }
      if (url === '/api/servers') {
        return jsonResponse({
          servers: [
            {
              id: 'room-1',
              map: 'training-400m',
              mode: 'conquest',
              players: 1,
              maxPlayers: 32,
              status: 'open',
              queue: 0,
            },
          ],
        });
      }
      if (url.startsWith('/api/stats/')) {
        return jsonResponse({
          userId: '1',
          nickname: 'NickOne',
          summary: {
            matches: 0,
            wins: 0,
            losses: 0,
            draws: 0,
            winRate: 0,
            kills: 0,
            deaths: 0,
            kd: 0,
            score: 0,
            captures: 0,
          },
          recentMatches: [],
        });
      }
      if (url === '/api/auth/logout') return jsonResponse({ ok: true });
      return jsonResponse({ error: 'not found' }, 404);
    }),
  );
}

describe('App lobby shell', () => {
  beforeEach(() => {
    fakeState.instances = [];
    fakeState.connectDeferred = false;
    fakeState.resolvers = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders title and reports API health', async () => {
    stubAuthenticatedFetch();
    render(<App />);
    expect(screen.getByRole('heading', { name: /BattleBit Remastered/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('api-health')).toHaveTextContent('正常'));
    expect(screen.queryByText(/后续里程碑接入/)).not.toBeInTheDocument();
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

  it('registers, logs in with Bearer token, and logs out from the settings modal', async () => {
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
        if (url === '/api/me/identities') return jsonResponse({ identities: [] });
        if (url === '/api/servers') return jsonResponse({ servers: [] });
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

    // 账号/绑定/密码/退出登录收纳在设置弹窗内。
    expect(screen.getByTestId('settings-backdrop')).toHaveAttribute('hidden');
    fireEvent.click(screen.getByTestId('open-settings'));
    expect(screen.getByTestId('settings-backdrop')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('settings-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('logout-button'));
    await waitFor(() => expect(screen.getByTestId('tab-login')).toBeInTheDocument());
    const logoutCall = calls.find((c) => c.url === '/api/auth/logout');
    expect(logoutCall?.init?.method).toBe('POST');
  });

  it('restores a session by refreshing on mount', async () => {
    localStorage.setItem('battlebit.auth.hasSession', '1');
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
        if (url === '/api/me/identities') return jsonResponse({ identities: [] });
        if (url === '/api/servers') return jsonResponse({ servers: [] });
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

describe('App lobby IA, single join flow and scene state', () => {
  beforeEach(() => {
    fakeState.instances = [];
    fakeState.connectDeferred = false;
    fakeState.resolvers = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('prioritizes start-game, keeps settings/account in modal tabs, and closes on Escape', async () => {
    stubAuthenticatedFetch();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('profile-nickname')).toHaveTextContent('NickOne'));

    expect(screen.getByTestId('start-game')).toBeInTheDocument();
    expect(screen.getByTestId('net-connect')).toHaveTextContent('快速加入');
    expect(screen.getByTestId('servers-panel')).toBeInTheDocument();
    expect(screen.getByTestId('lobby-loadout')).toBeInTheDocument();
    expect(screen.getByTestId('lobby-loadout-summary')).toBeInTheDocument();
    expect(screen.queryByTestId('loadout-panel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('lobby-loadout-open'));
    expect(screen.getByTestId('loadout-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('loadout-modal-close'));
    expect(screen.queryByTestId('loadout-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('settings-backdrop')).toHaveAttribute('hidden');
    expect(screen.getByTestId('account-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('world-debug')).not.toBeInTheDocument();
    expect(screen.queryByTestId('battle-hud')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('open-settings'));
    await waitFor(() => expect(screen.getByTestId('identity-github')).toBeInTheDocument());
    expect(screen.getByTestId('account-settings')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('settings-tab-game'));
    expect(screen.getByTestId('settings-game')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-tab-stats'));
    await waitFor(() => expect(screen.getByTestId('stats-panel')).toBeInTheDocument());

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('settings-backdrop')).toHaveAttribute('hidden');
  });

  it('joins with a single GameSession, auto-enters first person state and hides lobby/debug by default', async () => {
    stubAuthenticatedFetch();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('net-connect')).toBeInTheDocument());

    // 调试面板默认隐藏（仅 ?debug=1 / F3 显式开启）
    expect(screen.getByTestId('net-panel')).toHaveAttribute('hidden');

    fireEvent.click(screen.getByTestId('net-connect'));
    await waitFor(() => expect(screen.getByTestId('battle-hud')).toBeInTheDocument());
    expect(fakeState.instances).toHaveLength(1);
    expect(fakeState.instances[0].options.roomId).toBe('');
    expect(screen.queryByTestId('lobby-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('world-debug')).not.toBeInTheDocument();
    expect(screen.getByTestId('join-joined')).toHaveTextContent('房间 room-quick');
    expect(screen.getByTestId('game-topbar')).toBeInTheDocument();
    // #207：默认只保留核心 HUD，左右面板与通讯收起，保留边缘入口。
    expect(screen.queryByTestId('hud-side-left')).not.toBeInTheDocument();
    expect(screen.getByTestId('hud-panels-edge-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('hud-panels-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('pointer-lock-hint')).toHaveTextContent('按 Esc');

    // F3 显式开启调试面板
    fireEvent.keyDown(window, { key: 'F3' });
    expect(screen.getByTestId('net-panel')).not.toHaveAttribute('hidden');
    fireEvent.keyDown(window, { key: 'F3' });
    expect(screen.getByTestId('net-panel')).toHaveAttribute('hidden');

    // 局内菜单可打开配装与设置，离开房间回大厅
    fireEvent.click(screen.getByTestId('game-menu-button'));
    expect(screen.getByTestId('game-menu')).toBeInTheDocument();
    expect(screen.getByTestId('loadout-panel')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('game-menu')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('game-menu-button'));
    fireEvent.click(screen.getByTestId('net-disconnect'));
    await waitFor(() => expect(screen.getByTestId('lobby-panel')).toBeInTheDocument());
    expect(fakeState.instances[0].disconnected).toBe(true);
    expect(screen.queryByTestId('battle-hud')).not.toBeInTheDocument();
    expect(screen.queryByTestId('game-menu')).not.toBeInTheDocument();
  });

  it('shows queued state and lets the player cancel without opening a second connection', async () => {
    fakeState.connectDeferred = true;
    stubAuthenticatedFetch();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('net-connect')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('net-connect'));
    await waitFor(() => expect(fakeState.instances).toHaveLength(1));
    expect(screen.getByTestId('net-connect')).toBeDisabled();
    // 重复点击不会创建第二个并发连接（生产单账号单会话约束）
    fireEvent.click(screen.getByTestId('net-connect'));
    expect(fakeState.instances).toHaveLength(1);

    const debug = fakeState.instances[0].debug as { queued: boolean; queuePosition: number };
    debug.queued = true;
    debug.queuePosition = 2;
    await waitFor(() => expect(screen.getByTestId('join-queued')).toHaveTextContent('第 2 位'));
    expect(screen.getByTestId('leave-room')).toHaveTextContent('取消排队');

    fireEvent.click(screen.getByTestId('leave-room'));
    expect(fakeState.instances[0].disconnected).toBe(true);
    expect(screen.queryByTestId('join-status')).not.toBeInTheDocument();
  });

  it('freezes/unfreezes in-game input through SessionCommands when settings or game menu open', async () => {
    stubAuthenticatedFetch();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('net-connect')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('net-connect'));
    await waitFor(() => expect(screen.getByTestId('battle-hud')).toBeInTheDocument());
    const instance = fakeState.instances[0];
    expect(instance.inputBlockedCalls.at(-1)).toBe(false);

    fireEvent.click(screen.getByTestId('open-settings'));
    await waitFor(() => expect(screen.getByTestId('settings-backdrop')).not.toHaveAttribute('hidden'));
    expect(instance.inputBlockedCalls.at(-1)).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('settings-backdrop')).toHaveAttribute('hidden');
    expect(instance.inputBlockedCalls.at(-1)).toBe(false);

    fireEvent.click(screen.getByTestId('game-menu-button'));
    expect(screen.getByTestId('game-menu')).toBeInTheDocument();
    expect(instance.inputBlockedCalls.at(-1)).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('game-menu')).not.toBeInTheDocument();
    expect(instance.inputBlockedCalls.at(-1)).toBe(false);
  });
});


describe('App onboarding and training entry (#162)', () => {
  beforeEach(() => {
    fakeState.instances = [];
    fakeState.connectDeferred = false;
    fakeState.resolvers = [];
    localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    reloadOnboardingStoreForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lobby has a clear training entry that joins the reserved training room', async () => {
    stubAuthenticatedFetch();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('net-connect')).toBeInTheDocument());
    expect(screen.getByTestId('training-entry-hint')).toHaveTextContent('训练场');
    expect(screen.getByTestId('training-entry-hint')).toHaveTextContent('不影响正式');
    fireEvent.click(screen.getByTestId('training-enter'));
    await waitFor(() => expect(screen.getByTestId('battle-hud')).toBeInTheDocument());
    expect(fakeState.instances).toHaveLength(1);
    expect(fakeState.instances[0].options.roomId).toBe('training');
  });

  it('shows the onboarding card on first join, persists skip, replays from menu/settings/lobby', async () => {
    stubAuthenticatedFetch();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('net-connect')).toBeInTheDocument());

    // 大厅入口：选择重看后显示待生效提示，进入对局后显示任务卡。
    fireEvent.click(screen.getByTestId('lobby-onboarding-replay'));
    expect(screen.getByTestId('onboarding-replay-pending')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('net-connect'));
    await waitFor(() => expect(screen.getByTestId('onboarding-card')).toBeInTheDocument());
    expect(screen.getByTestId('onboarding-card')).toHaveAttribute('data-step', '0');
    expect(screen.queryByTestId('onboarding-replay-pending')).not.toBeInTheDocument();

    // 跳过后持久化并收起。
    fireEvent.click(screen.getByTestId('onboarding-skip'));
    expect(screen.queryByTestId('onboarding-card')).not.toBeInTheDocument();
    expect(
      JSON.parse(localStorage.getItem(ONBOARDING_STORAGE_KEY) ?? '{}'),
    ).toMatchObject({ skipped: true, completed: false });

    // 局内菜单重看：立即重新显示并重置到第 1 步。
    fireEvent.click(screen.getByTestId('game-menu-button'));
    expect(screen.getByTestId('game-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('menu-onboarding-replay'));
    expect(screen.queryByTestId('game-menu')).not.toBeInTheDocument();
    expect(screen.getByTestId('onboarding-card')).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-progress')).toHaveTextContent('第 1 / 3 步');

    // 离开后再次进房：跳过状态保留，不自动打扰。
    fireEvent.click(screen.getByTestId('game-menu-button'));
    fireEvent.click(screen.getByTestId('net-disconnect'));
    await waitFor(() => expect(screen.getByTestId('lobby-panel')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('net-connect'));
    await waitFor(() => expect(screen.getByTestId('battle-hud')).toBeInTheDocument());
    expect(screen.queryByTestId('onboarding-card')).not.toBeInTheDocument();

    // 设置「游戏设置」页重看入口：关闭弹窗并重新显示。
    fireEvent.click(screen.getByTestId('open-settings'));
    fireEvent.click(screen.getByTestId('settings-tab-game'));
    expect(screen.getByTestId('settings-onboarding-replay')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-onboarding-replay'));
    await waitFor(() => expect(screen.getByTestId('settings-backdrop')).toHaveAttribute('hidden'));
    expect(screen.getByTestId('onboarding-card')).toBeInTheDocument();
  });
});
