#!/usr/bin/env node
// Combat/hit/kill feedback + golden spawn pressure measurement for Task #223.
// Usage: node client/scripts/v2-feel-combat-measure.mjs --base https://localhost:18468 --prefix before --out-dir docs/dev/v2-feel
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
const suffix = () => `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
let api = null;
const errors = [];
const summary = { generatedAt: new Date().toISOString(), base, prefix, viewport, errors };

try {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  const shot = async (name) => {
    await page.screenshot({ path: resolve(outDir, `${prefix}-${name}.jpg`), type: 'jpeg', quality: 70 });
    return `${prefix}-${name}.jpg`;
  };

  const username = `feec_${suffix()}`;
  const nickname = `FEEC_${suffix()}`;
  const password = 'Passw0rd123';
  api = await playwrightRequest.newContext({ baseURL: base, ignoreHTTPSErrors: true });
  const reg = await api.post('/api/auth/register', { data: { username, password, nickname } });
  if (reg.status() !== 201) throw new Error(`register ${reg.status()}`);
  await page.goto(`${base}/`);
  await page.getByTestId('api-health').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByTestId('auth-submit').click();
  await page.getByTestId('profile-nickname').waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForFunction(() => Boolean(window.__worldDebug?.getStats?.()), undefined, { timeout: 60000 });

  await page.evaluate(() => {
    const w = window;
    const m = {
      t0: performance.now(),
      running: true,
      last: {},
      hitStateAt: [],
      domHitAt: [],
      hitLatencies: [],
      killStateAt: null,
      killDomAt: null,
      damageAt: [],
      healthMin: 100,
      deathAt: null,
      downedAt: null,
      respawnedAt: null,
      feedLog: [],
      hits: 0,
      kills: 0,
      shots: 0,
      _hitVisible: false,
    };
    w.__combatMeasure = m;
    const sample = () => {
      if (!m.running) return;
      const d = w.__netDebug?.getDebug?.();
      const now = performance.now();
      if (d) {
        const hud = d.combat?.hud;
        const state = {
          hud,
          dead: Boolean(d.match?.dead || d.medical?.dead),
          downed: Boolean(d.match?.downed || d.medical?.downed),
          hitMarker: d.combat?.hitMarker ?? 0,
          hitKilled: Boolean(d.combat?.hitKilled),
          hitHeadshot: Boolean(d.combat?.hitHeadshot),
          shots: d.weaponFeel?.totalShots ?? 0,
          feed: (d.feed ?? []).map((f) => `${f.tick}:${f.text}`),
        };
        if (hud && hud.health < m.healthMin) m.healthMin = hud.health;
        if (state.hitMarker > 0 && !(m.last.hitMarker > 0)) {
          m.hitStateAt.push(now);
          if (!state.hitKilled) m.hits += 1;
        }
        if (state.hitKilled && m.killStateAt === null) m.killStateAt = now;
        if (hud && m.last.hud && hud.health < m.last.hud.health) {
          m.damageAt.push({ t: Math.round(now - m.t0), hp: hud.health, armor: hud.armor });
        }
        if (state.downed && !m.last.downed) m.downedAt = now;
        if (state.dead && !m.last.dead) m.deathAt = now;
        if (!state.dead && m.last.dead) m.respawnedAt = now;
        if (state.shots > (m.last.shots ?? 0)) m.shots = state.shots;
        if (d.combat?.hud) m.last.hud = { ...hud };
        if (state.feed.length !== (m.last.feed?.length ?? 0)) {
          for (const f of state.feed) {
            if (!(m.last.feed ?? []).includes(f)) m.feedLog.push({ t: Math.round(now - m.t0), text: f });
          }
        }
        m.last = state;
      }
      setTimeout(sample, 4);
    };
    setTimeout(sample, 0);
    const obs = new MutationObserver(() => {
      const el = document.querySelector('[data-testid="hud-hit-marker"]');
      const now = performance.now();
      if (el && (!m._hitVisible || m._hitKey !== `${el.getAttribute('data-kill')}:${el.getAttribute('data-headshot')}`)) {
        const key = `${el.getAttribute('data-kill')}:${el.getAttribute('data-headshot')}`;
        m._hitKey = key;
        const isNewHit = !m._hitVisible;
        m._hitVisible = true;
        if (isNewHit) {
          m.domHitAt.push(now);
          const stateAt = m.hitStateAt[m.hitStateAt.length - 1];
          if (stateAt && now >= stateAt) {
            m.hitLatencies.push({ ms: now - stateAt, kill: el.getAttribute('data-kill') === 'true', headshot: el.getAttribute('data-headshot') === 'true' });
          }
        }
        if (m.killDomAt === null && el.getAttribute('data-kill') === 'true') {
          m.killDomAt = now;
          const stateAt = m.hitStateAt[m.hitStateAt.length - 1];
          if (stateAt && now >= stateAt) {
            m.hitLatencies.push({ ms: now - stateAt, kill: true, headshot: el.getAttribute('data-headshot') === 'true' });
          }
        }
      } else if (!el) {
        m._hitVisible = false;
        m._hitKey = '';
      }
    });
    obs.observe(document.body, { subtree: true, childList: true, attributes: true });
    // Autopilot: move toward A, aim nearest enemy, fire (same virtual input as golden E2E).
    const win = window;
    let strafeDir = 1;
    let lastStrafe = Date.now();
    win.__auto = setInterval(() => {
      const dbg = win.__netDebug?.getDebug?.();
      const snap = win.__netDebug?.session?.getLatestSnapshot?.();
      const set = win.__netDebug?.setVirtualInput;
      if (!dbg || !set) return;
      const hud = dbg.combat.hud;
      const pos = dbg.displayedPos;
      const match = dbg.match;
      if (!pos || !match || hud.dead || hud.downed || match.dead || match.downed) {
        set({ moveX: 0, moveZ: 0, buttons: 0, yaw: dbg.predictedYaw ?? 0, pitch: 0 });
        return;
      }
      const Fire = 1;
      const ADS = 2;
      const Reload = 1 << 5;
      const Sprint = 1 << 8;
      const now = Date.now();
      const team = match.team;
      const entities = snap?.entities ?? [];
      let nearest = null;
      for (const e of entities) {
        if (e.id === dbg.playerId || e.team === 0 || e.team === team) continue;
        if (e.health + e.armor <= 0) continue;
        if ((e.flags & (4 | 128)) !== 0) continue;
        const dist = Math.hypot(e.pos.x - pos.x, e.pos.z - pos.z);
        if (!nearest || dist < nearest.dist) nearest = { id: e.id, dist, x: e.pos.x, y: e.pos.y, z: e.pos.z };
      }
      let objective = match.points.find((p) => p.id === 'A');
      const eyeY = pos.y + 1.65;
      const aimOffsetYaw = dbg.weaponFeel?.aimOffsetYaw ?? 0;
      const aimOffsetPitch = dbg.weaponFeel?.aimOffsetPitch ?? 0;
      const objectiveDist = objective ? Math.hypot(objective.posX - pos.x, objective.posZ - pos.z) : 9999;
      const insideObjective = Boolean(objective && objectiveDist <= objective.radius * 0.75);
      const enemyInRange = nearest && nearest.dist <= 48;
      let yaw = 0;
      let pitch = 0;
      let moveX = 0;
      let moveZ = 0;
      let buttons = 0;
      if (enemyInRange && nearest) {
        const dx = nearest.x - pos.x;
        const dz = nearest.z - pos.z;
        const horiz = Math.hypot(dx, dz);
        const targetYaw = Math.atan2(-dx, -dz);
        const targetPitch = Math.max(-1.1, Math.min(1.1, Math.atan2(nearest.y + 1.05 - eyeY, Math.max(horiz, 0.1))));
        yaw = targetYaw - aimOffsetYaw;
        pitch = Math.max(-1.1, Math.min(1.1, targetPitch - aimOffsetPitch));
        if (hud.ammo === 0 || (hud.ammo <= 4 && !hud.reloading)) buttons |= Reload;
        else buttons |= Fire | ADS;
        if (objective && !insideObjective) {
          const odx = objective.posX - pos.x;
          const odz = objective.posZ - pos.z;
          yaw = Math.atan2(-odx, -odz) - aimOffsetYaw;
          moveZ = -1;
          buttons |= Sprint;
        } else if (nearest.dist > 22) {
          moveZ = -1;
          buttons |= Sprint;
        } else {
          if (now - lastStrafe > 800) {
            strafeDir = -strafeDir;
            lastStrafe = now;
          }
          moveX = strafeDir * 0.8;
        }
        set({ moveX, moveZ, yaw, pitch, buttons });
        return;
      }
      if (hud.ammo <= 4 && !hud.reloading) buttons |= Reload;
      if (objective) {
        const dx = objective.posX - pos.x;
        const dz = objective.posZ - pos.z;
        const dist = Math.hypot(dx, dz);
        yaw = Math.atan2(-dx, -dz) - aimOffsetYaw;
        const stop = Math.max(3, objective.radius * 0.22);
        if (dist > stop) {
          moveZ = -1;
          buttons |= Sprint;
        } else {
          yaw = Math.atan2(-1, 0) - aimOffsetYaw;
        }
      }
      set({ moveX, moveZ, yaw, pitch: 0, buttons });
    }, 70);
  });

  const joinT = Date.now();
  await page.getByTestId('net-connect').click();
  await page.getByTestId('battle-hud').waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => window.__netDebug?.getDebug?.()?.status === 'connected', undefined, { timeout: 20000 });
  await page.waitForFunction(
    () => window.__netDebug?.getDebug?.()?.displayedPos && window.__netDebug?.getDebug?.()?.combat?.hud?.weaponNumericId > 0,
    undefined,
    { timeout: 20000 },
  );
  summary.connectedMs = Date.now() - joinT;
  await page.waitForFunction(() => window.__worldDebug?.mapId === 'golden-frontline' && Boolean(window.__worldDebug?.getStats?.()), undefined, { timeout: 60000 });
  await page.getByTestId('world-loading-overlay').waitFor({ state: 'hidden', timeout: 30000 }).catch(() => undefined);
  const skip = page.getByTestId('onboarding-skip');
  await skip.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
  if (await skip.isVisible().catch(() => false)) await skip.click({ timeout: 2000 }).catch(() => undefined);
  // Acquire pointer lock with the first canvas click (no unintended shot).
  await page.mouse.click(640, 360);
  await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(150);
  await shot('combat-start');

  // Run combat for up to 120s or until first kill.
  const deadline = Date.now() + 120000;
  let killShotDone = false;
  let hitShotDone = false;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => {
      const m = window.__combatMeasure;
      const d = window.__netDebug?.getDebug?.();
      return {
        hits: m.hits,
        kills: m.kills,
        hitMarker: d?.combat?.hitMarker ?? 0,
        hitKilled: d?.combat?.hitKilled ?? false,
        killStateAt: m.killStateAt,
        dead: d?.match?.dead,
        downed: d?.match?.downed,
      };
    });
    if (st.deathAt && !killShotDone) {
      await shot('combat-death');
      killShotDone = true;
    }
    if (st.killStateAt !== null) {
      await page.waitForTimeout(200);
      break;
    }
    if (st.downed) {
      // Give up to respawn and continue.
      await page.keyboard.press('KeyX').catch(() => undefined);
      await page.waitForTimeout(1200);
      const respawn = page.locator('[data-testid^="respawn-option-"]:not([disabled])').first();
      if (await respawn.count()) await respawn.click({ timeout: 2000 }).catch(() => undefined);
    }
    await page.waitForTimeout(300);
  }

  // Extend hit marker briefly for a deterministic screenshot of real combat hit feedback.
  await page.evaluate(() => {
    const s = window.__netDebug?.session;
    if (s?.combat) {
      s.__savedHitDur = s.combat.hitMarkerDuration;
      s.combat.hitMarkerDuration = 3.0;
    }
  });
  // Wait for another hit (autopilot still firing) and capture.
  const hitDeadline = Date.now() + 15000;
  while (Date.now() < hitDeadline) {
    const hm = await page.evaluate(() => window.__netDebug?.getDebug?.()?.combat?.hitMarker ?? 0);
    if (hm > 0.5) break;
    await page.waitForTimeout(100);
  }
  await shot('combat-hitmarker');
  await page.evaluate(() => {
    const s = window.__netDebug?.session;
    if (s?.combat && s.__savedHitDur) s.combat.hitMarkerDuration = s.__savedHitDur;
  });

  const inst = await page.evaluate(() => {
    const m = window.__combatMeasure;
    m.running = false;
    clearInterval(window.__auto);
    window.__netDebug?.setVirtualInput?.({ moveX: 0, moveZ: 0, buttons: 0 });
    const t0 = m.t0;
    const rel = (v) => (v === null || v === undefined ? null : Math.round(v - t0));
    const lats = m.hitLatencies.slice();
    lats.sort((a, b) => a.ms - b.ms);
    return {
      connectedAt: Math.round(t0),
      hits: m.hits,
      shots: m.shots,
      firstHitAtMs: rel(m.hitStateAt[0] ?? null),
      firstDomHitAtMs: rel(m.domHitAt[0] ?? null),
      killStateAtMs: rel(m.killStateAt),
      killDomAtMs: rel(m.killDomAt),
      downedAtMs: rel(m.downedAt),
      deathAtMs: rel(m.deathAt),
      respawnAtMs: rel(m.respawnedAt),
      firstDamage: m.damageAt[0] ?? null,
      damageEvents: m.damageAt.slice(0, 12),
      healthMin: m.healthMin,
      hitMarkerDomLatencyMs: {
        samples: lats.length,
        min: lats[0]?.ms ?? null,
        median: lats.length ? lats[Math.floor(lats.length / 2)].ms : null,
        max: lats[lats.length - 1]?.ms ?? null,
        list: lats.slice(0, 12),
      },
      feedLog: m.feedLog.slice(0, 30),
    };
  });
  summary.combat = inst;
  writeFileSync(resolve(outDir, `${prefix}-combat.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} catch (err) {
  console.error('COMBAT_MEASURE_ERROR', err?.stack ?? err);
  summary.error = String(err?.stack ?? err);
  process.exitCode = 1;
  try {
    writeFileSync(resolve(outDir, `${prefix}-combat.json`), JSON.stringify(summary, null, 2));
  } catch {}
} finally {
  await browser.close();
  await api?.dispose?.();
}
