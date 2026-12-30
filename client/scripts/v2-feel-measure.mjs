#!/usr/bin/env node
// Real-browser feel measurement for Task #223 (before/after).
// Usage: node /tmp/opencode/feel-measure.mjs --base https://localhost:18468 --prefix before --out-dir docs/dev/v2-feel
import { chromium, request as playwrightRequest } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'https://localhost:18468');
const prefix = arg('prefix', 'before');
const outDir = resolve(arg('out-dir', 'docs/dev/v2-feel'));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const viewport = { width: 1280, height: 720 };
mkdirSync(outDir, { recursive: true });

function suffix() {
  return `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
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

let api = null;
const errors = [];
const failedRequests = [];
const summary = {
  generatedAt: new Date().toISOString(),
  base,
  prefix,
  viewport,
  renderer: 'headless Chromium + ANGLE SwiftShader (software WebGL)',
  errors,
  failedRequests,
  shots: [],
};

try {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text}`);
  });
  page.on('requestfailed', (r) => failedRequests.push(`${r.method()} ${r.url()} ${r.failure()?.errorText ?? ''}`));
  page.on('response', (r) => {
    if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`);
  });
  const shot = async (name) => {
    const path = resolve(outDir, `${prefix}-${name}.jpg`);
    await page.screenshot({ path, type: 'jpeg', quality: 70 });
    summary.shots.push(`${prefix}-${name}.jpg`);
  };

  // Register via API, login via real UI.
  const username = `feel_${suffix()}`;
  const nickname = `FEEL_${suffix()}`;
  const password = 'Passw0rd123';
  api = await playwrightRequest.newContext({ baseURL: base, ignoreHTTPSErrors: true });
  const reg = await api.post('/api/auth/register', { data: { username, password, nickname } });
  if (reg.status() !== 201) throw new Error(`register failed ${reg.status()} ${await reg.text()}`);
  await page.goto(`${base}/`);
  await page.getByTestId('api-health').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByTestId('auth-submit').click();
  await page.getByTestId('profile-nickname').waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForFunction(() => Boolean(window.__worldDebug?.getStats?.()), undefined, { timeout: 60000 });

  // Instrument page: sample logic debug at 4ms, record transitions + DOM feedback timing.
  await page.evaluate(() => {
    const w = window;
    const m = {
      t0: performance.now(),
      transitions: {},
      frames: [],
      damageEvents: [],
      hitDomEvents: [],
      feedbackLatencies: [],
      feedLog: [],
      last: {},
      running: true,
    };
    w.__feelMeasure = m;
    const sample = () => {
      if (!m.running) return;
      const d = w.__netDebug?.getDebug?.();
      const now = performance.now();
      if (d) {
        const hud = d.combat?.hud;
        const feel = d.weaponFeel;
        const state = {
          status: d.status,
          yaw: d.predictedYaw,
          pos: d.displayedPos,
          hp: hud?.health,
          armor: hud?.armor,
          dead: d.match?.dead || d.medical?.dead || hud?.dead,
          downed: d.match?.downed || d.medical?.downed || hud?.downed,
          ammo: hud?.ammo,
          reloading: hud?.reloading,
          switching: hud?.switching,
          ads: feel?.adsBlend,
          shots: feel?.totalShots,
          shotIndex: feel?.shotIndex,
          hitMarker: d.combat?.hitMarker,
          hitKilled: d.combat?.hitKilled,
          hitHeadshot: d.combat?.hitHeadshot,
          damageFlash: d.combat?.damageFlash,
          health: hud?.health,
          kills: hud?.kills,
          deaths: hud?.deaths,
          feed: (d.feed ?? []).map((f) => `${f.tick}:${f.text}`),
        };
        const prev = m.last;
        const mark = (key, cond) => {
          if (cond && m.transitions[key] === undefined) m.transitions[key] = now;
        };
        mark('firstDebug', true);
        mark('firstDisplayedPos', Boolean(state.pos));
        mark('firstWeapon', Boolean(hud?.weaponNumericId));
        mark('firstPointerLocked', Boolean(d.input?.pointerLocked));
        mark('firstFireInput', (d.input?.lastButtons & 1) !== 0);
        mark('firstShot', (state.shots ?? 0) > 0);
        mark('firstAmmoDrop', prev.ammo !== undefined && state.ammo < prev.ammo);
        if (prev.ads !== undefined && state.ads >= 0.5) mark('ads50', true);
        if (prev.ads !== undefined && state.ads >= 0.9) mark('ads90', true);
        if (prev.ads !== undefined && state.ads >= 0.99) mark('ads99', true);
        if (prev.reloading !== undefined && state.reloading) mark('reloadStart', true);
        if (prev.reloading && !state.reloading) mark('reloadEnd', true);
        if (prev.hp !== undefined && state.hp < prev.hp) m.damageEvents.push({ t: now - m.t0, hp: state.hp, armor: state.armor });
        if (prev.dead !== undefined && state.dead && !prev.dead) mark('dead', true);
        if (prev.downed !== undefined && state.downed && !prev.downed) mark('downed', true);
        if (prev.hitMarker !== undefined && state.hitMarker > 0 && !(prev.hitMarker > 0)) {
          mark('hitMarkerState', true);
          m._lastHitStateAt = now;
        }
        if ((state.kills ?? 0) > (prev.kills ?? 0)) mark('firstKill', true);
        // Mouse look response: record logic tick where yaw changes after last mousemove.
        if (m._lastMouse && prev.yaw !== undefined && Math.abs(state.yaw - prev.yaw) > 1e-6) {
          if (!m._lookResolved) {
            m._lookResolved = true;
            m.feedbackLatencies.push({
              kind: 'mousemove->logicYaw',
              ms: now - m._lastMouse.t,
              movementX: m._lastMouse.mx,
            });
          }
        }
        if (!prev.feed) prev.feed = state.feed;
        if (state.feed?.length !== prev.feed?.length) {
          const old = new Set(prev.feed ?? []);
          for (const f of state.feed ?? []) if (!old.has(f)) m.feedLog.push({ t: now - m.t0, text: f });
          prev.feed = state.feed;
        }
        m.last = state;
      }
      setTimeout(sample, 4);
    };
    setTimeout(sample, 0);
    // DOM feedback latency (actual React HUD render).
    const obs = new MutationObserver(() => {
      const hit = document.querySelector('[data-testid="hud-hit-marker"]');
      if (hit && !m._hitVisibleSince) {
        m._hitVisibleSince = performance.now();
        m.feedbackLatencies.push({
          kind: 'combatState->domHitMarker',
          ms: m._lastHitStateAt ? performance.now() - m._lastHitStateAt : null,
        });
      } else if (!hit) {
        m._hitVisibleSince = null;
      }
    });
    obs.observe(document.body, { subtree: true, childList: true, attributes: true });
    window.addEventListener(
      'mousemove',
      (e) => {
        if (Math.abs(e.movementX) + Math.abs(e.movementY) > 0) {
          m._lastMouse = { t: performance.now(), mx: e.movementX, my: e.movementY };
          m._lookResolved = false;
        }
      },
      true,
    );
    // rAF frame timing sampler.
    let lastFrame = performance.now();
    const frameLoop = () => {
      const now = performance.now();
      m.frames.push(now - lastFrame);
      lastFrame = now;
      if (m.frames.length > 900) m.frames.shift();
      if (m.running) requestAnimationFrame(frameLoop);
    };
    requestAnimationFrame(frameLoop);
    window.__resetLook = () => {
      m._lookResolved = false;
    };
  });

  await page.getByTestId('net-connect').click();
  const joinT = Date.now();
  await page.getByTestId('battle-hud').waitFor({ state: 'visible', timeout: 30000 });
  summary.hudVisibleMs = Date.now() - joinT;
  await page.waitForFunction(() => window.__netDebug?.getDebug?.()?.status === 'connected', undefined, { timeout: 20000 });
  await page.waitForFunction(
    () => window.__netDebug?.getDebug?.()?.displayedPos && window.__netDebug?.getDebug?.()?.combat?.hud?.weaponNumericId > 0,
    undefined,
    { timeout: 20000 },
  );
  summary.connectedMs = Date.now() - joinT;
  // Skip onboarding if present so it doesn't cover the scene.
  const skip = page.getByTestId('onboarding-skip');
  if (await skip.isVisible().catch(() => false)) await skip.click({ timeout: 2000 }).catch(() => undefined);
  await page.waitForTimeout(150);
  await shot('spawn-unlocked');

  // Click canvas to acquire pointer lock (real click).
  const beforeLock = await page.evaluate(() => ({
    locked: Boolean(document.pointerLockElement),
    t: performance.now(),
  }));
  await page.mouse.click(640, 360);
  await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
  const lock = await page.evaluate(() => ({
    locked: Boolean(document.pointerLockElement),
    t: performance.now(),
  }));
  summary.pointerLock = { acquired: lock.locked, clickToLockMs: lock.t - beforeLock.t };
  await page.waitForTimeout(120);
  await shot('spawn-locked');

  // Real mouse look: 200px right.
  await page.evaluate(() => window.__resetLook?.());
  const yawBefore = await page.evaluate(() => window.__netDebug.getDebug().predictedYaw);
  await page.mouse.move(740, 360, { steps: 1 });
  await page.waitForTimeout(180);
  const yawAfter = await page.evaluate(() => window.__netDebug.getDebug().predictedYaw);
  summary.realLook = { yawBefore, yawAfter, deltaRad: yawAfter - yawBefore, deltaDeg: ((yawAfter - yawBefore) * 180) / Math.PI };

  // Movement sample: hold KeyS 1.2s, sample position over time.
  const pos0 = await page.evaluate(() => window.__netDebug.getDebug().displayedPos);
  const moveSamples = [];
  await page.keyboard.down('KeyS');
  for (let i = 0; i < 6; i += 1) {
    await page.waitForTimeout(200);
    moveSamples.push(
      await page.evaluate(() => {
        const d = window.__netDebug.getDebug();
        return { t: performance.now(), pos: d.displayedPos, yaw: d.predictedYaw, dead: d.match?.dead, downed: d.match?.downed };
      }),
    );
  }
  await page.keyboard.up('KeyS');
  const posEnd = await page.evaluate(() => window.__netDebug.getDebug().displayedPos);
  summary.movement = {
    pos0,
    posEnd,
    distance: Math.hypot(posEnd.x - pos0.x, posEnd.z - pos0.z),
    samples: moveSamples,
  };

  // ADS transition via real right mouse hold.
  await page.evaluate(() => {
    const m = window.__feelMeasure;
    m.transitions.ads50 = undefined;
    m.transitions.ads90 = undefined;
    m.transitions.ads99 = undefined;
  });
  const adsT0 = await page.evaluate(() => performance.now());
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(700);
  const adsState = await page.evaluate((t0) => {
    const d = window.__netDebug.getDebug();
    const m = window.__feelMeasure;
    return {
      adsBlend: d.weaponFeel?.adsBlend,
      t50: m.transitions.ads50 ? m.transitions.ads50 - t0 : null,
      t90: m.transitions.ads90 ? m.transitions.ads90 - t0 : null,
      t99: m.transitions.ads99 ? m.transitions.ads99 - t0 : null,
      camera: window.__worldDebug?.getCameraFeelDebug?.() ?? null,
    };
  }, adsT0);
  summary.ads = adsState;
  // Wait for the render-side weapon animation to finish ADS before the still.
  await page.waitForFunction(
    () => (window.__worldDebug?.getWeaponAnimation?.()?.adsBlend ?? 0) > 0.98,
    undefined,
    { timeout: 15000 },
  ).catch(() => undefined);
  await shot('ads');
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(350);

  // Real fire: hold left mouse 700ms, sample shots/ammo.
  const fireBefore = await page.evaluate(() => {
    const d = window.__netDebug.getDebug();
    return { ammo: d.combat.hud.ammo, shots: d.weaponFeel.totalShots, t: performance.now() };
  });
  await page.mouse.down({ button: 'left' });
  await page.waitForTimeout(700);
  const fireMid = await page.evaluate(() => {
    const d = window.__netDebug.getDebug();
    return {
      ammo: d.combat.hud.ammo,
      shots: d.weaponFeel.totalShots,
      shotIndex: d.weaponFeel.shotIndex,
      aimPitch: d.weaponFeel.aimOffsetPitch,
      spread: d.weaponFeel.spreadRad,
      reloading: d.combat.hud.reloading,
      dead: d.match?.dead,
      downed: d.match?.downed,
    };
  });
  await shot('fire');
  await page.mouse.up({ button: 'left' });
  summary.fire = { before: fireBefore, mid: fireMid, shotsFired: fireMid.shots - fireBefore.shots };

  // Reload real key R (if alive).
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(500);
  const reloadState = await page.evaluate(() => {
    const d = window.__netDebug.getDebug();
    return { reloading: d.combat.hud.reloading, ammo: d.combat.hud.ammo, t: performance.now() };
  });
  summary.reload = reloadState;
  await page.waitForTimeout(300);
  await shot('reload');
  await page.waitForTimeout(1500);

  // Spawn pressure observation: stand still (no virtual input) and record health/death over time.
  const pressureStart = Date.now();
  const pressure = [];
  for (let i = 0; i < 40; i += 1) {
    const st = await page.evaluate(() => {
      const d = window.__netDebug.getDebug();
      const snap = window.__netDebug.session?.getLatestSnapshot?.();
      const pos = d.displayedPos;
      const team = d.match?.team ?? 0;
      const enemies = (snap?.entities ?? [])
        .filter((e) => e.team !== team && e.team !== 0 && e.health + e.armor > 0 && (e.flags & (4 | 128)) === 0)
        .map((e) => ({ id: e.id, dist: pos ? Math.hypot(e.pos.x - pos.x, e.pos.z - pos.z) : 9999 }))
        .sort((a, b) => a.dist - b.dist);
      return {
        hp: d.combat.hud.health,
        armor: d.combat.hud.armor,
        dead: Boolean(d.match?.dead || d.medical?.dead),
        downed: Boolean(d.match?.downed || d.medical?.downed),
        kills: d.combat.hud.kills,
        deaths: d.combat.hud.deaths,
        feed: (d.feed ?? []).slice(-3).map((f) => f.text),
        nearestEnemy: enemies[0] ?? null,
        pos,
        pointerLocked: d.input?.pointerLocked,
      };
    });
    pressure.push({ t: Date.now() - pressureStart, ...st });
    if (st.dead || st.downed) break;
    await page.waitForTimeout(500);
  }
  summary.spawnPressure = pressure;
  await shot('pressure-end');

  // Read in-page instrumentation.
  const inst = await page.evaluate(() => {
    const m = window.__feelMeasure;
    m.running = false;
    const frames = m.frames.slice();
    const sorted = [...frames].sort((a, b) => a - b);
    const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
    const t0 = m.t0;
    const trimT = (v) => (v === undefined ? null : Math.round(v - t0));
    return {
      transitions: Object.fromEntries(Object.entries(m.transitions).map(([k, v]) => [k, trimT(v)])),
      feedbackLatencies: m.feedbackLatencies,
      damageEvents: m.damageEvents.slice(0, 20),
      feedLog: m.feedLog.slice(0, 40),
      frames: {
        count: frames.length,
        avg: frames.length ? frames.reduce((a, b) => a + b, 0) / frames.length : null,
        p50: pct(0.5),
        p95: pct(0.95),
        max: sorted[sorted.length - 1] ?? null,
        fpsApprox: frames.length ? 1000 / (frames.reduce((a, b) => a + b, 0) / frames.length) : null,
      },
    };
  });
  summary.instrumentation = inst;

  writeFileSync(resolve(outDir, `${prefix}-feel.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} catch (err) {
  console.error('MEASURE_ERROR', err && err.stack ? err.stack : err);
  summary.error = String(err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  await browser.close();
  await api?.dispose?.();
}
