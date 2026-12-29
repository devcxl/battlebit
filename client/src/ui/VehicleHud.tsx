import type { GameSessionDebug } from '../net/game-client';
import { formatBindingKey, getGameSettings } from '../input/settings';
import {
  localGunState,
  vehicleSeatLabel,
  vehicleTypeLabel,
} from '../net/vehicle-state';

export interface VehicleHudProps {
  debug: GameSessionDebug | null;
  onEnter?: (vehicleId: number) => void;
  onExit?: () => void;
  onSwitchSeat?: (seat: number) => void;
  onCycleSeat?: () => void;
  onHorn?: () => void;
}

/**
 * 载具 HUD：显示当前乘坐载具的座位/速度/血量/乘客，以及靠近载具时的
 * 上下车交互提示。数据来自 10Hz 节流的服务器载具状态/事件。
 */
export function VehicleHud({ debug, onEnter, onExit, onSwitchSeat, onCycleSeat, onHorn }: VehicleHudProps) {
  const local = debug?.localVehicle ?? null;
  const near = debug?.nearVehicle ?? null;
  const notice = debug?.vehicleNotice ?? null;
  if (!local && !near && !notice) return null;

  const occupiedBySeat = new Map((local?.occupants ?? []).map((o) => [o.seat, o.playerId]));
  const localId = debug?.playerId ?? 0;
  const gun = localGunState(local);
  const isHeli = local?.type === 'helicopter';
  const isApc = local?.type === 'apc';
  const gunLabel = gun?.slot === '25mm_autocannon' ? '25mm 自动炮' : 'M134';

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
            {isHeli &&
              ` · 高度 ${local.y.toFixed(1)} m · 垂直 ${local.verticalSpeed.toFixed(1)} m/s`}
          </div>
          {gun && (
            <div className="vehicle-gun" data-testid="vehicle-gun">
              {gunLabel} 弹药 {gun.ammo} · 备弹 {gun.reserve} · 热量{' '}
              {Math.round(Math.min(1, Math.max(0, gun.heat)) * 100)}%
              {(gun.cooldown ?? 0) > 0 && !gun.reloading
                ? ` · 冷却 ${Math.max(0, gun.cooldown ?? 0).toFixed(2)}s`
                : ''}
              {gun.overheated ? ' · 过热' : ''}
              {gun.reloading ? ' · 换弹中' : ''}
              {isApc && gun.slot === '25mm_autocannon'
                ? ` · 炮塔 ${Math.round(((gun.aimYaw ?? 0) * 180) / Math.PI)}° / ${Math.round(((gun.aimPitch ?? 0) * 180) / Math.PI)}°`
                : ''}
            </div>
          )}
          {isHeli && local.driver && (
            <div className="vehicle-hints" data-testid="vehicle-hints">
              飞行：W/S 前倾/后倾 · A/D 偏航 · Space 上升 · C 下降 · 驾驶时鼠标俯仰
            </div>
          )}
          {isApc && local.driver && (
            <div className="vehicle-hints" data-testid="vehicle-hints">
              驾驶：W/S 油门/倒车 · A/D 转向 · 鼠标瞄准炮塔 · 左键开火 · R 换弹
            </div>
          )}
          {isApc && gun && gun.slot === '25mm_autocannon' && (
            <div className="vehicle-hints" data-testid="vehicle-gun-hints">
              25mm：屏幕中心准星 · 左键开火 · R 换弹（命中与爆炸由服务器判定）
            </div>
          )}
          {isHeli && gun && (
            <div className="vehicle-hints" data-testid="vehicle-gun-hints">
              机枪：鼠标瞄准 · 左键开火 · R 换弹（舱门射界受限）
            </div>
          )}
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
                  {vehicleSeatLabel(local.type, seat)}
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
              data-testid="vehicle-horn"
              onClick={() => onHorn?.()}
            >
              鸣笛（{formatBindingKey(getGameSettings().bindings.vehicleHorn)}）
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
