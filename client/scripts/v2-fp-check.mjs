#!/usr/bin/env node
// V2 first-person weapon/hands screenshot + state check (#213).
// Usage:
//   node client/scripts/v2-fp-check.mjs --base http://127.0.0.1:4193 \
//     --out-dir docs/dev/v2-fp --prefix after --mode v2
// `--mode legacy` adds ?fpAsset=glb (old CC0 GLB), `--mode before` adds
// ?fpGltf=0 (procedural JSON baseline). Default maps to golden-frontline high.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4193');
const outDir = resolve(arg('out-dir', 'docs/dev/v2-fp'));
const prefix = arg('prefix', 'after');
const mode = arg('mode', 'v2');
const map = arg('map', 'golden-frontline');
const quality = arg('quality', 'high');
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
const summary = { base, prefix, mode, map, quality, viewport, shots: [], states: {}, errors };

try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text}`);
  });
  const extra = mode === 'legacy' ? '&fpAsset=glb' : mode === 'before' ? '&fpGltf=0' : '';
  const url = `${base}/?map=${map}&quality=${quality}${extra}`;
  await page.goto(url);
  await page.waitForFunction(
    () => {
      const w = window;
      return w.__worldDebug?.mapId && w.__worldDebug.getStats() != null;
    },
    undefined,
    { timeout: 60000 },
  );
  await page.waitForTimeout(600);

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
    await page.screenshot({ path, type: 'jpeg', quality: 84, ...(clip ? { clip } : {}) });
    summary.shots.push(`${name}.jpg`);
  };
  const setPose = (pose) => page.evaluate((p) => window.__worldDebug.setLocalPose(p), pose);

  await page.evaluate(() => window.__worldDebug.setFirstPerson(true));
  await page.waitForTimeout(400);
  if (mode !== 'before') {
    await page.waitForFunction(
      () => {
        const g = window.__worldDebug.getWeaponAnimation?.()?.gltf;
        return Boolean(g && (g.loaded || g.failed));
      },
      undefined,
      { timeout: 25000 },
    );
  }
  await page.evaluate(() => window.__worldDebug.setWeaponId('m4a1'));
  const hipPose = { pos: { x: 0, y: 6.12, z: 12.5 }, yaw: 0.12, pitch: -0.03, aiming: false };
  const adsPose = { ...hipPose, aiming: true };
  const waitAnim = (expr, timeout = 25000) =>
    page.waitForFunction(
      (cond) => {
        const a = window.__worldDebug.getWeaponAnimation();
        const [switchBlend, adsBlend, reloadProgress] = [a.switchBlend, a.adsBlend, a.reloadProgress];
        if (cond === 'hip') return switchBlend < 0.03 && adsBlend < 0.03 && reloadProgress === 0;
        if (cond === 'ads') return switchBlend < 0.03 && adsBlend > 0.98;
        if (cond === 'idle') return switchBlend < 0.03 && reloadProgress === 0;
        return true;
      },
      expr,
      { timeout },
    );
  // SwiftShader runs at a few fps and the animator clamps dt to 0.1/frame, so
  // wait on actual animation state instead of wall-clock time.
  await setPose(hipPose);
  await waitAnim('hip');
  await shot(`${prefix}-hip`);
  summary.states.hip = await page.evaluate(() => ({
    weapon: window.__worldDebug.getModelInfo().weapon,
    animation: window.__worldDebug.getWeaponAnimation(),
  }));

  await shot(`${prefix}-closeup`, { x: 500, y: 220, width: 780, height: 500 });

  await setPose(adsPose);
  await waitAnim('ads');
  await shot(`${prefix}-ads`);
  summary.states.ads = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());

  // Fire: slow decay/flash only for the SwiftShader still capture.
  await setPose(hipPose);
  await waitAnim('hip');
  summary.states.fire = await page.evaluate(() => {
    const d = window.__worldDebug;
    d.setWeaponAnimationConfig({ recoil: { recovery: 2.5 }, muzzleFlashSeconds: 0.6 });
    let state = null;
    for (let i = 0; i < 4; i += 1) state = d.triggerWeaponFire();
    return state;
  });
  await page.waitForTimeout(70);
  await shot(`${prefix}-fire`);
  await page.evaluate(() => {
    const d = window.__worldDebug;
    d.setWeaponAnimationConfig({ recoil: { recovery: 10 }, muzzleFlashSeconds: 0.055 });
    d.resetWeaponAnimation();
  });
  await page.waitForTimeout(300);

  await page.evaluate(() => window.__worldDebug.triggerWeaponReload(1.4));
  await page.waitForFunction(
    () => {
      const a = window.__worldDebug.getWeaponAnimation();
      return a.reloadProgress >= 0.24 && a.reloadProgress <= 0.4;
    },
    undefined,
    { timeout: 10000 },
  );
  await shot(`${prefix}-reload`);
  summary.states.reload = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());
  await page.evaluate(() => window.__worldDebug.resetWeaponAnimation());
  await waitAnim('idle');

  await page.evaluate(() => window.__worldDebug.triggerWeaponSwitch(0.9));
  await page.waitForFunction(
    () => window.__worldDebug.getWeaponAnimation().switchBlend >= 0.75,
    undefined,
    { timeout: 10000 },
  );
  await shot(`${prefix}-switch`);
  summary.states.switch = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());
  await page.evaluate(() => window.__worldDebug.resetWeaponAnimation());
  await waitAnim('idle');

  // ADS fire still.
  await setPose(adsPose);
  await waitAnim('ads');
  await page.evaluate(() => {
    const d = window.__worldDebug;
    d.setWeaponAnimationConfig({ recoil: { recovery: 2.5 }, muzzleFlashSeconds: 0.6 });
    let state = null;
    for (let i = 0; i < 2; i += 1) state = d.triggerWeaponFire();
    return state;
  });
  await page.waitForTimeout(70);
  summary.states.adsFire = await page.evaluate(() => ({
    animation: window.__worldDebug.getWeaponAnimation(),
    pose: window.__worldDebug.getLocalPose?.(),
    fp: window.__worldDebug.getFirstPerson?.(),
  }));
  await shot(`${prefix}-ads-fire`);
  await page.evaluate(() => {
    const d = window.__worldDebug;
    d.setWeaponAnimationConfig({ recoil: { recovery: 10 }, muzzleFlashSeconds: 0.055 });
    d.resetWeaponAnimation();
  });

  summary.errors = errors;
  await page.close();
} finally {
  await browser.close();
}

writeFileSync(resolve(outDir, `${prefix}-check.json`), JSON.stringify(summary, null, 2) + '\n');
console.log(`captured ${summary.shots.length} shot(s), mode=${mode}, errors=${errors.length}`);
if (errors.length) console.log(errors.join('\n'));
