/**
 * 输入桥接（技术方案 §2.1）。
 * 键盘 WASD + 鼠标视角 → 玩家输入命令；战斗键位 → 战斗命令回调。
 * 负责 PointerLock 请求与状态跟踪（点击画布锁定鼠标）。
 */

import type { Player } from '../core/entities/player';

export interface CombatCommands {
  setFireHeld: (held: boolean) => void;
  reload: () => void;
  switchWeapon: (slot: number) => void;
  setAds: (ads: boolean) => void;
  throwGrenade: () => void;
  pause: () => void;
  setPointerLocked: (locked: boolean) => void;
}

export interface InputSettings {
  sensitivity: number;
  invertY: boolean;
}

export const DEFAULT_INPUT_SETTINGS: InputSettings = {
  sensitivity: 0.0022,
  invertY: false,
};

export class InputBridge {
  private keys = new Set<string>();
  private fireHeld = false;
  private adsHeld = false;
  private pointerLocked = false;
  private settings: InputSettings = { ...DEFAULT_INPUT_SETTINGS };

  constructor(
    private player: Player,
    private commands: CombatCommands,
    private canvas: HTMLElement,
  ) {}

  attach(): void {
    this.detach(); // 确保先清理旧监听器，防止重复绑定
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('mousemove', this.onMouseMove);
    this.canvas.addEventListener('click', this.onCanvasClick);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    window.addEventListener('blur', this.onFocusLost);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  detach(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('mousemove', this.onMouseMove);
    this.canvas.removeEventListener('click', this.onCanvasClick);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('blur', this.onFocusLost);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.pointerLocked = false;
    this.commands.setPointerLocked(false);
    this.releaseInputs();
  }

  setSettings(settings: InputSettings): void {
    this.settings = { ...settings };
  }

  /** 每帧调用：刷新移动输入与战斗状态 */
  update(): void {
    if (!this.pointerLocked) {
      this.player.applyInput({ forward: 0, strafe: 0 });
      this.player.setSprint(false);
      this.commands.setFireHeld(false);
      this.commands.setAds(false);
      return;
    }
    const forward = (this.keys.has('w') || this.keys.has('W') ? 1 : 0) -
                    (this.keys.has('s') || this.keys.has('S') ? 1 : 0);
    const strafe = (this.keys.has('d') || this.keys.has('D') ? 1 : 0) -
                   (this.keys.has('a') || this.keys.has('A') ? 1 : 0);
    this.player.applyInput({
      forward: forward as -1 | 0 | 1,
      strafe: strafe as -1 | 0 | 1,
    });
    this.player.setSprint(this.keys.has('Shift'));
    this.commands.setFireHeld(this.fireHeld);
    this.commands.setAds(this.adsHeld);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.pointerLocked && e.key !== 'Escape') return;
    if (e.repeat) return;
    this.keys.add(e.key);
    switch (e.key) {
      case 'r': case 'R': this.commands.reload(); break;
      case 'g': case 'G': this.commands.throwGrenade(); break;
      case '1': this.commands.switchWeapon(0); break;
      case '2': this.commands.switchWeapon(1); break;
      case '3': this.commands.switchWeapon(2); break;
      case ' ': this.player.queueJump(); e.preventDefault(); break;
      case 'Escape': this.commands.pause(); break;
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.key);
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;
    if (e.button === 0) this.fireHeld = true;      // 左键开火
    if (e.button === 2) this.adsHeld = true;       // 右键 ADS
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.fireHeld = false;
    if (e.button === 2) this.adsHeld = false;
  };

  private onCanvasClick = (): void => {
    this.canvas.requestPointerLock?.();
  };

  private onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private onPointerLockChange = (): void => {
    const wasLocked = this.pointerLocked;
    this.pointerLocked = document.pointerLockElement === this.canvas;
    this.commands.setPointerLocked(this.pointerLocked);
    if (!this.pointerLocked) {
      this.releaseInputs();
      if (wasLocked) this.commands.pause();
    }
  };

  private onFocusLost = (): void => {
    const wasLocked = this.pointerLocked;
    this.pointerLocked = false;
    this.commands.setPointerLocked(false);
    this.releaseInputs();
    if (wasLocked) this.commands.pause();
  };

  private onVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') this.onFocusLost();
  };

  private onMouseMove = (e: MouseEvent): void => {
    // 仅 PointerLock 激活时生效（锁定时 movementX/Y 才有意义）
    if (!this.pointerLocked) return;
    this.player.look(
      -e.movementX * this.settings.sensitivity,
      (this.settings.invertY ? 1 : -1) * e.movementY * this.settings.sensitivity,
    );
  };

  private releaseInputs(): void {
    this.keys.clear();
    this.fireHeld = false;
    this.adsHeld = false;
    this.player.setSprint(false);
    this.commands.setFireHeld(false);
    this.commands.setAds(false);
  }
}
