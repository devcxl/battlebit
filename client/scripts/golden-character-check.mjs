#!/usr/bin/env node
// Golden character visual acceptance (#206): captures tactical soldier closeups,
// crowd/combat, fire-vs-idle recoil comparison and downed/death poses from the
// built preview with the golden-frontline map and 256-entity VAT benchmark.
// Uses headless Chromium + SwiftShader (software renderer); frame rate is not
// representative of real GPU hardware.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4191');
const outDir = resolve(arg('out-dir', 'docs/dev/golden-character'));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const viewport = { width: 1280, height: 720 };
mkdirSync(outDir, { recursive: true });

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

const errors = [];
const failedRequests = [];
const summary = {
  base,
  viewport,
  renderer: 'headless Chromium + ANGLE SwiftShader (software)',
  map: 'golden-frontline',
  quality: 'high',
  shots: [],
  states: {},
  errors,
  failedRequests,
};

try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text}`);
  });
  page.on('requestfailed', (req) => {
    if (/favicon/.test(req.url())) return;
    failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText ?? ''}`);
  });
  await page.goto(`${base}/?map=golden-frontline&quality=high`);
  await page.waitForFunction(() => {
    const w = window;
    return w.__worldDebug?.mapId && w.__worldDebug.getStats() != null;
  }, undefined, { timeout: 60000 });
  await page.waitForTimeout(800);

  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return;
    let el = canvas;
    while (el && el !== document.body) {
      const parent = el.parentElement;
      if (parent) {
        for (const child of parent.children) {
          if (child !== el) child.style.display = 'none';
        }
      }
      el = parent;
    }
  });

  const shot = async (name) => {
    await page.screenshot({ path: resolve(outDir, `${name}.jpg`), type: 'jpeg', quality: 84 });
    summary.shots.push(`${name}.jpg`);
  };
  const pose = async (p, waitMs = 800) => {
    await page.evaluate((v) => window.__worldDebug.setLocalPose(v), p);
    await page.waitForTimeout(waitMs);
  };
  const ground = 6.12;
  const near = { pos: { x: 0, y: ground, z: 12.5 }, yaw: 0, pitch: -0.03, aiming: false };
  const mid = { pos: { x: 0, y: ground, z: 19 }, yaw: 0, pitch: -0.07, aiming: false };
  const side = { pos: { x: 3.2, y: ground, z: 12.5 }, yaw: 0.42, pitch: -0.03, aiming: false };

  // 256-entity benchmark crowd (240 characters + 16 vehicles + held weapons).
  await page.evaluate(() => {
    window.__worldDebug.runBenchmark({ entities: 256, durationMs: 120000, warmupMs: 200 });
  });
  await page.waitForTimeout(1400);
  await page.evaluate(() => window.__worldDebug.setFirstPerson(true));
  await page.waitForTimeout(300);

  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(null));
  await pose(side);
  await shot('01-character-closeup');
  await pose(near);
  await shot('02-character-near');
  await pose(mid);
  await shot('03-character-crowd-mid');

  // Idle -> fire recoil comparison from the same camera.
  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(0));
  await pose(side, 700);
  await shot('04-fire-before-idle');
  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(2));
  await pose(side, 700);
  await shot('05-fire-after-recoil');
  summary.states.firePose = await page.evaluate(() => {
    const d = window.__worldDebug;
    return {
      characterLayers: d.getModelInfo().characterLayers,
      layers: d.getModelLayerInfo().filter((l) => l.kind === 'character'),
    };
  });

  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(3));
  await pose(side, 700);
  await shot('06-hit-flinch');
  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(4));
  await pose(side, 700);
  await shot('07-downed');
  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(5));
  await pose(side, 700);
  await shot('08-death');
  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(null));
  await pose(mid, 700);
  await shot('09-combat-crowd');

  summary.states.world = await page.evaluate(() => {
    const d = window.__worldDebug;
    const stats = d.getStats();
    const info = d.getModelInfo();
    const layers = d.getModelLayerInfo();
    const characterLayers = layers.filter((l) => l.kind === 'character');
    const vehicleLayers = layers.filter((l) => l.kind === 'vehicle');
    const weaponLayers = layers.filter((l) => l.kind === 'weapon');
    return {
      stats,
      modelInfo: {
        characters: info.characters,
        characterLayers: info.characterLayers,
        errors: info.errors,
      },
      layers: {
        characters: characterLayers,
        vehicles: vehicleLayers,
        weaponsActive: weaponLayers.filter((l) => l.active > 0).length,
      },
      budgets: {
        drawCalls: stats.drawCalls,
        totalTriangles: stats.totalTriangles,
        entityTriangles: stats.entities.triangles,
        drawWithinBudget: stats.drawCalls < 400,
        trianglesWithinBudget: stats.totalTriangles < 600000,
      },
      goldenScene: typeof d.getGoldenSceneInfo === 'function' ? d.getGoldenSceneInfo() : null,
    };
  });
  summary.ok =
    errors.length === 0 &&
    failedRequests.length === 0 &&
    summary.states.world.modelInfo.errors.length === 0 &&
    Object.values(summary.states.world.modelInfo.characterLayers).every((l) => !l.fallback) &&
    summary.states.world.budgets.drawWithinBudget &&
    summary.states.world.budgets.trianglesWithinBudget;
  await page.close();
} finally {
  await browser.close();
}

writeFileSync(resolve(outDir, 'golden-character-evidence.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(
  `captured ${summary.shots.length} shot(s), errors=${errors.length}, failedRequests=${failedRequests.length}, ok=${summary.ok}`,
);
if (!summary.ok) process.exitCode = 1;
