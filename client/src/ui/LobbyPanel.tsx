import type { FormEvent } from 'react';
import type { AuthMode, AuthState, HealthState } from './app-types';
import type { JoinUiState } from '../session/session-commands';
import { ServersPanel } from './ServersPanel';
import { LoadoutPanel } from './LoadoutPanel';
import { WorldLoadWarning } from './WorldLoadingOverlay';
import type { SettingsTab } from './SettingsModal';

export interface LobbyPanelProps {
  health: HealthState;
  worldStatus: 'loading' | 'ready' | 'error';
  worldError: string | null;
  worldLoadWarning: string | null;
  onRetryWorld: () => void;

  auth: AuthState;
  mode: AuthMode;
  username: string;
  password: string;
  nickname: string;
  authError: string | null;
  notice: string | null;
  busy: boolean;
  onUsernameChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onNicknameChange: (value: string) => void;
  onSwitchMode: (mode: AuthMode) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onGitHubLogin: () => void;

  joinState: JoinUiState;
  joined: boolean;
  joinedRoomId: string;
  onJoinRoom: (roomId: string) => void;
  onCancelQueue: () => void;

  onboardingReplayRequested: boolean;
  onOnboardingReplay: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
}

/**
 * 大厅特征模块：登录/注册、开始游戏（快速加入/训练场/服务器列表）、配装入口与状态摘要。
 * 只接收状态与命令回调，不直接创建连接或订阅网络/渲染高频数据。
 */
export function LobbyPanel({
  health,
  worldStatus,
  worldError,
  worldLoadWarning,
  onRetryWorld,
  auth,
  mode,
  username,
  password,
  nickname,
  authError,
  notice,
  busy,
  onUsernameChange,
  onPasswordChange,
  onNicknameChange,
  onSwitchMode,
  onSubmit,
  onGitHubLogin,
  joinState,
  joined,
  joinedRoomId,
  onJoinRoom,
  onCancelQueue,
  onboardingReplayRequested,
  onOnboardingReplay,
  onOpenSettings,
}: LobbyPanelProps) {
  const joinBusy = joinState.phase === 'connecting' || joinState.phase === 'queued';

  return (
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
            onClick={() => onOpenSettings('account')}
          >
            设置
          </button>
          {auth.status === 'authenticated' && (
            <button
              type="button"
              className="btn secondary small"
              data-testid="open-stats"
              onClick={() => onOpenSettings('stats')}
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
              onClick={onOnboardingReplay}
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
      {worldLoadWarning && (
        <WorldLoadWarning message={worldLoadWarning} onRetry={onRetryWorld} />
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
              onClick={() => onSwitchMode('login')}
            >
              登录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'tab active' : 'tab'}
              data-testid="tab-register"
              onClick={() => onSwitchMode('register')}
            >
              注册
            </button>
          </div>
          <form className="auth-form" data-testid="auth-form" onSubmit={onSubmit}>
            <label>
              用户名
              <input
                name="username"
                autoComplete="username"
                value={username}
                onChange={(e) => onUsernameChange(e.target.value)}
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
                  onChange={(e) => onNicknameChange(e.target.value)}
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
                onChange={(e) => onPasswordChange(e.target.value)}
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
            onClick={onGitHubLogin}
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
                  onClick={() => onJoinRoom('')}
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
                  onClick={() => onJoinRoom('training')}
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
                      onClick={onCancelQueue}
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
              onJoinRoom={onJoinRoom}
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
  );
}
