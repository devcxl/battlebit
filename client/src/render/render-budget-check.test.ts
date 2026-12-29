import {
  RENDER_BUDGET_THRESHOLDS,
  evaluateRenderBudgetReports,
} from '../../scripts/render-budget-rules.mjs';

function reportEntry(overrides: Record<string, unknown> = {}) {
  const gpuRenderer = (overrides.gpuRenderer as string | undefined) ?? 'SwiftShader Device';
  return {
    mapId: 'saltline-2km',
    preset: 'center',
    entities: 256,
    destructionStress: true,
    particleStress: true,
    errors: [] as unknown[],
    models: {
      characters: { fallback: false },
      vehicles: { fallback: false },
      weapon: { fallback: false },
      errors: [] as unknown[],
    },
    destruction: {
      debris: { capacity: 256, active: 128, runtimeObjectAllocations: 0 },
    },
    particles: { capacity: 512, active: 512, runtimeObjectAllocations: 0 },
    quality: { tier: 'high' },
    report: {
      config: { entities: 256, quality: 'high' },
      targetFps: 60,
      frameTime: { frames: 20, p50Ms: 10, p95Ms: 20, fps: 80 },
      render: {
        drawCalls: { max: 120 },
        triangles: { max: 200_000 },
        postProcess: { p95Ms: 8, fallback: false },
      },
      environment: { gpuRenderer },
    },
  };
}

describe('render budget assertion rules (#165)', () => {
  it('marks SwiftShader frame rate/post-process as environment-skipped while asserting counts/pools', () => {
    const result = evaluateRenderBudgetReports({ entities: 256, reports: [reportEntry()] });
    expect(result.ok).toBe(true);
    expect(result.thresholds).toMatchObject({
      maxDrawCalls: 400,
      maxTriangles: 600_000,
      postProcessP95Ms: 2,
    });
    expect(RENDER_BUDGET_THRESHOLDS.postProcessP95Ms).toBe(2);
    expect(result.summary.environmentSkipped).toBe(1);
    expect(result.summary.maxDrawCalls).toBe(120);
    const skipped = result.checks.filter((c) => c.status === 'environment-skipped');
    expect(skipped.map((c) => c.name)).toEqual([
      'postProcess.p95 <= 2ms',
      'frameTime.fps >= targetFps',
    ]);
    expect(result.checks.some((c) => c.status === 'pass' && c.name.includes('drawCalls'))).toBe(true);
  });

  it('fails strict budgets and never silently relaxes draw calls/triangles', () => {
    const badDraw = reportEntry();
    badDraw.report.render.drawCalls.max = 400;
    const badTri = reportEntry();
    badTri.report.render.triangles.max = 600_000;
    const result = evaluateRenderBudgetReports({ entities: 256, reports: [badDraw, badTri] });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => f.includes('drawCalls.max < 400'))).toBe(true);
    expect(result.failures.some((f) => f.includes('triangles.max < 600000'))).toBe(true);
  });

  it('enforces hardware post-process <=2ms and frame-rate targets', () => {
    const gpuEntry = reportEntry();
    gpuEntry.report.environment.gpuRenderer = 'ANGLE (NVIDIA GeForce RTX 3060)';
    gpuEntry.report.render.postProcess.p95Ms = 2.5;
    const result = evaluateRenderBudgetReports({ entities: 256, reports: [gpuEntry] });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => f.includes('postProcess.p95 <= 2ms (hardware)'))).toBe(true);
    expect(result.summary.hardwareVerified).toBe(0);

    const slow = reportEntry();
    slow.report.environment.gpuRenderer = 'ANGLE (NVIDIA GeForce RTX 3060)';
    slow.report.render.postProcess.p95Ms = 1.2;
    slow.report.frameTime.fps = 45;
    const slowResult = evaluateRenderBudgetReports({ entities: 256, reports: [slow] });
    expect(slowResult.ok).toBe(false);
    expect(slowResult.failures.some((f) => f.includes('frameTime.fps >= targetFps (hardware)'))).toBe(true);
    expect(slowResult.summary.hardwarePostProcessVerified).toBe(1);
  });

  it('fails pool stability violations, model errors and missing benchmark entries', () => {
    const entry = reportEntry();
    entry.destruction.debris.runtimeObjectAllocations = 3;
    entry.particles.runtimeObjectAllocations = 2;
    entry.models.errors.push('bad');
    const result = evaluateRenderBudgetReports({ entities: 256, reports: [entry] });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => f.includes('debris.runtimeObjectAllocations === 0'))).toBe(true);
    expect(result.failures.some((f) => f.includes('particles.runtimeObjectAllocations === 0'))).toBe(true);
    expect(result.failures.some((f) => f.includes('modelErrors === 0'))).toBe(true);

    const empty = evaluateRenderBudgetReports({ entities: 256, reports: [] });
    expect(empty.ok).toBe(false);
  });
});
