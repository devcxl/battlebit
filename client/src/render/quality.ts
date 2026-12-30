/**
 * 三档画质配置、自动检测、用户覆盖、像素预算/DPR 约束、动态分辨率与自动降档阶梯。
 *
 * 规格：像素预算 low 1M / medium 1.5M / high 2.3M，DPR ≤2，动态分辨率 0.6–1.0，
 * 超阈自动降档顺序 Bloom → 阴影 → 粒子密度 → 分辨率 → 关阴影。
 */

import { STORAGE_KEYS } from '../state/storage';

export type QualityTier = 'low' | 'medium' | 'high';
export type QualityPreference = 'auto' | QualityTier;

export interface QualityConfig {
  tier: QualityTier;
  /** 像素预算（渲染目标总像素数上限）。 */
  pixelBudget: number;
  maxDpr: number;
  shadows: boolean;
  shadowMapSize: number;
  shadowUpdateFrames: number;
  bloom: boolean;
  postProcess: boolean;
  particleDensity: number;
}

export const QUALITY_CONFIGS: Record<QualityTier, QualityConfig> = {
  low: {
    tier: 'low',
    pixelBudget: 1_000_000,
    maxDpr: 2,
    shadows: false,
    shadowMapSize: 1024,
    shadowUpdateFrames: 4,
    bloom: false,
    postProcess: false,
    particleDensity: 0.4,
  },
  medium: {
    tier: 'medium',
    pixelBudget: 1_500_000,
    maxDpr: 2,
    shadows: true,
    shadowMapSize: 1024,
    shadowUpdateFrames: 2,
    bloom: false,
    postProcess: true,
    particleDensity: 0.7,
  },
  high: {
    tier: 'high',
    pixelBudget: 2_300_000,
    maxDpr: 2,
    shadows: true,
    shadowMapSize: 2048,
    shadowUpdateFrames: 2,
    bloom: true,
    postProcess: true,
    particleDensity: 1,
  },
};

export const QUALITY_STORAGE_KEY = STORAGE_KEYS.quality;
export const DYNAMIC_RESOLUTION_MIN = 0.6;
export const DYNAMIC_RESOLUTION_MAX = 1.0;

export interface QualityDetectionInfo {
  devicePixelRatio?: number;
  gpuRenderer?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
}

function clampNumber(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 基于 GPU 渲染器字符串与设备信息的三档启发式检测（可注入，便于测试）。 */
export function detectQualityTier(info: QualityDetectionInfo): QualityTier {
  const renderer = (info.gpuRenderer ?? '').toLowerCase();
  if (
    renderer.includes('swiftshader') ||
    renderer.includes('llvmpipe') ||
    renderer.includes('software') ||
    renderer.includes('basic render')
  ) {
    return 'low';
  }
  if (
    renderer.includes('uhd graphics') ||
    renderer.includes('hd graphics') ||
    renderer.includes('gma ') ||
    renderer.includes('intel(r) hd') ||
    renderer.includes('intel(r) uhd')
  ) {
    return 'low';
  }
  if (
    renderer.includes('rtx') ||
    renderer.includes('radeon rx') ||
    renderer.includes('rx 5') ||
    renderer.includes('rx 6') ||
    renderer.includes('rx 7') ||
    renderer.includes('apple m1') ||
    renderer.includes('apple m2') ||
    renderer.includes('apple m3') ||
    renderer.includes('apple m4')
  ) {
    return 'high';
  }
  if (
    renderer.includes('gtx') ||
    renderer.includes('gt ') ||
    renderer.includes('radeon r') ||
    renderer.includes('iris') ||
    renderer.includes('vega')
  ) {
    return 'medium';
  }
  const memory = info.deviceMemory ?? 0;
  if (memory > 0 && memory <= 4) return 'low';
  const cores = info.hardwareConcurrency ?? 0;
  if (cores > 0 && cores <= 4) return 'medium';
  const dpr = info.devicePixelRatio ?? 1;
  if (dpr >= 2.5) return 'low';
  return 'medium';
}

/** 浏览器默认检测器（无 WebGL 上下文时回退到设备信息）。 */
export function collectBrowserDetectionInfo(
  renderer?: { getContext?: () => unknown } | null,
): QualityDetectionInfo {
  const info: QualityDetectionInfo = {};
  if (typeof window !== 'undefined') {
    info.devicePixelRatio = window.devicePixelRatio || 1;
  }
  if (typeof navigator !== 'undefined') {
    info.hardwareConcurrency = navigator.hardwareConcurrency;
    info.deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  }
  try {
    const gl = renderer?.getContext?.() as WebGLRenderingContext | WebGL2RenderingContext | null;
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const name = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
        if (typeof name === 'string') info.gpuRenderer = name;
      }
      if (!info.gpuRenderer) {
        const name = gl.getParameter(gl.RENDERER);
        if (typeof name === 'string') info.gpuRenderer = name;
      }
    }
  } catch {
    // 隐私模式/受限上下文下忽略检测错误。
  }
  return info;
}

