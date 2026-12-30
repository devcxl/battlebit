#!/usr/bin/env node
// V2 character visual acceptance (#215): captures tactical soldier closeups,
// crowd/combat, fire-vs-idle recoil comparison, hit/downed/death poses at
// 1440x900 high + medium quality from the built preview with the
// golden-frontline map and 256-entity VAT benchmark. Headless Chromium +
// SwiftShader software rendering; frame rate is not representative of a GPU.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4192');
const outDir = resolve(arg('out-dir', 'docs/dev/v2-character'));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const viewport = { width: 1440, height: 900 };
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
  shots: [],
  states: {},
  errors,
  failedRequests,
};

const hideDom = () => {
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
};

async function openPage(quality) {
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
  await page.goto(`${base}/?map=golden-frontline&quality=${quality}`);
  await page.waitForFunction(
    () => window.__worldDebug?.mapId && window.__worldDebug.getStats() != null,
    undefined,
    { timeout: 60000 },
  );
  await page.waitForTimeout(800);
  await page.evaluate(hideDom);
  return page;
}

async function startCrowd(page) {
  await page.evaluate(() => {
    window.__worldDebug.runBenchmark({ entities: 256, durationMs: 180000, warmupMs: 200 });
  });
  await page.waitForTimeout(1400);
  await page.evaluate(() => window.__worldDebug.setFirstPerson(true));
  await page.waitForTimeout(300);
}

try {
  const page = await openPage('high');
  const shot = async (name) => {
    await page.screenshot({ path: resolve(outDir, `${name}.jpg`), type: 'jpeg', quality: 86 });
    summary.shots.push(`${name}.jpg`);
  };
  const pose = async (p, waitMs = 700) => {
    await page.evaluate((v) => window.__worldDebug.setLocalPose(v), p);
    await page.waitForTimeout(waitMs);
  };
  const camera = async (pos, target, waitMs = 700) => {
    await page.evaluate(([p, t]) => window.__worldDebug.setCamera(p, t), [pos, target]);
    await page.waitForTimeout(waitMs);
  };
  const override = async (index, waitMs = 700) => {
    await page.evaluate((v) => window.__worldDebug.setCharacterAnimOverride(v), index);
    await page.waitForTimeout(waitMs);
  };
  const ground = 6.12;
  const near = { pos: { x: 0, y: ground, z: 12.5 }, yaw: 0, pitch: -0.03, aiming: false };
  const side = { pos: { x: 3.2, y: ground, z: 12.5 }, yaw: 0.42, pitch: -0.03, aiming: false };

  await startCrowd(page);
  await page.evaluate(() => window.__worldDebug.setCharacterAnimOverride(null));
  await camera([1.5, 7.55, 6.0], [0, 7.2, 0], 900);
  await shot('01-character-closeup-a');
  await page.waitForTimeout(900);
  await shot('01-character-closeup-b');
  await page.waitForTimeout(900);
  await shot('01-character-closeup-c');

  await page.evaluate(() => window.__worldDebug.setFirstPerson(true));
  await pose(side);
  await shot('02-character-side');
  await pose(near);
  await shot('03-character-near');

  // Idle -> fire recoil comparison from the same camera.
  await override(0);
  await pose(side, 600);
  await shot('04-fire-before-idle');
  await override(2);
  await pose(side, 600);
  await shot('05-fire-after-recoil');
  await override(3);
  await pose(side, 600);
  await shot('06-hit-flinch');

  // Downed / death poses seen closer from the orbit camera.
  await override(4);
  await camera([1.6, 7.5, 6.4], [0, 6.6, 0], 700);
  await shot('07-downed');
  await override(5);
  await camera([1.6, 7.9, 6.4], [0, 6.3, 0], 700);
  await shot('08-death');

  // Mixed-class crowd / combat mid shot.
  await override(null);
  await camera([-2.6, 8.2, 12.8], [0, 7.05, 3.0], 900);
  await shot('09-combat-crowd');

  summary.states.high = await page.evaluate(() => {
    const d = window.__worldDebug;
    const stats = d.getStats();
    const info = d.getModelInfo();
    const layers = d.getModelLayerInfo();
    return {
      stats,
      modelInfo: {
        characters: info.characters,
        characterLayers: info.characterLayers,
        errors: info.errors,
      },
      layers: {
        characters: layers.filter((l) => l.kind === 'character'),
        vehicles: layers.filter((l) => l.kind === 'vehicle'),
        weaponsActive: layers.filter((l) => l.kind === 'weapon' && l.active > 0).length,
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
  await page.close();

  // Medium quality evidence (same golden map/crowd).
  const medium = await openPage('medium');
  const mshot = async (name) => {
    await medium.screenshot({ path: resolve(outDir, `${name}.jpg`), type: 'jpeg', quality: 86 });
    summary.shots.push(`${name}.jpg`);
  };
  await startCrowd(medium);
  await medium.evaluate(() => window.__worldDebug.setFirstPerson(true));
  await medium.evaluate(
    ([p, t]) => window.__worldDebug.setCamera(p, t),
    [[1.5, 7.55, 6.0], [0, 7.2, 0]],
  );
  await medium.waitForTimeout(900);
  await mshot('10-medium-closeup');
  await medium.evaluate(
    ([p, t]) => window.__worldDebug.setCamera(p, t),
    [[-2.6, 8.2, 12.8], [0, 7.05, 3.0]],
  );
  await medium.waitForTimeout(900);
  await mshot('11-medium-crowd');
  summary.states.medium = await medium.evaluate(() => {
    const d = window.__worldDebug;
    const stats = d.getStats();
    return {
      stats: {
        drawCalls: stats.drawCalls,
        totalTriangles: stats.totalTriangles,
        entityTriangles: stats.entities.triangles,
      },
      modelErrors: d.getModelInfo().errors,
    };
  });
  await medium.close();

  const high = summary.states.high;
  summary.ok =
    errors.length === 0 &&
    failedRequests.length === 0 &&
    high.modelInfo.errors.length === 0 &&
    Object.values(high.modelInfo.characterLayers).every((l) => !l.fallback) &&
    high.budgets.drawWithinBudget &&
    high.budgets.trianglesWithinBudget &&
    summary.states.medium.modelErrors.length === 0 &&
    summary.states.medium.stats.totalTriangles < 600000 &&
    summary.states.medium.stats.drawCalls < 400;
} finally {
  await browser.close();
}

writeFileSync(
  resolve(outDir, 'v2-character-evidence.json'),
  JSON.stringify(summary, null, 2) + '\n',
);
console.log(
  `captured ${summary.shots.length} shot(s), errors=${errors.length}, failedRequests=${failedRequests.length}, ok=${summary.ok}`,
);
if (!summary.ok) process.exitCode = 1;
