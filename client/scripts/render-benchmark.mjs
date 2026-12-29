#!/usr/bin/env node
// Headless Chromium render benchmark runner for the T12/T35/T36/T41 reports.
// Usage:
//   node client/scripts/render-benchmark.mjs --base http://127.0.0.1:4174 \
//     --out /tmp/opencode/render-benchmark.json [--map saltline-2km] [--quality high] ...
// It opens the built client in headless Chromium (SwiftShader by default),
// optionally applies destruction/debris events for the stress scene, runs the
// reproducible 256-entity benchmark and writes the JSON reports.
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateRenderBudgetReports } from './render-budget-rules.mjs';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4174');
const out = arg('out', '/tmp/opencode/render-benchmark.json');
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const root = resolve(new URL('../..', import.meta.url).pathname);

const maps = (arg('maps', 'saltline-2km,training-400m')).split(',');
const qualities = (arg('qualities', 'high,medium,low')).split(',');
const presets = (arg('presets', 'center,overview')).split(',');
const entities = Number(arg('entities', '256'));
const durationMs = Number(arg('duration', '2000'));
const warmupMs = Number(arg('warmup', '400'));
const viewport = { width: Number(arg('width', '1280')), height: Number(arg('height', '720')) };
const withDestruction = arg('destruction', '1') !== '0';
const withParticles = arg('particles', '1') !== '0';
const assertBudget = arg('assert', '1') !== '0';
const particleCount = Number(arg('particle-count', '512'));

function destructibleParts(mapId) {
  try {
    const data = JSON.parse(readFileSync(resolve(root, `shared/maps/${mapId}/baked/collision.json`), 'utf8'));
    return data.staticBoxes.filter((b) => b.destructible).map((b) => b.id);
  } catch {
    return [];
  }
}

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-dev-shm-usage',
  ],
});

