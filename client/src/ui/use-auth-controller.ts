import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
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
} from '../auth/api';
import type { AuthMode, AuthState } from './app-types';
import type { SettingsTab } from './SettingsModal';

function callbackRedirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

function oauthCallbackParams(): {
  isCallback: boolean;
  code: string | null;
  error: string | null;
  bound: boolean;
} {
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

export interface AuthControllerOptions {
  /** 退出登录前清理当前会话/语音桥接（由 useSessionLifecycle 提供）。 */
  onBeforeLogout?: () => void;
}

/**
 * 账号/登录/绑定/密码/战绩入口与设置弹窗开关状态的统一控制器。
 * 从 #157 的 App 中抽出，保持全部请求、OAuth 回调与测试锚点行为不变。
 */
export function useAuthController({ onBeforeLogout }: AuthControllerOptions = {}) {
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

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('account');

  const authRef = useRef<AuthState>(auth);
  authRef.current = auth;
  const openSettings = useCallback((tab: SettingsTab) => {
    setSettingsTab(!authRef.current && tab === 'account' ? 'audio' : tab);
    setSettingsOpen(true);
  }, []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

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
    onBeforeLogout?.();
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


  return {
    auth,
    mode,
    username,
    setUsername,
    password,
    setPassword,
    nickname,
    setNickname,
    authError,
    notice,
    busy,
    identities,
    identitiesLoading,
    profileError,
    profileNotice,
    currentPassword,
    setCurrentPassword,
    newPassword,
    setNewPassword,
    resetNewPassword,
    setResetNewPassword,
    settingsOpen,
    settingsTab,
    setSettingsTab,
    openSettings,
    closeSettings,
    hasLocal,
    hasLocalPassword,
    hasGitHub,
    switchMode,
    startGitHubLogin,
    handleSubmit,
    handleLogout,
    handleBindGitHub,
    handleUnbindGitHub,
    handleChangePassword,
    handleResetPassword,
  };
}

export type AuthController = ReturnType<typeof useAuthController>;
