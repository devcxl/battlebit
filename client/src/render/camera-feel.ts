import type { GameSettings } from '../input/settings';

/**
 * 第一人称/载具相机与视角数学（纯逻辑，无 Three.js 依赖）。
 *
 * 规则：
 * - 默认水平 FOV 90°（可调 80–110），俯仰限制 ±89°，眼高 1.62m。
 * - 鼠标 delta 是位移量，不乘 dt；灵敏度 = 基础 0.0018 rad/px × 设置倍率。
 * - ADS 灵敏度按 tan(ads_fov/2) / tan(hip_fov/2) 换算（同轴、同一宽高比），
 *   再叠加玩家开镜灵敏度倍率。
 * - 所有平滑使用 1 - exp(-rate * dt)，与帧率无关；硬切（重生/开关镜/进出载具/
 *   切换座位/传送/地图重挂载）调用 reset() 立即贴合目标并重置平滑状态。
 * - 相机震动/镜头上抬由后续手感票（#154）写入公共偏移接口，最后叠加并按
 *   震屏强度/减少动态缩放（避免遮挡准星由调用方参数决定）。
 */

export const FIRST_PERSON_EYE_HEIGHT = 1.62;
export const FIRST_PERSON_PITCH_LIMIT = (89 * Math.PI) / 180;
/** 第一人称水平 FOV 基线 90°（hip）；ADS 使用可配置 fovScale（默认 0.7）。 */
export const FIRST_PERSON_HORIZONTAL_FOV_DEG = 90;
export const ADS_FOV_SCALE = 0.7;
/** 基础鼠标灵敏度（弧度/像素，满倍率时）。 */
export const BASE_LOOK_SENSITIVITY = 0.0018;

export const SPRINT_FOV_SCALE = 1.05;
export const FOV_SMOOTH_RATE = 14;
export const SPRINT_FOV_RATE = 8;
export const ADS_FOV_RATE = 18;
export const VEHICLE_CAMERA_SMOOTH_RATE = 18;
export const LANDING_RECOVERY_RATE = 9;
export const LANDING_MAX_DIP = 0.09;
export const LANDING_REDUCED_SCALE = 0.25;
export const SHAKE_REDUCED_SCALE = 0.25;

function clampAdsDuration(seconds: number): number {
  return Math.min(0.6, Math.max(0.08, seconds));
}

/** 将水平 FOV 换算为 PerspectiveCamera 使用的垂直 FOV（按宽高比）。 */
export function verticalFovForHorizontal(horizontalFovDeg: number, aspect: number): number {
  const h = (Math.max(1, horizontalFovDeg) * Math.PI) / 180;
  const a = Math.max(0.01, aspect);
  const v = 2 * Math.atan(Math.tan(h / 2) / a);
  return (v * 180) / Math.PI;
}

/** 将垂直 FOV 换算为水平 FOV（用于断言/调试）。 */
export function horizontalFovForVertical(verticalFovDeg: number, aspect: number): number {
  const v = (Math.max(1, verticalFovDeg) * Math.PI) / 180;
  const a = Math.max(0.01, aspect);
  const h = 2 * Math.atan(Math.tan(v / 2) * a);
  return (h * 180) / Math.PI;
}

export function clampPitch(pitch: number): number {
  return Math.max(-FIRST_PERSON_PITCH_LIMIT, Math.min(FIRST_PERSON_PITCH_LIMIT, pitch));
}

export function clampFovDeg(fov: number): number {
  if (!Number.isFinite(fov)) return FIRST_PERSON_HORIZONTAL_FOV_DEG;
  return Math.min(110, Math.max(80, fov));
}

/** 帧率无关指数平滑系数：1 - exp(-rate * dt)。 */
export function exponentialAlpha(rate: number, dt: number): number {
  if (!(rate > 0) || !(dt > 0)) return 0;
  return 1 - Math.exp(-rate * dt);
}

export function smoothExp(current: number, target: number, rate: number, dt: number): number {
  const alpha = exponentialAlpha(rate, dt);
  return current + (target - current) * alpha;
}