export function isQualityTier(value: unknown): value is QualityTier {
  return value === 'low' || value === 'medium' || value === 'high';
}

export function parseQualityParam(search: string): QualityPreference | null {
  const params = new URLSearchParams(search);
  const value = params.get('quality');
  if (!value) return null;
  const lowered = value.toLowerCase();
  if (lowered === 'auto') return 'auto';
  if (isQualityTier(lowered)) return lowered;
  return null;
}

export function loadQualityOverride(storage?: Pick<Storage, 'getItem'> | null): QualityPreference | null {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return null;
  try {
    const value = store.getItem(QUALITY_STORAGE_KEY);
    if (!value) return null;
    if (value === 'auto') return 'auto';
    return isQualityTier(value) ? value : null;
  } catch {
    return null;
  }
}

export function saveQualityOverride(
  preference: QualityPreference,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return;
  try {
    store.setItem(QUALITY_STORAGE_KEY, preference);
  } catch {
    // 存储不可用时忽略。
  }
}

export interface ResolveQualityOptions {
  urlPreference?: QualityPreference | null;
  storedPreference?: QualityPreference | null;
  detection?: QualityDetectionInfo;
  detector?: (info: QualityDetectionInfo) => QualityTier;
}

export interface ResolvedQuality {
  tier: QualityTier;
  preference: QualityPreference;
  source: 'url' | 'storage' | 'auto';
  detectedTier: QualityTier;
  config: QualityConfig;
}

/** 优先级：URL 覆盖 > localStorage 覆盖 > 自动检测。 */
export function resolveQuality(options: ResolveQualityOptions = {}): ResolvedQuality {
  const detection = options.detection ?? {};
  const detectedTier = (options.detector ?? detectQualityTier)(detection);
  let preference: QualityPreference = 'auto';
  let source: ResolvedQuality['source'] = 'auto';
  if (options.urlPreference) {
    preference = options.urlPreference;
    source = 'url';
  } else if (options.storedPreference) {
    preference = options.storedPreference;
    source = 'storage';
  }
  const tier = preference === 'auto' ? detectedTier : preference;
  return {
    tier,
    preference,
    source,
    detectedTier,
    config: QUALITY_CONFIGS[tier],
  };
}

export interface PixelRatioInput {
  tier: QualityTier;
  width: number;
  height: number;
  devicePixelRatio: number;
  dynamicScale?: number;
}

/**
 * 计算渲染像素比：同时满足 DPR ≤ maxDpr、像素预算与动态分辨率 0.6–1.0。
 */
export function computeRenderPixelRatio(input: PixelRatioInput): number {
  const cfg = QUALITY_CONFIGS[input.tier];
  const width = Math.max(input.width, 1);
  const height = Math.max(input.height, 1);
  const dpr = Math.max(input.devicePixelRatio || 1, 0.1);
  const dprCapped = Math.min(dpr, cfg.maxDpr);
  const budgetRatio = Math.sqrt(cfg.pixelBudget / (width * height));
  const scale = clampNumber(
    input.dynamicScale ?? 1,
    DYNAMIC_RESOLUTION_MIN,
    DYNAMIC_RESOLUTION_MAX,
  );
  const ratio = Math.min(dprCapped, budgetRatio) * scale;
  return Math.max(0.1, ratio);
}

export function pixelBudgetUsage(
  width: number,
  height: number,
  pixelRatio: number,
  tier: QualityTier,
): { pixels: number; budget: number; withinBudget: boolean } {
  const pixels = Math.max(width, 1) * Math.max(height, 1) * pixelRatio * pixelRatio;
  const budget = QUALITY_CONFIGS[tier].pixelBudget;
  return { pixels, budget, withinBudget: pixels <= budget + 1 };
}

export interface DynamicResolutionOptions {
  minScale?: number;
  maxScale?: number;
  step?: number;
  /** 窗口内平均帧时间超过该阈值则降分辨率。 */
  downThresholdMs?: number;
  /** 窗口内平均帧时间低于该阈值则尝试回升分辨率。 */
  upThresholdMs?: number;
  windowFrames?: number;
}

