import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  WorldRenderer,
  createInitialWorldUiState,
  type WorldUiState,
} from '../render/world-renderer';
import {
  AVAILABLE_MAPS,
  DEFAULT_MAP_ID,
  buildWorldHref,
  getMapDefinition,
  loadMapSourceOrderById,
  loadWorldPackageById,
  parseWorldQuery,
} from '../render/map-registry';
import { GameSession } from '../net/game-client';
import { parseDebugQuery } from '../render/debug-overlay';
import { DebugOverlayControls } from './DebugOverlayControls';
import { CommandBus } from '../state/command-bus';
import { WorldStore } from '../state/world-store';
import { useWorldStore } from '../state/use-world-store';
import { NetPanel } from './NetPanel';
import { ServersPanel } from './ServersPanel';
import { LoadoutPanel } from './LoadoutPanel';
import { RoomView } from './RoomView';
import { SettingsModal, type SettingsTab } from './SettingsModal';
import { useThrottledSessionDebug } from './use-throttled-debug';
import { GatewayVoiceTransport } from '../voice/transport';
import { setGatewayVoiceTransport, setLocalVoicePlayerId } from '../voice/gateway-bridge';
import { defaultLoadoutForClass, loadSavedLoadout } from '../classes/loadout';
import {
  beginOAuthBind,
  changePassword,
  errorText,
  exchangeOAuthCode,
  fetchIdentities,
  fetchMe,
  getAccessToken,
  login,
  logout,
  oauthErrorText,
  refreshSession,
  register,
  resetPasswordWithOAuth,
  setAccessToken,
  unlinkOAuth,
  type IdentityInfo,
  type User,
} from '../auth/api';
import { ModelPreviewPanel } from './ModelPreviewPanel';

type HealthState = 'checking' | 'ok' | 'unavailable';
type AuthState =
  | { status: 'checking' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: User };
type AuthMode = 'login' | 'register';
export type JoinPhase = 'idle' | 'connecting' | 'queued' | 'joined' | 'error';
export interface JoinUiState {
  phase: JoinPhase;
  roomLabel?: string;
  queuePosition?: number;
  message?: string;
}

function callbackRedirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

function oauthCallbackParams(): { isCallback: boolean; code: string | null; error: string | null; bound: boolean } {
  if (typeof window === 'undefined') {
    return { isCallback: false, code: null, error: null, bound: false };
  }
  const isCallback = window.location.pathname === '/auth/callback';
  if (!isCallback) return { isCallback: false, code: null, error: null, bound: false };
  const params = new URLSearchParams(window.location.search);
  return {
    isCallback: true,
    code: params.get('code'),
    error: params.get('error'),
    bound: params.get('oauth') === 'bound',
  };
}