export function lerpAngleExp(current: number, target: number, rate: number, dt: number): number {
  let delta = target - current;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return current + delta * exponentialAlpha(rate, dt);
}

/** 开镜后的水平 FOV（与 WeaponAnimator 的 fovScale 作用在同一垂直轴上）。 */
export function adsHorizontalFov(
  hipFovDeg: number,
  aspect: number,
  adsFovScale: number = ADS_FOV_SCALE,
): number {
  const hip = clampFovDeg(hipFovDeg);
  const baseVertical = verticalFovForHorizontal(hip, aspect);
  const adsVertical = baseVertical * Math.max(0.1, Math.min(1, adsFovScale));
  return horizontalFovForVertical(adsVertical, aspect);
}

/**
 * ADS 灵敏度比例：tan(ads_fov/2) / tan(hip_fov/2)。
 * 16:9 下 hip 90° / fovScale 0.7 -> ADS 约 67.4°，比例约 0.67。
 */
export function adsSensitivityRatio(
  hipFovDeg: number,
  aspect: number,
  adsFovScale: number = ADS_FOV_SCALE,
): number {
  const hipRad = (clampFovDeg(hipFovDeg) * Math.PI) / 180;
  const adsRad = (adsHorizontalFov(hipFovDeg, aspect, adsFovScale) * Math.PI) / 180;
  return Math.tan(adsRad / 2) / Math.tan(hipRad / 2);
}

export interface LookSensitivityContext {
  aiming: boolean;
  aspect: number;
  adsFovScale?: number;
}

/** 当前每像素鼠标灵敏度（弧度/px）。 */
export function computeLookSensitivity(
  settings: Pick<GameSettings, 'fov' | 'sensitivity' | 'adsSensitivity'>,
  ctx: LookSensitivityContext,
): number {
  const base = BASE_LOOK_SENSITIVITY * settings.sensitivity;
  if (!ctx.aiming) return base;
  return (
    base *
    adsSensitivityRatio(settings.fov, ctx.aspect, ctx.adsFovScale ?? ADS_FOV_SCALE) *
    settings.adsSensitivity
  );
}

/** 鼠标增量转视角（delta 是位移，不乘 dt）；返回夹紧后的 yaw/pitch。 */
export function applyLookDelta(
  look: { yaw: number; pitch: number },
  dx: number,
  dy: number,
  sensitivityRadPerPixel: number,
  invertY: boolean,
): { yaw: number; pitch: number } {
  const yaw = look.yaw - dx * sensitivityRadPerPixel;
  const pitchSign = invertY ? 1 : -1;
  const pitch = clampPitch(look.pitch + pitchSign * dy * sensitivityRadPerPixel);
  return { yaw, pitch };
}

export interface CameraShakeOffset {
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  roll: number;
}

export function emptyShakeOffset(): CameraShakeOffset {
  return { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0 };
}

export interface CameraRigTarget {
  pos: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
  roll?: number;
  eyeHeight?: number;
  sprinting?: boolean;
  aiming?: boolean;
  mode?: 'foot' | 'vehicle';
  baseFovDeg?: number;
  aspect?: number;
  adsFovScale?: number;
  /** 武器 ADS 过渡时长（秒）；提供时相机 FOV 与该时长同步（rate = 4/duration）。 */
  adsDurationSeconds?: number;
}

export interface CameraRigOptions {
  reducedMotion?: boolean;
  shakeIntensity?: number;
}

export interface CameraRigPose {
  position: [number, number, number];
  yaw: number;
  pitch: number;
  roll: number;
  /** 当前水平 FOV（度）。 */
  horizontalFov: number;
  /** 当前垂直 FOV（度，写入 PerspectiveCamera.fov）。 */
  verticalFov: number;
  eyeHeight: number;
  eyeOffset: number;
  landingOffset: number;
  sprintBlend: number;
  adsBlend: number;
  mode: 'foot' | 'vehicle';
}

