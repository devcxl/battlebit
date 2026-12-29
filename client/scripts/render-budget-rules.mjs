export const RENDER_BUDGET_THRESHOLDS = {
  maxDrawCalls: 400,
  maxTriangles: 600_000,
  postProcessP95Ms: 2,
  minEntities: 256,
  minFrames: 5,
};

export function isSoftwareRenderer(text) {
  const value = String(text ?? '').toLowerCase();
  return (
    value.includes('swiftshader') ||
    value.includes('llvmpipe') ||
    value.includes('software') ||
    value.includes('basic render')
  );
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function evaluateRenderBudgetReports(data, thresholds = RENDER_BUDGET_THRESHOLDS) {
  const failures = [];
  const checks = [];
  const reports = Array.isArray(data?.reports) ? data.reports : [];
  if (reports.length === 0) failures.push('no benchmark reports found');

  const summary = {
    reports: reports.length,
    maps: [...new Set(reports.map((r) => r.mapId))],
    qualities: [...new Set(reports.map((r) => r.quality?.tier ?? r.report?.config?.quality ?? r.quality))],
    hardwareVerified: 0,
    environmentSkipped: 0,
    countsWithinBudget: 0,
    hardwareFrameRateVerified: 0,
    hardwarePostProcessVerified: 0,
    softwarePostProcessSkipped: 0,
    softwareFrameRateSkipped: 0,
    maxDrawCalls: 0,
    maxTriangles: 0,
  };

  reports.forEach((entry, index) => {
    const report = entry.report;
    const qualityLabel = entry.quality?.tier ?? report?.config?.quality ?? entry.quality ?? '?';
    const label = `${entry.mapId ?? '?'}/${qualityLabel}/${entry.preset ?? '?'}`;
    const env = report?.environment ?? {};
    const gpu = `${env.gpuRenderer ?? ''} ${env.renderer ?? ''}`;
    const software = isSoftwareRenderer(gpu);
    const base = `${label}#${index}`;

    const push = (name, ok, actual, budget, note = '') => {
      checks.push({ label: base, name, status: ok ? 'pass' : 'fail', actual, budget, note });
      if (!ok) failures.push(`${base} ${name}: actual=${JSON.stringify(actual)} budget=${JSON.stringify(budget)}${note ? ` (${note})` : ''}`);
    };

    // 1. Page/model errors must be zero.
    const pageErrors = entry.errors ?? [];
    push('pageErrors === 0', pageErrors.length === 0, pageErrors, 0);
    const modelErrors = entry.models?.errors ?? [];
    push('modelErrors === 0', modelErrors.length === 0, modelErrors, 0);
    const modelFallbacks = [
      entry.models?.characters?.fallback,
      entry.models?.vehicles?.fallback,
      entry.models?.weapon?.fallback,
    ].filter(Boolean);
    push('modelFallback === false', modelFallbacks.length === 0, modelFallbacks.length, 0);

    // 2. Report presence / entity load.
    if (!report) {
      push('benchmark report present', false, null, 'object');
      return;
    }
    const entities = report.config?.entities ?? 0;
    push(`entities >= ${thresholds.minEntities}`, entities >= thresholds.minEntities, entities, thresholds.minEntities);
    if ((entry.entities ?? data.entities ?? 0) < thresholds.minEntities) {
      push(`configured entities >= ${thresholds.minEntities}`, false, entry.entities ?? data.entities, thresholds.minEntities);
    }

    // 3. Budget counts (strict, always asserted).
    const drawMax = report.render?.drawCalls?.max ?? -1;
    const triMax = report.render?.triangles?.max ?? Number.POSITIVE_INFINITY;
    const drawOk = finiteNumber(drawMax) && drawMax < thresholds.maxDrawCalls;
    const triOk = finiteNumber(triMax) && triMax < thresholds.maxTriangles;
    push('drawCalls.max < 400', drawOk, drawMax, thresholds.maxDrawCalls);
    push('triangles.max < 600000', triOk, triMax, thresholds.maxTriangles);
    if (drawOk && triOk) summary.countsWithinBudget += 1;
    if (finiteNumber(drawMax)) summary.maxDrawCalls = Math.max(summary.maxDrawCalls, drawMax);
    if (finiteNumber(triMax)) summary.maxTriangles = Math.max(summary.maxTriangles, triMax);

    // 4. Stability / measurement sanity.
    const frames = report.frameTime?.frames ?? 0;
    const stabilityOk =
      frames >= thresholds.minFrames &&
      finiteNumber(report.frameTime?.p50Ms) &&
      finiteNumber(report.frameTime?.p95Ms) &&
      finiteNumber(report.frameTime?.fps) &&
      report.render?.postProcess?.fallback !== true;
    push('measurement stability (frames/finite/no fallback)', stabilityOk, {
      frames,
      p50Ms: report.frameTime?.p50Ms,
      p95Ms: report.frameTime?.p95Ms,
      fps: report.frameTime?.fps,
      postFallback: report.render?.postProcess?.fallback,
    }, { minFrames: thresholds.minFrames });

    // 5. Object pool / destruction / particle stability (always asserted).
    const destruction = entry.destruction ?? null;
    const debris = destruction?.debris ?? null;
    if (entry.destructionStress !== false) {
      push('debris pool present', debris !== null, debris !== null, true);
      if (debris) {
        push('debris.runtimeObjectAllocations === 0', debris.runtimeObjectAllocations === 0, debris.runtimeObjectAllocations, 0);
        push('debris.capacity/reuse bounded', debris.capacity > 0 && debris.active <= debris.capacity, {
          active: debris.active,
          capacity: debris.capacity,
        }, 'active <= capacity');
      }
    }
    const particles = entry.particles ?? null;
    if (entry.particleStress) {
      push('particle pool present', particles !== null, particles !== null, true);
      if (particles) {
        push('particles.runtimeObjectAllocations === 0', particles.runtimeObjectAllocations === 0, particles.runtimeObjectAllocations, 0);
        push('particles.active > 0 under stress', particles.active > 0, particles.active, '> 0');
        push('particles.active <= capacity', particles.active <= particles.capacity, {
          active: particles.active,
          capacity: particles.capacity,
        }, 'active <= capacity');
      }
    }

    // 6. Post-process budget: strict <=2ms on hardware; explicitly environment-skipped on software.
    const p95 = report.render?.postProcess?.p95Ms;
    const quality = entry.quality?.tier ?? report.config?.quality ?? entry.quality ?? 'unknown';
    const postDisabled = quality === 'low' || report.render?.postProcess?.p95Ms === 0;
    if (software) {
      summary.environmentSkipped += 1;
      summary.softwarePostProcessSkipped += 1;
      summary.softwareFrameRateSkipped += 1;
      checks.push({
        label: base,
        name: 'postProcess.p95 <= 2ms',
        status: 'environment-skipped',
        actual: p95,
        budget: thresholds.postProcessP95Ms,
        note: `software renderer: measured p95=${p95}ms is not representative of hardware`,
      });
      checks.push({
        label: base,
        name: 'frameTime.fps >= targetFps',
        status: 'environment-skipped',
        actual: report.frameTime?.fps,
        budget: report.targetFps,
        note: `software renderer: measured fps=${report.frameTime?.fps} is not representative of hardware`,
      });
    } else if (postDisabled) {
      push('postProcess disabled (low tier)', true, p95, 0);
    } else {
      const postOk = finiteNumber(p95) && p95 <= thresholds.postProcessP95Ms;
      push('postProcess.p95 <= 2ms (hardware)', postOk, p95, thresholds.postProcessP95Ms);
      if (postOk) {
        summary.hardwarePostProcessVerified += 1;
        summary.hardwareVerified += 1;
      }
      const fpsOk = (report.frameTime?.fps ?? 0) >= (report.targetFps ?? 60);
      push('frameTime.fps >= targetFps (hardware)', fpsOk, report.frameTime?.fps, report.targetFps);
      if (fpsOk) summary.hardwareFrameRateVerified += 1;
    }
  });

  return {
    ok: failures.length === 0,
    thresholds,
    summary,
    checks,
    failures,
  };
}

