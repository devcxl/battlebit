import type { WeaponConfig } from './weapons';
import type { WeaponAnimationConfigPatch } from '../render/weapon-animation';

/**
 * 客户端射击手感控制器（#154）：可学习后坐模式、动态散布/准星、开火节奏模拟。
 *
 * 重要约束：
 * - 不改动 shared/data/weapons.json 权威数值，不修改服务器命中/弹道/延迟补偿。
 * - 开火节奏只用于本地表现（枪口/后坐/准星）与按现有 ClientInput 协议发送的
 *   瞄准输入偏移；最终命中仍由服务器裁决。
 * - 由固定逻辑 tick 调用（dt 固定），默认 60Hz；测试可按 30/60/144 FPS 调用验证
 *   10 秒弹数与 fireRate*10 ±1 一致。
 */

export interface RecoilPatternConfig {
  /** 停火多久后开始复位（秒）。 */
  resetDelaySeconds: number;
  /** 复位速率（1/s，指数衰减：1-exp(-rate*dt)）。 */
  recoveryRate: number;
  /** 垂直后坐上抬系数：第 1 发到 rampShots 发从 start 线性升到 end。 */
  verticalRampStart: number;
  verticalRampEnd: number;
  rampShots: number;
  /** 水平漂移系数（乘武器 recoil.yaw），模式固定可学习。 */
  horizontalScale: number;
  /** 换弹/切枪/切武器清空后坐模式。 */
  resetOnReloadOrSwitch: boolean;
  /** 视觉镜头后坐（不改变真实瞄准输入）幅度比例。 */
  cameraKickScale: number;
  cameraKickDecay: number;
  /** 视觉后坐在减少动态模式下的缩放。 */
  reducedMotionScale: number;
  /** 开镜时后坐力缩放。 */
  adsScale: number;
}

export interface SpreadConfig {
  /** 持续射击散布增量（每发 baseSpread × bloomPerShot）。 */
  bloomPerShot: number;
  /** 散布增量上限（baseSpread 倍数）。 */
  maxBloomFactor: number;
  /** 停火多久后散布开始收紧（秒）。 */
  bloomDelaySeconds: number;
  /** 收紧速率（1/s）。 */
  bloomRecoveryRate: number;
  /** 移动散布系数：speed/maxSpeed 的比例叠加。 */
  moveSpreadScale: number;
  sprintSpreadScale: number;
  airborneSpreadScale: number;
  crouchSpreadScale: number;
  adsMoveScale: number;
  /** 准星间距换算（与 HUD 现有公式一致：base + spreadRad * gapScale）。 */
  crosshairGapScale: number;
  adsCrosshairBasePx: number;
  hipCrosshairBasePx: number;
  maxGapPx: number;
  adsMaxGapPx: number;
}

export interface WeaponFeelConfig {
  enabled: boolean;
  reducedMotion: boolean;
  reducedMotionScale: number;
  recoil: RecoilPatternConfig;
  spread: SpreadConfig;
  /** 视觉 ADS 过渡速率基准（1/s），ADS 目标使用武器 adsTime 时由动画层处理。 */
  adsBlendRate: number;
}

export type WeaponFeelConfigPatch = {
  [K in keyof WeaponFeelConfig]?: WeaponFeelConfig[K] extends object
    ? Partial<WeaponFeelConfig[K]>
    : WeaponFeelConfig[K];
};

/**
 * 固定、可学习的水平后坐漂移模板（单位：武器 recoil.yaw 的倍数）。
 * 第 1 发无水平漂移（首发精度高）；后续呈先右后左再回摆的规律。
 */
export const RECOIL_PATTERN: readonly number[] = [
  0,
  0.35,
  -0.55,
  0.7,
  -0.35,
  0.55,
  -0.7,
  0.4,
  -0.25,
  0.6,
  -0.5,
  0.3,
  -0.45,
  0.65,
  -0.55,
  0.2,
];

