import { useEffect, useRef, useState, type FormEvent } from 'react';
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
import type { GameSession } from '../net/game-client';
import { parseDebugQuery } from '../render/debug-overlay';
import { DebugOverlayControls } from './DebugOverlayControls';
import { CommandBus } from '../state/command-bus';
import { WorldStore } from '../state/world-store';
import { useWorldStore } from '../state/use-world-store';
import { NetPanel } from './NetPanel';
import { ServersPanel } from './ServersPanel';
import { StatsPanel } from './StatsPanel';
import {
  beginOAuthBind,
  changePassword,
  errorText,
  exchangeOAuthCode,
  fetchIdentities,
  fetchMe,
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
import { AudioControls } from '../audio/AudioControls';
import { VoicePanel } from '../voice/VoicePanel';
import { ModelPreviewPanel } from './ModelPreviewPanel';

type HealthState = 'checking' | 'ok' | 'unavailable';
type AuthState =
  | { status: 'checking' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: User };
type AuthMode = 'login' | 'register';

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
  const initialQueryRef = useRef<ReturnType<typeof parseWorldQuery> | null>(null);
  if (!initialQueryRef.current) {
    initialQueryRef.current = parseWorldQuery(
      typeof window === 'undefined' ? '' : window.location.search,
    );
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
          if (pendingNotice) setProfileNotice(pendingNotice);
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

  return (
    <main className="shell">
      <div className="scene" ref={mountRef} data-testid="scene-mount" />
      <section className="panel">
        <h1>BattleBit Remastered 多人版</h1>
        <p>
          新客户端静态世界渲染（旧 400m 调试图与 2km 新图 Saltline）与本地账号登录；联机玩法将在后续里程碑接入。
        </p>
        <dl>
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

        <div className="auth">
          {auth.status === 'checking' && (
            <p className="muted" data-testid="auth-checking">
              检查登录状态…
            </p>
          )}

          {auth.status === 'authenticated' && (
            <div className="auth-profile" data-testid="auth-profile">
              <p>
                已登录：<strong data-testid="profile-nickname">{auth.user.nickname}</strong>
              </p>
              <button
                type="button"
                className="btn secondary"
                data-testid="logout-button"
                onClick={handleLogout}
                disabled={busy}
              >
                退出登录
              </button>

              <div className="settings" data-testid="account-settings">
                <h2>登录方式</h2>
                {identitiesLoading ? (
                  <p className="muted" data-testid="identities-loading">
                    读取登录方式…
                  </p>
                ) : (
                  <ul className="identity-list" data-testid="identity-list">
                    <li data-testid="identity-local">
                      本地账号：{hasLocal ? (hasLocalPassword ? '已设置密码' : '未设置密码') : '未绑定'}
                    </li>
                    <li data-testid="identity-github">GitHub：{hasGitHub ? '已绑定' : '未绑定'}</li>
                  </ul>
                )}
                {hasGitHub ? (
                  <button
                    type="button"
                    className="btn secondary"
                    data-testid="unbind-github"
                    onClick={handleUnbindGitHub}
                    disabled={busy}
                  >
                    解绑 GitHub
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn secondary"
                    data-testid="bind-github"
                    onClick={handleBindGitHub}
                    disabled={busy}
                  >
                    绑定 GitHub
                  </button>
                )}

                {hasLocal && (
                  <form className="auth-form settings-form" data-testid="change-password-form" onSubmit={handleChangePassword}>
                    <h2>{hasLocalPassword ? '修改密码' : '设置密码'}</h2>
                    {hasLocalPassword && (
                      <label>
                        当前密码
                        <input
                          name="currentPassword"
                          type="password"
                          autoComplete="current-password"
                          value={currentPassword}
                          onChange={(e) => setCurrentPassword(e.target.value)}
                          required
                        />
                      </label>
                    )}
                    <label>
                      新密码
                      <input
                        name="newPassword"
                        type="password"
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        required
                      />
                    </label>
                    <button type="submit" className="btn" data-testid="change-password-submit" disabled={busy}>
                      {busy ? '处理中…' : hasLocalPassword ? '修改密码' : '设置密码'}
                    </button>
                  </form>
                )}

                {hasLocal && hasGitHub && (
                  <form className="auth-form settings-form" data-testid="reset-password-form" onSubmit={handleResetPassword}>
                    <h2>通过 GitHub 重设密码</h2>
                    <p className="hint">刚通过 GitHub 登录后可免旧密码重设本地密码。</p>
                    <label>
                      GitHub 新密码
                      <input
                        name="resetNewPassword"
                        type="password"
                        autoComplete="new-password"
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        required
                      />
                    </label>
                    <button type="submit" className="btn secondary" data-testid="reset-password-submit" disabled={busy}>
                      {busy ? '处理中…' : '重设密码'}
                    </button>
                  </form>
                )}

                {!hasLocal && !identitiesLoading && (
                  <p className="hint" data-testid="oauth-only-hint">
                    当前账号仅通过 GitHub 登录，尚无本地密码身份。
                  </p>
                )}

                {profileError && (
                  <p className="error" role="alert" data-testid="profile-error">
                    {profileError}
                  </p>
                )}
                {profileNotice && (
                  <p className="notice" data-testid="profile-notice">
                    {profileNotice}
                  </p>
                )}
              </div>
            </div>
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
                  <p className="hint">用户名 3-24 位字母/数字/下划线；密码至少 8 位且包含字母和数字；昵称 2-20 位。</p>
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
        </div>

        {auth.status === 'authenticated' && <ServersPanel />}
        {auth.status === 'authenticated' && <StatsPanel />}
        <NetPanel
          authenticated={auth.status === 'authenticated'}
          onSessionChange={(session) => {
            activeSessionRef.current = session;
            rendererRef.current?.attachSession(session);
            if (!session) {
              setRenderMapId((current) => {
                const preselected = initialQueryRef.current?.mapId ?? DEFAULT_MAP_ID;
                return current === preselected ? current : preselected;
              });
            }
          }}
          onSessionMapChange={(mapId) => {
            if (!getMapDefinition(mapId)) return;
            setRenderMapId((current) => (current === mapId ? current : mapId));
          }}
        />
        <AudioControls />
        <VoicePanel />
      </section>

      {world.status === 'ready' && (
        <aside className="debug-overlay" data-testid="world-debug">
          <h2>世界渲染统计</h2>
          <p className="debug-note">UI 订阅节流 10Hz（Three.js 只读世界快照）</p>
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
              <dt>占位实体</dt>
              <dd data-testid="stat-entities">
                角色 {world.stats.entities.characters} · 载具 {world.stats.entities.vehicles} ·
                {' '}{world.stats.entities.drawCalls} draws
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
            <h3>画质（T12）</h3>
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
              运行 256 占位基准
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
    </main>
  );
}
