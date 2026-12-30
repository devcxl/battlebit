#!/usr/bin/env node
// V3 first-person weapon/hands screenshot + state check (#226).
// Usage:
//   node client/scripts/v3-fp-check.mjs --base http://127.0.0.1:4194 \
//     --out-dir docs/dev/v3-fp --prefix high --quality high \
//     --width 1280 --height 720
// `--mode legacy` adds ?fpAsset=glb (old CC0 GLB), `--mode before` adds
// ?fpGltf=0 (procedural JSON baseline). Default map is golden-frontline.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'http://127.0.0.1:4194');
const outDir = resolve(arg('out-dir', 'docs/dev/v3-fp'));
const prefix = arg('prefix', 'high');
const mode = arg('mode', 'v3');
const map = arg('map', 'golden-frontline');
const quality = arg('quality', 'high');
const width = Number(arg('width', '1280'));
const height = Number(arg('height', '720'));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const viewport = { width, height };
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
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}${e.stack ? `\n${e.stack.split('\n').slice(0, 4).join('\n')}` : ''}`));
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
    { timeout: 90000 },
  );
  await page.waitForTimeout(600);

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
    await page.screenshot({ path, type: 'jpeg', quality: 86, ...(clip ? { clip } : {}) });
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
      { timeout: 30000 },
    );
  }
  await page.evaluate(() => window.__worldDebug.setWeaponId('m4a1'));
  const hipPose = { pos: { x: 0, y: 6.12, z: 12.5 }, yaw: 0.12, pitch: -0.03, aiming: false };
  const adsPose = { ...hipPose, aiming: true };
  const waitAnim = (expr, timeout = 30000) =>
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
  await setPose(hipPose);
  await waitAnim('hip');
  await shot(`${prefix}-hip`);
  summary.states.hip = await page.evaluate(() => ({
    weapon: window.__worldDebug.getModelInfo().weapon,
    animation: window.__worldDebug.getWeaponAnimation(),
  }));

  await shot(`${prefix}-closeup`, {
    x: Math.round(width * 0.4),
    y: Math.round(height * 0.2),
    width: Math.round(width * 0.6),
    height: Math.round(height * 0.72),
  });

  await setPose(adsPose);
  await waitAnim('ads');
  await shot(`${prefix}-ads`);
  summary.states.ads = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());

  // Hip fire still: slow recoil decay + flash only for SwiftShader capture.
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

  // Reload: capture mag drop, new mag insert and charging handle rack.
  await page.evaluate(() => window.__worldDebug.triggerWeaponReload(3.0));
  await page.waitForFunction(
    () => {
      const p = window.__worldDebug.getWeaponAnimation().reloadProgress;
      return p >= 0.3 && p <= 0.4;
    },
    undefined,
    { timeout: 15000 },
  );
  await shot(`${prefix}-reload-magout`);
  await page.waitForFunction(
    () => {
      const p = window.__worldDebug.getWeaponAnimation().reloadProgress;
      return p >= 0.56 && p <= 0.66;
    },
    undefined,
    { timeout: 15000 },
  );
  await shot(`${prefix}-reload-insert`);
  await page.waitForFunction(
    () => {
      const p = window.__worldDebug.getWeaponAnimation().reloadProgress;
      return p >= 0.86 && p <= 0.96;
    },
    undefined,
    { timeout: 15000 },
  );
  await shot(`${prefix}-reload-charge`);
  summary.states.reload = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());
  await page.evaluate(() => window.__worldDebug.resetWeaponAnimation());
  await waitAnim('idle');

  await page.evaluate(() => window.__worldDebug.triggerWeaponSwitch(0.9));
  await page.waitForFunction(
    () => window.__worldDebug.getWeaponAnimation().switchBlend >= 0.75,
    undefined,
    { timeout: 15000 },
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
console.log(`captured ${summary.shots.length} shot(s), mode=${mode}, quality=${quality}, viewport=${width}x${height}, errors=${errors.length}`);
if (errors.length) console.log(errors.join('\n'));