export function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<WorldRenderer | null>(null);
  const storeRef = useRef<WorldStore<WorldUiState> | null>(null);
  const busRef = useRef<CommandBus | null>(null);
  const activeSessionRef = useRef<GameSession | null>(null);
  const voiceUnsubRef = useRef<(() => void) | null>(null);
  const joiningRef = useRef(false);
  const joinedRef = useRef(false);
  const wantFirstPersonRef = useRef(false);
  const initialQueryRef = useRef<ReturnType<typeof parseWorldQuery> | null>(null);
  const initialDebugRef = useRef<boolean | null>(null);
  if (!initialQueryRef.current) {
    initialQueryRef.current = parseWorldQuery(
      typeof window === 'undefined' ? '' : window.location.search,
    );
  }
  if (initialDebugRef.current === null) {
    initialDebugRef.current =
      typeof window !== 'undefined' && parseDebugQuery(window.location.search).enabled;
  }
  const [renderMapId, setRenderMapId] = useState(initialQueryRef.current.mapId);
  if (!storeRef.current) {
    storeRef.current = new WorldStore<WorldUiState>(createInitialWorldUiState());
  }
  if (!busRef.current) {
    busRef.current = new CommandBus();
  }
  const store = storeRef.current;
  const bus = busRef.current;
  const world = useWorldStore(store);
  const [health, setHealth] = useState<HealthState>('checking');
  const [auth, setAuth] = useState<AuthState>({ status: 'checking' });
  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [identities, setIdentities] = useState<IdentityInfo[]>([]);
  const [identitiesLoading, setIdentitiesLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');

  const [debugVisible, setDebugVisible] = useState(Boolean(initialDebugRef.current));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('account');

  const [session, setSession] = useState<GameSession | null>(null);
  const [joined, setJoined] = useState(false);
  const [joinedRoomId, setJoinedRoomId] = useState('');
  const [joinState, setJoinState] = useState<JoinUiState>({ phase: 'idle' });
  const [hudVisible, setHudVisible] = useState(true);
  const [gameMenuOpen, setGameMenuOpen] = useState(false);

  const debug = useThrottledSessionDebug(session, Boolean(session));

  const authRef = useRef<AuthState>(auth);
  authRef.current = auth;
  const openSettings = useCallback((tab: SettingsTab) => {
    setSettingsTab(!authRef.current && tab === 'account' ? 'audio' : tab);
    setSettingsOpen(true);
  }, []);

  const teardownVoice = useCallback(() => {
    voiceUnsubRef.current?.();
    voiceUnsubRef.current = null;
    setGatewayVoiceTransport(null);
    setLocalVoicePlayerId(0);
  }, []);

  const setupVoice = useCallback((next: GameSession) => {
    teardownVoice();
    setGatewayVoiceTransport(new GatewayVoiceTransport(next.createVoiceGatewayLink()));
    voiceUnsubRef.current = next.onPlayerIdChange((id) => setLocalVoicePlayerId(id));
  }, [teardownVoice]);

  const cleanupSession = useCallback(
    (restoreLobbyMap: boolean) => {
      joiningRef.current = false;
      teardownVoice();
      const current = activeSessionRef.current;
      activeSessionRef.current = null;
      setSession(null);
      if (current) current.disconnect();
      rendererRef.current?.attachSession(null);
      wantFirstPersonRef.current = false;
      joinedRef.current = false;
      setJoined(false);
      setJoinedRoomId('');
      setGameMenuOpen(false);
      setHudVisible(true);
      setJoinState({ phase: 'idle' });
      if (restoreLobbyMap) {
        rendererRef.current?.setFirstPerson(false);
        bus.execute('camera.setPreset', 'overview');
        setRenderMapId((currentMap) => {
          const preselected = initialQueryRef.current?.mapId ?? DEFAULT_MAP_ID;
          return currentMap === preselected ? currentMap : preselected;
        });
      }
    },
    [bus, teardownVoice],
  );

  const joinRoom = useCallback(
    async (roomId: string) => {
      if (joiningRef.current) return;
      joiningRef.current = true;
      if (activeSessionRef.current) {
        cleanupSession(false);
        joiningRef.current = true;
      }
      setJoinState({ phase: 'connecting', roomLabel: roomId || '快速加入' });
      try {
        let token = getAccessToken();
        if (!token) {
          const restored = await refreshSession();
          token = restored?.accessToken ?? null;
        }
        if (!token) throw new Error('请先登录');
        const loadout = loadSavedLoadout() ?? defaultLoadoutForClass('assault');
        const next = new GameSession({ token, loadout, roomId });
        activeSessionRef.current = next;
        setSession(next);
        rendererRef.current?.attachSession(next);
        setupVoice(next);
        await next.connect();
        if (activeSessionRef.current !== next) {
          next.disconnect();
          return;
        }
        joiningRef.current = false;
        wantFirstPersonRef.current = true;
        joinedRef.current = true;
        setJoined(true);
        setJoinedRoomId(next.getDebug().roomId || roomId || '');
        setJoinState({ phase: 'idle' });
        setGameMenuOpen(false);
        setHudVisible(true);
        const mapId = next.getRoomMapId();
        if (mapId && getMapDefinition(mapId)) {
          setRenderMapId((current) => (current === mapId ? current : mapId));
        }
        // 加入成功即进入第一人称并退出鸟瞰/轨道相机；地图切换重挂载后由 initWorld 再应用。
        rendererRef.current?.setFirstPerson(true);
        const id = next.getPlayerId();
        if (id > 0) setLocalVoicePlayerId(id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const failed = activeSessionRef.current;
        activeSessionRef.current = null;
        teardownVoice();
        setSession(null);
        rendererRef.current?.attachSession(null);
        failed?.disconnect();
        joiningRef.current = false;
        setJoinState({ phase: 'error', roomLabel: roomId || '快速加入', message });
      }
    },
    [cleanupSession, setupVoice, teardownVoice],
  );

  const handleLeaveRoom = useCallback(() => {
    cleanupSession(true);
  }, [cleanupSession]);

  useEffect(() => {
    let cancelled = false;
    let renderer: WorldRenderer | undefined;
    const debugQuery = parseDebugQuery(window.location.search);
    async function initWorld() {
      try {
        const [pkg, sourceOrder] = await Promise.all([
          loadWorldPackageById(renderMapId),
          loadMapSourceOrderById(renderMapId).catch(() => null),
        ]);
        if (cancelled || !mountRef.current) return;
        renderer = new WorldRenderer(mountRef.current, pkg, {
          store,
          commandBus: bus,
          initialPreset: 'overview',
          debug: debugQuery.enabled,
          debugLayers: debugQuery.layers,
          sourceOrder,
        });
        rendererRef.current = renderer;
        if (activeSessionRef.current) {
          renderer.attachSession(activeSessionRef.current);
          if (wantFirstPersonRef.current) renderer.setFirstPerson(true);
        }
      } catch (err) {
        if (cancelled) return;
        store.update({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
          stats: null,
          presetId: '',
          presets: [],
          mapId: renderMapId,
          debug: null,
          quality: null,
          benchmark: null,
          firstPerson: false,
          destruction: null,
        });
        store.flushNow();
      }
    }
    void initWorld();
    return () => {
      cancelled = true;
      rendererRef.current = null;
      renderer?.dispose();
    };
  }, [store, bus, renderMapId]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('unhealthy'))))
      .then(() => {
        if (!cancelled) setHealth('ok');
      })
      .catch(() => {
        if (!cancelled) setHealth('unavailable');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const callback = oauthCallbackParams();
    let pendingNotice: string | null = null;
    let pendingError: string | null = null;

    async function finishOAuthCode(code: string) {
      try {
        const session = await exchangeOAuthCode(code);
        let user = session.user;
        try {
          user = await fetchMe();
        } catch {
          // The exchange response already contains the user profile.
        }
        if (!cancelled) {
          setAuth({ status: 'authenticated', user });
          setNotice('已通过 GitHub 登录');
        }
      } catch (err) {
        if (!cancelled) {
          setAuth({ status: 'anonymous' });
          setAuthError(errorText(err));
        }
      }
    }

    async function init() {
      if (callback.isCallback) {
        // Remove the one-time code / params from the URL and history right away.
        window.history.replaceState(null, '', '/');
        if (callback.code) {
          await finishOAuthCode(callback.code);
          return;
        }
        if (callback.error) pendingError = oauthErrorText(callback.error);
        if (callback.bound) pendingNotice = 'GitHub 已绑定';
      }
      try {
        const session = await refreshSession();
        if (cancelled) return;
        if (!session) {
          if (pendingError) setAuthError(pendingError);
          if (pendingNotice) setNotice(pendingNotice);
          setAuth({ status: 'anonymous' });
          return;
        }
        let user = session.user;
        try {
          user = await fetchMe();
        } catch {
          // Keep the user returned by refresh if /api/me is temporarily unavailable.
        }
        if (!cancelled) {
          setAuth({ status: 'authenticated', user });
          if (pendingError) setProfileError(pendingError);
          if (pendingNotice) {
            setProfileNotice(pendingNotice);
            setSettingsTab('account');
            setSettingsOpen(true);
          }
        }
      } catch {
        if (!cancelled) {
          if (pendingError) setAuthError(pendingError);
          if (pendingNotice) setNotice(pendingNotice);
          setAuth({ status: 'anonymous' });
        }
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (auth.status !== 'authenticated') {
      setIdentities([]);
      return;
    }
    let cancelled = false;
    setIdentitiesLoading(true);
    fetchIdentities()
      .then((list) => {
        if (!cancelled) setIdentities(list);
      })
      .catch((err) => {
        if (!cancelled) setProfileError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setIdentitiesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [auth]);

  // 排队/远程关闭状态同步。
  useEffect(() => {
    if (!debug) return;
    if (!joined && activeSessionRef.current && debug.queued) {
      setJoinState((prev) =>
        prev.phase === 'queued' && prev.queuePosition === debug.queuePosition
          ? prev
          : { phase: 'queued', roomLabel: prev.roomLabel, queuePosition: debug.queuePosition },
      );
    }
    if (joined && activeSessionRef.current && (debug.status === 'closed' || debug.status === 'error')) {
      const message = debug.error ?? '与服务器的连接已断开';
      cleanupSession(true);
      setJoinState({ phase: 'error', message });
    }
  }, [debug, joined, cleanupSession]);

  // 弹窗/菜单打开时冻结游戏键鼠输入。
  useEffect(() => {
    session?.setInputBlocked(settingsOpen || gameMenuOpen);
  }, [session, settingsOpen, gameMenuOpen]);

  // F3 显式切换调试面板/统计；Esc 关闭弹窗或开关游戏菜单。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const editable =
        tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);
      if (event.key === 'F3' && !editable) {
        event.preventDefault();
        setDebugVisible((v) => !v);
        return;
      }
      if (event.key === 'Escape') {
        if (settingsOpen) {
          event.preventDefault();
          setSettingsOpen(false);
          return;
        }
        if (joinedRef.current) {
          event.preventDefault();
          setGameMenuOpen((open) => !open);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen]);

  // 离开房间/退出登录时清理活动会话，确保单账号单会话连接不并发。
  useEffect(() => {
    return () => {
      teardownVoice();
      activeSessionRef.current?.disconnect();
      activeSessionRef.current = null;
    };
  }, [teardownVoice]);

  const reloadIdentities = async () => {
    try {
      const list = await fetchIdentities();
      setIdentities(list);
    } catch (err) {
      setProfileError(errorText(err));
    }
  };

  const hasLocal = identities.some((i) => i.provider === 'local');
  const hasLocalPassword = identities.some((i) => i.provider === 'local' && i.hasPassword);
  const hasGitHub = identities.some((i) => i.provider === 'github');

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setAuthError(null);
    setNotice(null);
  };

  const startGitHubLogin = () => {
    setAuthError(null);
    setNotice(null);
    window.location.assign(
      `/oauth2/authorize/github?redirect_uri=${encodeURIComponent(callbackRedirectUri())}`,
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAuthError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (mode === 'register') {
        await register(username, password, nickname);
        setMode('login');
        setPassword('');
        setNotice('注册成功，请登录');
      } else {
        const session = await login(username, password);
        let user = session.user;
        try {
          user = await fetchMe();
        } catch {
          // The login response already contains the user profile.
        }
        setAuth({ status: 'authenticated', user });
        setPassword('');
      }
    } catch (err) {
      setAuthError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    cleanupSession(true);
    setSettingsOpen(false);
    setAuthError(null);
    setNotice(null);
    setProfileError(null);
    setProfileNotice(null);
    setIdentities([]);
    setBusy(true);
    try {
      await logout();
      setAccessToken(null);
      setAuth({ status: 'anonymous' });
      setMode('login');
    } catch (err) {
      setAuthError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleBindGitHub = async () => {
    setProfileError(null);
    setProfileNotice(null);
    setBusy(true);
    try {
      const authorizeUrl = await beginOAuthBind('github', callbackRedirectUri());
      window.location.assign(authorizeUrl);
    } catch (err) {
      setProfileError(errorText(err));
      setBusy(false);
    }
  };

  const handleUnbindGitHub = async () => {
    setProfileError(null);
    setProfileNotice(null);
    setBusy(true);
    try {
      await unlinkOAuth('github');
      setProfileNotice('已解绑 GitHub');
      await reloadIdentities();
    } catch (err) {
      setProfileError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleChangePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProfileError(null);
    setProfileNotice(null);
    setBusy(true);
    try {
      await changePassword(hasLocalPassword ? currentPassword : '', newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setProfileNotice(hasLocalPassword ? '密码已修改' : '密码已设置');
      await reloadIdentities();
    } catch (err) {
      setProfileError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProfileError(null);
    setProfileNotice(null);
    setBusy(true);
    try {
      await resetPasswordWithOAuth(resetNewPassword);
      setResetNewPassword('');
      setProfileNotice('已通过 GitHub 重设密码');
      await reloadIdentities();
    } catch (err) {
      setProfileError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const joinBusy = joinState.phase === 'connecting' || joinState.phase === 'queued';

  return (
    <main className={`shell ${joined ? 'in-room' : 'lobby'}`}>
      <div className="scene" ref={mountRef} data-testid="scene-mount" />

      {!joined && (
        <section className="panel lobby-panel" data-testid="lobby-panel">
          <header className="lobby-header">
            <div>
              <h1>BattleBit Remastered 多人版</h1>
              <p>占点对抗射击：加入房间即可直接进入第一人称战场。</p>
            </div>
            <div className="lobby-toolbar">
              {auth.status === 'authenticated' && (
                <span className="lobby-user">
                  玩家：<strong data-testid="profile-nickname">{auth.user.nickname}</strong>
                </span>
              )}
              <button
                type="button"
                className="btn secondary small"
                data-testid="open-settings"
                onClick={() => openSettings('account')}
              >
                设置
              </button>
              {auth.status === 'authenticated' && (
                <button
                  type="button"
                  className="btn secondary small"
                  data-testid="open-stats"
                  onClick={() => openSettings('stats')}
                >
                  战绩
                </button>
              )}
            </div>
          </header>

          <dl className="status-row">
            <dt>API 健康</dt>
            <dd data-testid="api-health">
              {health === 'checking' ? '检查中…' : health === 'ok' ? '正常' : '不可用'}
            </dd>
            <dt>世界渲染</dt>
            <dd data-testid="scene-state">
              {world.status === 'ready'
                ? '已加载'
                : world.status === 'error'
                  ? '降级（无 WebGL）'
                  : '加载中…'}
            </dd>
            {world.status === 'error' && world.error && (
              <dd className="error" data-testid="world-error">
                {world.error}
              </dd>
            )}
          </dl>

          {auth.status === 'checking' && (
            <p className="muted" data-testid="auth-checking">
              检查登录状态…
            </p>
          )}

          {auth.status === 'anonymous' && (
            <div className="auth-anonymous">
              <div className="tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  className={mode === 'login' ? 'tab active' : 'tab'}
                  data-testid="tab-login"
                  onClick={() => switchMode('login')}
                >
                  登录
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'register'}
                  className={mode === 'register' ? 'tab active' : 'tab'}
                  data-testid="tab-register"
                  onClick={() => switchMode('register')}
                >
                  注册
                </button>
              </div>
              <form className="auth-form" data-testid="auth-form" onSubmit={handleSubmit}>
                <label>
                  用户名
                  <input
                    name="username"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                  />
                </label>
                {mode === 'register' && (
                  <label>
                    昵称
                    <input
                      name="nickname"
                      autoComplete="nickname"
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      required
                    />
                  </label>
                )}
                <label>
                  密码
                  <input
                    name="password"
                    type="password"
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </label>
                {mode === 'register' && (
                  <p className="hint">
                    用户名 3-24 位字母/数字/下划线；密码至少 8 位且包含字母和数字；昵称 2-20 位。
                  </p>
                )}
                {authError && (
                  <p className="error" role="alert" data-testid="auth-error">
                    {authError}
                  </p>
                )}
                {notice && (
                  <p className="notice" data-testid="auth-notice">
                    {notice}
                  </p>
                )}
                <button type="submit" className="btn" data-testid="auth-submit" disabled={busy}>
                  {busy ? '处理中…' : mode === 'login' ? '登录' : '注册'}
                </button>
              </form>
              <button
                type="button"
                className="btn secondary github-login"
                data-testid="github-login"
                onClick={startGitHubLogin}
                disabled={busy}
              >
                使用 GitHub 登录
              </button>
            </div>
          )}

          {auth.status === 'authenticated' && (
            <>
              <section className="start-card" data-testid="start-game">
                <div className="start-header">
                  <div>
                    <h2>开始游戏</h2>
                    <p className="hint">选择一个服务器加入，或快速加入匹配一个可用房间。</p>
                  </div>
                  <button
                    type="button"
                    className="btn primary-join"
                    data-testid="net-connect"
                    onClick={() => void joinRoom('')}
                    disabled={joinBusy}
                  >
                    {joinState.phase === 'connecting'
                      ? '连接中…'
                      : joinState.phase === 'queued'
                        ? '排队中…'
                        : '快速加入'}
                  </button>
                </div>

                {joinState.phase !== 'idle' && (
                  <div className="join-status" data-testid="join-status">
                    {joinState.phase === 'connecting' && (
                      <p>正在连接 {joinState.roomLabel}…</p>
                    )}
                    {joinState.phase === 'queued' && (
                      <>
                        <p className="notice" data-testid="join-queued">
                          服务器已满，排队中（第 {joinState.queuePosition ?? 0} 位）…
                        </p>
                        <button
                          type="button"
                          className="btn secondary small"
                          data-testid="leave-room"
                          onClick={handleLeaveRoom}
                        >
                          取消排队
                        </button>
                      </>
                    )}
                    {joinState.phase === 'error' && (
                      <p className="error" role="alert" data-testid="join-error">
                        {joinState.message}
                      </p>
                    )}
                  </div>
                )}

                <ServersPanel
                  onJoinRoom={(roomId) => void joinRoom(roomId)}
                  activeRoomId={joined ? joinedRoomId : null}
                  busy={joinBusy}
                />
              </section>

              <section className="lobby-loadout" data-testid="lobby-loadout">
                <LoadoutPanel heading="配装（对局前）" />
              </section>
            </>
          )}
        </section>
      )}

      {joined && (
        <RoomView
          session={session}
          debug={debug}
          roomId={joinedRoomId}
          hudVisible={hudVisible}
          onToggleHud={() => setHudVisible((v) => !v)}
          menuOpen={gameMenuOpen}
          onMenuOpen={() => setGameMenuOpen(true)}
          onMenuClose={() => setGameMenuOpen(false)}
          onOpenSettings={() => openSettings('game')}
          onLeaveRoom={handleLeaveRoom}
        />
      )}

      <NetPanel debug={debug} visible={debugVisible} />

      {debugVisible && world.status === 'ready' && (
        <aside className="debug-overlay" data-testid="world-debug">
          <h2>世界渲染统计</h2>
          <p className="debug-note">调试模式：UI 订阅节流 10Hz</p>
          {world.stats ? (
            <dl>
              <dt>Draw calls</dt>
              <dd data-testid="stat-draw-calls">
                {world.stats.drawCalls} / {world.stats.budget.maxDrawCalls}
              </dd>
              <dt>三角形</dt>
              <dd data-testid="stat-triangles">
                {world.stats.triangles} / {world.stats.budget.maxTriangles}
              </dd>
              <dt>Chunk</dt>
              <dd data-testid="stat-chunks">
                {world.stats.chunks.visible} / {world.stats.chunks.total}
              </dd>
              <dt>网格</dt>
              <dd data-testid="stat-meshes">
                {world.stats.meshes.visible} / {world.stats.meshes.total}
              </dd>
              <dt>网格分类</dt>
              <dd data-testid="stat-mesh-kinds">
                terrain {world.stats.meshes.terrain} · static {world.stats.meshes.static} ·
                destructible {world.stats.meshes.destructible} · instanced{' '}
                {world.stats.meshes.instanced}
              </dd>
              <dt>实例</dt>
              <dd data-testid="stat-instances">
                {world.stats.instances.visible} / {world.stats.instances.total}（
                {world.stats.instances.instancedMeshes} 个 InstancedMesh）
              </dd>
              <dt>实体</dt>
              <dd data-testid="stat-entities">
                角色 {world.stats.entities.characters} · 载具 {world.stats.entities.vehicles} ·{' '}
                {world.stats.entities.drawCalls} draws
              </dd>
              <dt>后处理</dt>
              <dd data-testid="stat-postprocess">
                {world.stats.postProcess
                  ? `${world.stats.postProcess.ms.toFixed(2)} ms / ${world.stats.postProcess.budgetMs} ms`
                  : '未启用'}
              </dd>
              <dt>GPU</dt>
              <dd data-testid="stat-gpu">
                {world.stats.gpu
                  ? `${world.stats.gpu.calls} calls · ${world.stats.gpu.triangles} tris`
                  : '—'}
              </dd>
              <dt>材质</dt>
              <dd data-testid="stat-materials">{world.stats.materials.join(', ')}</dd>
              <dt>预算</dt>
              <dd data-testid="stat-budget">
                {world.stats.budget.withinBudget ? '达标' : '超预算'}
              </dd>
              {world.destruction && (
                <>
                  <dt>破坏</dt>
                  <dd data-testid="stat-destruction">
                    完好 {world.destruction.intact} · 受损 {world.destruction.damaged} · 被毁{' '}
                    {world.destruction.destroyed} · 废墟部件 {world.destruction.rubbleParts} · 废墟盒{' '}
                    {world.destruction.rubbleBoxes} · 坍塌 {world.destruction.collapsedInstances} ·
                    碎块 {world.destruction.debris.active}/{world.destruction.debris.capacity}
                    （复用 {world.destruction.debris.reused}）
                  </dd>
                </>
              )}
            </dl>
          ) : (
            <p className="muted" data-testid="stats-pending">
              构建场景…
            </p>
          )}

          <div className="map-links" aria-label="地图选择" data-testid="map-links">
            {AVAILABLE_MAPS.map((map) => (
              <a
                key={map.id}
                className={map.id === world.mapId ? 'preset active' : 'preset'}
                data-testid={`map-link-${map.id}`}
                href={buildWorldHref(map.id, Boolean(world.debug?.enabled))}
              >
                {map.id === world.mapId ? `当前：${map.id}` : map.label}
              </a>
            ))}
          </div>

          <DebugOverlayControls debug={world.debug} bus={bus} />

          <div className="presets" aria-label="相机机位">
            {world.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={preset.id === world.presetId ? 'preset active' : 'preset'}
                data-testid={`preset-${preset.id}`}
                onClick={() => bus.execute('camera.setPreset', preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="quality-panel" data-testid="quality-panel">
            <h3>画质</h3>
            <label>
              档位
              <select
                data-testid="quality-select"
                value={world.quality?.preference ?? 'auto'}
                onChange={(e) => bus.execute('quality.set', e.target.value)}
              >
                <option value="auto">自动（检测：{world.quality?.detectedTier ?? '—'}）</option>
                <option value="low">低（1M 像素）</option>
                <option value="medium">中（1.5M 像素）</option>
                <option value="high">高（2.3M 像素）</option>
              </select>
            </label>
            {world.quality && (
              <p className="hint" data-testid="quality-status">
                当前 {world.quality.tier} · 分辨率 {world.quality.resolutionScale.toFixed(2)} ·
                降档 {world.quality.degradationLevel}/5
              </p>
            )}
            <button
              type="button"
              className="btn secondary"
              data-testid="first-person-toggle"
              onClick={() => bus.execute('camera.setFirstPerson', !world.firstPerson)}
            >
              {world.firstPerson ? '退出第一人称' : '第一人称 / 武器层'}
            </button>
            <button
              type="button"
              className="btn secondary"
              data-testid="benchmark-run"
              onClick={() => bus.execute('benchmark.run')}
            >
              运行渲染基准
            </button>
            <ModelPreviewPanel
              onWeaponChange={(weaponId) => rendererRef.current?.setWeaponId(weaponId)}
              onClassChange={(classId) => rendererRef.current?.setCharacterClass(classId)}
            />
            {world.benchmark && (
              <p className="hint" data-testid="benchmark-result">
                基准：{world.benchmark.frameTime.fps.toFixed(1)} fps（目标 {world.benchmark.targetFps}）·
                {world.benchmark.render.drawCalls.max} draws · {world.benchmark.render.triangles.max} tris ·
                后处理 {world.benchmark.render.postProcess.p95Ms.toFixed(2)} ms ·
                {world.benchmark.withinBudget ? '预算达标' : '预算超限'}
              </p>
            )}
          </div>
        </aside>
      )}

      <SettingsModal
          open={settingsOpen}
          tab={settingsTab}
          onTabChange={setSettingsTab}
          onClose={() => setSettingsOpen(false)}
          authenticated={auth.status === 'authenticated'}
          user={auth.status === 'authenticated' ? auth.user : null}
          identitiesLoading={identitiesLoading}
          hasLocal={hasLocal}
          hasLocalPassword={hasLocalPassword}
          hasGitHub={hasGitHub}
          profileError={profileError}
          profileNotice={profileNotice}
          currentPassword={currentPassword}
          onCurrentPasswordChange={setCurrentPassword}
          newPassword={newPassword}
          onNewPasswordChange={setNewPassword}
          resetNewPassword={resetNewPassword}
          onResetNewPasswordChange={setResetNewPassword}
          busy={busy}
          onLogout={() => void handleLogout()}
          onBindGitHub={() => void handleBindGitHub()}
          onUnbindGitHub={() => void handleUnbindGitHub()}
          onChangePassword={(e) => void handleChangePassword(e)}
          onResetPassword={(e) => void handleResetPassword(e)}
        />
    </main>
  );
}