/** 按帧时间在 0.6–1.0 之间调整分辨率缩放。 */
export class DynamicResolutionController {
  readonly minScale: number;
  readonly maxScale: number;
  readonly step: number;
  readonly downThresholdMs: number;
  readonly upThresholdMs: number;
  readonly windowFrames: number;
  private scaleValue = 1;
  private samples: number[] = [];
  /** Consecutive low-frame-time windows; recovering requires 2 windows to avoid ping-pong. */
  private lowWindows = 0;

  constructor(options: DynamicResolutionOptions = {}) {
    this.minScale = clampNumber(
      options.minScale ?? DYNAMIC_RESOLUTION_MIN,
      DYNAMIC_RESOLUTION_MIN,
      DYNAMIC_RESOLUTION_MAX,
    );
    this.maxScale = clampNumber(
      options.maxScale ?? DYNAMIC_RESOLUTION_MAX,
      this.minScale,
      DYNAMIC_RESOLUTION_MAX,
    );
    this.step = options.step ?? 0.05;
    this.downThresholdMs = options.downThresholdMs ?? 20;
    this.upThresholdMs = options.upThresholdMs ?? 13;
    this.windowFrames = Math.max(1, options.windowFrames ?? 30);
  }

  get scale(): number {
    return this.scaleValue;
  }

  setScale(scale: number): number {
    this.scaleValue = clampNumber(scale, this.minScale, this.maxScale);
    this.lowWindows = 0;
    return this.scaleValue;
  }

  /** 应用一个降档步进（将分辨率向下调整一个 step，不低于 minScale）。 */
  stepDown(): number {
    return this.setScale(this.scaleValue - this.step);
  }

  reset(): void {
    this.scaleValue = this.maxScale;
    this.samples = [];
    this.lowWindows = 0;
  }

  sample(frameMs: number): number {
    if (!Number.isFinite(frameMs) || frameMs < 0) return this.scaleValue;
    this.samples.push(frameMs);
    if (this.samples.length < this.windowFrames) return this.scaleValue;
    const avg = this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
    this.samples = [];
    if (avg > this.downThresholdMs) {
      // Drop immediately when over budget, resetting the recovery streak.
      this.lowWindows = 0;
      this.scaleValue = clampNumber(
        this.scaleValue - this.step,
        this.minScale,
        this.maxScale,
      );
    } else if (avg < this.upThresholdMs) {
      // Only step back up after two consecutive low windows one step at a time
      // (hysteresis prevents oscillating between two scales on jittery frames).
      this.lowWindows += 1;
      if (this.lowWindows >= 2) {
        this.lowWindows = 0;
        this.scaleValue = clampNumber(
          this.scaleValue + this.step,
          this.minScale,
          this.maxScale,
        );
      }
    } else {
      this.lowWindows = 0;
    }
    return this.scaleValue;
  }
}

/** 自动降档顺序（规格）：Bloom → 阴影 → 粒子密度 → 分辨率 → 关阴影。 */
export const DEGRADATION_LADDER = [
  'bloom',
  'shadowQuality',
  'particles',
  'resolution',
  'shadowsOff',
] as const;

export type DegradationStep = (typeof DEGRADATION_LADDER)[number];

export interface EffectiveRenderSettings {
  tier: QualityTier;
  degradationLevel: number;
  nextDegradationStep: DegradationStep | null;
  bloom: boolean;
  shadows: boolean;
  shadowReduced: boolean;
  shadowMapSize: number;
  shadowUpdateFrames: number;
  particleDensity: number;
  resolutionScaleCap: number;
  postProcess: boolean;
  /** 轻量 FXAA（medium/high 默认开启；自动降档首步关闭以降低后处理采样）。 */
  fxaa: boolean;
}

