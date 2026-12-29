#!/usr/bin/env node
// Golden FP/audio (#199) first-person screenshot + state check.
// Usage:
//   node client/scripts/golden-fp-check.mjs --base http://127.0.0.1:4183 \
//     --out-dir docs/dev/golden-fp --prefix after [--gltf 1]
// `--gltf 0` adds ?fpGltf=0 to capture the procedural baseline on the same build.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4183');
const outDir = resolve(arg('out-dir', 'docs/dev/golden-fp'));
const prefix = arg('prefix', 'after');
const gltf = arg('gltf', '1') !== '0';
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
const summary = { base, prefix, gltf, viewport, shots: [], states: {}, errors };

try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text}`);
  });
  const url = `${base}/?map=training-400m&quality=high${gltf ? '' : '&fpGltf=0'}`;
  await page.goto(url);
  await page.waitForFunction(
    () => {
      const w = window;
      return w.__worldDebug?.mapId && w.__worldDebug.getStats() != null;
    },
    undefined,
    { timeout: 60000 },
  );
  await page.waitForTimeout(400);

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

  const hideOverlays = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return;
      for (const child of document.body.children) {
        if (!(child instanceof HTMLElement) || child.contains(canvas)) continue;
        child.style.display = 'none';
      }
      for (const child of document.body.children) {
        if (!(child instanceof HTMLElement) || child.contains(canvas)) continue;
        child.style.display = 'none';
      }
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
  const shot = async (name, clip) => {
    await hideOverlays();
    await page.waitForTimeout(220);
    const path = resolve(outDir, `${name}.jpg`);
    await page.screenshot({ path, type: 'jpeg', quality: 82, ...(clip ? { clip } : {}) });
    summary.shots.push(`${name}.jpg`);
  };
  const setPose = (pose) => page.evaluate((p) => window.__worldDebug.setLocalPose(p), pose);

  await page.evaluate(() => window.__worldDebug.setFirstPerson(true));
  await page.waitForTimeout(300);
  if (gltf) {
    await page.waitForFunction(
      () => {
        const g = window.__worldDebug.getWeaponAnimation?.()?.gltf;
        return Boolean(g && (g.loaded || g.failed));
      },
      undefined,
      { timeout: 20000 },
    );
  }
  await page.evaluate(() => window.__worldDebug.setWeaponId('m4a1'));
  const hipPose = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: -0.04, aiming: false };
  const adsPose = { ...hipPose, aiming: true };
  await setPose(hipPose);
  await page.waitForTimeout(700);
  await shot(`${prefix}-fp-hip-m4a1`);
  summary.states[`${prefix}.hip`] = await page.evaluate(() => ({
    weapon: window.__worldDebug.getModelInfo().weapon,
    animation: window.__worldDebug.getWeaponAnimation(),
  }));

  // Close-up crop of the hip weapon/hands region.
  await shot(`${prefix}-fp-closeup-m4a1`, { x: 520, y: 250, width: 760, height: 470 });

  await setPose(adsPose);
  await page.waitForTimeout(700);
  await shot(`${prefix}-fp-ads-m4a1`);
  summary.states[`${prefix}.ads`] = await page.evaluate(() =>
    window.__worldDebug.getWeaponAnimation(),
  );

  // Fire: slow decay/flash only for the SwiftShader still capture.
  await setPose(hipPose);
  await page.waitForTimeout(500);
  summary.states[`${prefix}.fire.direct`] = await page.evaluate(() => {
    const d = window.__worldDebug;
    d.setWeaponAnimationConfig({ recoil: { recovery: 2.5 }, muzzleFlashSeconds: 0.6 });
    let state = null;
    for (let i = 0; i < 4; i += 1) state = d.triggerWeaponFire();
    return state;
  });
  await page.waitForTimeout(60);
  await shot(`${prefix}-fp-fire-m4a1`);
  summary.states[`${prefix}.fire`] = await page.evaluate(() => {
    const d = window.__worldDebug;
    const state = d.getWeaponAnimation();
    d.setWeaponAnimationConfig({ recoil: { recovery: 10 }, muzzleFlashSeconds: 0.055 });
    d.resetWeaponAnimation();
    return state;
  });
  await page.waitForTimeout(250);

  await page.evaluate(() => window.__worldDebug.triggerWeaponReload(1.2));
  await page.waitForFunction(
    () => {
      const a = window.__worldDebug.getWeaponAnimation();
      return a.reloadProgress >= 0.4 && a.reloadProgress <= 0.62;
    },
    undefined,
    { timeout: 8000 },
  );
  await shot(`${prefix}-fp-reload-m4a1`);
  summary.states[`${prefix}.reload`] = await page.evaluate(() =>
    window.__worldDebug.getWeaponAnimation(),
  );
  await page.evaluate(() => window.__worldDebug.resetWeaponAnimation());
  await page.waitForTimeout(200);

  await page.evaluate(() => window.__worldDebug.triggerWeaponSwitch(0.8));
  await page.waitForFunction(
    () => window.__worldDebug.getWeaponAnimation().switchBlend >= 0.75,
    undefined,
    { timeout: 8000 },
  );
  await shot(`${prefix}-fp-switch-m4a1`);
  summary.states[`${prefix}.switch`] = await page.evaluate(() =>
    window.__worldDebug.getWeaponAnimation(),
  );
  await page.evaluate(() => window.__worldDebug.resetWeaponAnimation());
  await page.waitForTimeout(200);

  // Pistol stays on the procedural model (GLB rifle inactive) — regression check.
  await page.evaluate(() => window.__worldDebug.setWeaponId('desert_eagle'));
  await setPose(hipPose);
  await page.waitForTimeout(600);
  await shot(`${prefix}-fp-hip-pistol`);
  summary.states[`${prefix}.pistol`] = await page.evaluate(() => ({
    weapon: window.__worldDebug.getModelInfo().weapon,
    gltf: window.__worldDebug.getWeaponAnimation().gltf,
  }));

  summary.errors = errors;
  await page.close();
} finally {
  await browser.close();
}

writeFileSync(resolve(outDir, `${prefix}-fp-check.json`), JSON.stringify(summary, null, 2) + '\n');
console.log(`captured ${summary.shots.length} shot(s), errors=${errors.length}`);
if (errors.length) console.log(errors.join('\n'));
