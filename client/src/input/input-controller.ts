import { Button } from '../protocol';
import {
  GAME_ACTION_IDS,
  GAME_ACTIONS,
  type GameActionId,
  type GameBindingMap,
} from './settings';

/**
 * 事件驱动输入控制器（与 DOM 解耦的纯逻辑）：
 * - keydown / mousedown 立即记录按下边沿并进入动作缓冲（默认 0.15s 游戏时间），
 *   逻辑 tick 消费一次；快速点按即使落在同一渲染帧内也不会丢失。
 * - 忽略 event.repeat（由调用方传入 repeat 标记）。
 * - 持续动作（移动/冲刺/蹲/开火/瞄准/载具跳跃）读取 held 状态，离散动作走缓冲。
 * - 倒地/阵亡时清空移动与战斗按钮，医疗/支援动作仍可触发（与既有规则一致）。
 */

export const ACTION_BUFFER_SECONDS = 0.15;

export interface InputContext {
  dead: boolean;
  downed: boolean;
  riding: boolean;
  grounded: boolean;
  reloading: boolean;
  switching: boolean;
  grappling: boolean;
  shieldActive: boolean;
}

export interface InputTickResult {
  moveX: number;
  moveZ: number;
  buttons: number;
  /** 本 tick 消费的离散请求（由 GameSession 转为服务器请求）。 */
  actions: GameActionId[];
  /** 当前仍在缓冲窗口内等待合法时机的动作（调试/测试）。 */
  buffered: GameActionId[];
}

const GAMEPLAY_ACTION_IDS = GAME_ACTION_IDS.filter(
  (id) => !GAME_ACTIONS.find((a) => a.id === id)?.voice,
);

/** 倒地时仍允许触发的医疗/支援请求（与既有 KeyDown 行为一致）。 */
const DOWNED_ALLOWED_ACTIONS = new Set<GameActionId>([
  'bandage',
  'dragOrRepair',
  'medicKitPlace',
  'giveUp',
  'gadget',
]);

/** 需要转为服务器请求的离散动作（固定消费顺序）。 */
const DISCRETE_REQUEST_ACTIONS: GameActionId[] = [
  'interact',
  'gadget',
  'bandage',
  'dragOrRepair',
  'medicKitPlace',
  'giveUp',
  'beacon',
  'detonate',
];

export class InputController {
  private bindings: GameBindingMap;
  private readonly heldActions = new Set<GameActionId>();
  private readonly pressedAt = new Map<GameActionId, number>();
  private clock = 0;

  constructor(bindings: GameBindingMap) {
    this.bindings = { ...bindings };
  }

  setBindings(bindings: GameBindingMap): void {
    this.bindings = { ...bindings };
  }

  /** 推进逻辑游戏时间（仅由固定逻辑 tick 调用，暂停/菜单冻结时不会前进）。 */
  advance(dt: number): void {
    if (dt > 0) this.clock += dt;
  }

  getClock(): number {
    return this.clock;
  }

  private actionsForCode(code: string): GameActionId[] {
    const matched: GameActionId[] = [];
    for (const id of GAMEPLAY_ACTION_IDS) {
      if (this.bindings[id] === code) matched.push(id);
    }
    if (matched.length === 0) {
      // 保留方向键别名（与既有移动键行为兼容）。
      const alias: Partial<Record<string, GameActionId>> = {
        ArrowUp: 'moveForward',
        ArrowDown: 'moveBack',
        ArrowLeft: 'moveLeft',
        ArrowRight: 'moveRight',
      };
      const action = alias[code];
      if (action) matched.push(action);
    }
    return matched;
  }

  /** 键盘按下；repeat=true 时忽略边沿（仅保持 held）。返回是否匹配到动作。 */
  keyDown(code: string, repeat = false): boolean {
    const matched = this.actionsForCode(code);
    if (matched.length === 0) return false;
    for (const action of matched) {
      this.heldActions.add(action);
      if (!repeat) this.pressedAt.set(action, this.clock);
    }
    return true;
  }

  keyUp(code: string): void {
    for (const action of this.actionsForCode(code)) {
      this.heldActions.delete(action);
    }
  }

  mouseButtonCode(button: number): string {
    return `Mouse${button}`;
  }

  mouseDown(button: number): boolean {
    return this.keyDown(this.mouseButtonCode(button), false);
  }

  mouseUp(button: number): void {
    this.keyUp(this.mouseButtonCode(button));
  }

  /** 直接按下动作（测试/辅助输入）。 */
  pressAction(action: GameActionId): void {
    if (!GAMEPLAY_ACTION_IDS.includes(action)) return;
    this.heldActions.add(action);
    this.pressedAt.set(action, this.clock);
  }

  releaseAction(action: GameActionId): void {
    this.heldActions.delete(action);
  }

  isHeld(action: GameActionId): boolean {
    return this.heldActions.has(action);
  }

