#!/usr/bin/env node
// Visual check / screenshot capture for Task #151 (visual B: procedural model
// details, first-person hands/weapon ADS and animation baseline).
// Usage:
//   node client/scripts/visual-b-check.mjs --base http://127.0.0.1:4174 \
//     --out-dir docs/dev/visual-b --prefix after [--animations 1]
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
const base = arg('base', 'http://127.0.0.1:4174');
const outDir = resolve(arg('out-dir', 'docs/dev/visual-b'));
const prefix = arg('prefix', 'after');
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const viewport = { width: 960, height: 540 };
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
const summary = { base, prefix, viewport, shots: [], states: {}, errors };

try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // Static preview has no backend/favicon; ignore those expected resource 502/404
    // messages (pageerror + WebGL/shader errors are still captured).
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text}`);
  });
  await page.goto(`${base}/?map=training-400m&quality=high`);
  await page.waitForFunction(() => {
    const w = window;
    return w.__worldDebug?.mapId && w.__worldDebug.getStats() != null;
  }, undefined, { timeout: 60000 });
  await page.waitForTimeout(500);

  // Hide DOM overlays so only the WebGL canvas is visible (same convention as visual-a).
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
    const path = resolve(outDir, `${name}.jpg`);
    await page.screenshot({ path, type: 'jpeg', quality: 80 });
    summary.shots.push(`${name}.jpg`);
  };

  const setPose = async (pose) => {
    await page.evaluate((p) => window.__worldDebug.setLocalPose(p), pose);
  };

  await page.evaluate(() => {
    window.__worldDebug.setFirstPerson(true);
  });
  await page.waitForTimeout(400);

  // --- First-person weapon shots ---
  const hipPose = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: -0.04, aiming: false };
  const adsPose = { ...hipPose, aiming: true };
  for (const weaponId of ['m4a1', 'm200', 'desert_eagle']) {
    await page.evaluate((id) => window.__worldDebug.setWeaponId(id), weaponId);
    await setPose(hipPose);
    await page.waitForTimeout(700);
    await shot(`${prefix}-fp-hip-${weaponId}`);
    if (weaponId === 'm4a1') {
      summary.states[`${prefix}.hip`] = await page.evaluate(() => {
        const d = window.__worldDebug;
        return {
          weapon: d.getModelInfo().weapon,
          animation: typeof d.getWeaponAnimation === 'function' ? d.getWeaponAnimation() : null,
        };
      });
      await setPose(adsPose);
      await page.waitForTimeout(700);
      await shot(`${prefix}-fp-ads-${weaponId}`);
      summary.states[`${prefix}.ads`] = await page.evaluate(() => {
        const d = window.__worldDebug;
        return typeof d.getWeaponAnimation === 'function' ? d.getWeaponAnimation() : null;
      });
    }
  }

  // --- Animation states (only available after #151) ---
  const hasAnimApi = await page.evaluate(
    () => typeof window.__worldDebug?.triggerWeaponFire === 'function',
  );
  if (hasAnimApi) {
    await page.evaluate(() => window.__worldDebug.setWeaponId('m4a1'));
    await setPose(hipPose);
    await page.waitForTimeout(600);
    // SwiftShader frames are ~100ms+, so slow the kick decay / lengthen the
    // muzzle flash only for this still capture; defaults are unit-tested.
    summary.states['after.fire.direct'] = await page.evaluate(() => {
      const d = window.__worldDebug;
      d.setWeaponAnimationConfig({ recoil: { recovery: 2.5 }, muzzleFlashSeconds: 0.6 });
      let state = null;
      for (let i = 0; i < 4; i += 1) state = d.triggerWeaponFire();
      return state;
    });
    await page.waitForTimeout(80);
    await shot('after-fp-fire-m4a1');
    summary.states['after.fire'] = await page.evaluate(() => {
      const d = window.__worldDebug;
      const state = d.getWeaponAnimation();
      d.setWeaponAnimationConfig({ recoil: { recovery: 10 }, muzzleFlashSeconds: 0.055 });
      d.resetWeaponAnimation();
      return state;
    });
    await page.waitForTimeout(300);

    await page.evaluate(() => window.__worldDebug.triggerWeaponReload(1.2));
    await page.waitForFunction(() => {
      const a = window.__worldDebug.getWeaponAnimation();
      return a.reloadProgress >= 0.4 && a.reloadProgress <= 0.62;
    }, undefined, { timeout: 8000 });
    await shot('after-fp-reload-m4a1');
    summary.states['after.reload'] = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());
    await page.evaluate(() => window.__worldDebug.resetWeaponAnimation());
    await page.waitForTimeout(250);

    await page.evaluate(() => window.__worldDebug.triggerWeaponSwitch(0.8));
    await page.waitForFunction(() => {
      const a = window.__worldDebug.getWeaponAnimation();
      return a.switchBlend >= 0.75;
    }, undefined, { timeout: 8000 });
    await shot('after-fp-switch-m4a1');
    summary.states['after.switch'] = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());
    await page.evaluate(() => window.__worldDebug.resetWeaponAnimation());
    await page.waitForTimeout(250);

    // Reduced motion / disabled animation state smoke.
    await page.evaluate(() => window.__worldDebug.setReducedMotion(true));
    await setPose({ ...hipPose, aiming: false });
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__worldDebug.triggerWeaponFire());
    await page.waitForTimeout(20);
    summary.states['after.reducedMotion'] = await page.evaluate(() =>
      window.__worldDebug.getWeaponAnimation(),
    );
    await page.evaluate(() => {
      window.__worldDebug.setWeaponAnimationConfig({ recoil: { recovery: 10 }, muzzleFlashSeconds: 0.055 });
      window.__worldDebug.setReducedMotion(false);
      window.__worldDebug.resetWeaponAnimation();
    });
  }

  // --- 256-entity closeups (characters/vehicles) ---
  await page.evaluate(() => {
    window.__worldDebug.runBenchmark({
      entities: 256,
      durationMs: 120000,
      warmupMs: 200,
    });
  });
  await page.waitForTimeout(1200);
  // startBenchmark disables first-person; re-enable it for closeup camera poses.
  await page.evaluate(() => window.__worldDebug.setFirstPerson(true));
  await page.waitForTimeout(300);
  await setPose({ pos: { x: 0, y: 0, z: 17 }, yaw: 0, pitch: -0.04, aiming: false });
  await page.waitForTimeout(900);
  await shot(`${prefix}-character-closeup`);
  await setPose({ pos: { x: 0, y: 0, z: 30 }, yaw: 0, pitch: -0.1, aiming: false });
  await page.waitForTimeout(900);
  await shot(`${prefix}-vehicle-closeup`);
  summary.states[`${prefix}.models`] = await page.evaluate(() => {
    const d = window.__worldDebug;
    return {
      stats: d.getStats(),
      models: d.getModelInfo(),
      layers: d.getModelLayerInfo().filter((l) => l.active > 0).slice(0, 12),
    };
  });

  await page.close();
} finally {
  await browser.close();
}

writeFileSync(resolve(outDir, `visual-b-check-${prefix}.json`), JSON.stringify(summary, null, 2) + '\n');
console.log(`captured ${summary.shots.length} shot(s), errors=${errors.length}`);
if (errors.length) console.log(errors.join('\n'));
