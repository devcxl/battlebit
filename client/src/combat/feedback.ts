/**
 * 分级打击反馈控制器（#154）：小 / 中 / 大反馈的本地表现状态。
 *
 * - 小：开火后坐/枪口闪光/命中 marker 与音效已由 CombatEffects + Audio 路由负责；
 *   本控制器只跟踪需要节流/叠加的屏幕反馈。
 * - 中：击杀确认、受击方向红弧 + 短震、爆炸远震。
 * - 大：近爆炸/倒地/击杀 hit-stop（0.04–0.15s，可配置）+ 轻震屏。
 *
 * 约束：
 * - hit-stop 只输出本地表现 timeScale（0 冻结动画），不阻塞输入/网络/预测。
 * - 屏幕闪白/受击闪红 ≤3 次/秒；重叠命中取最长截止时间（max remaining）。
 * - 震屏偏移最后叠加到相机；实际强度由设置（shakeIntensity / reducedMotion）
 *   在相机层缩放，关闭震屏（intensity=0）时归零。
 * - 纯逻辑无 Three.js 依赖，可在 Node 单测中确定性验证。
 */

export interface HitStopConfig {
  enabled: boolean;
  /** 击杀 hit-stop（秒），有效范围 0.04–0.15。 */
  killSeconds: number;
  /** 爆头击杀 hit-stop（秒）。 */
  headshotSeconds: number;
  /** 本地倒地 hit-stop（秒）。 */
  downedSeconds: number;
  /** 本地阵亡 hit-stop（秒）。 */
  deathSeconds: number;
  /** 近爆炸 hit-stop（秒）。 */
  nearExplosionSeconds: number;
  /** 全局缩放 0–1（0 关闭；减少动态再 × reducedMotionScale）。 */
  scale: number;
  reducedMotionScale: number;
}

export interface FlashConfig {
  maxPerSecond: number;
  durationSeconds: number;
  /** 受击方向红弧显示时长（秒）。 */
  damageDirectionSeconds: number;
}

export interface ShakeConfig {
  amplitudeMeters: number;
  pitchRadians: number;
  yawRadians: number;
  rollRadians: number;
  /** 震动包络衰减率（1/s）。 */
  decayRate: number;
  /** 频率（Hz），确定性正弦叠加，无 Math.random。 */
  frequencyHz: number;
  damageScale: number;
  killScale: number;
  downedScale: number;
  deathScale: number;
  nearExplosionScale: number;
  /** 近/远爆炸判定半径（米）。 */
  nearExplosionRadius: number;
  farExplosionMaxDistance: number;
  reducedMotionScale: number;
}

export interface CombatFeedbackConfig {
  hitStop: HitStopConfig;
  flash: FlashConfig;
  shake: ShakeConfig;
}

export interface CombatFeedbackConfigPatch {
  hitStop?: Partial<HitStopConfig>;
  flash?: Partial<FlashConfig>;
  shake?: Partial<ShakeConfig>;
}

export interface ShakeOffset {
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  roll: number;
}

export interface DamageDirectionState {
  angleDeg: number;
  ttl: number;
  maxTtl: number;
}

export interface FeedbackEventResult {
  hitStopApplied: number;
  flashApplied: boolean;
  shakeApplied: number;
  grade: 'small' | 'medium' | 'large';
}

export interface CombatFeedbackState {
  hitStopRemaining: number;
  timeScale: number;
  flashRemaining: number;
  flashCountLastSecond: number;
  damageDirection: DamageDirectionState | null;
  shake: ShakeOffset;
  shakeEnvelope: number;
  reducedMotion: boolean;
  lastGrade: 'small' | 'medium' | 'large';
}

export const HIT_STOP_MIN_SECONDS = 0.04;
export const HIT_STOP_MAX_SECONDS = 0.15;

export function createDefaultCombatFeedbackConfig(): CombatFeedbackConfig {
  return {
    hitStop: {
      enabled: true,
      killSeconds: 0.06,
      headshotSeconds: 0.08,
      downedSeconds: 0.12,
      deathSeconds: 0.12,
      nearExplosionSeconds: 0.14,
      scale: 1,
      reducedMotionScale: 0.25,
    },
    flash: {
      maxPerSecond: 3,
      durationSeconds: 0.16,
      damageDirectionSeconds: 1.3,
    },
    shake: {
      amplitudeMeters: 0.014,
      pitchRadians: 0.022,
      yawRadians: 0.022,
      rollRadians: 0.012,
      decayRate: 9,
      frequencyHz: 27,
      damageScale: 0.55,
      killScale: 0.35,
      downedScale: 0.9,
      deathScale: 1,
      nearExplosionScale: 1.2,
      nearExplosionRadius: 8,
      farExplosionMaxDistance: 45,
      reducedMotionScale: 0.25,
    },
  };
}

