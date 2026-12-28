import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mountPlaceholderScene, type SceneHandle } from '../render/placeholder-scene';
import {
  errorText,
  fetchMe,
  login,
  logout,
  refreshSession,
  register,
  setAccessToken,
  type User,
} from '../auth/api';

type HealthState = 'checking' | 'ok' | 'unavailable';
type AuthState =
  | { status: 'checking' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: User };
type AuthMode = 'login' | 'register';

export function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const [health, setHealth] = useState<HealthState>('checking');
  const [sceneReady, setSceneReady] = useState(false);
  const [auth, setAuth] = useState<AuthState>({ status: 'checking' });
  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let handle: SceneHandle | undefined;
    try {
      if (mountRef.current) {
        handle = mountPlaceholderScene(mountRef.current);
        setSceneReady(true);
      }
    } catch {
      setSceneReady(false);
    }
    return () => handle?.dispose();
  }, []);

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
    refreshSession()
      .then(async (session) => {
        if (cancelled) return;
        if (!session) {
          setAuth({ status: 'anonymous' });
          return;
        }
        let user = session.user;
        try {
          user = await fetchMe();
        } catch {
          // Keep the user returned by refresh if /api/me is temporarily unavailable.
        }
        if (!cancelled) setAuth({ status: 'authenticated', user });
      })
      .catch(() => {
        if (!cancelled) setAuth({ status: 'anonymous' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setAuthError(null);
    setNotice(null);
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

  return (
    <main className="shell">
      <div className="scene" ref={mountRef} data-testid="scene-mount" />
      <section className="panel">
        <h1>BattleBit Remastered 多人版</h1>
        <p>客户端占位页：渲染与联机功能将在后续里程碑接入。</p>
        <dl>
          <dt>API 健康</dt>
          <dd data-testid="api-health">
            {health === 'checking' ? '检查中…' : health === 'ok' ? '正常' : '不可用'}
          </dd>
          <dt>占位场景</dt>
          <dd data-testid="scene-state">{sceneReady ? '已加载' : '降级（无 WebGL）'}</dd>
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
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
