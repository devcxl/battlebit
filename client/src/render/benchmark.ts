import type { RenderEntity } from './interpolation';
import { ENTITY_ANIM_VEHICLE } from './entities-renderer';
import {
  CHARACTER_CLASS_IDS,
  VEHICLE_TYPE_IDS,
  WEAPON_IDS,
} from '../models/mappings';
import type { QualityPreference, QualityTier } from './quality';
import { isQualityTier } from './quality';
import { POST_PROCESS_BUDGET_MS, evaluatePostProcessBudget } from './postprocess';
import { RENDER_BUDGET } from './stats';

export const BENCHMARK_VERSION = 1;

export const QUALITY_TARGET_FPS: Record<QualityTier, number> = {
  low: 30,
  medium: 60,
  high: 60,
};

export interface BenchmarkParams {
  enabled: boolean;
  entities: number;
  quality: QualityPreference | null;
  durationMs: number;
  warmupMs: number;
  vehicles: number | null;
}

export const DEFAULT_BENCHMARK_ENTITIES = 256;
export const DEFAULT_BENCHMARK_DURATION_MS = 5000;
export const DEFAULT_BENCHMARK_WARMUP_MS = 1000;

export function parseBenchmarkParams(search: string): BenchmarkParams {
  const params = new URLSearchParams(search);
  const enabled = params.get('benchmark') === '1' || params.get('benchmark') === 'true';
  const entitiesRaw = Number(params.get('entities') ?? DEFAULT_BENCHMARK_ENTITIES);
  const entities = Number.isFinite(entitiesRaw)
    ? Math.max(1, Math.min(2048, Math.floor(entitiesRaw)))
    : DEFAULT_BENCHMARK_ENTITIES;
  const durationRaw = params.get('durationMs');
  const durationSec = params.get('duration');
  let durationMs = DEFAULT_BENCHMARK_DURATION_MS;
  if (durationRaw !== null && Number.isFinite(Number(durationRaw))) {
    durationMs = Math.max(100, Math.floor(Number(durationRaw)));
  } else if (durationSec !== null && Number.isFinite(Number(durationSec))) {
    durationMs = Math.max(100, Math.floor(Number(durationSec) * 1000));
  }
  const warmupRaw = params.get('warmupMs');
  const warmupMs =
    warmupRaw !== null && Number.isFinite(Number(warmupRaw))
      ? Math.max(0, Math.floor(Number(warmupRaw)))
      : DEFAULT_BENCHMARK_WARMUP_MS;
  const qualityRaw = params.get('quality')?.toLowerCase();
  let quality: QualityPreference | null = null;
  if (qualityRaw === 'auto') quality = 'auto';
  else if (isQualityTier(qualityRaw)) quality = qualityRaw;
  const vehiclesRaw = params.get('vehicles');
  const vehicles =
    vehiclesRaw !== null && Number.isFinite(Number(vehiclesRaw))
      ? Math.max(0, Math.min(512, Math.floor(Number(vehiclesRaw))))
      : null;
  return { enabled, entities, quality, durationMs, warmupMs, vehicles };
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const clamped = Math.min(100, Math.max(0, p));
  const rank = Math.ceil((clamped / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

export interface FrameTimeSummary {
  frames: number;
  meanMs: number;
  minMs: number;
  maxMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  fps: number;
}

export function summarizeFrameTimes(samples: number[]): FrameTimeSummary {
  const valid = samples.filter((v) => Number.isFinite(v) && v >= 0);
  if (valid.length === 0) {
    return { frames: 0, meanMs: 0, minMs: 0, maxMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, fps: 0 };
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const sum = valid.reduce((a, b) => a + b, 0);
  const meanMs = sum / valid.length;
  return {
    frames: valid.length,
    meanMs,
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    fps: meanMs > 0 ? 1000 / meanMs : 0,
  };
}

export interface RenderBudgetInput {
  drawCalls: number;
  triangles: number;
  postProcessMs: number;
}

export interface RenderBudgetEvaluation {
  drawCalls: { value: number; max: number; withinBudget: boolean };
  triangles: { value: number; max: number; withinBudget: boolean };
  postProcess: { value: number; max: number; withinBudget: boolean };
  withinBudget: boolean;
}

/** 规格渲染预算：draw calls <400、可见三角形 <600k、后处理 ≤2ms。 */
export function evaluateRenderBudget(input: RenderBudgetInput): RenderBudgetEvaluation {
  const post = evaluatePostProcessBudget(input.postProcessMs);
  const drawWithin = input.drawCalls < RENDER_BUDGET.maxDrawCalls;
  const triWithin = input.triangles < RENDER_BUDGET.maxTriangles;
  return {
    drawCalls: {
      value: input.drawCalls,
      max: RENDER_BUDGET.maxDrawCalls,
      withinBudget: drawWithin,
    },
    triangles: {
      value: input.triangles,
      max: RENDER_BUDGET.maxTriangles,
      withinBudget: triWithin,
    },
    postProcess: {
      value: post.ms,
      max: POST_PROCESS_BUDGET_MS,
      withinBudget: post.withinBudget,
    },
    withinBudget: drawWithin && triWithin && post.withinBudget,
  };
}

export interface BenchmarkScenarioOptions {
  entities: number;
  vehicles?: number;
  seed?: number;
  /** 场景围绕该点布置（默认地图中心附近）。 */
  center?: { x: number; z: number };
  groundHeight?: (x: number, z: number) => number;
}

/**
 * 固定可复现的 256 占位实体运动场景：16x16 网格附近的圆形轨迹，
 * 位置只由 elapsedMs 与 seed 决定，与真实时间/丢包无关。
 */
export class BenchmarkScenario {
  readonly entities: number;
  readonly vehicles: number;
  readonly characters: number;
  readonly seed: number;
  readonly center: { x: number; z: number };
  private readonly groundHeight: (x: number, z: number) => number;

  constructor(options: BenchmarkScenarioOptions) {
    this.entities = Math.max(1, Math.floor(options.entities));
    const vehicles =
      options.vehicles !== undefined
        ? Math.max(0, Math.floor(options.vehicles))
        : Math.max(1, Math.floor(this.entities / 16));
    this.vehicles = Math.min(this.entities, vehicles);
    this.characters = this.entities - this.vehicles;
    this.seed = options.seed ?? 1337;
    this.center = options.center ?? { x: 0, z: 0 };
    this.groundHeight = options.groundHeight ?? (() => 0);
  }

  /** 采样指定基准时间的实体（确定性）。 */
  sample(elapsedMs: number): RenderEntity[] {
    const t = elapsedMs / 1000;
    const out: RenderEntity[] = [];
    const cols = Math.max(1, Math.ceil(Math.sqrt(this.entities)));
    const spacing = 2.6;
    for (let i = 0; i < this.entities; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const phase = (i + this.seed) * 0.61803398875;
      const radius = 0.9 + ((i * 7 + this.seed) % 5) * 0.4;
      const omega = 0.5 + ((i * 13 + this.seed) % 7) * 0.08;
      const angle = phase + omega * t;
      const baseX = this.center.x + (col - (cols - 1) / 2) * spacing;
      const baseZ = this.center.z + (row - (cols - 1) / 2) * spacing;
      const x = baseX + Math.cos(angle) * radius;
      const z = baseZ + Math.sin(angle) * radius;
      const isVehicle = i >= this.characters;
      const y = this.groundHeight(x, z) + (isVehicle ? 0.05 : 0);
      const vx = -Math.sin(angle) * radius * omega;
      const vz = Math.cos(angle) * radius * omega;
      const entity: RenderEntity = {
        id: i + 1,
        pos: { x, y, z },
        vel: { x: vx, y: 0, z: vz },
        yaw: Math.atan2(-vx, -vz),
        pitch: 0,
        team: (i + 1) % 2 === 0 ? 2 : 1,
        health: 100,
        armor: 0,
        anim: isVehicle ? ENTITY_ANIM_VEHICLE : 0,
        flags: 1,
      };
      if (isVehicle) {
        const vIndex = i - this.characters;
        entity.vehicleType = VEHICLE_TYPE_IDS[vIndex % VEHICLE_TYPE_IDS.length];
      } else {
        entity.classId = CHARACTER_CLASS_IDS[i % CHARACTER_CLASS_IDS.length];
        entity.weaponId = WEAPON_IDS[i % WEAPON_IDS.length];
      }
      out.push(entity);
    }
    return out;
  }
}

export interface BenchmarkFrameSample {
  frameMs: number;
  drawCalls: number;
  triangles: number;
  postProcessMs: number;
}

export interface BenchmarkReport {
  version: number;
  generatedAt: string;
  config: {
    entities: number;
    characters: number;
    vehicles: number;
    quality: QualityTier;
    durationMs: number;
    warmupMs: number;
    seed: number;
  };
  frameTime: FrameTimeSummary;
  targetFps: number;
  fpsMet: boolean;
  render: {
    drawCalls: { last: number; max: number; avg: number };
    triangles: { last: number; max: number; avg: number };
    postProcess: { lastMs: number; maxMs: number; p50Ms: number; p95Ms: number; fallback: boolean };
    characterBatches: number;
    vehicleBatches: number;
  };
  budgets: RenderBudgetEvaluation;
  environment: Record<string, unknown>;
  withinBudget: boolean;
}

export interface BenchmarkCollectorOptions {
  entities: number;
  quality: QualityTier;
  durationMs: number;
  warmupMs: number;
  seed?: number;
  vehicles?: number;
}

export interface BenchmarkEnvironment {
  userAgent?: string;
  gpuRenderer?: string;
  devicePixelRatio?: number;
  viewport?: { width: number; height: number };
  [key: string]: unknown;
}

/** 收集帧时间/预算指标并输出可归档的 JSON 报告。 */
export class BenchmarkCollector {
  readonly options: BenchmarkCollectorOptions;
  private elapsedMs = 0;
  private warumElapsedMs = 0;
  private frameTimes: number[] = [];
  private drawCalls: number[] = [];
  private triangles: number[] = [];
  private postProcess: number[] = [];
  private lastDrawCalls = 0;
  private lastTriangles = 0;
  private lastPostProcess = 0;
  private characterBatches = 1;
  private vehicleBatches = 1;
  private finished = false;

  constructor(options: BenchmarkCollectorOptions) {
    this.options = options;
  }

  get done(): boolean {
    return this.finished;
  }

  get elapsed(): number {
    return this.elapsedMs;
  }

  record(sample: BenchmarkFrameSample): boolean {
    if (this.finished) return true;
    const frameMs = Number.isFinite(sample.frameMs) && sample.frameMs > 0 ? sample.frameMs : 0;
    this.elapsedMs += frameMs;
    this.warumElapsedMs += frameMs;
    this.lastDrawCalls = sample.drawCalls;
    this.lastTriangles = sample.triangles;
    this.lastPostProcess = sample.postProcessMs;
    if (this.warumElapsedMs <= this.options.warmupMs) {
      return false;
    }
    this.frameTimes.push(frameMs);
    this.drawCalls.push(sample.drawCalls);
    this.triangles.push(sample.triangles);
    this.postProcess.push(sample.postProcessMs);
    if (this.elapsedMs - this.options.warmupMs >= this.options.durationMs) {
      this.finished = true;
    }
    return this.finished;
  }

  setBatches(characterBatches: number, vehicleBatches: number): void {
    this.characterBatches = characterBatches;
    this.vehicleBatches = vehicleBatches;
  }

  buildReport(environment: BenchmarkEnvironment = {}): { report: BenchmarkReport; json: string } {
    const summary = summarizeFrameTimes(this.frameTimes);
    const maxOf = (arr: number[]) => (arr.length ? Math.max(...arr) : 0);
    const avgOf = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
    const sortedPost = [...this.postProcess].sort((a, b) => a - b);
    const p50Post = percentile(sortedPost, 50);
    const p95Post = percentile(sortedPost, 95);
    const maxDraw = maxOf(this.drawCalls);
    const maxTri = maxOf(this.triangles);
    const postValue = Math.max(p95Post, this.lastPostProcess);
    const budgets = evaluateRenderBudget({
      drawCalls: maxDraw,
      triangles: maxTri,
      postProcessMs: postValue,
    });
    const targetFps = QUALITY_TARGET_FPS[this.options.quality];
    const vehicles = this.options.vehicles ?? Math.max(1, Math.floor(this.options.entities / 16));
    const report: BenchmarkReport = {
      version: BENCHMARK_VERSION,
      generatedAt: new Date().toISOString(),
      config: {
        entities: this.options.entities,
        characters: this.options.entities - Math.min(this.options.entities, vehicles),
        vehicles: Math.min(this.options.entities, vehicles),
        quality: this.options.quality,
        durationMs: this.options.durationMs,
        warmupMs: this.options.warmupMs,
        seed: this.options.seed ?? 1337,
      },
      frameTime: summary,
      targetFps,
      fpsMet: summary.fps >= targetFps,
      render: {
        drawCalls: { last: this.lastDrawCalls, max: maxDraw, avg: avgOf(this.drawCalls) },
        triangles: { last: this.lastTriangles, max: maxTri, avg: avgOf(this.triangles) },
        postProcess: {
          lastMs: this.lastPostProcess,
          maxMs: maxOf(this.postProcess),
          p50Ms: p50Post,
          p95Ms: p95Post,
          fallback: false,
        },
        characterBatches: this.characterBatches,
        vehicleBatches: this.vehicleBatches,
      },
      budgets,
      environment,
      withinBudget: budgets.withinBudget,
    };
    return { report, json: JSON.stringify(report, null, 2) };
  }
}
