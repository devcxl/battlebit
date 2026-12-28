#!/usr/bin/env node
// Runtime loading budget measurement against a built deployment/preview.
// Usage:
//   node client/scripts/loading-budget.mjs --base https://localhost \
//     --out /tmp/opencode/loading-budget.json [--map saltline-2km] [--runs 1]
// Measures first interactive / world ready marks (performance.mark in App),
// network requests/transfer estimates, console errors and lazy-audio behavior
// using headless Chromium (SwiftShader by default unless --headed/GPU env).
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4174');
const out = arg('out', '/tmp/opencode/loading-budget.json');
const mapId = arg('map', 'saltline-2km');
const runs = Number(arg('runs', '1'));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const budget = {
  interactiveMs: 2000,
  worldReadyMs: 5000,
  criticalTransferBytes: 1.5 * 1024 * 1024,
};

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--disable-dev-shm-usage',
  ],
});

const results = [];
try {
  for (let run = 0; run < runs; run += 1) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    const requests = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()}`));
    page.on('response', (response) => {
      const req = response.request();
      requests.push({
        url: response.url(),
        status: response.status(),
        type: req.resourceType(),
      });
    });
    const url = `${base}/?map=${encodeURIComponent(mapId)}`;
    const started = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => performance.getEntriesByName('battlebit:interactive').length > 0,
      undefined,
      { timeout: 15000 },
    );
    await page.waitForFunction(
      () => performance.getEntriesByName('battlebit:world-ready').length > 0,
      undefined,
      { timeout: 60000 },
    );
    const metrics = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const mark = (name) => performance.getEntriesByName(name)[0]?.startTime ?? null;
      const resources = performance.getEntriesByType('resource').map((entry) => ({
        name: entry.name,
        initiatorType: entry.initiatorType,
        transferSize: entry.transferSize,
        encodedBodySize: entry.encodedBodySize,
        decodedBodySize: entry.decodedBodySize,
      }));
      const core = resources.filter(
        (r) =>
          !r.name.includes('/maps/') &&
          !r.name.includes('/models/') &&
          !r.name.endsWith('.wav'),
      );
      const mapModel = resources.filter(
        (r) => r.name.includes('/maps/') || r.name.includes('/models/'),
      );
      const audio = resources.filter((r) => r.name.endsWith('.wav'));
      const sum = (list, key) => list.reduce((total, item) => total + (item[key] || 0), 0);
      return {
        domContentLoadedMs: nav?.domContentLoadedEventEnd ?? null,
        interactiveMs: mark('battlebit:interactive'),
        worldReadyMs: mark('battlebit:world-ready'),
        resourceCount: resources.length,
        coreTransferBytes: sum(core, 'transferSize'),
        coreDecodedBytes: sum(core, 'decodedBodySize'),
        mapModelTransferBytes: sum(mapModel, 'transferSize'),
        mapModelDecodedBytes: sum(mapModel, 'decodedBodySize'),
        audioRequestCount: audio.length,
        audioTransferBytes: sum(audio, 'transferSize'),
        resources: resources.map((r) => ({ name: r.name, transferSize: r.transferSize })),
      };
    });
    const worldDebug = await page.evaluate(() => {
      const debug = window.__worldDebug;
      return debug ? { mapId: debug.mapId, stats: debug.getStats() } : null;
    });
    // Audio must stay lazy until user gesture: no WAV should have been requested.
    const report = {
      run,
      base,
      mapId,
      wallMs: Date.now() - started,
      ...metrics,
      worldDebug,
      consoleErrors,
      pageErrors,
      failedRequests,
      requests,
      checks: {
        interactiveMs: metrics.interactiveMs != null && metrics.interactiveMs <= budget.interactiveMs,
        worldReadyMs: metrics.worldReadyMs != null && metrics.worldReadyMs <= budget.worldReadyMs,
        coreTransferGzip: metrics.coreTransferBytes <= budget.criticalTransferBytes,
        worldMapModelTransferGzip: metrics.mapModelTransferBytes <= budget.criticalTransferBytes,
        noAudioBeforeUnlock: metrics.audioRequestCount === 0,
        zeroConsoleErrors: consoleErrors.length === 0,
        zeroPageErrors: pageErrors.length === 0,
        noFailedRequests: failedRequests.length === 0,
      },
    };
    results.push(report);
    console.log(
      JSON.stringify({
        run,
        interactiveMs: report.interactiveMs,
        worldReadyMs: report.worldReadyMs,
        coreTransferBytes: report.coreTransferBytes,
        mapModelTransferBytes: report.mapModelTransferBytes,
        audioRequestCount: report.audioRequestCount,
        consoleErrors: report.consoleErrors.length,
        checks: report.checks,
      }),
    );
    await context.close();
  }
} finally {
  await browser.close();
}

const ok = results.length > 0 && results.every((r) => Object.values(r.checks).every(Boolean));
const summary = {
  generatedAt: new Date().toISOString(),
  base,
  mapId,
  budget,
  environment: {
    browser: 'Playwright Chromium headless (SwiftShader software WebGL)',
    note: '本地回环网络 + SwiftShader；公网/低端机/真机 GPU 需另行复测。',
  },
  ok,
  results,
};
if (out) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
}
console.log(`wrote ${out} ok=${ok}`);
if (!ok) process.exit(1);