export function createDefaultWeaponFeelConfig(): WeaponFeelConfig {
  return {
    enabled: true,
    reducedMotion: false,
    reducedMotionScale: 0.25,
    recoil: {
      resetDelaySeconds: 0.22,
      recoveryRate: 12,
      verticalRampStart: 0.75,
      verticalRampEnd: 1.25,
      rampShots: 6,
      horizontalScale: 1,
      resetOnReloadOrSwitch: true,
      cameraKickScale: 0.45,
      cameraKickDecay: 18,
      reducedMotionScale: 0.25,
      adsScale: 0.82,
    },
    spread: {
      bloomPerShot: 0.32,
      maxBloomFactor: 2.2,
      bloomDelaySeconds: 0.1,
      bloomRecoveryRate: 5.5,
      moveSpreadScale: 1.1,
      sprintSpreadScale: 0.45,
      airborneSpreadScale: 2.4,
      crouchSpreadScale: 0.75,
      adsMoveScale: 0.45,
      crosshairGapScale: 500,
      adsCrosshairBasePx: 5,
      hipCrosshairBasePx: 11,
      maxGapPx: 96,
      adsMaxGapPx: 48,
    },
    adsBlendRate: 18,
  };
}

export function mergeWeaponFeelConfig(
  base: WeaponFeelConfig,
  patch?: WeaponFeelConfigPatch,
): WeaponFeelConfig {
  if (!patch) return base;
  const next: WeaponFeelConfig = {
    ...base,
    recoil: { ...base.recoil },
    spread: { ...base.spread },
  };
  if (patch.enabled !== undefined) next.enabled = patch.enabled;
  if (patch.reducedMotion !== undefined) next.reducedMotion = patch.reducedMotion;
  if (patch.reducedMotionScale !== undefined) next.reducedMotionScale = patch.reducedMotionScale;
  if (patch.adsBlendRate !== undefined) next.adsBlendRate = patch.adsBlendRate;
  if (patch.recoil) Object.assign(next.recoil, patch.recoil);
  if (patch.spread) Object.assign(next.spread, patch.spread);
  return next;
}

export interface WeaponFeelInput {
  /** 是否满足开火条件（按住开火 + 存活 + 未换弹/切枪/载具/护盾 + 有弹药）。 */
  firing: boolean;
  aiming: boolean;
  /** 水平速度（m/s）。 */
  speed?: number;
  grounded?: boolean;
  sprinting?: boolean;
  crouching?: boolean;
  /** 换弹/切枪中（重置后坐模式，停止开火）。 */
  reloading?: boolean;
  switching?: boolean;
  reducedMotion?: boolean;
}

export interface WeaponFeelStep {
  /** 本次更新产生的本地模拟开火次数（仅用于表现/输入偏移）。 */
  shots: number;
  /** 当前累计瞄准后坐偏移（弧度），由 GameSession 叠加到发出的 yaw/pitch。 */
  aimOffsetPitch: number;
  aimOffsetYaw: number;
  /** 视觉镜头后坐偏移（弧度），由渲染层作为相机 shake 偏移叠加。 */
  cameraKickPitch: number;
  cameraKickYaw: number;
  /** 当前动态散布（弧度）与 bloom。 */
  spreadRad: number;
  bloomRad: number;
  adsBlend: number;
  shotIndex: number;
  crosshairGapPx: number;
  reducedMotion: boolean;
}

