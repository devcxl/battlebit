import { useCallback, useEffect, useRef, useState } from 'react';
import {
  WorldRenderer,
  createInitialWorldUiState,
  type WorldUiState,
} from '../render/world-renderer';
import { getMapDefinition, parseWorldQuery } from '../render/map-registry';
import { parseDebugQuery } from '../render/debug-overlay';
import { CommandBus } from '../state/command-bus';
import { WorldStore } from '../state/world-store';
import { useWorldUiSnapshot } from '../state/use-world-ui';
import { useGameSettings } from '../state/use-game-settings';
import { useSessionLifecycle } from '../session/use-session-lifecycle';
import { useWorldRenderer } from '../session/use-world-renderer';
import { LobbyPanel } from './LobbyPanel';
import { RoomView } from './RoomView';
import { NetPanel } from './NetPanel';
import { WorldDebugPanel } from './WorldDebugPanel';
import { QualityNotice } from './QualityNotice';
import { SettingsModal } from './SettingsModal';
import { WorldLoadingOverlay } from './WorldLoadingOverlay';
import { useAuthController } from './use-auth-controller';
import type { HealthState } from './app-types';

export type { JoinPhase, JoinUiState } from '../session/session-commands';

/**
 * 客户端组合根：
 * - 持有 WorldStore / CommandBus / WorldRenderer 与统一 SessionCommands；
 * - 组合大厅、对局 HUD、设置、引导、调试模块；
 * - 不直接承载业务表单与 HUD 细节（分别位于 LobbyPanel / RoomView / SettingsModal / WorldDebugPanel）。
 */
