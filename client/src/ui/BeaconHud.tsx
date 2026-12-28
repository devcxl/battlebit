import { BeaconAction, type BeaconState } from '../protocol';
import { beaconReasonLabel } from '../net/event-feed';
import type { GameSessionDebug } from '../net/game-client';

export interface BeaconHudProps {
  debug: GameSessionDebug | null;
  onBeaconRequest?: (action: number) => void;
}

function formatSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

function teamLabel(team: number): string {
  if (team === 1) return '蓝队';
  if (team === 2) return '红队';
  return '中立';
}

/**
 * 小队重生信标 HUD（独立组件）：仅队长显示可用放置按钮、2 分钟冷却倒计时、
 * 同队信标唯一/状态/HP/销毁与放置拒绝原因。数据来自服务器 10Hz BeaconState。
 */
export function BeaconHud({ debug, onBeaconRequest }: BeaconHudProps) {
  const state: BeaconState | null | undefined = debug?.beacons;
  const squad = debug?.squad ?? null;
  const localId = debug?.playerId ?? 0;
  const inSquad = Boolean(squad && squad.squadId !== '');
  const isLeader = inSquad && squad?.leaderId === localId;
  const denied = debug?.beaconDenied?.reason ?? null;
  const cooldownMs = state?.cooldownRemainingMs ?? 0;
  const cooldownTotalMs = state?.cooldownTotalMs ?? 0;
  const activeId = state?.activeBeaconId ?? '';
  const active = state?.beacons.find((b) => b.id === activeId) ?? null;
  const canPlace = Boolean(state?.canPlace) && isLeader && !cooldownMs && !state?.hasActiveBeacon;

  let statusText = '等待服务器信标状态…';
  if (state) {
    if (!inSquad) statusText = '未加入小队，无法放置信标';
    else if (!isLeader) statusText = '仅小队队长可放置信标';
    else if (state.hasActiveBeacon) statusText = `小队已有信标 ${state.activeBeaconId}（同时仅 1 个）`;
    else if (cooldownMs > 0) statusText = `冷却中，剩余 ${formatSeconds(cooldownMs)}s`;
    else if (state.canPlace) statusText = '就绪：可在当前位置放置小队信标';
    else statusText = '当前状态不可放置信标';
  }

  return (
    <div
      className="beacon-hud"
      data-testid="beacon-hud"
      data-has-state={state ? 'true' : 'false'}
      data-leader={isLeader ? 'true' : 'false'}
      data-in-squad={inSquad ? 'true' : 'false'}
    >
      <h3>小队重生信标（T28）</h3>
      <p className="hint" data-testid="beacon-status">
        {statusText}
      </p>
      <p className="hint" data-testid="beacon-cooldown" data-remaining-ms={cooldownMs}>
        冷却：{formatSeconds(cooldownMs)}s
        {cooldownTotalMs > 0 ? ` / ${formatSeconds(cooldownTotalMs)}s` : ''}
      </p>
      {denied && (
        <p className="error" role="alert" data-testid="beacon-error">
          {beaconReasonLabel(denied)}
        </p>
      )}
      <div className="beacon-actions">
        <button
          type="button"
          className="btn secondary"
          data-testid="beacon-place"
          disabled={!canPlace}
          title={statusText}
          onClick={() => onBeaconRequest?.(BeaconAction.Place)}
        >
          放置小队信标 (N)
        </button>
      </div>
      {active && (
        <p className="hint" data-testid="beacon-active" data-beacon-id={active.id}>
          当前信标 {active.id} · HP {active.health}/{active.maxHealth} · 位置{' '}
          {active.posX.toFixed(1)}, {active.posZ.toFixed(1)}
        </p>
      )}
      <ul data-testid="beacon-list">
        {(state?.beacons ?? []).map((b) => (
          <li key={b.id} data-testid={`beacon-${b.id}`} data-team={b.team}>
            {b.id} · {teamLabel(b.team)} · HP {b.health}/{b.maxHealth}
            {b.remainingMs > 0 ? ` · 剩余 ${formatSeconds(b.remainingMs)}s` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}
