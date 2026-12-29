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
import { useWorldStoreSelector } from '../state/use-world-store';
import { NetPanel } from './NetPanel';
import { ServersPanel } from './ServersPanel';
import { LoadoutPanel } from './LoadoutPanel';
import { RoomView } from './RoomView';
import { SettingsModal, type SettingsTab } from './SettingsModal';
import { QualityNotice } from './QualityNotice';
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
import {
  WorldLoadingOverlay,
  WorldLoadWarning,
  createInitialWorldLoadState,
  type WorldLoadState,
} from './WorldLoadingOverlay';
import { createEmptyModelCatalog, type ModelCatalog } from '../models/catalog';
import { loadDefaultModelCatalog } from '../models/default-catalog';
import { getGameSettings, subscribeGameSettings } from '../input/settings';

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

function markPerformance(name: string): void {
  try {
    if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
      performance.mark(name);
    }
  } catch {
    // Performance marks are diagnostic only.
  }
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

  const [health, setHealth] = useState<HealthState>('checking');
  const [auth, setAuth] = useState<AuthState>({ status: 'checking' });
  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [worldLoad, setWorldLoad] = useState<WorldLoadState>(() => createInitialWorldLoadState());
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const markInteractive = () => markPerformance('battlebit:interactive');
    if (typeof requestAnimationFrame === 'function') {
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(markInteractive);
      });
    } else {
      timer = setTimeout(markInteractive, 0);
    }
    return () => {
      if (raf1 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      if (timer) clearTimeout(timer);
    };
  }, []);

  const [identities, setIdentities] = useState<IdentityInfo[]>([]);
  const [identitiesLoading, setIdentitiesLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');

  const [debugVisible, setDebugVisible] = useState(Boolean(initialDebugRef.current));
  // 细粒度订阅：调试面板关闭时大厅只订阅渲染状态/错误字符串，避免 10Hz stats 整树重渲染。
  const world = useWorldStoreSelector(store, (snapshot) => (debugVisible ? snapshot : null));
  const worldSummaryKey = useWorldStoreSelector(store, (snapshot) =>
    snapshot.status === 'error' ? `error:${snapshot.error ?? ''}` : snapshot.status,
  );
  const worldStatus: 'loading' | 'ready' | 'error' =
    world?.status ??
    (worldSummaryKey.startsWith('error:')
      ? 'error'
      : (worldSummaryKey as 'loading' | 'ready'));
  const worldError =
    world?.error ??
    (worldSummaryKey.startsWith('error:') ? worldSummaryKey.slice('error:'.length) : null);
  const qualityNotice = useWorldStoreSelector(store, (snapshot) => snapshot.qualityNotice);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('account');

  const [session, setSession] = useState<GameSession | null>(null);
  const [joined, setJoined] = useState(false);
  const [joinedRoomId, setJoinedRoomId] = useState('');
  const [joinState, setJoinState] = useState<JoinUiState>({ phase: 'idle' });
  const [hudVisible, setHudVisible] = useState(true);
  const [gameMenuOpen, setGameMenuOpen] = useState(false);
  const [onboardingReplayRequested, setOnboardingReplayRequested] = useState(false);
  const requestOnboardingReplay = useCallback(() => setOnboardingReplayRequested(true), []);
  const consumeOnboardingReplay = useCallback(() => setOnboardingReplayRequested(false), []);
  const replayOnboardingFromSettings = useCallback(() => {
    setSettingsOpen(false);
    setOnboardingReplayRequested(true);
  }, []);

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
    const controller = new AbortController();
    const debugQuery = parseDebugQuery(window.location.search);
    let lastProgress = -1;
    const report = (progress: number, label: string) => {
      if (cancelled) return;
      const clamped = Math.min(Math.max(progress, 0), 1);
      const rounded = Math.round(clamped * 100);
      if (rounded === lastProgress) return;
      lastProgress = rounded;
      setWorldLoad((current) => ({
        ...current,
        phase: 'loading',
        progress: clamped,
        label,
        error: null,
      }));
    };

    store.update({
      ...createInitialWorldUiState(),
      status: 'loading',
      mapId: renderMapId,
    });
    store.flushNow();
    setWorldLoad({ ...createInitialWorldLoadState() });

    async function initWorld() {
      let modelWarning: string | null = null;
      try {
        const mapPromise = loadWorldPackageById(renderMapId, {
          signal: controller.signal,
          onProgress: (fraction, label) => report(0.05 + fraction * 0.55, label),
        });
        const sourcePromise = loadMapSourceOrderById(renderMapId).catch(() => null);
        const modelPromise = loadDefaultModelCatalog({
          signal: controller.signal,
          onProgress: (fraction) => report(0.6 + fraction * 0.28, '加载模型数据'),
        }).then(
          (catalog) => catalog,
          (err) => {
            if (controller.signal.aborted) return null;
            modelWarning = `模型数据加载失败，已使用占位模型：${
              err instanceof Error ? err.message : String(err)
            }`;
            console.warn(modelWarning);
            return null;
          },
        );
        const pkg = await mapPromise;
        const [sourceOrder, loadedCatalog] = await Promise.all([sourcePromise, modelPromise]);
        if (cancelled || !mountRef.current) return;
        // Yield one frame so the loading overlay paints and initial controls
        // stay responsive before the synchronous Three.js world build.
        await new Promise<void>((resolve) => {
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
          else setTimeout(resolve, 0);
        });
        if (cancelled || !mountRef.current) return;
        report(0.9, '构建渲染场景');
        const modelCatalog: ModelCatalog =
          loadedCatalog ?? createEmptyModelCatalog([modelWarning ?? '模型数据加载失败']);
        renderer = new WorldRenderer(mountRef.current, pkg, {
          store,
          commandBus: bus,
          initialPreset: 'overview',
          debug: debugQuery.enabled,
          debugLayers: debugQuery.layers,
          sourceOrder,
          modelCatalog,
        });
        rendererRef.current = renderer;
        if (activeSessionRef.current) {
          renderer.attachSession(activeSessionRef.current);
          if (wantFirstPersonRef.current) renderer.setFirstPerson(true);
        }
        report(1, '世界就绪');
        setWorldLoad({
          phase: 'ready',
          progress: 1,
          label: '世界就绪',
          error: null,
          warning: modelWarning,
        });
        markPerformance('battlebit:world-ready');
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setWorldLoad({
          phase: 'error',
          progress: 0,
          label: '加载失败',
          error: message,
          warning: null,
        });
        store.update({
          status: 'error',
          error: message,
          stats: null,
          presetId: '',
          presets: [],
          mapId: renderMapId,
          debug: null,
          quality: null,
          benchmark: null,
          firstPerson: false,
          destruction: null,
          qualityNotice: null,
        });
        store.flushNow();
      }
    }
    void initWorld();
    return () => {
      cancelled = true;
      controller.abort();
      rendererRef.current = null;
      renderer?.dispose();
    };
  }, [store, bus, renderMapId, loadAttempt]);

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

  // 设置中心「减少动态效果」同步到文档根节点，与 CSS prefers-reduced-motion 并列生效。
  useEffect(() => {
    const apply = () => {
      if (typeof document === 'undefined') return;
      const reduced = getGameSettings().reducedMotion;
      if (reduced) document.documentElement.setAttribute('data-reduced-motion', 'true');
      else document.documentElement.removeAttribute('data-reduced-motion');
    };
    apply();
    return subscribeGameSettings(apply);
  }, []);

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
      <WorldLoadingOverlay
        state={worldLoad}
        mapLabel={getMapDefinition(renderMapId)?.label}
        onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
      />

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
              {auth.status === 'authenticated' && (
                <button
                  type="button"
                  className="btn secondary small"
                  data-testid="lobby-onboarding-replay"
                  title="重看三步新手引导"
                  onClick={requestOnboardingReplay}
                >
                  新手引导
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
              {worldStatus === 'ready'
                ? '已加载'
                : worldStatus === 'error'
                  ? '降级（无 WebGL）'
                  : '加载中…'}
            </dd>
            {worldStatus === 'error' && worldError && (
              <dd className="error" data-testid="world-error">
                {worldError}
              </dd>
            )}
          </dl>
          {worldLoad.warning && (
            <WorldLoadWarning
              message={worldLoad.warning}
              onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
            />
          )}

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
                  <div className="start-actions">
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
                    <button
                      type="button"
                      className="btn secondary"
                      data-testid="training-enter"
                      onClick={() => void joinRoom('training')}
                      disabled={joinBusy}
                      title="进入 400m 训练场立即练枪，随时离开返回大厅"
                    >
                      训练场 / 靶场
                    </button>
                  </div>
                </div>
                <p className="hint training-entry-hint" data-testid="training-entry-hint">
                  训练场可立即练枪（移动 / 开火 / 换弹 / 开镜 / 命中与受击反馈），随时离开回大厅；不影响正式 256 人 / 30 分钟 / 500 票对局。
                </p>
                {onboardingReplayRequested && (
                  <p className="notice" data-testid="onboarding-replay-pending">
                    已选择重看新手引导：进入对局后将显示三步任务卡。
                  </p>
                )}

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
          onboardingReplayRequested={onboardingReplayRequested}
          onOnboardingReplayConsumed={consumeOnboardingReplay}
          onReplayOnboarding={requestOnboardingReplay}
        />
      )}

      <NetPanel debug={debug} visible={debugVisible} />

      {debugVisible && world && world.status === 'ready' && (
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

      <QualityNotice notice={qualityNotice} />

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
          onReplayOnboarding={replayOnboardingFromSettings}
        />
    </main>
  );
}