  getBufferedActions(): GameActionId[] {
    const now = this.clock;
    const out: GameActionId[] = [];
    for (const action of GAMEPLAY_ACTION_IDS) {
      const at = this.pressedAt.get(action);
      if (at !== undefined && now - at <= ACTION_BUFFER_SECONDS + 1e-9) out.push(action);
    }
    return out;
  }

  clearBuffers(): void {
    this.pressedAt.clear();
  }

  /** 释放所有按键/缓冲（焦点隔离、指针锁丢失、切窗、弹窗打开）。 */
  clearAll(): void {
    this.heldActions.clear();
    this.pressedAt.clear();
  }

  private isFresh(action: GameActionId, now: number): boolean {
    const at = this.pressedAt.get(action);
    if (at === undefined) return false;
    if (now - at > ACTION_BUFFER_SECONDS + 1e-9) {
      this.pressedAt.delete(action);
      return false;
    }
    return true;
  }

  /** 已按住或本帧/缓冲内有点按边沿：消费边沿并返回 true。 */
  private pressedOrHeld(action: GameActionId, now: number): boolean {
    if (this.heldActions.has(action)) {
      this.pressedAt.delete(action);
      return true;
    }
    if (this.isFresh(action, now)) {
      this.pressedAt.delete(action);
      return true;
    }
    return false;
  }

  /** 仅消费缓冲中的点按（离散动作）。 */
  private takePressed(action: GameActionId, legal: boolean, now: number): boolean {
    if (!legal) return false;
    if (this.isFresh(action, now)) {
      this.pressedAt.delete(action);
      return true;
    }
    return false;
  }

  tick(ctx: InputContext): InputTickResult {
    const now = this.clock;
    // 过期清理：保证窗口外的缓冲不会延迟误触发。
    for (const action of Array.from(this.pressedAt.keys())) {
      if (!this.isFresh(action, now)) this.pressedAt.delete(action);
    }

    const alive = !ctx.dead && !ctx.downed;
    const moveAllowed = alive && !ctx.grappling;
    let moveX = 0;
    let moveZ = 0;
    if (moveAllowed) {
      if (this.heldActions.has('moveForward')) moveZ -= 1;
      if (this.heldActions.has('moveBack')) moveZ += 1;
      if (this.heldActions.has('moveRight')) moveX += 1;
      if (this.heldActions.has('moveLeft')) moveX -= 1;
    }

    let buttons = 0;
    const actions: GameActionId[] = [];

    if (alive) {
      const fireActive = this.pressedOrHeld('fire', now);
      const aimActive = this.pressedOrHeld('aim', now);
      // Firing or aiming immediately drops sprint so the weapon raises and
      // the player can shoot without waiting for the sprint animation.
      if (this.heldActions.has('sprint') && !fireActive && !aimActive) buttons |= Button.Sprint;
      if (this.heldActions.has('crouch') || (ctx.riding && this.heldActions.has('detonate'))) {
        buttons |= Button.Crouch;
      }
      if (fireActive) buttons |= Button.Fire;
      if (aimActive) buttons |= Button.ADS;

      if (ctx.riding) {
        if (this.pressedOrHeld('jump', now)) buttons |= Button.Jump;
      } else if (this.takePressed('jump', ctx.grounded, now)) {
        buttons |= Button.Jump;
      }

      if (this.takePressed('reload', !ctx.reloading && !ctx.switching, now)) {
        buttons |= Button.Reload;
      }

      if (ctx.riding) {
        if (this.takePressed('switchWeapon', true, now)) actions.push('switchWeapon');
        if (this.takePressed('weaponSlot1', true, now)) actions.push('weaponSlot1');
        if (this.takePressed('weaponSlot2', true, now)) actions.push('weaponSlot2');
        if (this.takePressed('vehicleHorn', true, now)) actions.push('vehicleHorn');
      } else {
        if (this.takePressed('switchWeapon', !ctx.switching, now)) {
          buttons |= Button.SwitchWeapon;
        }
        if (this.takePressed('weaponSlot1', !ctx.switching, now)) {
          buttons |= Button.WeaponSlot1;
        }
        if (this.takePressed('weaponSlot2', !ctx.switching, now)) {
          buttons |= Button.WeaponSlot2;
        }
      }
    }

    // 离散/支援请求：固定优先级顺序消费（死亡时全部忽略，倒地时仅允许医疗相关）。
    for (const action of DISCRETE_REQUEST_ACTIONS) {
      if (action === 'interact') {
        if (this.takePressed(action, alive, now)) actions.push(action);
        continue;
      }
      const allowed = ctx.dead
        ? false
        : ctx.downed
          ? DOWNED_ALLOWED_ACTIONS.has(action)
          : true;
      if (action === 'detonate') {
        if (this.takePressed(action, allowed && !ctx.riding, now)) actions.push(action);
        continue;
      }
      if (this.takePressed(action, allowed, now)) actions.push(action);
    }

    if (!alive) {
      moveX = 0;
      moveZ = 0;
      buttons = 0;
    }

    return {
      moveX,
      moveZ,
      buttons,
      actions,
      buffered: this.getBufferedActions(),
    };
  }
}