export class FirstPersonCameraRig {
  private initialized = false;
  private pos = { x: 0, y: 0, z: 0 };
  private yaw = 0;
  private pitch = 0;
  private roll = 0;
  private fovDeg: number = FIRST_PERSON_HORIZONTAL_FOV_DEG;
  private sprintBlend = 0;
  private adsBlend = 0;
  private landingDip = 0;
  private shake: CameraShakeOffset = emptyShakeOffset();
  private lastPose: CameraRigPose | null = null;
  private lastTarget: CameraRigTarget | null = null;
  private lastOptions: CameraRigOptions = {};
  private lastMode: 'foot' | 'vehicle' = 'foot';
  hardCutCount = 0;
  lastHardCutReason = 'init';

  /** 硬切并重置平滑状态（重生/开关镜/进出载具/座位切换/传送/地图重挂载）。 */
  reset(reason = 'manual'): void {
    this.initialized = false;
    this.landingDip = 0;
    this.sprintBlend = 0;
    this.adsBlend = 0;
    this.lastHardCutReason = reason;
    this.hardCutCount += 1;
  }

  /** 落地镜头下沉：strength 0–1（按落地垂直速度归一化）。 */
  triggerLanding(strength: number): void {
    const s = Math.max(0, Math.min(1, Number.isFinite(strength) ? strength : 0));
    if (s <= 0) return;
    this.landingDip = Math.max(this.landingDip, s);
  }

  /** 后续手感票（#154）写入的公共相机震动/镜头上抬偏移。 */
  setShakeOffset(offset: Partial<CameraShakeOffset> | null): void {
    this.shake = {
      ...emptyShakeOffset(),
      ...(offset ?? {}),
    };
  }

  getShakeOffset(): CameraShakeOffset {
    return { ...this.shake };
  }

