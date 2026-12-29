#!/usr/bin/env node
// Visual acceptance capture + real-browser playthrough for Task #152.
//
// Usage:
//   node client/scripts/visual-acceptance.mjs --base https://localhost:18443 \
//     --out-dir docs/dev/visual-acceptance [--skip-playthrough]
//
// Captures (headless Chromium + SwiftShader, 960x540 JPEG):
//   - saltline-2km key camera presets (arrow/spawns/control points) + ground
//   - 256-entity character/vehicle closeups on saltline-2km
//   - training-400m overview + debug overlay regression
//   - real login -> quick join -> first-person hip/ADS/fire/reload/switch
// Records console/page errors, failed requests, model fallbacks, budget stats
// and loading marks into visual-acceptance.json. Frame rate is software
// SwiftShader, not representative of real GPU hardware.
import { chromium, request as playwrightRequest } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'https://localhost:18443');
const outDir = resolve(arg('out-dir', 'docs/dev/visual-acceptance'));
const skipPlaythrough = args.includes('--skip-playthrough');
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

const summary = {
  generatedAt: new Date().toISOString(),
  base,
  viewport,
  renderer: 'headless Chromium + SwiftShader (software WebGL; GPU frame rate not measured)',
  shots: [],
  scene: {},
  training400m: {},
  playthrough: null,
  errors: [],
  consoleErrors: [],
  pageErrors: [],
  failedRequests: [],
  httpErrors: [],
};

