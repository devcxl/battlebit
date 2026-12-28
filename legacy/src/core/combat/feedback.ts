export interface CombatFeedbackSnapshot {
  hitMarkerVisible: boolean;
  killMessage: string | null;
}

/**
 * 管理短生命周期的战斗 UI 提示。
 * 时间由固定时间步的比赛时间提供，避免依赖 DOM 时钟。
 */
export class CombatFeedback {
  private hitMarkerUntil = 0;
  private killMessageUntil = 0;
  private latestKillMessage: string | null = null;

  recordHit(now: number): void {
    this.hitMarkerUntil = now + 0.15;
  }

  recordKill(targetName: string, now: number): void {
    this.latestKillMessage = `击杀 ${targetName}`;
    this.killMessageUntil = now + 3;
  }

  reset(): void {
    this.hitMarkerUntil = 0;
    this.killMessageUntil = 0;
    this.latestKillMessage = null;
  }

  snapshot(now: number): CombatFeedbackSnapshot {
    return {
      hitMarkerVisible: now < this.hitMarkerUntil,
      killMessage: now < this.killMessageUntil ? this.latestKillMessage : null,
    };
  }
}
