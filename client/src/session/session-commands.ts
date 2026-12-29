import type { PlayerLoadout } from '../classes/loadout';
import type { GameSession } from '../net/game-client';

/** 大厅/对局加入流程的 UI 状态（单一加入流程，#157）。 */
export type JoinPhase = 'idle' | 'connecting' | 'queued' | 'joined' | 'error';

export interface JoinUiState {
  phase: JoinPhase;
  roomLabel?: string;
  queuePosition?: number;
  message?: string;
}

/**
 * 由 App 注入的会话生命周期动作（连接/排队/离开）。
 * 大厅与对局 UI 只通过 SessionCommands 触发，不自行创建/持有 GameSession。
 */
export interface SessionLifecycleHandlers {
  /** 连接房间：roomId='' 快速加入，'training' 训练场，其余为服务器列表房间 id。 */
  join(roomId: string): Promise<void>;
  /** 离开房间/取消排队并回大厅。 */
  leave(): void;
}

/**
 * 客户端统一的 Session/Command 公共接口：
 * - 连接/排队/离开/输入冻结等会话生命周期动作；
 * - 对局内玩家指令（配装/重生/小队/信标/医疗/聊天/标记/载具/工兵/放置物/特殊/侦察）。
 *
 * UI 组件只依赖该接口；实际 GameSession 由 App 内的 useSessionLifecycle 唯一持有并创建。
 * 无活动会话时（大厅/排队）生命周期动作仍有效，对局指令安全降级为 no-op（返回 false）。
 */
export interface SessionCommands {
  join(roomId: string): Promise<void>;
  leave(): void;
  cancelQueue(): void;
  setInputBlocked(blocked: boolean): void;
  disconnect(): void;

  sendLoadout(loadout: PlayerLoadout): boolean;
  requestRespawn(spawnId: string): boolean;
  sendSquadRequest(action: number, squadId?: string): boolean;
  sendBeaconRequest(action: number): boolean;
  sendMedicalRequest(action: number, targetId?: number): boolean;
  sendChat(channel: number, text: string): boolean;
  placeMarker(markerType: number, scope: number): boolean;
  deleteMarker(markerId: number): boolean;

  requestVehicleEnter(vehicleId: number): boolean;
  requestVehicleExit(): boolean;
  requestSeat(seat: number): boolean;
  requestCycleSeat(): boolean;
  triggerVehicleHorn(): boolean;
  requestRepairVehicle(vehicleId: number): boolean;
  selectRPGVariant(variant: string): boolean;

  setPlaceableSelection(kind: string): void;
  requestPlacePlaceable(kind: string): boolean;
  requestDetonateC4(targetId?: number): boolean;
  requestRepairStart(targetId?: number): boolean;
  requestRepairStop(): boolean;

  setShieldActive(active: boolean): boolean;
  swingMeleeTool(tool: string): boolean;
  fireGrapple(): boolean;
  releaseGrapple(): boolean;
  placeAmmoKit(kind: string): boolean;

  deployDrone(): boolean;
  detonateDrone(): boolean;
  recallDrone(): boolean;
  controlDrone(moveX: number, moveZ: number, vertical: number): boolean;
}

/**
 * 将当前 GameSession 适配为统一 SessionCommands；
 * 只做方法转发，不改变协议/预测/渲染语义。
 */
export function createSessionCommands(
  session: GameSession | null,
  lifecycle: SessionLifecycleHandlers,
): SessionCommands {
  const leave = () => lifecycle.leave();
  return {
    join: (roomId) => lifecycle.join(roomId),
    leave,
    cancelQueue: leave,
    setInputBlocked: (blocked) => session?.setInputBlocked(blocked),
    disconnect: () => session?.disconnect(),

    sendLoadout: (loadout) => session?.sendLoadout(loadout) ?? false,
    requestRespawn: (spawnId) => session?.requestRespawn(spawnId) ?? false,
    sendSquadRequest: (action, squadId) =>
      session?.sendSquadRequest(action, squadId ?? '') ?? false,
    sendBeaconRequest: (action) => session?.sendBeaconRequest(action) ?? false,
    sendMedicalRequest: (action, targetId) =>
      session?.sendMedicalRequest(action, targetId ?? 0) ?? false,
    sendChat: (channel, text) => session?.sendChat(channel, text) ?? false,
    placeMarker: (markerType, scope) => session?.placeMarker(markerType, scope) ?? false,
    deleteMarker: (markerId) => session?.deleteMarker(markerId) ?? false,

    requestVehicleEnter: (vehicleId) => session?.requestVehicleEnter(vehicleId) ?? false,
    requestVehicleExit: () => session?.requestVehicleExit() ?? false,
    requestSeat: (seat) => session?.requestSeat(seat) ?? false,
    requestCycleSeat: () => session?.requestCycleSeat() ?? false,
    triggerVehicleHorn: () => session?.triggerVehicleHorn() ?? false,
    requestRepairVehicle: (vehicleId) => session?.requestRepairVehicle(vehicleId) ?? false,
    selectRPGVariant: (variant) => session?.selectRPGVariant(variant) ?? false,

    setPlaceableSelection: (kind) => session?.setPlaceableSelection(kind),
    requestPlacePlaceable: (kind) => session?.requestPlacePlaceable(kind) ?? false,
    requestDetonateC4: (targetId) => session?.requestDetonateC4(targetId ?? 0) ?? false,
    requestRepairStart: (targetId) => session?.requestRepairStart(targetId ?? 0) ?? false,
    requestRepairStop: () => session?.requestRepairStop() ?? false,

    setShieldActive: (active) => session?.setShieldActive(active) ?? false,
    swingMeleeTool: (tool) => session?.swingMeleeTool(tool) ?? false,
    fireGrapple: () => session?.fireGrapple() ?? false,
    releaseGrapple: () => session?.releaseGrapple() ?? false,
    placeAmmoKit: (kind) => session?.placeAmmoKit(kind) ?? false,

    deployDrone: () => session?.deployDrone() ?? false,
    detonateDrone: () => session?.detonateDrone() ?? false,
    recallDrone: () => session?.recallDrone() ?? false,
    controlDrone: (moveX, moveZ, vertical) =>
      session?.controlDrone(moveX, moveZ, vertical) ?? false,
  };
}
