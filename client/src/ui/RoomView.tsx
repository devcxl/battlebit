import { useEffect, useState } from 'react';
import type { GameSession, GameSessionDebug } from '../net/game-client';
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

export interface RoomViewProps {
  session: GameSession | null;
  debug: GameSessionDebug | null;
  roomId: string;
  hudVisible: boolean;
  onToggleHud: () => void;
  menuOpen: boolean;
  onMenuOpen: () => void;
  onMenuClose: () => void;
  onOpenSettings: () => void;
  onLeaveRoom: () => void;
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
  session,
  debug,
  roomId,
  hudVisible,
  onToggleHud,
  menuOpen,
  onMenuOpen,
  onMenuClose,
  onOpenSettings,
  onLeaveRoom,
}: RoomViewProps) {
  const [pointerLocked, setPointerLocked] = useState(false);
  const compact = useCompactHud();
  const [panelsOpen, setPanelsOpen] = useState(!compact);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    setPanelsOpen(!compact);
  }, [compact]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onChange = () => setPointerLocked(Boolean(document.pointerLockElement));
    document.addEventListener('pointerlockchange', onChange);
    onChange();
    return () => document.removeEventListener('pointerlockchange', onChange);
  }, []);

  const hud = debug?.combat?.hud;
  const displayRoomId = debug?.roomId || roomId || '—';
  const hasVehicleAlert = Boolean(debug?.localVehicle || debug?.nearVehicle || debug?.vehicleNotice);

  const handleLoadoutChange = (loadout: PlayerLoadout) => {
    saveLoadout(loadout);
    session?.sendLoadout(loadout);
  };

  const vehicleHud = (
    <VehicleHud
      debug={debug}
      onEnter={(vehicleId) => session?.requestVehicleEnter(vehicleId)}
      onExit={() => session?.requestVehicleExit()}
      onSwitchSeat={(seat) => session?.requestSeat(seat)}
      onCycleSeat={() => session?.requestCycleSeat()}
    />
  );

  const extraHud = (
    <div className="room-extra-hud" data-testid="room-extra-hud">
      {vehicleHud}
      <EngineerHud
        debug={debug}
        onSelectVariant={(variant) => session?.selectRPGVariant(variant)}
        onRepairVehicle={(vehicleId) => session?.requestRepairVehicle(vehicleId)}
      />
      <PlaceablesHud
        debug={debug}
        onSelect={(kind) => session?.setPlaceableSelection(kind)}
        onPlace={(kind) => session?.requestPlacePlaceable(kind)}
        onDetonate={(targetId) => session?.requestDetonateC4(targetId)}
        onRepairStart={(targetId) => session?.requestRepairStart(targetId)}
        onRepairStop={() => session?.requestRepairStop()}
      />
      <SpecialHud
        debug={debug}
        onShield={(active) => session?.setShieldActive(active)}
        onSwing={(tool) => session?.swingMeleeTool(tool)}
        onGrappleFire={() => session?.fireGrapple()}
        onGrappleRelease={() => session?.releaseGrapple()}
        onAmmoKitPlace={(kind) => session?.placeAmmoKit(kind)}
      />
      <ReconHud
        debug={debug}
        onDeploy={() => session?.deployDrone()}
        onDetonate={() => session?.detonateDrone()}
        onRecall={() => session?.recallDrone()}
        onControl={(mx, mz, v) => session?.controlDrone(mx, mz, v)}
      />
    </div>
  );

  return (
    <>
      <div className="game-topbar" data-testid="game-topbar" data-ui-interactive="true">
        <button
          type="button"
          className="btn secondary small"
          data-testid="game-menu-button"
          onClick={menuOpen ? onMenuClose : onMenuOpen}
          aria-expanded={menuOpen}
        >
          {menuOpen ? '返回游戏' : '菜单 (Esc)'}
        </button>
        <button
          type="button"
          className="btn secondary small"
          data-testid="open-settings"
          onClick={onOpenSettings}
        >
          设置
        </button>
        <button
          type="button"
          className="btn secondary small"
          data-testid="hud-toggle"
          onClick={onToggleHud}
          aria-pressed={!hudVisible}
        >
          {hudVisible ? '隐藏 HUD' : '显示 HUD'}
        </button>
        <button
          type="button"
          className="btn secondary small"
          data-testid="hud-panels-toggle"
          onClick={() => setPanelsOpen((v) => !v)}
          aria-expanded={panelsOpen}
          aria-controls="hud-side-left"
        >
          {panelsOpen ? '收起面板' : '展开面板'}
        </button>
        <button
          type="button"
          className="btn secondary small"
          data-testid="hud-help-toggle"
          onClick={() => setHelpOpen((v) => !v)}
          aria-expanded={helpOpen}
          aria-controls="hud-key-help"
        >
          {helpOpen ? '收起按键' : '按键帮助'}
        </button>
        <span className="game-room-label" data-testid="join-joined">
          已加入服务器 {displayRoomId}
        </span>
        <span
          className="pointer-lock-hint"
          data-testid="pointer-lock-hint"
          data-locked={pointerLocked ? 'true' : 'false'}
        >
          {pointerLocked
            ? '按 Esc 释放鼠标'
            : '鼠标已释放 · 点击画面锁定视角（按 Esc 打开菜单）'}
        </span>
      </div>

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
        criticalExtra={hasVehicleAlert ? vehicleHud : null}
        onRespawn={(spawnId) => session?.requestRespawn(spawnId)}
        onSquadAction={(action, squadId) => session?.sendSquadRequest(action, squadId ?? '')}
        onBeaconRequest={(action) => session?.sendBeaconRequest(action)}
        onMedicalAction={(action, targetId) => session?.sendMedicalRequest(action, targetId ?? 0)}
        onChatSend={(channel, text) => session?.sendChat(channel, text)}
        onPlaceMarker={(markerType, scope) => session?.placeMarker(markerType, scope)}
        onDeleteMarker={(markerId) => session?.deleteMarker(markerId)}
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
              <button
                type="button"
                className="btn secondary"
                data-testid="net-disconnect"
                onClick={onLeaveRoom}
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
