import { useEffect, useRef, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { User } from '../auth/api';
import { StatsPanel } from './StatsPanel';
import { AudioControls } from '../audio/AudioControls';
import { VoicePanel } from '../voice/VoicePanel';
import { KeyHelp } from './KeyHelp';

export type SettingsTab = 'account' | 'stats' | 'audio' | 'voice' | 'game';

const TABS: Array<{ id: SettingsTab; label: string; testId: string }> = [
  { id: 'account', label: '账号与资料', testId: 'settings-tab-account' },
  { id: 'stats', label: '战绩', testId: 'settings-tab-stats' },
  { id: 'audio', label: '音频', testId: 'settings-tab-audio' },
  { id: 'voice', label: '语音', testId: 'settings-tab-voice' },
  { id: 'game', label: '游戏设置', testId: 'settings-tab-game' },
];

export interface SettingsModalProps {
  open: boolean;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  authenticated: boolean;
  user: User | null;
  identitiesLoading: boolean;
  hasLocal: boolean;
  hasLocalPassword: boolean;
  hasGitHub: boolean;
  profileError: string | null;
  profileNotice: string | null;
  currentPassword: string;
  onCurrentPasswordChange: (value: string) => void;
  newPassword: string;
  onNewPasswordChange: (value: string) => void;
  resetNewPassword: string;
  onResetNewPasswordChange: (value: string) => void;
  busy: boolean;
  onLogout: () => void;
  onBindGitHub: () => void;
  onUnbindGitHub: () => void;
  onChangePassword: (event: FormEvent<HTMLFormElement>) => void;
  onResetPassword: (event: FormEvent<HTMLFormElement>) => void;
}

export function SettingsModal({
  open,
  tab,
  onTabChange,
  onClose,
  authenticated,
  user,
  identitiesLoading,
  hasLocal,
  hasLocalPassword,
  hasGitHub,
  profileError,
  profileNotice,
  currentPassword,
  onCurrentPasswordChange,
  newPassword,
  onNewPasswordChange,
  resetNewPassword,
  onResetNewPasswordChange,
  busy,
  onLogout,
  onBindGitHub,
  onUnbindGitHub,
  onChangePassword,
  onResetPassword,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = dialogRef.current;
    if (open && node) node.focus();
  }, [open]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const focusable = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="ui-modal settings-modal-backdrop"
      data-testid="settings-backdrop"
      hidden={!open}
    >
      <div
        className="ui-modal-card settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        data-testid="settings-modal"
        data-ui-interactive="true"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <div className="settings-modal-head">
          <h2 data-testid="settings-title">设置</h2>
          <button
            type="button"
            className="btn secondary small"
            data-testid="settings-close"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div className="tabs settings-tabs" role="tablist" aria-label="设置分类">
          {TABS.map((entry) => {
            const disabled = entry.id === 'account' && !authenticated;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={tab === entry.id}
                className={tab === entry.id ? 'tab active' : 'tab'}
                data-testid={entry.testId}
                disabled={disabled}
                onClick={() => onTabChange(entry.id)}
              >
                {entry.label}
              </button>
            );
          })}
        </div>

        <div className="settings-modal-body" role="tabpanel">
          <div hidden={tab !== 'account'}>
          {authenticated && user && (
            <div className="auth-profile" data-testid="account-settings">
              <p>
                已登录：<strong data-testid="settings-profile-nickname">{user.nickname}</strong>
              </p>
              <button
                type="button"
                className="btn secondary"
                data-testid="logout-button"
                onClick={onLogout}
                disabled={busy}
              >
                退出登录
              </button>

              <div className="settings">
                <h3>登录方式</h3>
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
                    onClick={onUnbindGitHub}
                    disabled={busy}
                  >
                    解绑 GitHub
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn secondary"
                    data-testid="bind-github"
                    onClick={onBindGitHub}
                    disabled={busy}
                  >
                    绑定 GitHub
                  </button>
                )}

                {hasLocal && (
                  <form
                    className="auth-form settings-form"
                    data-testid="change-password-form"
                    onSubmit={onChangePassword}
                  >
                    <h3>{hasLocalPassword ? '修改密码' : '设置密码'}</h3>
                    {hasLocalPassword && (
                      <label>
                        当前密码
                        <input
                          name="currentPassword"
                          type="password"
                          autoComplete="current-password"
                          value={currentPassword}
                          onChange={(e) => onCurrentPasswordChange(e.target.value)}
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
                        onChange={(e) => onNewPasswordChange(e.target.value)}
                        required
                      />
                    </label>
                    <button
                      type="submit"
                      className="btn"
                      data-testid="change-password-submit"
                      disabled={busy}
                    >
                      {busy ? '处理中…' : hasLocalPassword ? '修改密码' : '设置密码'}
                    </button>
                  </form>
                )}

                {hasLocal && hasGitHub && (
                  <form
                    className="auth-form settings-form"
                    data-testid="reset-password-form"
                    onSubmit={onResetPassword}
                  >
                    <h3>通过 GitHub 重设密码</h3>
                    <p className="hint">刚通过 GitHub 登录后可免旧密码重设本地密码。</p>
                    <label>
                      GitHub 新密码
                      <input
                        name="resetNewPassword"
                        type="password"
                        autoComplete="new-password"
                        value={resetNewPassword}
                        onChange={(e) => onResetNewPasswordChange(e.target.value)}
                        required
                      />
                    </label>
                    <button
                      type="submit"
                      className="btn secondary"
                      data-testid="reset-password-submit"
                      disabled={busy}
                    >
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
          </div>

          <div hidden={tab !== 'stats'}>{authenticated ? <StatsPanel /> : null}</div>
          <div hidden={tab !== 'audio'}>
            <AudioControls />
          </div>
          <div hidden={tab !== 'voice'}>
            <VoicePanel />
          </div>

          <div hidden={tab !== 'game'}>
            <div className="settings-placeholder" data-testid="settings-game">
              <h3>游戏设置</h3>
              <p className="hint">
                调整瞄准与移动手感；按键说明可在下方查看，世界标记快捷键可在标记面板内改键。减少动态效果遵循系统“减少动态”偏好。
              </p>
              <fieldset className="settings-slots" disabled>
                <legend>显示与输入</legend>
                <label>
                  视野 FOV
                  <input type="range" min={60} max={110} defaultValue={90} aria-label="视野 FOV" />
                </label>
                <label>
                  鼠标灵敏度
                  <input type="range" min={0.5} max={3} step={0.1} defaultValue={1} aria-label="鼠标灵敏度" />
                </label>
                <label>
                  <input type="checkbox" aria-label="减少动态效果" />
                  减少动态效果
                </label>
              </fieldset>
              <section className="settings-key-help" aria-label="按键说明">
                <h4>按键说明</h4>
                <KeyHelp />
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