export interface WeaponFeelDebug {
  enabled: boolean;
  weaponId: string | null;
  weaponNumericId: number;
  shotIndex: number;
  burstShots: number;
  totalShots: number;
  cooldownRemaining: number;
  aimOffsetPitch: number;
  aimOffsetYaw: number;
  cameraKickPitch: number;
  cameraKickYaw: number;
  spreadRad: number;
  bloomRad: number;
  adsBlend: number;
  crosshairGapPx: number;
  lastShotPatternYaw: number;
  lastShotPatternPitch: number;
  reducedMotion: boolean;
  config: WeaponFeelConfig;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 按武器配置生成 #151 WeaponAnimator 的参数补丁（不改变接口，仅覆盖曲线参数）。
 */
export function weaponAnimationTuning(weapon: WeaponConfig | null | undefined): WeaponAnimationConfigPatch {
  if (!weapon) return {};
  const baselineRecoil = 0.014;
  const recoilFactor = clamp((weapon.recoil?.pitch ?? baselineRecoil) / baselineRecoil, 0.55, 1.8);
  return {
    ads: { transitionSeconds: clamp(weapon.adsTime > 0 ? weapon.adsTime : 0.18, 0.08, 0.6) },
    recoil: {
      pitch: 0.022 * recoilFactor,
      roll: 0.03 * recoilFactor,
      yaw: 0.012 * recoilFactor,
      back: 0.014 * (0.85 + 0.25 * recoilFactor),
      up: 0.008 * recoilFactor,
    },
    reload: { duration: weapon.reloadTime > 0 ? weapon.reloadTime : 2.4 },
    switch: { duration: weapon.switchTime > 0 ? weapon.switchTime : 0.35 },
  };
}

export class WeaponFeelController {
  private config: WeaponFeelConfig;
  private weapon: WeaponConfig | null = null;
  private weaponKey = '';
  private fireTimer = 0;
  private shotIndex = 0;
  private burstShots = 0;
  private totalShots = 0;
  private timeSinceShot = Number.POSITIVE_INFINITY;
  private aimOffsetPitch = 0;
  private aimOffsetYaw = 0;
  private cameraKickPitch = 0;
  private cameraKickYaw = 0;
  private bloomRad = 0;
  private adsBlend = 0;
  private spreadRad = 0.01;
  private crosshairGapPx = 16;
  private lastShotPatternYaw = 0;
  private lastShotPatternPitch = 0;

  constructor(config?: WeaponFeelConfigPatch) {
    this.config = mergeWeaponFeelConfig(createDefaultWeaponFeelConfig(), config);
  }

  get feelConfig(): WeaponFeelConfig {
    return this.config;
  }

  setConfig(patch: WeaponFeelConfigPatch): void {
    this.config = mergeWeaponFeelConfig(this.config, patch);
  }

  setReducedMotion(reduced: boolean): void {
    this.config.reducedMotion = reduced;
  }

  setWeapon(weapon: WeaponConfig | null): void {
    const key = weapon
      ? `${weapon.id}:${weapon.numericId}:${weapon.fireRate}:${weapon.spread.hip}:${weapon.spread.ads}:${weapon.recoil.pitch}:${weapon.recoil.yaw}`
      : '';
    if (key !== this.weaponKey) {
      const changedWeapon =
        !this.weapon ||
        !weapon ||
        this.weapon.id !== weapon.id ||
        this.weapon.numericId !== weapon.numericId;
      this.weaponKey = key;
      this.weapon = weapon;
      if (changedWeapon) {
        this.reseedWeapon();
      }
    }
  }

  private reseedWeapon(): void {
    this.fireTimer = 0;
    this.burstShots = 0;
    this.timeSinceShot = Number.POSITIVE_INFINITY;
    this.aimOffsetPitch = 0;
    this.aimOffsetYaw = 0;
    this.cameraKickPitch = 0;
    this.cameraKickYaw = 0;
    this.bloomRad = 0;
    this.shotIndex = 0;
    this.lastShotPatternYaw = 0;
    this.lastShotPatternPitch = 0;
  }

  reset(): void {
    this.reseedWeapon();
    this.adsBlend = 0;
    this.spreadRad = this.weapon ? this.weapon.spread.hip : 0.01;
    this.crosshairGapPx = this.computeGap(this.spreadRad, false);
  }

  private recoilScale(reduced: boolean): number {
    return reduced ? this.config.recoil.reducedMotionScale : 1;
  }

  private computeGap(spreadRad: number, ads: boolean): number {
    const s = this.config.spread;
    const base = ads ? s.adsCrosshairBasePx : s.hipCrosshairBasePx;
    const max = ads ? s.adsMaxGapPx : s.maxGapPx;
    const raw = Math.round(base + spreadRad * s.crosshairGapScale);
    return clamp(raw, 0, max);
  }

