import {
  BenchmarkCollector,
  BenchmarkScenario,
  evaluateRenderBudget,
  parseBenchmarkParams,
  percentile,
  summarizeFrameTimes,
} from './benchmark';
import { ENTITY_ANIM_VEHICLE } from './entities-renderer';

describe('benchmark params and statistics', () => {
  it('parses URL params with defaults and validation', () => {
    const defaults = parseBenchmarkParams('');
    expect(defaults.enabled).toBe(false);
    expect(defaults.entities).toBe(256);
    expect(defaults.durationMs).toBe(5000);

    const custom = parseBenchmarkParams(
      '?benchmark=1&quality=high&entities=512&duration=3&vehicles=8&warmupMs=200',
    );
    expect(custom).toEqual({
      enabled: true,
      entities: 512,
      quality: 'high',
      durationMs: 3000,
      warmupMs: 200,
      vehicles: 8,
    });
    expect(parseBenchmarkParams('?benchmark=true&entities=-5').entities).toBe(1);
    expect(parseBenchmarkParams('?benchmark=1&entities=99999').entities).toBe(2048);
    expect(parseBenchmarkParams('?benchmark=1&quality=auto').quality).toBe('auto');
    expect(parseBenchmarkParams('?benchmark=1&quality=bad').quality).toBeNull();
  });

  it('computes percentiles and frame-time summary', () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(sorted, 50)).toBe(5);
    expect(percentile(sorted, 95)).toBe(10);
    expect(percentile(sorted, 0)).toBe(1);
    expect(percentile([], 50)).toBe(0);

    const summary = summarizeFrameTimes([16, 16, 16, 16, 32]);
    expect(summary.frames).toBe(5);
    expect(summary.meanMs).toBeCloseTo(19.2);
    expect(summary.minMs).toBe(16);
    expect(summary.maxMs).toBe(32);
    expect(summary.p50Ms).toBe(16);
    expect(summary.p95Ms).toBe(32);
    expect(summary.fps).toBeCloseTo(1000 / 19.2);
    expect(summarizeFrameTimes([]).fps).toBe(0);
  });

  it('evaluates render budgets strictly (draw calls <400, triangles <600k, post <=2ms)', () => {
    const ok = evaluateRenderBudget({ drawCalls: 399, triangles: 599_999, postProcessMs: 2 });
    expect(ok.withinBudget).toBe(true);
    expect(ok.drawCalls.withinBudget).toBe(true);
    expect(ok.triangles.withinBudget).toBe(true);
    expect(ok.postProcess.withinBudget).toBe(true);

    expect(evaluateRenderBudget({ drawCalls: 400, triangles: 1, postProcessMs: 1 }).withinBudget).toBe(
      false,
    );
    expect(
      evaluateRenderBudget({ drawCalls: 1, triangles: 600_000, postProcessMs: 1 }).withinBudget,
    ).toBe(false);
    const badPost = evaluateRenderBudget({ drawCalls: 1, triangles: 1, postProcessMs: 2.01 });
    expect(badPost.withinBudget).toBe(false);
    expect(badPost.postProcess.max).toBe(2);
  });
});

describe('deterministic benchmark scenario', () => {
  it('generates reproducible 256 placeholder characters plus vehicle batch', () => {
    const scenario = new BenchmarkScenario({ entities: 256, seed: 1337 });
    expect(scenario.entities).toBe(256);
    expect(scenario.vehicles).toBe(16);
    expect(scenario.characters).toBe(240);

    const a = scenario.sample(1234);
    const b = scenario.sample(1234);
    expect(a).toHaveLength(256);
    expect(a).toEqual(b);
    expect(a.filter((e) => (e.anim & ENTITY_ANIM_VEHICLE) !== 0)).toHaveLength(16);
    expect(a.map((e) => e.id)).toEqual(Array.from({ length: 256 }, (_, i) => i + 1));

    const later = scenario.sample(1334);
    expect(later[0].pos.x).not.toBe(a[0].pos.x);
    // Deterministic bounded motion and valid team/health.
    for (const e of a) {
      expect(Math.abs(e.pos.x)).toBeLessThan(80);
      expect(Math.abs(e.pos.z)).toBeLessThan(80);
      expect(e.team === 1 || e.team === 2).toBe(true);
      expect(e.health).toBe(100);
    }
  });

  it('supports injected ground height and custom vehicle count', () => {
    const scenario = new BenchmarkScenario({
      entities: 10,
      vehicles: 2,
      groundHeight: () => 5,
    });
    const entities = scenario.sample(0);
    expect(entities).toHaveLength(10);
    expect(scenario.characters).toBe(8);
    expect(entities.filter((e) => e.anim === ENTITY_ANIM_VEHICLE)).toHaveLength(2);
    expect(entities[0].pos.y).toBe(5);
    expect(entities[9].pos.y).toBeCloseTo(5.05);
  });
});