function track(page, label) {
  page.on('pageerror', (error) => {
    summary.pageErrors.push(`[${label}] ${error.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') summary.consoleErrors.push(`[${label}] ${msg.text()}`);
  });
  page.on('requestfailed', (req) => {
    summary.failedRequests.push(`[${label}] ${req.method()} ${req.url()} ${req.failure()?.errorText ?? ''}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      summary.httpErrors.push(`[${label}] ${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
}

async function waitBrowserWorld(page, mapId, timeout = 60000) {
  await page.waitForFunction(
    (expected) => {
      const debug = window.__worldDebug;
      return debug?.mapId === expected && debug.getStats?.() != null;
    },
    mapId,
    { timeout },
  );
  await page.waitForFunction(
    () => performance.getEntriesByName('battlebit:world-ready').length > 0,
    undefined,
    { timeout },
  );
}

async function settleFrames(page, count = 3) {
  await page.evaluate(
    (n) =>
      new Promise((resolveFrames) => {
        let left = n;
        const tick = () => {
          left -= 1;
          if (left <= 0) resolveFrames();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    count,
  );
}

async function hideDomOverlays(page) {
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return;
    document.querySelectorAll('.panel, .battle-hud, .world-loading-overlay, [data-testid="world-debug"]').forEach((el) => {
      if (el instanceof HTMLElement) el.style.display = 'none';
    });
    let el = canvas;
    while (el && el !== document.body) {
      const parent = el.parentElement;
      if (parent) {
        for (const child of parent.children) {
          if (child !== el && child instanceof HTMLElement) child.style.display = 'none';
        }
      }
      el = parent;
    }
  });
}

async function capture(page, name, opts = {}) {
  const path = resolve(outDir, `${name}.jpg`);
  await page.screenshot({ path, type: 'jpeg', quality: 80, ...opts });
  summary.shots.push(`${name}.jpg`);
}

try {
  // ---------------------------------------------------------------- scene A/B
  {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    track(page, 'saltline-2km');
    const requests = [];
    page.on('request', (req) => requests.push(req.url()));
    await page.goto(`${base}/?map=saltline-2km&quality=high`, { waitUntil: 'domcontentloaded' });
    await waitBrowserWorld(page, 'saltline-2km');
    await page.waitForTimeout(600);
    await settleFrames(page, 2);

    summary.scene.load = await page.evaluate(() => {
      const mark = (name) => performance.getEntriesByName(name)[0]?.startTime ?? null;
      const resources = performance.getEntriesByType('resource');
      const sum = (list, key) => list.reduce((total, item) => total + (item[key] || 0), 0);
      const mapModel = resources.filter((r) => r.name.includes('/maps/') || r.name.includes('/models/'));
      const core = resources.filter(
        (r) => !r.name.includes('/maps/') && !r.name.includes('/models/') && !r.name.endsWith('.wav'),
      );
      return {
        interactiveMs: mark('battlebit:interactive'),
        worldReadyMs: mark('battlebit:world-ready'),
        coreTransferBytes: sum(core, 'transferSize'),
        coreDecodedBytes: sum(core, 'decodedBodySize'),
        mapModelTransferBytes: sum(mapModel, 'transferSize'),
        mapModelDecodedBytes: sum(mapModel, 'decodedBodySize'),
        wavRequests: resources.filter((r) => r.name.endsWith('.wav')).length,
        requests: resources.map((r) => r.name),
      };
    });
    summary.scene.assets = {
      compactMapRequested: requests.some((u) => u.includes('/maps/saltline-2km/render.meta.json')),
      terrainGzipRequested: requests.some((u) => u.includes('/maps/saltline-2km/terrain.bin.gz')),
      modelsGzipRequested: requests.some((u) => u.includes('/models/models.baked.json.gz')),
      rawRenderOrCollision: requests.filter((u) => /\/(render|collision)\.json(\?|$)/.test(u)),
      wavRequests: requests.filter((u) => u.endsWith('.wav')).length,
      allRequests: requests,
    };
    summary.scene.initial = await page.evaluate(() => {
      const d = window.__worldDebug;
      return {
        quality: d.getQuality(),
        stats: d.getStats(),
        models: d.getModelInfo(),
      };
    });

    await hideDomOverlays(page);
    const presets = ['overview', 'blue-spawn', 'red-spawn', 'center', 'cp-a', 'cp-b', 'cp-c', 'cp-d', 'cp-e'];
    summary.scene.presets = {};
    for (const preset of presets) {
      const ok = await page.evaluate((id) => window.__worldDebug.setPreset(id), preset);
      await settleFrames(page, 3);
      await capture(page, `saltline-2km-high-${preset}`);
      summary.scene.presets[preset] = await page.evaluate(() => {
        const d = window.__worldDebug;
        const s = d.getStats();
        return {
          drawCalls: s?.drawCalls?.total ?? s?.drawCalls ?? null,
          triangles: s?.triangles?.rendered ?? s?.triangles ?? null,
          stats: s,
        };
      });
      summary.scene.presets[preset].set = ok;
    }

    // Ground-level viewpoint at Harbor (cp-a): real eye-height first-person pose.
    await page.evaluate(() => {
      const d = window.__worldDebug;
      const pkg = d.getWorld().package;
      const cp = pkg.controlPoints.find((p) => p.id === 'A') ?? pkg.controlPoints[0];
      const n = pkg.terrain.samplesPerSide;
      const size = pkg.terrain.size;
      const half = size / 2;
      const ix = Math.max(0, Math.min(n - 2, Math.floor(((cp.position[0] + half) / size) * (n - 1))));
      const iz = Math.max(0, Math.min(n - 2, Math.floor(((cp.position[2] + half) / size) * (n - 1))));
      const h00 = pkg.terrain.heights[iz * n + ix] ?? 0;
      const h10 = pkg.terrain.heights[iz * n + ix + 1] ?? 0;
      const h01 = pkg.terrain.heights[(iz + 1) * n + ix] ?? 0;
      const h11 = pkg.terrain.heights[(iz + 1) * n + ix + 1] ?? 0;
      const fx = ((cp.position[0] + half) / size) * (n - 1) - ix;
      const fz = ((cp.position[2] + half) / size) * (n - 1) - iz;
      const ground = h00 * (1 - fx) * (1 - fz) + h10 * fx * (1 - fz) + h01 * (1 - fx) * fz + h11 * fx * fz;
      d.setFirstPerson(true);
      d.setLocalPose({
        pos: { x: cp.position[0], y: ground, z: cp.position[2] + 12 },
        yaw: 0,
        pitch: -0.04,
        aiming: false,
      });
    });
    await settleFrames(page, 3);
    await capture(page, 'saltline-2km-high-ground-cp-a');
    summary.scene.ground = await page.evaluate(() => ({
      stats: window.__worldDebug.getStats(),
      animation: window.__worldDebug.getWeaponAnimation(),
    }));

    // 256-entity closeups on saltline-2km (characters near center, vehicles row behind).
    await page.evaluate(() => {
      window.__worldDebug.runBenchmark({ entities: 256, durationMs: 120000, warmupMs: 200 });
    });
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      const d = window.__worldDebug;
      d.setFirstPerson(true);
      const pkg = d.getWorld().package;
      const groundAt = (x, z) => {
        const n = pkg.terrain.samplesPerSide;
        const size = pkg.terrain.size;
        const half = size / 2;
        const ix = Math.max(0, Math.min(n - 1, Math.round(((x + half) / size) * (n - 1))));
        const iz = Math.max(0, Math.min(n - 1, Math.round(((z + half) / size) * (n - 1))));
        return pkg.terrain.heights[iz * n + ix] ?? 0;
      };
      d.setLocalPose({ pos: { x: 0, y: groundAt(0, 17), z: 17 }, yaw: 0, pitch: -0.04, aiming: false });
    });
    await settleFrames(page, 4);
    await capture(page, 'saltline-2km-high-character-closeup');
    await page.evaluate(() => {
      const d = window.__worldDebug;
      const pkg = d.getWorld().package;
      const n = pkg.terrain.samplesPerSide;
      const size = pkg.terrain.size;
      const half = size / 2;
      const ix = Math.max(0, Math.min(n - 1, Math.round(((0 + half) / size) * (n - 1))));
      const iz = Math.max(0, Math.min(n - 1, Math.round(((30 + half) / size) * (n - 1))));
      const ground = pkg.terrain.heights[iz * n + ix] ?? 0;
      d.setLocalPose({ pos: { x: 0, y: ground, z: 30 }, yaw: 0, pitch: -0.1, aiming: false });
    });
    await settleFrames(page, 4);
    await capture(page, 'saltline-2km-high-vehicle-closeup');
    summary.scene.closeups = await page.evaluate(() => {
      const d = window.__worldDebug;
      return {
        stats: d.getStats(),
        models: d.getModelInfo(),
        layers: d.getModelLayerInfo().filter((l) => l.active > 0).slice(0, 12),
      };
    });
    await context.close();
  }

  // ------------------------------------------------------ training-400m legacy
  {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    track(page, 'training-400m');
    const requests = [];
    page.on('request', (req) => requests.push(req.url()));
    await page.goto(`${base}/?map=training-400m&quality=high&debug=1`, { waitUntil: 'domcontentloaded' });
    await waitBrowserWorld(page, 'training-400m');
    await page.waitForTimeout(600);
    await settleFrames(page, 2);
    summary.training400m.debug = await page.evaluate(() => {
      const d = window.__worldDebug;
      return {
        debug: d.getDebug(),
        debugRender: d.getDebugRenderInfo(),
        stats: d.getStats(),
        models: d.getModelInfo(),
      };
    });
    // Keep the debug overlay rendered on the canvas; hide DOM panels so the
    // overlay lines are readable in the archived still.
    await hideDomOverlays(page);
    await page.evaluate(() => window.__worldDebug.setPreset('overview'));
    await settleFrames(page, 3);
    await capture(page, 'training-400m-high-debug-overview');
    summary.training400m.overviewStats = await page.evaluate(() => window.__worldDebug.getStats());
    await page.evaluate(() => window.__worldDebug.setDebugEnabled(false));
    await settleFrames(page, 2);
    await capture(page, 'training-400m-high-overview');
    summary.training400m.assets = {
      compactMapRequested: requests.some((u) => u.includes('/maps/training-400m/render.meta.json')),
      terrainGzipRequested: requests.some((u) => u.includes('/maps/training-400m/terrain.bin.gz')),
      saltlineRequested: requests.some((u) => u.includes('/maps/saltline-2km/')),
      rawRenderOrCollision: requests.filter((u) => /\/(render|collision)\.json(\?|$)/.test(u)),
      wavRequests: requests.filter((u) => u.endsWith('.wav')).length,
    };
    await context.close();
  }

  // ---------------------------------------------- real browser playthrough UI
  if (!skipPlaythrough) {
    const api = await playwrightRequest.newContext({ baseURL: base, ignoreHTTPSErrors: true });
    const suffix = `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1000)
      .toString()
      .padStart(3, '0')}`;
    const username = `vac_${suffix}`.toLowerCase();
    const nickname = `Vac_${suffix}`;
    const password = 'Passw0rd123';
    const created = await api.post('/api/auth/register', {
      data: { username, password, nickname },
    });
    if (created.status() !== 201) {
      throw new Error(`register failed: ${created.status()} ${await created.text()}`);
    }
    await api.dispose();

    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    track(page, 'playthrough');
    const requests = [];
    page.on('request', (req) => requests.push(req.url()));

    const play = {};
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="api-health"]');
        return el?.textContent?.trim() === '正常';
      },
      undefined,
      { timeout: 30000 },
    );
    // Login through the real UI form.
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(password);
    await page.getByTestId('auth-submit').click();
    await page.waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="profile-nickname"]')?.textContent?.trim() === expected,
      nickname,
      { timeout: 30000 },
    );
    play.lobby = await page.evaluate(() => ({
      startGameVisible: Boolean(document.querySelector('[data-testid="start-game"]')),
      quickJoinText: document.querySelector('[data-testid="net-connect"]')?.textContent?.trim() ?? '',
      lobbyVisible: Boolean(document.querySelector('[data-testid="lobby-panel"]')),
    }));
    await capture(page, 'play-01-lobby');

    // Quick join -> single room connection -> first person auto-enabled.
    await page.getByTestId('net-connect').click();
    await page.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="battle-hud"]')),
      undefined,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      () => document.querySelector('[data-testid="net-status"]')?.textContent?.trim() === 'connected',
      undefined,
      { timeout: 30000 },
    );
    await waitBrowserWorld(page, 'saltline-2km', 60000);
    await page.waitForFunction(
      () => window.__worldDebug?.getFirstPerson?.() === true,
      undefined,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      () => {
        const debug = window.__netDebug?.getDebug?.();
        return debug?.status === 'connected' && debug?.displayedPos != null;
      },
      undefined,
      { timeout: 30000 },
    );
    await settleFrames(page, 4);
    play.joined = await page.evaluate(() => {
      const d = window.__worldDebug;
      const net = window.__netDebug?.getDebug?.();
      return {
        mapId: d.mapId,
        firstPerson: d.getFirstPerson(),
        stats: d.getStats(),
        modelInfo: d.getModelInfo(),
        weapon: d.getWeaponAnimation(),
        net: {
          status: net?.status,
          displayedPos: net?.displayedPos,
          match: net?.match ?? null,
        },
        hud: {
          weaponName: document.querySelector('[data-testid="hud-weapon-name"]')?.textContent?.trim() ?? '',
          ammo: document.querySelector('[data-testid="hud-ammo"]')?.textContent?.trim() ?? '',
          objectives: document.querySelectorAll('[data-testid^="hud-point-"]').length,
        },
      };
    });
    await capture(page, 'play-02-joined-hip');

    const canvas = page.locator('canvas').first();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('canvas missing');
    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;
    await page.mouse.move(cx, cy);

    // ADS via real right mouse press.
    const beforeAds = await page.evaluate(() => window.__worldDebug.getWeaponAnimation());
    await page.mouse.down({ button: 'right' });
    try {
      await page.waitForFunction(
        () => {
          const a = window.__worldDebug.getWeaponAnimation();
          return a.aiming === true && a.adsBlend > 0.9;
        },
        undefined,
        { timeout: 15000 },
      );
      // Let SwiftShader composite a complete frame before capturing.
      await page.waitForTimeout(300);
      await settleFrames(page, 2);
      await capture(page, 'play-03-ads');
      play.ads = await page.evaluate(() => ({
        animation: window.__worldDebug.getWeaponAnimation(),
        hudAds: Boolean(document.querySelector('[data-testid="hud-ads"]')),
      }));
    } finally {
      await page.mouse.up({ button: 'right' });
    }
    await page.waitForFunction(
      () => {
        const a = window.__worldDebug.getWeaponAnimation();
        return a.aiming === false && a.adsBlend < 0.1;
      },
      undefined,
      { timeout: 15000 },
    );

    // Fire via real left mouse press; slow only kick decay/flash for a still frame.
    play.fireBefore = await page.evaluate(() => {
      const d = window.__worldDebug;
      d.setWeaponAnimationConfig({ recoil: { recovery: 2.5 }, muzzleFlashSeconds: 0.6 });
      return { animation: d.getWeaponAnimation() };
    });
    await page.mouse.down({ button: 'left' });
    try {
      await page.waitForFunction(
        (before) => window.__worldDebug.getWeaponAnimation().shotCount > before,
        beforeAds.shotCount,
        { timeout: 10000 },
      );
      await capture(page, 'play-04-fire');
      play.fire = await page.evaluate(() => ({
        animation: window.__worldDebug.getWeaponAnimation(),
        hud: {
          ammo: document.querySelector('[data-testid="hud-ammo"]')?.textContent?.trim() ?? '',
        },
      }));
    } finally {
      await page.mouse.up({ button: 'left' });
      await page.evaluate(() => {
        const d = window.__worldDebug;
        d.setWeaponAnimationConfig({ recoil: { recovery: 10 }, muzzleFlashSeconds: 0.055 });
      });
    }
    await page.waitForTimeout(300);

    // Reload via real R key press.
    await page.keyboard.down('r');
    try {
      await page.waitForFunction(
        () => {
          const a = window.__worldDebug.getWeaponAnimation();
          const reloading = Boolean(document.querySelector('[data-testid="hud-reload"]'));
          return reloading || a.reloadBlend > 0.05;
        },
        undefined,
        { timeout: 10000 },
      );
      await page.waitForFunction(
        () => {
          const a = window.__worldDebug.getWeaponAnimation();
          return a.reloadProgress >= 0.25 && a.reloadProgress <= 0.85;
        },
        undefined,
        { timeout: 10000 },
      );
      await capture(page, 'play-05-reload');
      play.reload = await page.evaluate(() => ({
        animation: window.__worldDebug.getWeaponAnimation(),
        hudReloading: Boolean(document.querySelector('[data-testid="hud-reload"]')),
      }));
    } finally {
      await page.keyboard.up('r');
    }
    // Wait for server reload to finish (or timeout) before switching weapons.
    await page
      .waitForFunction(
        () => {
          const a = window.__worldDebug.getWeaponAnimation();
          return !document.querySelector('[data-testid="hud-reload"]') && a.reloadBlend < 0.1;
        },
        undefined,
        { timeout: 15000 },
      )
      .catch(() => {});

    // Switch weapon via real Q key (primary -> secondary).
    const weaponBefore = await page.evaluate(() => ({
      id: window.__worldDebug.getWeaponAnimation().modelName,
      infoId: window.__worldDebug.getModelInfo().weaponId,
    }));
    await page.keyboard.down('q');
    await page.waitForTimeout(80);
    await page.keyboard.up('q');
    let switchCaptured = false;
    try {
      await page.waitForFunction(
        () => {
          const a = window.__worldDebug.getWeaponAnimation();
          const switching = Boolean(document.querySelector('[data-testid="hud-switching"]'));
          return switching || a.switchBlend > 0.05 || window.__worldDebug.getModelInfo().weaponId !== 'm4a1';
        },
        undefined,
        { timeout: 10000 },
      );
      await capture(page, 'play-06-switch');
      switchCaptured = true;
    } catch {
      // fall through to state check
    }
    await page.waitForFunction(
      (before) => window.__worldDebug.getModelInfo().weaponId !== before.infoId,
      weaponBefore,
      { timeout: 15000 },
    );
    await settleFrames(page, 2);
    play.switch = {
      captured: switchCaptured,
      before: weaponBefore,
      after: await page.evaluate(() => ({
        animation: window.__worldDebug.getWeaponAnimation(),
        modelInfo: window.__worldDebug.getModelInfo().weapon,
        weaponId: window.__worldDebug.getModelInfo().weaponId,
        hudWeaponName: document.querySelector('[data-testid="hud-weapon-name"]')?.textContent?.trim() ?? '',
      })),
    };

    // Switch back to primary via real Digit1 key (held across an input tick).
    await page.keyboard.down('1');
    await page.waitForTimeout(80);
    await page.keyboard.up('1');
    await page.waitForFunction(
      () => window.__worldDebug.getModelInfo().weaponId === 'm4a1',
      undefined,
      { timeout: 15000 },
    );
    play.switchBack = await page.evaluate(() => ({
      weaponId: window.__worldDebug.getModelInfo().weaponId,
      modelInfo: window.__worldDebug.getModelInfo().weapon,
      animation: window.__worldDebug.getWeaponAnimation(),
    }));

    // Open in-game menu (loadout/settings) to verify new UI integration.
    // The WebGL canvas captures pointer events in gameplay, so dispatch the
    // button click directly (same DOM handler as a real click).
    await page.getByTestId('game-menu-button').evaluate((el) => {
      if (el instanceof HTMLElement) el.click();
    });
    await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="game-menu"]')), undefined, {
      timeout: 10000,
    });
    await capture(page, 'play-07-menu');
    play.menu = await page.evaluate(() => ({
      menu: Boolean(document.querySelector('[data-testid="game-menu"]')),
      loadout: Boolean(document.querySelector('[data-testid="loadout-panel"]')),
    }));
    await page.keyboard.press('Escape');

    play.assets = {
      compactMapRequested: requests.some((u) => u.includes('/maps/saltline-2km/render.meta.json')),
      terrainGzipRequested: requests.some((u) => u.includes('/maps/saltline-2km/terrain.bin.gz')),
      modelsGzipRequested: requests.some((u) => u.includes('/models/models.baked.json.gz')),
      rawRenderOrCollision: requests.filter((u) => /\/(render|collision)\.json(\?|$)/.test(u)),
      wavRequests: requests.filter((u) => u.endsWith('.wav')).length,
    };
    play.worldDebug = await page.evaluate(() => {
      const d = window.__worldDebug;
      return {
        stats: d.getStats(),
        models: d.getModelInfo(),
        layers: d.getModelLayerInfo().filter((l) => l.active > 0),
      };
    });
    summary.playthrough = play;
    await context.close();
  }
} finally {
  await browser.close();
}

summary.errors = [
  ...summary.consoleErrors,
  ...summary.pageErrors,
  ...summary.failedRequests,
  ...summary.httpErrors,
];
writeFileSync(resolve(outDir, 'visual-acceptance.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(`captured ${summary.shots.length} shot(s); errors=${summary.errors.length}`);
if (summary.errors.length) console.log(summary.errors.join('\n'));
if (summary.errors.length) process.exitCode = 1;
