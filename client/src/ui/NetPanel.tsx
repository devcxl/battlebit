import { useEffect, useRef, useState } from 'react';
import { getAccessToken } from '../auth/api';
import { GameSession } from '../net/game-client';
import { getWeaponByNumericId } from '../combat/weapons';
import { BattleHud } from './BattleHud';
import { VehicleHud } from './VehicleHud';
import { EngineerHud } from './EngineerHud';
import { PlaceablesHud } from './PlaceablesHud';
import { SpecialHud } from './SpecialHud';
import { ReconHud } from './ReconHud';
import { LoadoutPanel } from './LoadoutPanel';
import { MatchSettlement } from './MatchSettlement';
import { useThrottledSessionDebug } from './use-throttled-debug';
import { GatewayVoiceTransport } from '../voice/transport';
import { setGatewayVoiceTransport, setLocalVoicePlayerId } from '../voice/gateway-bridge';
import {
  classShortLabel,
  defaultLoadoutForClass,
  loadoutReasonLabel,
  loadSavedLoadout,
} from '../classes/loadout';

function fmt(v: number | undefined | null): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return '—';
  return v.toFixed(2);
}

export function NetPanel({
  authenticated,
  onSessionChange,
  onSessionMapChange,
}: {
  authenticated: boolean;
  onSessionChange?: (session: GameSession | null) => void;
  onSessionMapChange?: (mapId: string) => void;
}) {
  const sessionRef = useRef<GameSession | null>(null);
  const [session, setSession] = useState<GameSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const voiceUnsubRef = useRef<(() => void) | null>(null);
  const onSessionChangeRef = useRef(onSessionChange);
  const onSessionMapChangeRef = useRef(onSessionMapChange);
  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);
  useEffect(() => {
    onSessionMapChangeRef.current = onSessionMapChange;
  }, [onSessionMapChange]);

  const debug = useThrottledSessionDebug(session, Boolean(session));

  useEffect(() => {
    if (!session || !debug) return;
    if (!joined && debug.status === 'closed') {
      // Remote close: keep the session panel visible with its error/last state.
    }
    if (debug.status === 'closed' || debug.status === 'error') {
      setJoined(false);
      voiceUnsubRef.current?.();
      voiceUnsubRef.current = null;
      setGatewayVoiceTransport(null);
      if (debug.error) setError(debug.error);
    }
  }, [session, debug, joined]);

  useEffect(() => {
    return () => {
      voiceUnsubRef.current?.();
      voiceUnsubRef.current = null;
      setGatewayVoiceTransport(null);
      setLocalVoicePlayerId(0);
      sessionRef.current?.disconnect();
      sessionRef.current = null;
      onSessionChangeRef.current?.(null);
    };
  }, []);


  const handleConnect = async () => {
    setError(null);
    const token = getAccessToken();
    if (!token) {
      setError('缺少登录令牌，请先登录');
      return;
    }
    setBusy(true);
    const loadout = loadSavedLoadout() ?? defaultLoadoutForClass('assault');
    const nextSession = new GameSession({ token, loadout });
    sessionRef.current = nextSession;
    setSession(nextSession);
    onSessionChangeRef.current?.(nextSession);
    setGatewayVoiceTransport(new GatewayVoiceTransport(nextSession.createVoiceGatewayLink()));
    voiceUnsubRef.current?.();
    voiceUnsubRef.current = nextSession.onPlayerIdChange((id) => setLocalVoicePlayerId(id));
    try {
      await nextSession.connect();
      const mapId = nextSession.getRoomMapId();
      if (mapId) onSessionMapChangeRef.current?.(mapId);
      const id = nextSession.getPlayerId();
      if (id > 0) setLocalVoicePlayerId(id);
      setJoined(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = () => {
    voiceUnsubRef.current?.();
    voiceUnsubRef.current = null;
    setGatewayVoiceTransport(null);
    setLocalVoicePlayerId(0);
    sessionRef.current?.disconnect();
    sessionRef.current = null;
    setSession(null);
    onSessionChangeRef.current?.(null);
    setJoined(false);
  };

  const pos = debug?.displayedPos ?? null;
  const authPos = debug?.authoritativePos ?? null;
  const predPos = debug?.predictedPos ?? null;
  const combat = debug?.combat;
  const hud = combat?.hud;
  const weapon = hud ? getWeaponByNumericId(hud.weaponNumericId) : undefined;
  const hitText =
    combat && combat.hitMarker > 0
      ? combat.hitKilled
        ? '击杀!'
        : combat.hitHeadshot
          ? '爆头命中!'
          : '命中!'
      : combat && combat.damageFlash > 0
        ? '受伤!'
        : '—';

  return (
    <div className="net-panel" data-testid="net-panel">
      <h2>联机移动（T8 权威仿真 / 预测和解 / T15 可玩闭环）</h2>
      {!authenticated && !joined ? (
        <p className="muted">登录后可加入房间，WASD 移动 · Shift 冲刺 · Space 跳跃。</p>
      ) : (
        <>
          <LoadoutPanel
            compact
            serverState={debug?.loadout ?? null}
            heading={joined ? '兵种与配装（重生前可更改）' : '兵种与配装（进入服务器前选择）'}
            onChange={(loadout) => {
              if (joined) sessionRef.current?.sendLoadout(loadout);
            }}
          />
          <div className="net-actions">
            {!joined ? (
              <button
                type="button"
                className="btn"
                data-testid="net-connect"
                onClick={handleConnect}
                disabled={busy}
              >
                {busy ? '连接中…' : '加入房间'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn secondary"
                  data-testid="net-disconnect"
                  onClick={handleDisconnect}
                >
                  离开房间
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  data-testid="hud-toggle"
                  onClick={() => setHudVisible((v) => !v)}
                >
                  {hudVisible ? '隐藏 HUD' : '显示 HUD'}
                </button>
              </>
            )}
          </div>
          <p className="hint">
            WASD 移动/驾驶/前倾偏航 · Shift 冲刺 · Space 跳跃/手刹/上升 · C 直升机下降/引爆 C4 · E 上下车 · Q/1-8 切枪/切座 · 左键开火 · 右键开镜 · R 换弹 · G 放置/持续治疗 · F 修复工事/拖拽 · H 绷带自疗 · P 放置治疗包 · N 放置小队信标 · X 放弃 · 点击场景锁定鼠标视角
          </p>
          {error && (
            <p className="error" role="alert" data-testid="net-error">
              {error}
            </p>
          )}
          {joined && (
            <BattleHud
              debug={debug}
              visible={hudVisible}
              onRespawn={(spawnId) => {
                sessionRef.current?.requestRespawn(spawnId);
              }}
              onSquadAction={(action, squadId) => {
                sessionRef.current?.sendSquadRequest(action, squadId ?? '');
              }}
              onBeaconRequest={(action) => {
                sessionRef.current?.sendBeaconRequest(action);
              }}
              onMedicalAction={(action, targetId) => {
                sessionRef.current?.sendMedicalRequest(action, targetId ?? 0);
              }}
              onChatSend={(channel, text) => {
                sessionRef.current?.sendChat(channel, text);
              }}
              onPlaceMarker={(markerType, scope) => {
                sessionRef.current?.placeMarker(markerType, scope);
              }}
              onDeleteMarker={(markerId) => {
                sessionRef.current?.deleteMarker(markerId);
              }}
            />
          )}
          {joined && (
            <>
              <VehicleHud
                debug={debug}
                onEnter={(vehicleId) => sessionRef.current?.requestVehicleEnter(vehicleId)}
                onExit={() => sessionRef.current?.requestVehicleExit()}
                onSwitchSeat={(seat) => sessionRef.current?.requestSeat(seat)}
                onCycleSeat={() => sessionRef.current?.requestCycleSeat()}
              />
              <EngineerHud
                debug={debug}
                onSelectVariant={(variant) => sessionRef.current?.selectRPGVariant(variant)}
                onRepairVehicle={(vehicleId) => sessionRef.current?.requestRepairVehicle(vehicleId)}
              />
              <PlaceablesHud
                debug={debug}
                onSelect={(kind) => sessionRef.current?.setPlaceableSelection(kind)}
                onPlace={(kind) => sessionRef.current?.requestPlacePlaceable(kind)}
                onDetonate={(targetId) => sessionRef.current?.requestDetonateC4(targetId)}
                onRepairStart={(targetId) => sessionRef.current?.requestRepairStart(targetId)}
                onRepairStop={() => sessionRef.current?.requestRepairStop()}
              />
              <SpecialHud
                debug={debug}
                onShield={(active) => sessionRef.current?.setShieldActive(active)}
                onSwing={(tool) => sessionRef.current?.swingMeleeTool(tool)}
                onGrappleFire={() => sessionRef.current?.fireGrapple()}
                onGrappleRelease={() => sessionRef.current?.releaseGrapple()}
                onAmmoKitPlace={(kind) => sessionRef.current?.placeAmmoKit(kind)}
              />
              <ReconHud
                debug={debug}
                onDeploy={() => sessionRef.current?.deployDrone()}
                onDetonate={() => sessionRef.current?.detonateDrone()}
                onRecall={() => sessionRef.current?.recallDrone()}
                onControl={(mx, mz, v) => sessionRef.current?.controlDrone(mx, mz, v)}
              />
              <MatchSettlement
                match={debug?.match ?? null}
                hud={hud ? { kills: hud.kills, deaths: hud.deaths, score: hud.kills * 100 } : null}
                localPlayerId={debug?.playerId ?? 0}
              />
            </>
          )}
          <dl data-testid="net-debug">
            <dt>状态</dt>
            <dd data-testid="net-status">{debug?.status ?? 'idle'}</dd>
            <dt>房间 / 玩家 / Tick</dt>
            <dd data-testid="net-tick">
              {debug?.roomId || '—'} · #{debug?.playerId ?? 0} · tick {debug?.serverTick ?? 0}
            </dd>
            <dt>地图</dt>
            <dd data-testid="net-map">{debug?.mapId || '—'}</dd>
            <dt>本地预测位置</dt>
            <dd data-testid="net-local-pos">
              {pos ? `${fmt(pos.x)}, ${fmt(pos.y)}, ${fmt(pos.z)}` : '—'}
            </dd>
            <dt>预测/显示误差</dt>
            <dd data-testid="net-pred-pos">
              {predPos && pos
                ? `${fmt(pos.x - predPos.x)}, ${fmt(pos.y - predPos.y)}, ${fmt(pos.z - predPos.z)}`
                : '—'}
            </dd>
            <dt>服务器权威位置</dt>
            <dd data-testid="net-authority-pos">
              {authPos ? `${fmt(authPos.x)}, ${fmt(authPos.y)}, ${fmt(authPos.z)}` : '—'}
            </dd>
            <dt>延迟 / 未确认</dt>
            <dd data-testid="net-latency">
              {debug?.latencyMs ?? 0} ms · {debug?.pendingInputs ?? 0} 输入
            </dd>
            <dt>Ack / 已发送</dt>
            <dd data-testid="net-ack">
              {debug?.lastProcessedSeq ?? 0} / {debug?.nextSeq ?? 0}
            </dd>
            <dt>纠偏 / 实体</dt>
            <dd data-testid="net-corrections">
              {debug?.corrections ?? 0} 次（最近 {fmt(debug?.lastCorrection)} m） ·{' '}
              {debug?.entities ?? 0} 个实体
            </dd>
            <dt>兵种 / 配装</dt>
            <dd data-testid="net-loadout">
              {debug?.loadout
                ? `${classShortLabel(debug.loadout.classId)} · 绷带 ${debug.loadout.bandages} · 护甲 ${debug.loadout.maxArmor} · ${
                    debug.loadout.isCaptain ? '队长' : '队员'
                  } · ${debug.loadout.applied ? '已生效' : '下次重生生效'}`
                : '—'}
            </dd>
            {debug?.loadout && !debug.loadout.accepted && (
              <dd className="error" role="alert" data-testid="loadout-rejection">
                配装被拒绝：{loadoutReasonLabel(debug.loadout.reason)}
              </dd>
            )}
            <dt>武器 / 弹药</dt>
            <dd data-testid="combat-weapon">
              {hud
                ? `${weapon?.name ?? `#${hud.weaponNumericId}`} · ${hud.ammo}/${hud.reserve}` +
                  (hud.reloading ? ' · 换弹中' : '') +
                  (hud.switching ? ' · 切枪中' : '') +
                  (hud.ads ? ' · 开镜' : '')
                : '—'}
            </dd>
            <dt>生命 / 护甲</dt>
            <dd data-testid="combat-vitals">
              {hud ? `${hud.dead ? '已阵亡' : '存活'} · HP ${hud.health} · 护甲 ${hud.armor}` : '—'}
            </dd>
            <dt>医疗 / 倒地</dt>
            <dd data-testid="net-medical">
              {debug?.medical
                ? `${debug.medical.dead ? '已阵亡' : debug.medical.downed ? '倒地' : '存活'} · HP ${debug.medical.health}/${debug.medical.maxHealth} · 绷带 ${debug.medical.bandages}/${debug.medical.maxBandages}` +
                  (debug.medical.draggingTargetId ? ` · 拖拽#${debug.medical.draggingTargetId}` : '') +
                  (debug.medical.draggedBy ? ` · 被拖拽#${debug.medical.draggedBy}` : '') +
                  (debug.medical.medicKitActive ? ' · 医疗包治疗中' : '')
                : '—'}
            </dd>
            <dt>小队信标</dt>
            <dd data-testid="net-beacon">
              {debug?.beacons
                ? `${debug.beacons.hasActiveBeacon ? `已放置 ${debug.beacons.activeBeaconId}` : '未放置'} · 冷却 ${(debug.beacons.cooldownRemainingMs / 1000).toFixed(1)}s${
                    debug.beacons.canPlace ? ' · 可放置' : ''
                  }`
                : '—'}
            </dd>
            <dt>命中反馈</dt>
            <dd data-testid="combat-hit">{hitText}</dd>
            <dt>击杀 / 死亡</dt>
            <dd data-testid="combat-score">
              {hud ? `${hud.kills} / ${hud.deaths}` : '—'}
            </dd>
            <dt>播报</dt>
            <dd data-testid="combat-feed">{debug?.feed?.length ? debug.feed[debug.feed.length - 1].text : '—'}</dd>
          </dl>
        </>
      )}
    </div>
  );
}
