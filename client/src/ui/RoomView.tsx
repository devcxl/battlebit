import { useEffect, useState } from 'react';
import type { GameSessionDebug } from '../net/game-client';
import type { SessionCommands } from '../session/session-commands';
import { saveLoadout, type PlayerLoadout } from '../classes/loadout';
import { BattleHud } from './BattleHud';
import { VehicleHud } from './VehicleHud';
import { EngineerHud } from './EngineerHud';
import { PlaceablesHud } from './PlaceablesHud';
import { SpecialHud } from './SpecialHud';
import { ReconHud } from './ReconHud';
import { LoadoutPanel } from './LoadoutPanel';
import { MatchSettlement } from './MatchSettlement';
import { KeyHelp } from './KeyHelp';
import { OnboardingCard } from './OnboardingCard';
import {
  markOnboardingCompleted,
  markOnboardingSkipped,
  shouldAutoShowOnboarding,
} from './onboarding-model';

export interface RoomViewProps {
  /** 统一 Session/Command 公共接口（由 App 的 useSessionLifecycle 提供）。 */
  commands: SessionCommands;
  debug: GameSessionDebug | null;
  roomId: string;
  hudVisible: boolean;
  onToggleHud: () => void;
  menuOpen: boolean;
  onMenuOpen: () => void;
  onMenuClose: () => void;
  onOpenSettings: () => void;
  /** 大厅/设置/菜单请求重看新手引导（当前对局内或下一次进房生效）。 */
  onboardingReplayRequested?: boolean;
  onOnboardingReplayConsumed?: () => void;
  onReplayOnboarding?: () => void;
}

const COMPACT_MAX_WIDTH = 1200;
const COMPACT_MAX_HEIGHT = 680;

function computeCompact(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < COMPACT_MAX_WIDTH || window.innerHeight < COMPACT_MAX_HEIGHT;
}

