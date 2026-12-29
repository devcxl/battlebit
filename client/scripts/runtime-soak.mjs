#!/usr/bin/env node
// #165 runtime soak + first-screen metrics (headless Chromium + SwiftShader).
//
// Usage:
//   node client/scripts/runtime-soak.mjs --base http://127.0.0.1:4185 \
//     --out docs/dev/runtime-performance/soak.json [--duration 600] [--interval 5]
//
// Measures:
//   - first-screen marks (interactive / world-ready) via Performance marks
//   - JS heap (CDP Performance.getMetrics + performance.memory) over the soak
//   - DOM nodes / JS event listeners / WebGL geometries/textures (leak indicators)
//   - runtime pool stress (particles + destruction events + preset/first-person switches)
//   - console/page errors and failed requests
// SwiftShader software rendering: frame rate is not representative of hardware.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4185');
const out = resolve(arg('out', 'docs/dev/runtime-performance/soak.json'));
const durationSec = Number(arg('duration', '600'));
const intervalSec = Number(arg('interval', '5'));
const quality = arg('quality', 'low');
const mapId = arg('map', 'saltline-2km');
const viewport = { width: Number(arg('width', '1280')), height: Number(arg('height', '720')) };
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const root = resolve(new URL('../..', import.meta.url).pathname);
function destructibleParts(id) {
  try {
    const data = JSON.parse(readFileSync(resolve(root, `shared/maps/${id}/baked/collision.json`), 'utf8'));
    return data.staticBoxes.filter((b) => b.destructible).map((b) => b.id);
  } catch {
    return [];
  }
}
const partIds = destructibleParts(mapId);

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-dev-shm-usage',
    '--js-flags=--expose-gc',
  ],
});

const summary = {
  generatedAt: new Date().toISOString(),
  base,
  quality,
  mapId,
  viewport,
  durationSec,
  intervalSec,
  renderer: 'headless Chromium + SwiftShader (software WebGL; hardware frame rate unverified)',
  firstScreen: {},
  rendererInfo: {},
  samples: [],
  heap: {},
  errors: { page: [], console: [], failedRequests: [], httpErrors: [] },
  pool: {},
  ok: false,
};

async function sample(page, cdp, gc = false) {
  if (gc) {
    try {
      await cdp.send('HeapProfiler.enable');
      await cdp.send('HeapProfiler.collectGarbage');
    } catch {
      // HeapProfiler may be unavailable in some headless builds; keep sampling.
    }
  }
  const metrics = {};
  try {
    const { metrics: list } = await cdp.send('Performance.getMetrics');
    for (const metric of list) metrics[metric.name] = metric.value;
  } catch {
    // Metrics unavailable: keep nulls.
  }
  const browserState = await page.evaluate(() => {
    const memory = performance.memory
      ? {
          usedJSHeapSize: performance.memory.usedJSHeapSize,
          totalJSHeapSize: performance.memory.totalJSHeapSize,
          jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
        }
      : null;
    const dbg = window.__worldDebug;
    return {
      memory,
      stats: dbg?.getStats?.() ?? null,
      renderer: dbg?.getRendererInfo?.() ?? null,
      particles: dbg?.getParticles?.() ?? null,
      destruction: dbg?.getDestruction?.() ?? null,
      quality: dbg?.getQuality?.() ?? null,
      warmup: dbg?.getWarmupInfo?.() ?? null,
    };
  });
  return {
    tSec: Math.round((Date.now() - startedAt) / 100) / 10,
    gcCollected: gc,
    cdpHeapUsed: metrics.JSHeapUsedSize ?? null,
    cdpHeapTotal: metrics.JSHeapTotalSize ?? null,
    cdpNodes: metrics.Nodes ?? null,
    cdpDocuments: metrics.Documents ?? null,
    cdpEventListeners: metrics.JSEventListeners ?? null,
    cdpLayoutCount: metrics.LayoutCount ?? null,
    memory: browserState.memory,
    drawCalls: browserState.stats?.drawCalls ?? null,
    triangles: browserState.stats?.triangles ?? null,
    geometries: browserState.renderer?.geometries ?? null,
    debrisActive: browserState.destruction?.debris?.active ?? null,
    debrisReused: browserState.destruction?.debris?.reused ?? null,
    particlesActive: browserState.particles?.active ?? null,
    particleAllocs: browserState.particles?.runtimeObjectAllocations ?? null,
    resolutionScale: browserState.quality?.resolutionScale ?? null,
    degradationLevel: browserState.quality?.degradationLevel ?? null,
  };
}