  private applyShot(weapon: WeaponConfig, aiming: boolean, reduced: boolean): void {
    const r = this.config.recoil;
    const index = this.shotIndex;
    const rampT = clamp(index / Math.max(1, r.rampShots - 1), 0, 1);
    const verticalMul = r.verticalRampStart + (r.verticalRampEnd - r.verticalRampStart) * rampT;
    const pattern = RECOIL_PATTERN[index % RECOIL_PATTERN.length];
    const adsMul = aiming ? r.adsScale : 1;
    // 瞄准后坐（影响发出的合法 yaw/pitch 输入）不因减少动态减弱，保持公平一致。
    const pitchImpulse = Math.max(0, weapon.recoil.pitch) * verticalMul * adsMul;
    const yawImpulse = weapon.recoil.yaw * pattern * r.horizontalScale * adsMul;
    this.aimOffsetPitch += pitchImpulse;
    this.aimOffsetYaw += yawImpulse;
    this.lastShotPatternPitch = pitchImpulse;
    this.lastShotPatternYaw = yawImpulse;
    // 视觉镜头后坐按减少动态缩放。
    const visual = this.recoilScale(reduced);
    this.cameraKickPitch += pitchImpulse * r.cameraKickScale * visual;
    this.cameraKickYaw += yawImpulse * r.cameraKickScale * visual;
    this.shotIndex += 1;
    this.burstShots += 1;
    this.totalShots += 1;
    this.timeSinceShot = 0;
    // 动态散布 bloom（首发无 bloom）。
    const s = this.config.spread;
    const base = aiming ? weapon.spread.ads : weapon.spread.hip;
    const maxBloom = base * s.maxBloomFactor;
    this.bloomRad = Math.min(maxBloom, this.bloomRad + base * s.bloomPerShot);
  }

  update(dt: number, input: WeaponFeelInput): WeaponFeelStep {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    if (input.reducedMotion !== undefined) this.config.reducedMotion = input.reducedMotion;
    const reduced = this.config.reducedMotion;
    const weapon = this.weapon;

    if (!this.config.enabled || !weapon) {
      this.spreadRad = weapon ? this.spreadRad : 0.01;
      return {
        shots: 0,
        aimOffsetPitch: 0,
        aimOffsetYaw: 0,
        cameraKickPitch: 0,
        cameraKickYaw: 0,
        spreadRad: this.spreadRad,
        bloomRad: 0,
        adsBlend: this.adsBlend,
        shotIndex: this.shotIndex,
        crosshairGapPx: this.computeGap(this.spreadRad, Boolean(input.aiming)),
        reducedMotion: reduced,
      };
    }

    const reloadBlocked = Boolean(input.reloading || input.switching);
    if (reloadBlocked && this.config.recoil.resetOnReloadOrSwitch) {
      this.burstShots = 0;
      this.shotIndex = 0;
      this.bloomRad = 0;
    }

    // --- 开火节奏模拟（与服务端一致的自动射击间隔；仅本地表现） ---
    const fireRate = weapon.fireRate > 0 ? weapon.fireRate : 1;
    const interval = 1 / fireRate;
    const firing = Boolean(input.firing) && !reloadBlocked;
    let shots = 0;
    if (firing) {
      this.fireTimer -= safeDt;
      let guard = 0;
      while (this.fireTimer <= 0 && guard < 64) {
        guard += 1;
        shots += 1;
        this.applyShot(weapon, Boolean(input.aiming), reduced);
        this.fireTimer += interval;
      }
    } else {
      this.fireTimer = Math.max(0, this.fireTimer - safeDt);
      this.burstShots = 0;
    }
    if (shots > 0) this.timeSinceShot = 0;
    else this.timeSinceShot += safeDt;

    // --- 停火复位：延迟后后坐偏移指数回归，并清空连发计数 ---
    const r = this.config.recoil;
    const canRecover = !firing && this.timeSinceShot >= r.resetDelaySeconds;
    if (canRecover) {
      const k = Math.exp(-r.recoveryRate * safeDt);
      this.aimOffsetPitch *= k;
      this.aimOffsetYaw *= k;
      this.bloomRad *= Math.exp(-this.config.spread.bloomRecoveryRate * safeDt);
      if (Math.abs(this.aimOffsetPitch) < 1e-5) this.aimOffsetPitch = 0;
      if (Math.abs(this.aimOffsetYaw) < 1e-5) this.aimOffsetYaw = 0;
      if (Math.abs(this.bloomRad) < 1e-6) this.bloomRad = 0;
      if (Math.abs(this.aimOffsetPitch) === 0 && Math.abs(this.aimOffsetYaw) === 0) {
        this.shotIndex = 0;
      }
    }
    // 视觉后坐总是按指数衰减。
    const kickDecay = Math.exp(-r.cameraKickDecay * safeDt);
    this.cameraKickPitch *= kickDecay;
    this.cameraKickYaw *= kickDecay;
    if (Math.abs(this.cameraKickPitch) < 1e-6) this.cameraKickPitch = 0;
    if (Math.abs(this.cameraKickYaw) < 1e-6) this.cameraKickYaw = 0;

    // --- ADS 混合与动态散布 ---
    const adsTarget = input.aiming ? 1 : 0;
    const adsK = 1 - Math.exp(-Math.max(0, this.config.adsBlendRate) * safeDt);
    this.adsBlend += (adsTarget - this.adsBlend) * adsK;
    if (Math.abs(this.adsBlend - adsTarget) < 1e-4) this.adsBlend = adsTarget;
    const s = this.config.spread;
    const base = weapon.spread.hip + (weapon.spread.ads - weapon.spread.hip) * this.adsBlend;
    const speed = Math.max(0, input.speed ?? 0);
    const moveNorm = clamp(speed / 7, 0, 1);
    const adsMul = input.aiming ? s.adsMoveScale : 1;
    let moveMul = 1 + moveNorm * s.moveSpreadScale * adsMul;
    if (input.sprinting) moveMul += s.sprintSpreadScale * adsMul;
    if (input.crouching && !input.sprinting) moveMul *= s.crouchSpreadScale;
    const airMul = input.grounded === false ? s.airborneSpreadScale : 1;
    this.spreadRad = base * moveMul * airMul + this.bloomRad;
    this.crosshairGapPx = this.computeGap(this.spreadRad, Boolean(input.aiming));

    return {
      shots,
      aimOffsetPitch: this.aimOffsetPitch,
      aimOffsetYaw: this.aimOffsetYaw,
      cameraKickPitch: this.cameraKickPitch,
      cameraKickYaw: this.cameraKickYaw,
      spreadRad: this.spreadRad,
      bloomRad: this.bloomRad,
      adsBlend: this.adsBlend,
      shotIndex: this.shotIndex,
      crosshairGapPx: this.crosshairGapPx,
      reducedMotion: reduced,
    };
  }