/** 小窗口/短屏自动折叠非核心 HUD 面板；宽屏保持完整布局。 */
function useCompactHud(): boolean {
  const [compact, setCompact] = useState(computeCompact);
  useEffect(() => {
    const onResize = () => setCompact(computeCompact());
    window.addEventListener('resize', onResize);
    onResize();
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return compact;
}

/** 对局内视图：HUD + 场景化面板 + 顶部菜单栏与暂停式游戏菜单。 */
export function RoomView({
  commands,
  debug,
  roomId,
  hudVisible,
  onToggleHud,
  menuOpen,
  onMenuOpen,
  onMenuClose,
  onOpenSettings,
  onboardingReplayRequested = false,
  onOnboardingReplayConsumed,
  onReplayOnboarding,
}: RoomViewProps) {
  const [pointerLocked, setPointerLocked] = useState(false);
  const compact = useCompactHud();
  // #207：进入对局默认收起非核心面板（所有视口），仅保留边缘入口与快捷键；按状态自动显示关键面板。
  const [panelsOpen, setPanelsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [onboardingVisible, setOnboardingVisible] = useState(
    () => onboardingReplayRequested || shouldAutoShowOnboarding(),
  );
  const [onboardingReset, setOnboardingReset] = useState(0);

  useEffect(() => {
    if (!onboardingReplayRequested) return;
    setOnboardingVisible(true);
    setOnboardingReset((value) => value + 1);
    onOnboardingReplayConsumed?.();
  }, [onboardingReplayRequested, onOnboardingReplayConsumed]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onChange = () => setPointerLocked(Boolean(document.pointerLockElement));
    document.addEventListener('pointerlockchange', onChange);
    onChange();
    return () => document.removeEventListener('pointerlockchange', onChange);
  }, []);

  const hud = debug?.combat?.hud;
  const displayRoomId = debug?.roomId || roomId || '—';
  const isTraining = displayRoomId === 'training';
  const hasVehicleAlert = Boolean(debug?.localVehicle || debug?.nearVehicle || debug?.vehicleNotice);
  const engineerActive = Boolean(
    debug?.tool ||
      debug?.loadout?.classId === 'engineer' ||
      debug?.loadout?.gadget === 'rpg7' ||
      debug?.loadout?.gadget === 'repair_tool',
  );
  const medicalCritical = Boolean(debug?.medical && (debug.medical.downed || debug.medical.dead));
  const hasCriticalExtra = hasVehicleAlert || engineerActive;
  const autoSideVisible = medicalCritical || hasCriticalExtra;

  const handleLoadoutChange = (loadout: PlayerLoadout) => {
    saveLoadout(loadout);
    commands.sendLoadout(loadout);
  };

  const vehicleHud = (
    <VehicleHud
      debug={debug}
      onEnter={(vehicleId) => commands.requestVehicleEnter(vehicleId)}
      onExit={() => commands.requestVehicleExit()}
      onSwitchSeat={(seat) => commands.requestSeat(seat)}
      onCycleSeat={() => commands.requestCycleSeat()}
      onHorn={() => commands.triggerVehicleHorn()}
    />
  );

  const extraHud = (
    <div className="room-extra-hud" data-testid="room-extra-hud">
      {vehicleHud}
      <EngineerHud
        debug={debug}
        onSelectVariant={(variant) => commands.selectRPGVariant(variant)}
        onRepairVehicle={(vehicleId) => commands.requestRepairVehicle(vehicleId)}
      />
      <PlaceablesHud
        debug={debug}
        onSelect={(kind) => commands.setPlaceableSelection(kind)}
        onPlace={(kind) => commands.requestPlacePlaceable(kind)}
        onDetonate={(targetId) => commands.requestDetonateC4(targetId)}
        onRepairStart={(targetId) => commands.requestRepairStart(targetId)}
        onRepairStop={() => commands.requestRepairStop()}
      />
      <SpecialHud
        debug={debug}
        onShield={(active) => commands.setShieldActive(active)}
        onSwing={(tool) => commands.swingMeleeTool(tool)}
        onGrappleFire={() => commands.fireGrapple()}
        onGrappleRelease={() => commands.releaseGrapple()}
        onAmmoKitPlace={(kind) => commands.placeAmmoKit(kind)}
      />
      <ReconHud
        debug={debug}
        onDeploy={() => commands.deployDrone()}
        onDetonate={() => commands.detonateDrone()}
        onRecall={() => commands.recallDrone()}
        onControl={(mx, mz, v) => commands.controlDrone(mx, mz, v)}
      />
    </div>
  );

  const criticalExtraHud = hasCriticalExtra ? (
    <div className="room-extra-hud" data-testid="room-extra-hud">
      {hasVehicleAlert ? vehicleHud : null}
      {engineerActive ? (
        <EngineerHud
          debug={debug}
          onSelectVariant={(variant) => commands.selectRPGVariant(variant)}
          onRepairVehicle={(vehicleId) => commands.requestRepairVehicle(vehicleId)}
        />
      ) : null}
    </div>
  ) : null;

  return (
    <>
      <div className="game-topbar" data-testid="game-topbar" data-ui-interactive="true">
        <button
          type="button"
          className="hud-icon-btn"
          data-testid="game-menu-button"
          onClick={menuOpen ? onMenuClose : onMenuOpen}
          aria-expanded={menuOpen}
          aria-label={menuOpen ? '返回游戏' : '游戏菜单'}
          title={menuOpen ? '返回游戏 (Esc)' : '游戏菜单 (Esc)'}
        >
          {menuOpen ? '×' : '☰'}
        </button>
        <button
          type="button"
          className="hud-icon-btn"
          data-testid="open-settings"
          onClick={onOpenSettings}
          aria-label="设置"
          title="设置"
        >
          ⚙
        </button>
        <button
          type="button"
          className="hud-icon-btn"
          data-testid="hud-toggle"
          onClick={onToggleHud}
          aria-pressed={!hudVisible}
          aria-label={hudVisible ? '隐藏 HUD' : '显示 HUD'}
          title={hudVisible ? '隐藏 HUD' : '显示 HUD'}
        >
          {hudVisible ? '◉' : '○'}
        </button>
        <button
          type="button"
          className="hud-icon-btn"
          data-testid="hud-panels-toggle"
          onClick={() => setPanelsOpen((v) => !v)}
          aria-expanded={panelsOpen}
          aria-controls="hud-side-left"
          aria-label={panelsOpen ? '收起面板' : '面板'}
          title={panelsOpen ? '收起面板' : '面板'}
        >
          ▤
        </button>
        {!panelsOpen && !autoSideVisible && (
          <button
            type="button"
            className="hud-icon-btn hud-panels-edge-icon"
            data-testid="hud-panels-edge-toggle"
            aria-label="展开面板"
            aria-expanded={panelsOpen}
            aria-controls="hud-side-left"
            title="面板"
            onClick={() => setPanelsOpen(true)}
          >
            ▤
          </button>
        )}
        <button
          type="button"
          className="hud-icon-btn"
          data-testid="hud-help-toggle"
          onClick={() => setHelpOpen((v) => !v)}
          aria-expanded={helpOpen}
          aria-controls="hud-key-help"
          aria-label={helpOpen ? '收起按键帮助' : '按键帮助'}
          title="按键帮助"
        >
          ?
        </button>
        <span className="sr-only game-room-label" data-testid="join-joined">
          房间 {displayRoomId}
        </span>
      </div>

      {isTraining && (
        <span className="game-training-label" data-testid="training-badge">
          训练场
        </span>
      )}

      {hudVisible && !pointerLocked && !menuOpen && !panelsOpen && !helpOpen && (
        <div
          className="pointer-lock-prompt"
          data-testid="pointer-lock-hint"
          data-locked="false"
          role="status"
          aria-live="polite"
        >
          <span className="pointer-lock-icon" aria-hidden="true">◎</span>
          <span className="pointer-lock-title">点击画面开始瞄准</span>
          <span className="pointer-lock-sub">锁定鼠标 · 按 Esc 释放</span>
        </div>
      )}

      {helpOpen && (
        <aside
          id="hud-key-help"
          className="hud-key-help-panel"
          data-testid="hud-key-help"
          data-ui-interactive="true"
          aria-label="按键帮助"
        >
          <div className="hud-section-head">
            <h3>按键帮助</h3>
            <button
              type="button"
              className="btn secondary small"
              onClick={() => setHelpOpen(false)}
            >
              关闭
            </button>
          </div>
          <KeyHelp />
        </aside>
      )}

      <BattleHud
        debug={debug}
        visible={hudVisible}
        compact={compact}
        panelsOpen={panelsOpen}
        extra={extraHud}
        criticalExtra={criticalExtraHud}
        onRespawn={(spawnId) => commands.requestRespawn(spawnId)}
        onSquadAction={(action, squadId) => commands.sendSquadRequest(action, squadId ?? '')}
        onBeaconRequest={(action) => commands.sendBeaconRequest(action)}
        onMedicalAction={(action, targetId) => commands.sendMedicalRequest(action, targetId ?? 0)}
        onChatSend={(channel, text) => commands.sendChat(channel, text)}
        onPlaceMarker={(markerType, scope) => commands.placeMarker(markerType, scope)}
        onDeleteMarker={(markerId) => commands.deleteMarker(markerId)}
      />

      <OnboardingCard
        debug={debug}
        visible={hudVisible && onboardingVisible}
        resetKey={`${displayRoomId}:${onboardingReset}`}
        onSkip={() => {
          markOnboardingSkipped();
          setOnboardingVisible(false);
        }}
        onComplete={() => {
          markOnboardingCompleted();
          setOnboardingVisible(false);
        }}
      />

      <MatchSettlement
        match={debug?.match ?? null}
        hud={hud ? { kills: hud.kills, deaths: hud.deaths, score: hud.kills * 100 } : null}
        localPlayerId={debug?.playerId ?? 0}
      />

      {menuOpen && (
        <div className="ui-modal game-menu-backdrop">
          <div
            className="ui-modal-card game-menu"
            role="dialog"
            aria-modal="true"
            aria-label="游戏菜单"
            data-testid="game-menu"
            data-ui-interactive="true"
          >
            <div className="settings-modal-head">
              <h2>游戏菜单</h2>
              <button
                type="button"
                className="btn secondary small"
                data-testid="game-menu-close"
                onClick={onMenuClose}
              >
                返回游戏
              </button>
            </div>
            <p className="hint">菜单打开时暂停键鼠射击/移动输入；按 Esc 也可关闭菜单。</p>
            <div className="game-menu-actions">
              <button
                type="button"
                className="btn secondary"
                data-testid="menu-open-settings"
                onClick={onOpenSettings}
              >
                设置
              </button>
              {onReplayOnboarding && (
                <button
                  type="button"
                  className="btn secondary"
                  data-testid="menu-onboarding-replay"
                  onClick={() => {
                    onReplayOnboarding();
                    onMenuClose();
                  }}
                >
                  重看新手引导
                </button>
              )}
              <button
                type="button"
                className="btn secondary"
                data-testid="net-disconnect"
                onClick={() => commands.leave()}
              >
                离开房间
              </button>
            </div>
            <LoadoutPanel
              serverState={debug?.loadout ?? null}
              heading="配装（局内更改将在下次重生生效）"
              onChange={handleLoadoutChange}
            />
          </div>
        </div>
      )}
    </>
  );
}