describe('benchmark collector and report', () => {
  function feed(
    collector: BenchmarkCollector,
    frames: number,
    frameMs: number,
    drawCalls = 30,
    triangles = 90_000,
    postMs = 0.5,
  ): void {
    for (let i = 0; i < frames; i += 1) {
      const done = collector.record({
        frameMs,
        drawCalls,
        triangles,
        postProcessMs: postMs,
      });
      if (done) return;
    }
  }

  it('skips warmup, stops after duration and produces a reproducible JSON report', () => {
    const collector = new BenchmarkCollector({
      entities: 256,
      vehicles: 16,
      quality: 'high',
      warmupMs: 100,
      durationMs: 1000,
      seed: 1337,
    });
    feed(collector, 10, 10); // 100ms warmup
    expect(collector.done).toBe(false);
    feed(collector, 100, 10); // 1000ms measured
    expect(collector.done).toBe(true);
    collector.setBatches(1, 1);
    const { report, json } = collector.buildReport({
      gpuRenderer: 'test',
      viewport: { width: 1920, height: 1080 },
    });
    expect(report.version).toBe(1);
    expect(report.config.entities).toBe(256);
    expect(report.config.characters).toBe(240);
    expect(report.config.vehicles).toBe(16);
    expect(report.config.quality).toBe('high');
    expect(report.frameTime.frames).toBe(100);
    expect(report.frameTime.meanMs).toBeCloseTo(10);
    expect(report.frameTime.p50Ms).toBe(10);
    expect(report.frameTime.p95Ms).toBe(10);
    expect(report.frameTime.p99Ms).toBe(10);
    expect(report.frameTime.fps).toBeCloseTo(100);
    expect(report.targetFps).toBe(60);
    expect(report.fpsMet).toBe(true);
    expect(report.render.drawCalls.max).toBe(30);
    expect(report.render.triangles.max).toBe(90_000);
    expect(report.render.postProcess.p95Ms).toBeCloseTo(0.5);
    expect(report.render.characterBatches).toBe(1);
    expect(report.render.vehicleBatches).toBe(1);
    expect(report.budgets.withinBudget).toBe(true);
    expect(report.withinBudget).toBe(true);
    expect(report.environment.gpuRenderer).toBe('test');
    const parsed = JSON.parse(json);
    expect(parsed.frameTime.frames).toBe(100);
    expect(parsed.budgets.drawCalls.max).toBe(400);
  });

  it('flags fps misses and budget violations honestly', () => {
    const collector = new BenchmarkCollector({
      entities: 256,
      quality: 'low',
      warmupMs: 0,
      durationMs: 100,
    });
    feed(collector, 10, 20, 401, 700_000, 3.5);
    expect(collector.done).toBe(true);
    const { report } = collector.buildReport();
    expect(report.targetFps).toBe(30);
    expect(report.frameTime.fps).toBeCloseTo(50);
    expect(report.fpsMet).toBe(true);
    expect(report.budgets.drawCalls.withinBudget).toBe(false);
    expect(report.budgets.triangles.withinBudget).toBe(false);
    expect(report.budgets.postProcess.withinBudget).toBe(false);
    expect(report.withinBudget).toBe(false);

    const slowHigh = new BenchmarkCollector({
      entities: 256,
      quality: 'high',
      warmupMs: 0,
      durationMs: 100,
    });
    for (let i = 0; i < 10; i += 1) {
      if (
        slowHigh.record({ frameMs: 25, drawCalls: 20, triangles: 1000, postProcessMs: 0.2 })
      ) {
        break;
      }
    }
    const slowReport = slowHigh.buildReport().report;
    expect(slowReport.frameTime.fps).toBeCloseTo(40);
    expect(slowReport.targetFps).toBe(60);
    expect(slowReport.fpsMet).toBe(false);
  });
});