export function mergeCombatFeedbackConfig(
  base: CombatFeedbackConfig,
  patch?: CombatFeedbackConfigPatch,
): CombatFeedbackConfig {
  if (!patch) return base;
  return {
    hitStop: { ...base.hitStop, ...(patch.hitStop ?? {}) },
    flash: { ...base.flash, ...(patch.flash ?? {}) },
    shake: { ...base.shake, ...(patch.shake ?? {}) },
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function emptyShake(): ShakeOffset {
  return { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0 };
}

export class CombatFeedbackController {
  private config: CombatFeedbackConfig;
  private reducedMotion = false;
  private hitStopRemaining = 0;
  private flashRemaining = 0;
  private flashTimes: number[] = [];
  private clock = 0;
  private damageDirection: DamageDirectionState | null = null;
  private shakeEnvelope = 0;
  private shakeClock = 0;
  private shake = emptyShake();
  private lastGrade: 'small' | 'medium' | 'large' = 'small';

  constructor(config?: CombatFeedbackConfigPatch) {
    this.config = mergeCombatFeedbackConfig(createDefaultCombatFeedbackConfig(), config);
  }

  get feedbackConfig(): CombatFeedbackConfig {
    return this.config;
  }

  setConfig(patch: CombatFeedbackConfigPatch): void {
    this.config = mergeCombatFeedbackConfig(this.config, patch);
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  setHitStopScale(scale: number): void {
    this.config.hitStop.scale = clamp(Number.isFinite(scale) ? scale : 1, 0, 1);
  }

  reset(): void {
    this.hitStopRemaining = 0;
    this.flashRemaining = 0;
    this.flashTimes = [];
    this.clock = 0;
    this.damageDirection = null;
    this.shakeEnvelope = 0;
    this.shakeClock = 0;
    this.shake = emptyShake();
    this.lastGrade = 'small';
  }

  private triggerHitStop(seconds: number): number {
    const cfg = this.config.hitStop;
    if (!cfg.enabled || cfg.scale <= 0 || seconds <= 0) return 0;
    const reduced = this.reducedMotion ? cfg.reducedMotionScale : 1;
    const duration = clamp(seconds, HIT_STOP_MIN_SECONDS, HIT_STOP_MAX_SECONDS) * cfg.scale * reduced;
    if (duration <= 0) return 0;
    // 重叠命中取最长截止（max remaining）。
    this.hitStopRemaining = Math.max(this.hitStopRemaining, duration);
    return duration;
  }

  /** 受击闪红/闪白节流：1 秒窗口内最多 maxPerSecond 次；重叠取最长剩余时间。 */
  private triggerFlash(): boolean {
    const cfg = this.config.flash;
    const windowStart = this.clock - 1;
    this.flashTimes = this.flashTimes.filter((t) => t > windowStart);
    if (this.flashTimes.length >= cfg.maxPerSecond) return false;
    this.flashTimes.push(this.clock);
    this.flashRemaining = Math.max(this.flashRemaining, cfg.durationSeconds);
    return true;
  }

  private triggerDamageDirection(angleDeg: number): void {
    const ttl = this.config.flash.damageDirectionSeconds;
    this.damageDirection = {
      angleDeg: Number.isFinite(angleDeg) ? angleDeg : 0,
      ttl,
      maxTtl: ttl,
    };
  }

  private triggerShake(scale: number): number {
    if (scale <= 0) return 0;
    const s = this.config.shake;
    const reduced = this.reducedMotion ? s.reducedMotionScale : 1;
    this.shakeEnvelope = Math.max(this.shakeEnvelope, scale * reduced);
    return scale * reduced;
  }

  /** 小：命中确认（无额外屏幕反馈）。 */
  onLocalHit(headshot = false): FeedbackEventResult {
    this.lastGrade = 'small';
    void headshot;
    return { hitStopApplied: 0, flashApplied: false, shakeApplied: 0, grade: 'small' };
  }

  /** 大：击杀/爆头击杀 hit-stop + 轻震屏。 */
  onLocalKill(headshot = false): FeedbackEventResult {
    this.lastGrade = 'large';
    const hs = this.config.hitStop;
    const hitStopApplied = this.triggerHitStop(
      headshot ? hs.headshotSeconds : hs.killSeconds,
    );
    const shakeApplied = this.triggerShake(this.config.shake.killScale);
    return { hitStopApplied, flashApplied: false, shakeApplied, grade: 'large' };
  }

  /** 中：本地受伤（红弧方向 + 短震 + 节流闪屏）。 */
  onLocalDamaged(damageAngleDeg = 0): FeedbackEventResult {
    this.lastGrade = 'medium';
    const flashApplied = this.triggerFlash();
    this.triggerDamageDirection(damageAngleDeg);
    const shakeApplied = this.triggerShake(this.config.shake.damageScale);
    return { hitStopApplied: 0, flashApplied, shakeApplied, grade: 'medium' };
  }

  /** 大：本地倒地（hit-stop + 重震屏 + 闪屏/红弧）。 */
  onLocalDowned(damageAngleDeg = 0): FeedbackEventResult {
    this.lastGrade = 'large';
    const flashApplied = this.triggerFlash();
    this.triggerDamageDirection(damageAngleDeg);
    const hitStopApplied = this.triggerHitStop(this.config.hitStop.downedSeconds);
    const shakeApplied = this.triggerShake(this.config.shake.downedScale);
    return { hitStopApplied, flashApplied, shakeApplied, grade: 'large' };
  }

  /** 大：本地阵亡（hit-stop + 震屏 + 闪屏）。 */
  onLocalDeath(damageAngleDeg = 0): FeedbackEventResult {
    this.lastGrade = 'large';
    const flashApplied = this.triggerFlash();
    this.triggerDamageDirection(damageAngleDeg);
    const hitStopApplied = this.triggerHitStop(this.config.hitStop.deathSeconds);
    const shakeApplied = this.triggerShake(this.config.shake.deathScale);
    return { hitStopApplied, flashApplied, shakeApplied, grade: 'large' };
  }

  /**
   * 爆炸反馈：distance 为本地玩家到爆心距离（米）。
   * 近爆炸（≤ nearExplosionRadius）→ 大（hit-stop + 强震）；
   * 远爆炸（≤ farExplosionMaxDistance）→ 中（按距离衰减的震动）。
   */
  onExplosion(distance: number): FeedbackEventResult {
    const s = this.config.shake;
    if (!Number.isFinite(distance) || distance > s.farExplosionMaxDistance) {
      return { hitStopApplied: 0, flashApplied: false, shakeApplied: 0, grade: 'medium' };
    }
    if (distance <= s.nearExplosionRadius) {
      this.lastGrade = 'large';
      const falloff = 1 - 0.4 * clamp(distance / Math.max(0.01, s.nearExplosionRadius), 0, 1);
      const hitStopApplied = this.triggerHitStop(this.config.hitStop.nearExplosionSeconds);
      const shakeApplied = this.triggerShake(s.nearExplosionScale * falloff);
      return { hitStopApplied, flashApplied: false, shakeApplied, grade: 'large' };
    }
    this.lastGrade = 'medium';
    const attenuation = 1 - (distance - s.nearExplosionRadius) / (s.farExplosionMaxDistance - s.nearExplosionRadius);
    const shakeApplied = this.triggerShake(clamp(attenuation, 0, 1) * 0.6);
    return { hitStopApplied: 0, flashApplied: false, shakeApplied, grade: 'medium' };
  }

  /** 由固定逻辑 tick 驱动（真实时间，不受 hit-stop 影响）。 */
  update(dt: number): void {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.25);
    if (safeDt <= 0) return;
    this.clock += safeDt;
    this.hitStopRemaining = Math.max(0, this.hitStopRemaining - safeDt);
    if (this.hitStopRemaining < 1e-4) this.hitStopRemaining = 0;
    this.flashRemaining = Math.max(0, this.flashRemaining - safeDt);
    if (this.flashRemaining < 1e-4) this.flashRemaining = 0;
    if (this.damageDirection) {
      this.damageDirection = {
        ...this.damageDirection,
        ttl: Math.max(0, this.damageDirection.ttl - safeDt),
      };
      if (this.damageDirection.ttl <= 0) this.damageDirection = null;
    }
    if (this.shakeEnvelope > 0) {
      this.shakeEnvelope *= Math.exp(-this.config.shake.decayRate * safeDt);
      if (this.shakeEnvelope < 1e-4) this.shakeEnvelope = 0;
      this.shakeClock += safeDt;
    } else {
      this.shake = emptyShake();
      this.shakeClock = 0;
    }
    if (this.shakeEnvelope > 0) {
      const s = this.config.shake;
      const t = this.shakeClock;
      const w = 2 * Math.PI * s.frequencyHz;
      const e = this.shakeEnvelope;
      this.shake = {
        x: Math.sin(w * 0.5 * t) * s.amplitudeMeters * e,
        y: Math.sin(w * 0.73 * t + 1.1) * s.amplitudeMeters * e,
        z: Math.sin(w * 0.61 * t + 2.3) * s.amplitudeMeters * 0.5 * e,
        pitch: Math.sin(w * t + 0.4) * s.pitchRadians * e,
        yaw: Math.cos(w * 0.87 * t) * s.yawRadians * e,
        roll: Math.sin(w * 0.67 * t + 1.7) * s.rollRadians * e,
      };
    }
    // 清理过期闪屏时间戳，避免长时间运行数组增长。
    if (this.flashTimes.length > 0) {
      const windowStart = this.clock - 1;
      this.flashTimes = this.flashTimes.filter((t) => t > windowStart);
    }
  }

  /** hit-stop 本地表现时间缩放：0 表示冻结动画；不影响输入/网络/预测。 */
  get timeScale(): number {
    return this.hitStopRemaining > 0 ? 0 : 1;
  }

  getShakeOffset(): ShakeOffset {
    return { ...this.shake };
  }

  getState(): CombatFeedbackState {
    return {
      hitStopRemaining: this.hitStopRemaining,
      timeScale: this.timeScale,
      flashRemaining: this.flashRemaining,
      flashCountLastSecond: this.flashTimes.length,
      damageDirection: this.damageDirection ? { ...this.damageDirection } : null,
      shake: { ...this.shake },
      shakeEnvelope: this.shakeEnvelope,
      reducedMotion: this.reducedMotion,
      lastGrade: this.lastGrade,
    };
  }
}
