import type { GameSessionDebug } from '../net/game-client';
import { loadReconClientConfig, reconClassAllowed } from '../recon/config';
import { classShortLabel } from '../classes/loadout';

export interface ReconHudProps {
  debug: GameSessionDebug | null;
  onDeploy?: () => void;
  onDetonate?: () => void;
  onRecall?: () => void;
  onControl?: (moveX: number, moveZ: number, vertical: number) => void;
}

const config = loadReconClientConfig();

export function ReconHud({ debug, onDeploy, onDetonate, onRecall, onControl }: ReconHudProps) {
  const recon = debug?.recon ?? null;
  const classId = recon?.classId || debug?.loadout?.classId || '';
  const gadget = debug?.loadout?.gadget || '';
  const isRecon = reconClassAllowed(classId, config.classes.air_drone) ||
    reconClassAllowed(classId, config.classes.marker_bonus);
  const isDroneGadget = gadget === config.airDrone.gadgetId;
  const canDeploy = isRecon && isDroneGadget;
  const active = Boolean(recon?.droneActive);
  const cooldown = recon?.droneCooldown ?? 0;
  const uses = recon?.droneUses ?? 0;
  const maxUses = recon?.droneMaxUses ?? config.airDrone.maxDeployments;
  const detected = recon?.detected ?? [];
  const teamDrones = recon?.drones ?? [];
  const notice = debug?.reconNotice ?? null;
  const relevant =
    isRecon ||
    isDroneGadget ||
    active ||
    detected.length > 0 ||
    teamDrones.length > 0 ||
    Boolean(notice) ||
    (recon !== null && recon.accepted === false);
  if (!relevant) return null;

  return (
    <div className="recon-hud" data-testid="recon-hud">
      <div className="recon-head">
        <strong>侦察装备</strong>
        <span data-testid="recon-state">兵种 {classId ? classShortLabel(classId) : '—'} · 装备 {gadget || '—'}</span>
      </div>
      <div className="recon-section" data-testid="recon-drone">
        <span>
          状态：{active ? '飞行中' : '未部署'} · 次数 {uses}/{maxUses}
          {cooldown > 0 ? ` · 冷却 ${cooldown.toFixed(1)}s` : ''}
          {active
            ? ` · HP ${recon?.droneHealth ?? 0}/${recon?.droneMaxHealth ?? 0} · 剩余 ${((recon?.droneExpireMs ?? 0) / 1000).toFixed(1)}s`
            : ''}
          {active
            ? ` · 位置 (${(recon?.droneX ?? 0).toFixed(1)}, ${(recon?.droneY ?? 0).toFixed(1)}, ${(recon?.droneZ ?? 0).toFixed(1)})`
            : ''}
        </span>
        <button
          type="button"
          className="btn secondary"
          data-testid="recon-btn-deploy"
          disabled={!canDeploy || cooldown > 0.01 || uses <= 0 || active}
          onClick={() => onDeploy?.()}
        >
          部署无人机
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="recon-btn-detonate"
          disabled={!active || !recon?.droneDetonateEnabled}
          onClick={() => onDetonate?.()}
        >
          引爆
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="recon-btn-recall"
          disabled={!active}
          onClick={() => onRecall?.()}
        >
          召回
        </button>
      </div>
      <div className="recon-controls" data-testid="recon-controls">
        <button type="button" data-testid="recon-ctrl-forward" disabled={!active} onClick={() => onControl?.(0, -1, 0)}>前进</button>
        <button type="button" data-testid="recon-ctrl-back" disabled={!active} onClick={() => onControl?.(0, 1, 0)}>后退</button>
        <button type="button" data-testid="recon-ctrl-left" disabled={!active} onClick={() => onControl?.(-1, 0, 0)}>左移</button>
        <button type="button" data-testid="recon-ctrl-right" disabled={!active} onClick={() => onControl?.(1, 0, 0)}>右移</button>
        <button type="button" data-testid="recon-ctrl-up" disabled={!active} onClick={() => onControl?.(0, 0, 1)}>上升</button>
        <button type="button" data-testid="recon-ctrl-down" disabled={!active} onClick={() => onControl?.(0, 0, -1)}>下降</button>
      </div>
      <div className="recon-section" data-testid="recon-scan">
        <span>
          扫描半径 {(recon?.droneScanRadius ?? config.airDrone.scanRadius).toFixed(1)}m · 发现 {detected.length} 个敌人
          {recon?.droneAutoMark ? ' · 自动标记' : ''}
        </span>
        <ul data-testid="recon-detected">
          {detected.map((d) => (
            <li key={d.playerId} data-testid={`recon-detected-${d.playerId}`}>
              敌人 #{d.playerId} · {d.distance.toFixed(1)}m
            </li>
          ))}
        </ul>
        <span data-testid="recon-team-drones">队伍无人机 {teamDrones.length}</span>
      </div>
      <div className="recon-section" data-testid="recon-marker-bonus">
        <span>
          侦察标记加成：{recon?.markerBonus ? '已生效' : '未生效'}
          {recon?.markerBonus
            ? ` · 时长 ×${recon.markerTtlMultiplier} · 冷却 ×${recon.markerCooldownMultiplier} · 上限 ${recon.markerMaxPerPlayer} · 距离 ×${recon.markerRangeMultiplier}`
            : ''}
        </span>
      </div>
      {notice && <p className="hint" data-testid="recon-notice">{notice}</p>}
    </div>
  );
}