  update(dt: number, target: CameraRigTarget, options: CameraRigOptions = {}): CameraRigPose {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const aspect = Math.max(0.01, target.aspect ?? 16 / 9);
    const mode = target.mode ?? 'foot';
    const reducedMotion = Boolean(options.reducedMotion);
    const shakeIntensity = Math.max(0, Math.min(1, options.shakeIntensity ?? 1));
    const baseFov = clampFovDeg(target.baseFovDeg ?? FIRST_PERSON_HORIZONTAL_FOV_DEG);
    const adsFovScale = target.adsFovScale ?? ADS_FOV_SCALE;
    const adsDuration = target.adsDurationSeconds;
    const adsRate =
      adsDuration && adsDuration > 0 ? 4 / clampAdsDuration(adsDuration) : ADS_FOV_RATE;
    const eyeHeight = target.eyeHeight ?? FIRST_PERSON_EYE_HEIGHT;
    const aiming = Boolean(target.aiming);
    const sprinting = Boolean(target.sprinting) && !aiming;
    const rollTarget = target.roll ?? 0;
    const pitchTarget = clampPitch(target.pitch);

    this.lastTarget = target;
    this.lastOptions = { reducedMotion, shakeIntensity };
    this.lastMode = mode;

    const targetFovDeg = aiming
      ? adsHorizontalFov(baseFov, aspect, adsFovScale)
      : baseFov * (sprinting && !reducedMotion ? SPRINT_FOV_SCALE : 1);
    const eyeTarget = {
      x: target.pos.x,
      y: target.pos.y + eyeHeight,
      z: target.pos.z,
    };

    if (!this.initialized) {
      this.initialized = true;
      this.pos = { ...eyeTarget };
      this.yaw = target.yaw;
      this.pitch = pitchTarget;
      this.roll = rollTarget;
      this.fovDeg = targetFovDeg;
      this.sprintBlend = sprinting ? 1 : 0;
      this.adsBlend = aiming ? 1 : 0;
      this.landingDip = 0;
    } else {
      // 落地下沉按指数衰减（与帧率无关），目标为 0。
      if (safeDt > 0 && this.landingDip !== 0) {
        this.landingDip *= Math.exp(-LANDING_RECOVERY_RATE * safeDt);
        if (this.landingDip < 1e-4) this.landingDip = 0;
      }
      const fovRate = aiming || this.adsBlend > 0.001 ? adsRate : SPRINT_FOV_RATE;
      if (safeDt > 0) {
        this.fovDeg = smoothExp(this.fovDeg, targetFovDeg, fovRate, safeDt);
        this.sprintBlend = smoothExp(this.sprintBlend, sprinting ? 1 : 0, SPRINT_FOV_RATE, safeDt);
        this.adsBlend = smoothExp(this.adsBlend, aiming ? 1 : 0, adsRate, safeDt);
      }
      if (mode === 'vehicle') {
        // 载具/炮塔/机枪：位置与姿态统一指数平滑，硬切由 reset() 处理。
        this.pos.x = smoothExp(this.pos.x, eyeTarget.x, VEHICLE_CAMERA_SMOOTH_RATE, safeDt);
        this.pos.y = smoothExp(this.pos.y, eyeTarget.y, VEHICLE_CAMERA_SMOOTH_RATE, safeDt);
        this.pos.z = smoothExp(this.pos.z, eyeTarget.z, VEHICLE_CAMERA_SMOOTH_RATE, safeDt);
        this.yaw = lerpAngleExp(this.yaw, target.yaw, VEHICLE_CAMERA_SMOOTH_RATE, safeDt);
        this.pitch = smoothExp(this.pitch, pitchTarget, VEHICLE_CAMERA_SMOOTH_RATE, safeDt);
        this.roll = smoothExp(this.roll, rollTarget, VEHICLE_CAMERA_SMOOTH_RATE, safeDt);
      } else {
        // 第一人称步行：位置/朝向直接跟随本地输入（不引入瞄准延迟），
        // 只平滑 FOV/落地下沉/震动等表现量。
        this.pos = { ...eyeTarget };
        this.yaw = target.yaw;
        this.pitch = pitchTarget;
        this.roll = rollTarget;
      }
    }

    const reducedLanding = reducedMotion ? LANDING_REDUCED_SCALE : 1;
    const reducedShake = reducedMotion ? SHAKE_REDUCED_SCALE : 1;
    const shakeScale = shakeIntensity * reducedShake;
    const landingOffset = -this.landingDip * LANDING_MAX_DIP * reducedLanding;
    const shakeX = this.shake.x * shakeScale;
    const shakeY = this.shake.y * shakeScale;
    const shakeZ = this.shake.z * shakeScale;
    const finalYaw = this.yaw + this.shake.yaw * shakeScale;
    const finalPitch = clampPitch(this.pitch + this.shake.pitch * shakeScale);
    const finalRoll = this.roll + this.shake.roll * shakeScale;

    const pose: CameraRigPose = {
      position: [
        this.pos.x + shakeX,
        this.pos.y + landingOffset + shakeY,
        this.pos.z + shakeZ,
      ],
      yaw: finalYaw,
      pitch: finalPitch,
      roll: finalRoll,
      horizontalFov: this.fovDeg,
      verticalFov: verticalFovForHorizontal(this.fovDeg, aspect),
      eyeHeight,
      eyeOffset: landingOffset,
      landingOffset,
      sprintBlend: this.sprintBlend,
      adsBlend: this.adsBlend,
      mode,
    };
    this.lastPose = pose;
    return pose;
  }

  getPose(): CameraRigPose | null {
    return this.lastPose;
  }

  getDebug(): {
    initialized: boolean;
    mode: 'foot' | 'vehicle';
    hardCutCount: number;
    lastHardCutReason: string;
    landingDip: number;
    sprintBlend: number;
    adsBlend: number;
    horizontalFov: number;
    shake: CameraShakeOffset;
    reducedMotion: boolean;
    shakeIntensity: number;
    lastTarget: CameraRigTarget | null;
    lastPose: CameraRigPose | null;
  } {
    return {
      initialized: this.initialized,
      mode: this.lastMode,
      hardCutCount: this.hardCutCount,
      lastHardCutReason: this.lastHardCutReason,
      landingDip: this.landingDip,
      sprintBlend: this.sprintBlend,
      adsBlend: this.adsBlend,
      horizontalFov: this.fovDeg,
      shake: { ...this.shake },
      reducedMotion: Boolean(this.lastOptions.reducedMotion),
      shakeIntensity: this.lastOptions.shakeIntensity ?? 1,
      lastTarget: this.lastTarget,
      lastPose: this.lastPose,
    };
  }
}
