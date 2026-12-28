import type { GameSessionDebug } from '../net/game-client';
import { vehicleTypeLabel } from '../net/vehicle-state';

export interface VehicleHudProps {
  debug: GameSessionDebug | null;
  onEnter?: (vehicleId: number) => void;
  onExit?: () => void;
  onSwitchSeat?: (seat: number) => void;
  onCycleSeat?: () => void;
}

/**
 * 载具 HUD：显示当前乘坐载具的座位/速度/血量/乘客，以及靠近载具时的
 * 上下车交互提示。数据来自 10Hz 节流的服务器载具状态/事件。
 */
export function VehicleHud({ debug, onEnter, onExit, onSwitchSeat, onCycleSeat }: VehicleHudProps) {
  const local = debug?.localVehicle ?? null;
  const near = debug?.nearVehicle ?? null;
  const notice = debug?.vehicleNotice ?? null;
  if (!local && !near && !notice) return null;

  const occupiedBySeat = new Map((local?.occupants ?? []).map((o) => [o.seat, o.playerId]));
  const localId = debug?.playerId ?? 0;

  return (
    <div className="vehicle-hud" data-testid="vehicle-hud">
      {local && (
        <div className="vehicle-riding" data-testid="vehicle-riding">
          <div className="vehicle-head">
            <strong>载具：{vehicleTypeLabel(local.type)}</strong>
            <span data-testid="vehicle-id">#{local.vehicleId}</span>
          </div>
          <div className="vehicle-status" data-testid="vehicle-status">
            座位 {local.seat + 1}/{local.seatCount}
            {local.driver ? ' · 驾驶' : ' · 乘客'} · 速度 {local.speed.toFixed(1)} m/s · 血量{' '}
            {local.health}/{local.maxHealth} · 乘客 {local.occupants.length}/{local.seatCount}
          </div>
          <div className="vehicle-passengers" data-testid="vehicle-passengers">
            {local.occupants.length === 0
              ? '无乘客'
              : local.occupants
                  .slice()
                  .sort((a, b) => a.seat - b.seat)
                  .map(
                    (o) =>
                      `${o.seat + 1}号位 ${o.playerId === localId ? '你' : `玩家#${o.playerId}`}`,
                  )
                  .join(' · ')}
          </div>
          <div className="vehicle-seats" data-testid="vehicle-seats">
            {Array.from({ length: local.seatCount }, (_, seat) => {
              const occupant = occupiedBySeat.get(seat);
              const isSelf = seat === local.seat;
              const disabled = isSelf || (occupant !== undefined && occupant !== localId && !isSelf);
              return (
                <button
                  key={seat}
                  type="button"
                  className={`btn secondary vehicle-seat${isSelf ? ' active' : ''}`}
                  data-testid={`vehicle-seat-${seat}`}
                  data-active={isSelf ? 'true' : 'false'}
                  data-occupied={occupant ? 'true' : 'false'}
                  disabled={disabled}
                  onClick={() => onSwitchSeat?.(seat)}
                >
                  {seat + 1}号位
                  {isSelf ? '（当前）' : occupant ? '（占用）' : ''}
                </button>
              );
            })}
          </div>
          <div className="vehicle-actions">
            <button
              type="button"
              className="btn secondary"
              data-testid="vehicle-cycle-seat"
              onClick={() => onCycleSeat?.()}
            >
              切换座位（Q）
            </button>
            <button
              type="button"
              className="btn secondary"
              data-testid="vehicle-exit"
              onClick={() => onExit?.()}
            >
              下车（E）
            </button>
          </div>
        </div>
      )}
      {!local && near && (
        <div className="vehicle-near" data-testid="vehicle-prompt">
          靠近 {vehicleTypeLabel(near.type)}（#{near.vehicleId}）· 距离 {near.distance.toFixed(1)} m ·
          按 E 上车
          <button
            type="button"
            className="btn"
            data-testid="vehicle-enter"
            onClick={() => onEnter?.(near.vehicleId)}
          >
            上车
          </button>
        </div>
      )}
      {notice && (
        <p className="vehicle-notice" data-testid="vehicle-notice">
          {notice}
        </p>
      )}
    </div>
  );
}
