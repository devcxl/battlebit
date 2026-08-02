/**
 * 输入桥接（技术方案 §2.1）。
 * 键盘 WASD + 鼠标视角 → 玩家输入命令。
 * 只依赖 core 公开 API，不 import three。
 */

import type { Player } from '../core/entities/player';

export class InputBridge {
  private keys = new Set<string>();

  constructor(private player: Player) {}

  attach(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  detach(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
  }

  /** 每帧调用，将键盘状态写入玩家输入 */
  update(): void {
    const forward = (this.keys.has('w') || this.keys.has('W') ? 1 : 0) -
                    (this.keys.has('s') || this.keys.has('S') ? 1 : 0);
    const strafe = (this.keys.has('d') || this.keys.has('D') ? 1 : 0) -
                   (this.keys.has('a') || this.keys.has('A') ? 1 : 0);
    this.player.applyInput({
      forward: forward as -1 | 0 | 1,
      strafe: strafe as -1 | 0 | 1,
    });
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.keys.add(e.key);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.key);
  };
}