export function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<WorldRenderer | null>(null);
  const storeRef = useRef<WorldStore<WorldUiState> | null>(null);
  const busRef = useRef<CommandBus | null>(null);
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
  const initialMapId = initialQueryRef.current.mapId;
  const [renderMapId, setRenderMapId] = useState(initialMapId);
  if (!storeRef.current) {
    storeRef.current = new WorldStore<WorldUiState>(createInitialWorldUiState());
  }
  if (!busRef.current) {
    busRef.current = new CommandBus();
  }
  const store = storeRef.current;
  const bus = busRef.current;

  const [health, setHealth] = useState<HealthState>('checking');
  const [debugVisible, setDebugVisible] = useState(Boolean(initialDebugRef.current));
  const [onboardingReplayRequested, setOnboardingReplayRequested] = useState(false);

  const sessionLifecycle = useSessionLifecycle({
    bus,
    rendererRef,
    initialMapId,
    setRenderMapId,
  });
  const {
    commands,
    debug,
    joined,
    joinedRoomId,
    joinState,
    hudVisible,
    setHudVisible,
    gameMenuOpen,
    setGameMenuOpen,
  } = sessionLifecycle;

  const auth = useAuthController({ onBeforeLogout: commands.leave });
  const {
    settingsOpen,
    settingsTab,
    setSettingsTab,
    openSettings,
    closeSettings,
  } = auth;

  const { worldLoad, retryWorld } = useWorldRenderer({
    mountRef,
    rendererRef,
    store,
    bus,
    renderMapId,
    activeSessionRef: sessionLifecycle.activeSessionRef,
    wantFirstPersonRef: sessionLifecycle.wantFirstPersonRef,
  });

  // 细粒度订阅：调试面板关闭时大厅只订阅渲染状态/错误字符串，避免 10Hz stats 整树重渲染。
  const { world, worldStatus, worldError, qualityNotice } = useWorldUiSnapshot(
    store,
    debugVisible,
  );
  const gameSettings = useGameSettings();

  const requestOnboardingReplay = useCallback(() => setOnboardingReplayRequested(true), []);
  const consumeOnboardingReplay = useCallback(() => setOnboardingReplayRequested(false), []);
  const replayOnboardingFromSettings = useCallback(() => {
    closeSettings();
    setOnboardingReplayRequested(true);
  }, [closeSettings]);

  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const markInteractive = () => {
      try {
        if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
          performance.mark('battlebit:interactive');
        }
      } catch {
        // Performance marks are diagnostic only.
      }
    };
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

  // 弹窗/菜单打开时通过统一 SessionCommands 冻结游戏键鼠输入。
  useEffect(() => {
    commands.setInputBlocked(settingsOpen || gameMenuOpen);
  }, [commands, settingsOpen, gameMenuOpen]);

  // 设置中心「减少动态效果」同步到文档根节点，与 CSS prefers-reduced-motion 并列生效。
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (gameSettings.reducedMotion) {
      document.documentElement.setAttribute('data-reduced-motion', 'true');
    } else {
      document.documentElement.removeAttribute('data-reduced-motion');
    }
  }, [gameSettings.reducedMotion]);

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
          closeSettings();
          return;
        }
        if (joined) {
          event.preventDefault();
          setGameMenuOpen((open) => !open);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, joined, closeSettings, setGameMenuOpen]);

  return (
    <main className={`shell ${joined ? 'in-room' : 'lobby'}`}>
      <div className="scene" ref={mountRef} data-testid="scene-mount" />
      <WorldLoadingOverlay
        state={worldLoad}
        mapLabel={getMapDefinition(renderMapId)?.label}
        onRetry={retryWorld}
      />

      {!joined && (
        <LobbyPanel
          health={health}
          worldStatus={worldStatus}
          worldError={worldError}
          worldLoadWarning={worldLoad.warning}
          onRetryWorld={retryWorld}
          auth={auth.auth}
          mode={auth.mode}
          username={auth.username}
          password={auth.password}
          nickname={auth.nickname}
          authError={auth.authError}
          notice={auth.notice}
          busy={auth.busy}
          onUsernameChange={auth.setUsername}
          onPasswordChange={auth.setPassword}
          onNicknameChange={auth.setNickname}
          onSwitchMode={auth.switchMode}
          onSubmit={(event) => void auth.handleSubmit(event)}
          onGitHubLogin={auth.startGitHubLogin}
          joinState={joinState}
          joined={joined}
          joinedRoomId={joinedRoomId}
          onJoinRoom={(roomId) => void commands.join(roomId)}
          onCancelQueue={commands.cancelQueue}
          onboardingReplayRequested={onboardingReplayRequested}
          onOnboardingReplay={requestOnboardingReplay}
          onOpenSettings={openSettings}
        />
      )}

      {joined && (
        <RoomView
          commands={commands}
          debug={debug}
          roomId={joinedRoomId}
          hudVisible={hudVisible}
          onToggleHud={() => setHudVisible((v) => !v)}
          menuOpen={gameMenuOpen}
          onMenuOpen={() => setGameMenuOpen(true)}
          onMenuClose={() => setGameMenuOpen(false)}
          onOpenSettings={() => openSettings('game')}
          onboardingReplayRequested={onboardingReplayRequested}
          onOnboardingReplayConsumed={consumeOnboardingReplay}
          onReplayOnboarding={requestOnboardingReplay}
        />
      )}

      <NetPanel debug={debug} visible={debugVisible} />

      {debugVisible && world && world.status === 'ready' && (
        <WorldDebugPanel
          world={world}
          bus={bus}
          onWeaponChange={(weaponId) => rendererRef.current?.setWeaponId(weaponId)}
          onClassChange={(classId) => rendererRef.current?.setCharacterClass(classId)}
        />
      )}

      <QualityNotice notice={qualityNotice} />

      <SettingsModal
        open={settingsOpen}
        tab={settingsTab}
        onTabChange={setSettingsTab}
        onClose={closeSettings}
        authenticated={auth.auth.status === 'authenticated'}
        user={auth.auth.status === 'authenticated' ? auth.auth.user : null}
        identitiesLoading={auth.identitiesLoading}
        hasLocal={auth.hasLocal}
        hasLocalPassword={auth.hasLocalPassword}
        hasGitHub={auth.hasGitHub}
        profileError={auth.profileError}
        profileNotice={auth.profileNotice}
        currentPassword={auth.currentPassword}
        onCurrentPasswordChange={auth.setCurrentPassword}
        newPassword={auth.newPassword}
        onNewPasswordChange={auth.setNewPassword}
        resetNewPassword={auth.resetNewPassword}
        onResetNewPasswordChange={auth.setResetNewPassword}
        busy={auth.busy}
        onLogout={() => void auth.handleLogout()}
        onBindGitHub={() => void auth.handleBindGitHub()}
        onUnbindGitHub={() => void auth.handleUnbindGitHub()}
        onChangePassword={(e) => void auth.handleChangePassword(e)}
        onResetPassword={(e) => void auth.handleResetPassword(e)}
        onReplayOnboarding={replayOnboardingFromSettings}
      />
    </main>
  );
}