let startedAt = Date.now();
try {
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: 1,
    ignoreHTTPSErrors: base.startsWith('https'),
  });
  page.on('pageerror', (err) => summary.errors.page.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') summary.errors.console.push(msg.text());
  });
  page.on('requestfailed', (req) => {
    summary.errors.failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText ?? ''}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      summary.errors.httpErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    }
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  startedAt = Date.now();

  await page.goto(`${base}/?map=${mapId}&quality=${quality}`);
  await page.waitForFunction(
    () => {
      const dbg = window.__worldDebug;
      return dbg?.mapId && dbg.getStats?.() != null;
    },
    undefined,
    { timeout: 60000 },
  );
  await page.waitForFunction(
    () => performance.getEntriesByName('battlebit:world-ready').length > 0,
    undefined,
    { timeout: 60000 },
  );
  summary.firstScreen = await page.evaluate(() => {
    const mark = (name) => {
      const entries = performance.getEntriesByName(name);
      return entries.length ? entries[entries.length - 1].startTime : null;
    };
    return {
      interactiveMs: mark('battlebit:interactive'),
      worldReadyMs: mark('battlebit:world-ready'),
      navigationMs: performance.now(),
    };
  });
  summary.rendererInfo = await page.evaluate(() => ({
    warmup: window.__worldDebug?.getWarmupInfo?.() ?? null,
    gpu: window.__worldDebug?.getStats?.()?.gpu ?? null,
  }));

  // Stress runtime paths: particle pool stress, repeated destruction, camera/preset switches.
  await page.evaluate(() => {
    const dbg = window.__worldDebug;
    const cam = dbg.getCamera?.();
    const origin = cam?.target ?? [0, 2, 0];
    dbg.setParticleStress?.(true, { origin, count: 512 });
  });

  summary.pool.destructionPartsAvailable = partIds.length;

  // Sample periodically; each interval toggle destruction/preset/first-person to exercise listeners/pools.
  const totalSamples = Math.max(1, Math.floor(durationSec / intervalSec));
  let lastSample;
  for (let i = 0; i <= totalSamples; i += 1) {
    if (i % 3 === 1) {
      await page.evaluate((i) => {
        const dbg = window.__worldDebug;
        dbg.setPreset?.(i % 2 === 0 ? 'overview' : 'center');
      }, i);
    }
    if (i % 5 === 2) {
      await page.evaluate((n) => {
        const dbg = window.__worldDebug;
        const cam = dbg.getCamera?.();
        const origin = cam?.target ?? [0, 2, 0];
        dbg.spawnParticleBurst?.(n, origin);
      }, 128);
    }
    if (partIds.length > 0 && i > 0 && i % 6 === 3) {
      await page.evaluate((ids) => {
        const dbg = window.__worldDebug;
        dbg.resetDestruction?.();
        let tick = 1;
        for (const partId of ids.slice(0, 40)) {
          dbg.applyDestructionEvent?.({
            kind: 9,
            tick: tick++,
            actorId: 0,
            targetId: 0,
            text: partId,
            param1: 0,
            param2: 0,
            value: 100,
          });
        }
      }, partIds);
    }
    lastSample = await sample(page, cdp, i === 0 || i === totalSamples);
    // Drop redundant large nested fields from sample series; keep compact numeric series.
    summary.samples.push(lastSample);
    if (i < totalSamples) {
      await page.waitForTimeout(intervalSec * 1000);
    }
  }
  const finalState = await page.evaluate(() => {
    const dbg = window.__worldDebug;
    return {
      particles: dbg?.getParticles?.() ?? null,
      destruction: dbg?.getDestruction?.() ?? null,
      quality: dbg?.getQuality?.() ?? null,
      warmup: dbg?.getWarmupInfo?.() ?? null,
    };
  });
  summary.pool.final = finalState;

  const heaps = summary.samples.map((s) => s.cdpHeapUsed ?? s.memory?.usedJSHeapSize ?? 0).filter((n) => n > 0);
  const listeners = summary.samples.map((s) => s.cdpEventListeners ?? 0);
  const nodes = summary.samples.map((s) => s.cdpNodes ?? 0);
  if (heaps.length > 0) {
    summary.heap = {
      startBytes: heaps[0],
      endBytes: heaps[heaps.length - 1],
      peakBytes: Math.max(...heaps),
      growthBytes: heaps[heaps.length - 1] - heaps[0],
      growthRatio: heaps[0] > 0 ? heaps[heaps.length - 1] / heaps[0] : null,
      gcBaselineBytes: summary.samples[0]?.cdpHeapUsed ?? null,
      gcAfterBytes: lastSample?.cdpHeapUsed ?? null,
      gcGrowthBytes:
        summary.samples[0]?.cdpHeapUsed != null && lastSample?.cdpHeapUsed != null
          ? lastSample.cdpHeapUsed - summary.samples[0].cdpHeapUsed
          : null,
    };
  }
  summary.pool.listeners = {
    start: listeners[0] ?? null,
    end: listeners[listeners.length - 1] ?? null,
    peak: listeners.length ? Math.max(...listeners) : null,
  };
  summary.pool.nodes = {
    start: nodes[0] ?? null,
    end: nodes[nodes.length - 1] ?? null,
    peak: nodes.length ? Math.max(...nodes) : null,
  };
  summary.ok =
    summary.errors.page.length === 0 &&
    summary.errors.console.length === 0 &&
    summary.errors.failedRequests.length === 0 &&
    summary.errors.httpErrors.length === 0 &&
    (lastSample?.particleAllocs ?? 0) === 0;
  await page.close();
} catch (err) {
  summary.errors.page.push(`soak harness: ${err instanceof Error ? err.message : String(err)}`);
  summary.ok = false;
} finally {
  await browser.close();
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
console.log(
  `runtime-soak: ok=${summary.ok} duration=${Math.round((Date.now() - startedAt) / 1000)}s ` +
    `samples=${summary.samples.length} heapGrowth=${summary.heap.growthBytes ?? 'n/a'} ` +
    `listeners=${summary.pool.listeners?.start ?? '?'}→${summary.pool.listeners?.end ?? '?'} ` +
    `errors=${summary.errors.page.length + summary.errors.console.length + summary.errors.failedRequests.length}`,
);
console.log(`wrote ${out}`);
if (!summary.ok) process.exitCode = 1;