const reports = [];
try {
  for (const mapId of maps) {
    const partIds = destructibleParts(mapId);
    for (const quality of qualities) {
      for (const preset of presets) {
        const page = await browser.newPage({
          viewport,
          deviceScaleFactor: 1,
          ignoreHTTPSErrors: base.startsWith('https'),
        });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(`${base}/?map=${mapId}&quality=${quality}`);
        await page.waitForFunction(() => {
          const w = window;
          return w.__worldDebug?.mapId && w.__worldDebug.getStats() != null;
        }, undefined, { timeout: 60000 });
        await page.evaluate(({ preset, partIds, withDestruction }) => {
          const w = window;
          w.__worldDebug.setPreset(preset);
          if (withDestruction) {
            let tick = 1;
            for (const partId of partIds.slice(0, Math.min(partIds.length, 80))) {
              w.__worldDebug.applyDestructionEvent({
                kind: 9, // EventKind.PartDestroyed
                tick: tick++,
                actorId: 0,
                targetId: 0,
                text: partId,
                param1: 0,
                param2: 0,
                value: 100,
              });
            }
            for (const inst of ['blue-base-warehouse', 'blue-base-house', 'center-cover-1']) {
              w.__worldDebug.applyDestructionEvent({
                kind: 20, // EventKind.StructureCollapsed
                tick: tick++,
                actorId: 0,
                targetId: 0,
                text: inst,
                param1: 2,
                param2: 0,
                value: 1,
              });
            }
          }
        }, { preset, partIds, withDestruction });
        if (withDestruction) {
          await page.evaluate(({ partIds }) => {
            const w = window;
            const apply = () => {
              w.__worldDebug.resetDestruction?.();
              let tick = 1;
              for (const partId of partIds.slice(0, Math.min(partIds.length, 80))) {
                w.__worldDebug.applyDestructionEvent({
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
              for (const inst of ['blue-base-warehouse', 'blue-base-house', 'center-cover-1']) {
                w.__worldDebug.applyDestructionEvent({
                  kind: 20,
                  tick: tick++,
                  actorId: 0,
                  targetId: 0,
                  text: inst,
                  param1: 2,
                  param2: 0,
                  value: 1,
                });
              }
            };
            apply();
            w.__bbDestructionStress = setInterval(apply, 1200);
          }, { partIds });
        }
        if (withParticles) {
          await page.evaluate(({ particleCount }) => {
            const w = window;
            const cam = w.__worldDebug.getCamera?.();
            const origin = cam?.target ?? [0, 2, 0];
            w.__worldDebug.setParticleStress?.(true, { origin, count: particleCount });
            // Fill the fixed pool once so the first measured frame already has stress load.
            w.__worldDebug.spawnParticleBurst?.(particleCount, origin);
          }, { particleCount });
        }
        await page.waitForTimeout(300);
        const heapBefore = await page.evaluate(() => {
          const memory = performance.memory;
          return memory
            ? { usedJSHeapSize: memory.usedJSHeapSize, totalJSHeapSize: memory.totalJSHeapSize }
            : null;
        });
        const started = await page.evaluate(({ entities, durationMs, warmupMs }) => {
          const w = window;
          return w.__worldDebug.runBenchmark({ entities, durationMs, warmupMs });
        }, { entities, durationMs, warmupMs });
        if (!started) throw new Error(`benchmark failed to start for ${mapId}/${quality}/${preset}`);
        await page.waitForFunction(() => {
          const w = window;
          return w.__renderBenchmark != null;
        }, undefined, { timeout: 120000 });
        const result = await page.evaluate(() => {
          const w = window;
          const heapAfter = performance.memory
            ? { usedJSHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize }
            : null;
          return {
            report: w.__renderBenchmark,
            stats: w.__worldDebug.getStats(),
            destruction: w.__worldDebug.getDestruction(),
            particles: w.__worldDebug.getParticles?.() ?? null,
            warmup: w.__worldDebug.getWarmupInfo?.() ?? null,
            qualityNotice: w.__worldDebug.getQualityNotice?.() ?? null,
            models: w.__worldDebug.getModelInfo(),
            quality: w.__worldDebug.getQuality(),
            heapAfter,
          };
        });
        result.memory = { before: heapBefore, after: result.heapAfter };
        delete result.heapAfter;
        if (withDestruction) {
          await page.evaluate(() => {
            if (window.__bbDestructionStress) {
              clearInterval(window.__bbDestructionStress);
              window.__bbDestructionStress = null;
            }
          });
        }
        const entry = {
          mapId,
          quality,
          preset,
          destructionStress: withDestruction,
          particleStress: withParticles,
          errors,
          ...result,
        };
        reports.push(entry);
        console.log(JSON.stringify({
          mapId,
          quality,
          preset,
          fps: entry.report?.frameTime?.fps,
          drawCallsMax: entry.report?.render?.drawCalls?.max,
          trianglesMax: entry.report?.render?.triangles?.max,
          postP95: entry.report?.render?.postProcess?.p95Ms,
          withinBudget: entry.report?.withinBudget,
          destructDrawCalls: entry.stats?.destruction?.drawCalls,
          debrisActive: entry.stats?.destruction?.debrisActive,
          particlesActive: entry.particles?.active,
          particleAllocs: entry.particles?.runtimeObjectAllocations,
          warmupMs: entry.warmup?.durationMs,
        }));
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
}
const output = {
  generatedAt: new Date().toISOString(),
  base,
  entities,
  durationMs,
  warmupMs,
  viewport,
  particleStress: withParticles,
  destructionStress: withDestruction,
  reports,
};
if (assertBudget) {
  output.assertion = evaluateRenderBudgetReports(output);
  console.log(
    `budget assertion: ok=${output.assertion.ok} failures=${output.assertion.failures.length} ` +
      `environmentSkipped=${output.assertion.summary.environmentSkipped}`,
  );
  for (const failure of output.assertion.failures) console.log(`  [FAIL] ${failure}`);
}
writeFileSync(out, JSON.stringify(output, null, 2) + '\n');
console.log(`wrote ${out}`);
if (assertBudget && !output.assertion.ok) process.exitCode = 1;