  getDebug(): WeaponFeelDebug {
    return {
      enabled: this.config.enabled,
      weaponId: this.weapon?.id ?? null,
      weaponNumericId: this.weapon?.numericId ?? 0,
      shotIndex: this.shotIndex,
      burstShots: this.burstShots,
      totalShots: this.totalShots,
      cooldownRemaining: Math.max(0, this.fireTimer),
      aimOffsetPitch: this.aimOffsetPitch,
      aimOffsetYaw: this.aimOffsetYaw,
      cameraKickPitch: this.cameraKickPitch,
      cameraKickYaw: this.cameraKickYaw,
      spreadRad: this.spreadRad,
      bloomRad: this.bloomRad,
      adsBlend: this.adsBlend,
      crosshairGapPx: this.crosshairGapPx,
      lastShotPatternYaw: this.lastShotPatternYaw,
      lastShotPatternPitch: this.lastShotPatternPitch,
      reducedMotion: this.config.reducedMotion,
      config: this.config,
    };
  }
}

/**
 * 仅用于测试/验收：在给定 FPS 下模拟连续开火 seconds 秒，返回弹数。
 */
export function simulateBurstShots(
  weapon: WeaponConfig,
  fps: number,
  seconds = 10,
): number {
  const controller = new WeaponFeelController();
  controller.setWeapon(weapon);
  const dt = 1 / fps;
  const steps = Math.round(seconds * fps);
  let shots = 0;
  for (let i = 0; i < steps; i += 1) {
    const step = controller.update(dt, {
      firing: true,
      aiming: false,
      speed: 0,
      grounded: true,
    });
    shots += step.shots;
  }
  return shots;
}