/** 将降档等级（0–5）映射为生效设置。 */
export function effectiveRenderSettings(
  tier: QualityTier,
  degradationLevel: number,
): EffectiveRenderSettings {
  const cfg = QUALITY_CONFIGS[tier];
  const level = clampNumber(Math.floor(degradationLevel), 0, DEGRADATION_LADDER.length);
  const settings: EffectiveRenderSettings = {
    tier,
    degradationLevel: level,
    nextDegradationStep: level < DEGRADATION_LADDER.length ? DEGRADATION_LADDER[level] : null,
    bloom: cfg.bloom,
    shadows: cfg.shadows,
    shadowReduced: false,
    shadowMapSize: cfg.shadowMapSize,
    shadowUpdateFrames: cfg.shadowUpdateFrames,
    particleDensity: cfg.particleDensity,
    resolutionScaleCap: DYNAMIC_RESOLUTION_MAX,
    postProcess: cfg.postProcess,
    fxaa: cfg.postProcess,
  };
  if (level >= 1) {
    settings.bloom = false;
    // 后处理按档降级：首步关闭 FXAA 邻域采样（high 同时关闭 Bloom），降低全屏采样开销。
    settings.fxaa = false;
  }
  if (level >= 2) {
    settings.shadowReduced = true;
    settings.shadowMapSize = Math.max(512, Math.floor(cfg.shadowMapSize / 2));
    settings.shadowUpdateFrames = cfg.shadowUpdateFrames * 2;
  }
  if (level >= 3) settings.particleDensity = cfg.particleDensity * 0.5;
  if (level >= 4) settings.resolutionScaleCap = 0.8;
  if (level >= 5) settings.shadows = false;
  return settings;
}

export interface AutoQualityOptions {
  tier: QualityTier;
  /** 窗口平均帧时间超过该阈值触发一次降档。 */
  overBudgetMs?: number;
  windowFrames?: number;
  onStep?: (level: number, step: DegradationStep) => void;
}

/**
 * 帧时间持续超阈时按固定阶梯逐级自动降档，可测试/可手动触发。
 */
export class AutoQualityController {
  readonly tier: QualityTier;
  readonly overBudgetMs: number;
  readonly windowFrames: number;
  private level = 0;
  private samples: number[] = [];
  private readonly onStep?: (level: number, step: DegradationStep) => void;

  constructor(options: AutoQualityOptions) {
    this.tier = options.tier;
    this.overBudgetMs = options.overBudgetMs ?? 22;
    this.windowFrames = Math.max(1, options.windowFrames ?? 30);
    this.onStep = options.onStep;
  }

  get degradationLevel(): number {
    return this.level;
  }

  get settings(): EffectiveRenderSettings {
    return effectiveRenderSettings(this.tier, this.level);
  }

  /** 手动推进一步（调试/测试）；到达最低档后保持。 */
  stepDown(): number {
    if (this.level >= DEGRADATION_LADDER.length) return this.level;
    const step = DEGRADATION_LADDER[this.level];
    this.level += 1;
    this.onStep?.(this.level, step);
    return this.level;
  }

  reset(): void {
    this.level = 0;
    this.samples = [];
  }

  /** 采样一帧耗时；窗口平均超阈时推进一步降档。 */
  sample(frameMs: number): number {
    if (!Number.isFinite(frameMs) || frameMs < 0) return this.level;
    this.samples.push(frameMs);
    if (this.samples.length < this.windowFrames) return this.level;
    const avg = this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
    this.samples = [];
    if (avg > this.overBudgetMs) {
      this.stepDown();
    }
    return this.level;
  }
}

/** 设置当前档位并写入覆盖（UI/调试共用）。 */
export function preferenceForTier(tier: QualityTier): QualityPreference {
  return tier;
}


/** 自动降档步骤的中文提示（不打断操作，仅解释当前自动降级）。 */
export function describeDegradationStep(step: DegradationStep): string {
  switch (step) {
    case 'bloom':
      return '关闭泛光/后处理抗锯齿';
    case 'shadowQuality':
      return '降低阴影分辨率与更新频率';
    case 'particles':
      return '降低粒子/特效密度';
    case 'resolution':
      return '降低动态分辨率';
    case 'shadowsOff':
      return '关闭实时阴影';
    default:
      return '降低渲染细节';
  }
}

/** 动态分辨率/自动降档提示文案（复用 HUD 安全区展示，不覆盖用户画质选择）。 */
export function describeQualityNotice(input: {
  kind: 'degrade' | 'resolution';
  step?: DegradationStep;
  level?: number;
  resolutionScale?: number;
}): string {
  if (input.kind === 'degrade') {
    const detail = input.step ? describeDegradationStep(input.step) : '降低渲染细节';
    const suffix = input.level ? `（第 ${input.level} 级）` : '';
    return `帧率偏低，已自动降档${suffix}：${detail}。可在设置/调试面板手动选择画质。`;
  }
  const percent = Math.round((input.resolutionScale ?? 1) * 100);
  return `帧率偏低，已自动调整渲染分辨率至 ${percent}%。`;
}
