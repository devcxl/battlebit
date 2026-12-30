import { useMemo, useState, type FormEvent } from 'react';
import type { AuthMode, AuthState, HealthState } from './app-types';
import type { JoinUiState } from '../session/session-commands';
import { ServersPanel } from './ServersPanel';
import { LoadoutPanel } from './LoadoutPanel';
import { WorldLoadWarning } from './WorldLoadingOverlay';
import type { SettingsTab } from './SettingsModal';
import {
  classShortLabel,
  gadgetLabel,
  getClassDefinition,
  loadInitialLoadoutState,
} from '../classes/loadout';
import { getWeaponById } from '../combat/weapons';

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
 * 大厅特征模块：极简现代战术大厅。
 * 首屏突出快速加入 + 地图/模式 + 配装摘要（弹窗展开完整配装）+ 精简服务器列表；
 * 设置/战绩/账号/新手引导收进右上角小图标。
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
  const [loadoutOpen, setLoadoutOpen] = useState(false);
  const [loadoutRevision, setLoadoutRevision] = useState(0);

  const loadoutSummary = useMemo(() => {
    const initial = loadInitialLoadoutState();
    const loadout = initial.loadout;
    const classDef = getClassDefinition(loadout.classId);
    const primary = getWeaponById(loadout.primary);
    const armor = classDef?.armorOptions.find((a) => a.id === loadout.armor);
    return {
      classLabel: classShortLabel(loadout.classId),
      primaryLabel: primary?.name ?? loadout.primary,
      secondaryLabel: getWeaponById(loadout.secondary)?.name ?? loadout.secondary,
      armorLabel: armor?.name ?? loadout.armor,
      gadgetLabel: gadgetLabel(loadout.gadget),
    };
    // loadoutRevision 触发重新读取 localStorage 中的最新配装。
  }, [loadoutRevision]);

  const closeLoadout = () => {
    setLoadoutOpen(false);
    setLoadoutRevision((v) => v + 1);
  };

  return (
    <section className="panel lobby-panel lobby-v2" data-testid="lobby-panel">
      <header className="lobby-header">
        <div className="lobby-brand">
          <h1>BattleBit Remastered 多人版</h1>
          <p className="lobby-tagline">战术占点对抗 · 快速进入战场</p>
        </div>
        <div className="lobby-toolbar">
          {auth.status === 'authenticated' && (
            <span className="lobby-user">
              <strong data-testid="profile-nickname">{auth.user.nickname}</strong>
            </span>
          )}
          <button
            type="button"
            className="lobby-icon-btn"
            data-testid="open-settings"
            aria-label="设置"
            title="设置"
            onClick={() => onOpenSettings('account')}
          >
            ⚙
          </button>
          {auth.status === 'authenticated' && (
            <button
              type="button"
              className="lobby-icon-btn"
              data-testid="open-stats"
              aria-label="战绩"
              title="战绩"
              onClick={() => onOpenSettings('stats')}
            >
              ▥
            </button>
          )}
          {auth.status === 'authenticated' && (
            <button
              type="button"
              className="lobby-icon-btn"
              data-testid="lobby-onboarding-replay"
              aria-label="重看新手引导"
              title="重看新手引导"
              onClick={onOnboardingReplay}
            >
              ?
            </button>
          )}
        </div>
      </header>

      <dl className="status-row lobby-status">
        <dt className="sr-only">API 健康</dt>
        <dd data-testid="api-health">
          <span className={`status-dot ${health === 'ok' ? 'ok' : health === 'unavailable' ? 'bad' : ''}`} aria-hidden="true" />
          {health === 'checking' ? '检查中…' : health === 'ok' ? '正常' : '不可用'}
        </dd>
        <dt className="sr-only">世界渲染</dt>
        <dd data-testid="scene-state">
          <span className={`status-dot ${worldStatus === 'ready' ? 'ok' : worldStatus === 'error' ? 'bad' : ''}`} aria-hidden="true" />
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
        <div className="auth-anonymous lobby-auth">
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
        <div className="lobby-content">
          <section className="lobby-hero start-card" data-testid="start-game">
            <div className="lobby-hero-head">
              <span className="lobby-hero-kicker">开始游戏</span>
              <h2>黄金前线 · 快速模式</h2>
              <p className="lobby-hero-sub">2 分钟紧凑占点对抗，进入即战。</p>
            </div>
            <div className="lobby-hero-actions">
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
                className="btn secondary lobby-training-btn"
                data-testid="training-enter"
                onClick={() => onJoinRoom('training')}
                disabled={joinBusy}
                title="进入 400m 训练场立即练枪，随时离开返回大厅"
              >
                训练场
              </button>
            </div>
            <div className="lobby-modes" role="note" aria-label="地图与模式">
              <span className="lobby-mode-chip active">黄金前线 · 快速</span>
              <span className="lobby-mode-chip">盐线 2km · 征服 256</span>
              <span className="lobby-mode-chip">训练场 400m</span>
            </div>
            <p className="hint training-entry-hint" data-testid="training-entry-hint">
              训练场：立即练枪，随时可离开；不影响正式对局。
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
          </section>

          <section className="lobby-loadout" data-testid="lobby-loadout">
            <div className="lobby-loadout-summary" data-testid="lobby-loadout-summary">
              <div className="lobby-loadout-title">当前配装</div>
              <div className="lobby-loadout-line">
                <strong>{loadoutSummary.classLabel}</strong>
                <span aria-hidden="true">·</span>
                <span>{loadoutSummary.primaryLabel}</span>
                <span aria-hidden="true">·</span>
                <span>{loadoutSummary.armorLabel}</span>
                <span aria-hidden="true">·</span>
                <span>{loadoutSummary.gadgetLabel}</span>
              </div>
            </div>
            <button
              type="button"
              className="btn secondary small lobby-loadout-open"
              data-testid="lobby-loadout-open"
              onClick={() => setLoadoutOpen(true)}
            >
              配装
            </button>
          </section>

          <section className="lobby-servers">
            <ServersPanel
              onJoinRoom={onJoinRoom}
              activeRoomId={joined ? joinedRoomId : null}
              busy={joinBusy}
            />
          </section>
        </div>
      )}

      {loadoutOpen && (
        <div className="ui-modal lobby-loadout-modal" data-testid="loadout-modal">
          <div
            className="ui-modal-card lobby-loadout-modal-card"
            role="dialog"
            aria-modal="true"
            aria-label="配装"
            data-ui-interactive="true"
          >
            <div className="settings-modal-head">
              <h2>配装</h2>
              <button
                type="button"
                className="btn secondary small"
                data-testid="loadout-modal-close"
                onClick={closeLoadout}
              >
                完成
              </button>
            </div>
            <LoadoutPanel heading="兵种与配装" onChange={() => setLoadoutRevision((v) => v + 1)} />
          </div>
        </div>
      )}
    </section>
  );
}
