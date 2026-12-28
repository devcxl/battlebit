/**
 * AI 调度器（技术方案 §7.4）。
 * 轮转调度：每帧最多对 6 个 Bot 执行完整决策（FSM + 感知 + 寻路），
 * 其余 Bot 仅沿当前路径移动（插值）。
 */

import { Bot } from '../entities/bot';
import type { Vec3 } from '../engine/math';

const DECISIONS_PER_FRAME = 6;

export class AIScheduler {
  private index = 0;

  tick(bots: Bot[], dt: number, playerPos?: Vec3): void {
    const n = Math.min(DECISIONS_PER_FRAME, bots.length);

    // 决策层：轮转一组 Bot
    for (let i = 0; i < n; i++) {
      const bot = bots[(this.index + i) % bots.length];
      bot.decide(dt, playerPos);
    }

    // 行动层：所有 Bot 执行移动
    for (const bot of bots) {
      bot.act(dt);
    }

    this.index = (this.index + n) % Math.max(1, bots.length);
  }
}
