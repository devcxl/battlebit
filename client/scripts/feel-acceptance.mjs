#!/usr/bin/env node
// Real-browser acceptance run for Task #155 (feel: TTK/fire rate/ADS/input/prediction/feedback).
// Headless Chromium + SwiftShader against an isolated Compose stack.
//
// Usage:
//   PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium \
//   node client/scripts/feel-acceptance.mjs --base https://localhost:18455 \
//     --out-dir docs/dev/feel-acceptance
//
// Produces screenshots (JPEG) + browser-acceptance.json (state/assertions/errors).
import { chromium, request as playwrightRequest } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const base = arg('base', 'https://localhost:18455');
const outDir = resolve(arg('out-dir', 'docs/dev/feel-acceptance'));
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

const summary = {
  generatedAt: new Date().toISOString(),
  base,
  viewport,
  renderer: 'headless Chromium + ANGLE SwiftShader (software WebGL; real GPU/high-refresh not measured)',
  settings: {},
  rebinding: {},
  pointerLock: {},
  camera: {},
  ads: {},
  fire: {},
  reload: {},
  switch: {},
  feedback: {},
  focusIsolation: {},
  hudLayout: {},
  screenshots: [],
  pageErrors: [],
  consoleErrors: [],
  failedRequests: [],
  httpErrors: [],
};

function track(page, label) {
  page.on('pageerror', (error) => summary.pageErrors.push(`[${label}] ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') summary.consoleErrors.push(`[${label}] ${msg.text()}`);
  });
  page.on('requestfailed', (req) => {
    summary.failedRequests.push(`[${label}] ${req.method()} ${req.url()} ${req.failure()?.errorText ?? ''}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      summary.httpErrors.push(`[${label}] ${response.status()} ${response.method()} ${response.url()}`);
    }
  });
}

async function capture(page, name) {
  const path = resolve(outDir, `${name}.jpg`);
  await page.screenshot({ path, type: 'jpeg', quality: 70 });
  summary.screenshots.push(`${name}.jpg`);
}

async function settleFrames(page, count = 2) {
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

async function waitWorldReady(page, mapId = 'saltline-2km') {
  await page.waitForFunction(
    (expected) => {
      const w = window;
      return Boolean(w.__worldDebug && w.__worldDebug.getStats && w.__worldDebug.getStats() && w.__worldDebug.mapId === expected);
    },
    mapId,
    { timeout: 60_000 },
  );
}

async function waitFirstPerson(page) {
  await page.waitForFunction(
    () => window.__worldDebug?.getFirstPerson?.() === true,
    undefined,
    { timeout: 30_000 },
  );
}

async function waitInGame(page) {
  await page.waitForFunction(
    () => {
      const d = window.__netDebug?.getDebug?.();
      return d?.status === 'connected' && d?.displayedPos != null && d?.loadout && d?.combat?.hud?.weaponNumericId > 0;
    },
    undefined,
    { timeout: 30_000 },
  );
}

async function setRange(page, testId, value) {
  await page.getByTestId(testId).evaluate((el, next) => {
    const input = el;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) throw new Error('range setter unavailable');
    setter.call(input, String(next));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function readNet(page) {
  return page.evaluate(() => window.__netDebug?.getDebug?.() ?? null);
}

async function measureHud(page) {
  return page.evaluate(() => {
    const selectors = [
      ['topbar', '.game-topbar'],
      ['top', '.hud-top'],
      ['bottom', '.hud-bottom'],
      ['side', '.hud-side-left'],
      ['feed', '.hud-feed'],
      ['social', '.hud-social'],
    ];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rects = [];
    const visible = (el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || el.hasAttribute('hidden')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    for (const [key, sel] of selectors) {
      const el = document.querySelector(sel);
      if (!el || !visible(el) || el.closest('[hidden]')) continue;
      const r = el.getBoundingClientRect();
      rects.push({ key, x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right), bottom: Math.round(r.bottom) });
    }
    const overlaps = [];
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i];
        const b = rects[j];
        if (a.x < b.right - 1 && b.x < a.right - 1 && a.y < b.bottom - 1 && b.y < a.bottom - 1) {
          overlaps.push(`${a.key}/${b.key}`);
        }
      }
    }
    const overflow = rects
      .filter((r) => r.x < 0 || r.y < 0 || r.right > vw + 1 || r.bottom > vh + 1)
      .map((r) => r.key);
    const center = { x: vw / 2 - 70, y: vh / 2 - 70, right: vw / 2 + 70, bottom: vh / 2 + 70 };
    const centerHits = rects
      .filter((r) => r.x < center.right && center.x < r.right && r.y < center.bottom && center.y < r.bottom)
      .map((r) => r.key);
    const cross = document.querySelector('[data-testid="hud-crosshair"]');
    const cr = cross?.getBoundingClientRect();
    const arc = document.querySelector('[data-testid="hud-damage-arc"]');
    const vignette = document.querySelector('[data-testid="hud-damage-vignette"]');
    return {
      vw,
      vh,
      overlaps,
      overflow,
      centerHits,
      crossCenter: cr
        ? { dx: Math.round(cr.left + cr.width / 2 - vw / 2), dy: Math.round(cr.top + cr.height / 2 - vh / 2) }
        : null,
      crosshairPointerEvents: cross ? getComputedStyle(cross).pointerEvents : null,
      arcPointerEvents: arc ? getComputedStyle(arc).pointerEvents : null,
      vignettePointerEvents: vignette ? getComputedStyle(vignette).pointerEvents : null,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    };
  });
}

function expectedAdsRatio(hipFov, aspect, fovScale) {
  const hipRad = (hipFov * Math.PI) / 180;
  const hipVertical = 2 * Math.atan(Math.tan(hipRad / 2) / aspect);
  const adsVertical = hipVertical * fovScale;
  const adsHorizontal = 2 * Math.atan(Math.tan(adsVertical / 2) * aspect);
  return Math.tan(adsHorizontal / 2) / Math.tan((hipFov * Math.PI) / 360);
}

async function simulateMouseMove(page, dx, dy) {
  return page.evaluate(
    ({ dx: mx, dy: my }) => {
      const ev = new MouseEvent('mousemove', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'movementX', { value: mx });
      Object.defineProperty(ev, 'movementY', { value: my });
      window.dispatchEvent(ev);
      window.__feelAcceptanceMoveLog ??= [];
      window.__feelAcceptanceMoveLog.push({ dx: mx, dy: my, source: 'synthetic' });
    },
    { dx, dy },
  );
}

try {
  const suffix = `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0')}`;
  const username = `feelacc_${suffix}`;
  const nickname = `FeelAcc_${suffix}`;
  const password = 'Passw0rd123';
  const api = await playwrightRequest.newContext({ baseURL: base, ignoreHTTPSErrors: true });
  const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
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
  track(page, 'acceptance');

  // ------------------------------------------------------------------ login
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="api-health"]')?.textContent?.trim() === '正常',
    undefined,
    { timeout: 30_000 },
  );
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByTestId('auth-submit').click();
  await page.waitForFunction(
    (expected) => document.querySelector('[data-testid="profile-nickname"]')?.textContent?.trim() === expected,
    nickname,
    { timeout: 30_000 },
  );
  await waitWorldReady(page);

  // --------------------------------------------------------------- settings
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-game').click();
  await page.getByTestId('settings-game-panel').waitFor({ state: 'visible' });
  await setRange(page, 'settings-fov', 105);
  await setRange(page, 'settings-sensitivity', 1.5);
  await setRange(page, 'settings-ads-sensitivity', 0.8);
  await page.getByTestId('settings-invert-y').check();
  await page.getByTestId('settings-reduced-motion').check();
  await setRange(page, 'settings-shake-intensity', 0.4);
  await setRange(page, 'settings-hit-stop-scale', 0.5);
  await capture(page, '09-settings-panel');

  const persisted = await page.evaluate(() => ({
    settings: JSON.parse(localStorage.getItem('battlebit.game.settings.v1') ?? '{}'),
    htmlReducedMotion: document.documentElement.getAttribute('data-reduced-motion'),
  }));
  summary.settings.afterChange = {
    fov: persisted.settings.fov,
    sensitivity: persisted.settings.sensitivity,
    adsSensitivity: persisted.settings.adsSensitivity,
    invertY: persisted.settings.invertY,
    reducedMotion: persisted.settings.reducedMotion,
    shakeIntensity: persisted.settings.shakeIntensity,
    hitStopScale: persisted.settings.hitStopScale,
    htmlReducedMotion: persisted.htmlReducedMotion,
  };

  // -------------------------------------------------------------- rebinding
  await page.getByTestId('binding-reload').click();
  await page.getByTestId('binding-reload').waitFor({ state: 'visible' });
  await page.keyboard.press('KeyT');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="binding-reload"]')?.textContent?.trim() === 'T',
    undefined,
    { timeout: 5_000 },
  );
  summary.rebinding.reloadToT = {
    label: (await page.getByTestId('binding-reload').textContent())?.trim(),
    stored: await page.evaluate(
      () => JSON.parse(localStorage.getItem('battlebit.game.settings.v1') ?? '{}').bindings?.reload,
    ),
  };

  await page.getByTestId('binding-switchWeapon').click();
  await page.keyboard.press('KeyW');
  await page.getByTestId('binding-conflict').waitFor({ state: 'visible', timeout: 5_000 });
  summary.rebinding.conflictText = (await page.getByTestId('binding-conflict').textContent())?.trim();
  await page.getByTestId('binding-swap').click();
  summary.rebinding.afterSwap = {
    switchWeapon: (await page.getByTestId('binding-switchWeapon').textContent())?.trim(),
    moveForward: (await page.getByTestId('binding-moveForward').textContent())?.trim(),
  };

  // PTT：语音组默认 V/B，重绑定同步 voice settings，恢复默认同步恢复。
  await page.getByTestId('binding-voiceSpatial').click();
  await page.keyboard.press('KeyM');
  summary.rebinding.pttSpatial = {
    label: (await page.getByTestId('binding-voiceSpatial').textContent())?.trim(),
    voiceStorage: await page.evaluate(() =>
      JSON.parse(localStorage.getItem('battlebit.voice.settings.v1') ?? '{}'),
    ),
  };
  await page.getByTestId('binding-voiceSquad').click();
  await page.keyboard.press('KeyU');
  summary.rebinding.pttSquad = {
    label: (await page.getByTestId('binding-voiceSquad').textContent())?.trim(),
    voiceStorage: await page.evaluate(() =>
      JSON.parse(localStorage.getItem('battlebit.voice.settings.v1') ?? '{}'),
    ),
  };
  await page.getByTestId('binding-voiceSquad').scrollIntoViewIfNeeded();
  await capture(page, '09b-settings-bindings');
  await page.getByTestId('reset-bindings').click();
  summary.rebinding.afterReset = {
    reload: (await page.getByTestId('binding-reload').textContent())?.trim(),
    switchWeapon: (await page.getByTestId('binding-switchWeapon').textContent())?.trim(),
    moveForward: (await page.getByTestId('binding-moveForward').textContent())?.trim(),
    voiceSpatial: (await page.getByTestId('binding-voiceSpatial').textContent())?.trim(),
    voiceSquad: (await page.getByTestId('binding-voiceSquad').textContent())?.trim(),
    voiceStorage: await page.evaluate(() =>
      JSON.parse(localStorage.getItem('battlebit.voice.settings.v1') ?? '{}'),
    ),
  };
  // 保留 reload=T 用于进局后真实按键生效验证。
  await page.getByTestId('binding-reload').click();
  await page.keyboard.press('KeyT');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="binding-reload"]')?.textContent?.trim() === 'T',
    undefined,
    { timeout: 5_000 },
  );
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-backdrop').waitFor({ state: 'hidden', timeout: 5_000 });

  // 刷新后持久化回显。
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="api-health"]')?.textContent?.trim() === '正常',
    undefined,
    { timeout: 30_000 },
  );
  if (!(await page.getByTestId('profile-nickname').isVisible().catch(() => false))) {
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(password);
    await page.getByTestId('auth-submit').click();
  }
  await page.waitForFunction(
    (expected) => document.querySelector('[data-testid="profile-nickname"]')?.textContent?.trim() === expected,
    nickname,
    { timeout: 30_000 },
  );
  await waitWorldReady(page);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-game').click();
  await page.getByTestId('settings-game-panel').waitFor({ state: 'visible' });
  summary.settings.afterReload = {
    fov: await page.getByTestId('settings-fov').inputValue(),
    sensitivity: await page.getByTestId('settings-sensitivity').inputValue(),
    adsSensitivity: await page.getByTestId('settings-ads-sensitivity').inputValue(),
    invertY: await page.getByTestId('settings-invert-y').isChecked(),
    reducedMotion: await page.getByTestId('settings-reduced-motion').isChecked(),
    shakeIntensity: await page.getByTestId('settings-shake-intensity').inputValue(),
    hitStopScale: await page.getByTestId('settings-hit-stop-scale').inputValue(),
    reloadBinding: (await page.getByTestId('binding-reload').textContent())?.trim(),
    htmlReducedMotion: await page.locator('html').getAttribute('data-reduced-motion'),
  };
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-backdrop').waitFor({ state: 'hidden', timeout: 5_000 });

  // ---------------------------------------------------- quick join + camera
  await page.getByTestId('net-connect').click();
  await page.getByTestId('battle-hud').waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="net-status"]')?.textContent?.trim() === 'connected',
    undefined,
    { timeout: 30_000 },
  );
  await waitWorldReady(page, 'saltline-2km');
  await waitFirstPerson(page);
  await waitInGame(page);
  if (await page.getByTestId('onboarding-card').isVisible().catch(() => false)) {
    await page.getByTestId('onboarding-skip').click().catch(() => {});
  }
  await page.waitForFunction(
    () => (window.__worldDebug?.getCameraFeelDebug?.()?.horizontalFov ?? 0) > 103,
    undefined,
    { timeout: 20_000 },
  );
  await settleFrames(page, 3);
  summary.camera.initial = await page.evaluate(() => {
    const d = window.__worldDebug;
    return {
      mapId: d.mapId,
      firstPerson: d.getFirstPerson(),
      weaponId: d.getWeaponId(),
      camera: d.getCameraFeelDebug(),
      weaponAnimation: d.getWeaponAnimation(),
      battery: null,
    };
  });
  summary.hudLayout.hip = await measureHud(page);
  await capture(page, '01-hip');

  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas missing');
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  await page.mouse.move(cx, cy);

  // ------------------------------------------------------- pointer lock / Esc
  await page.mouse.click(cx, cy);
  await page.waitForTimeout(600);
  const realPointerLocked = await page.evaluate(() => document.pointerLockElement instanceof HTMLCanvasElement);
  summary.pointerLock.realHeadlessLock = realPointerLocked;
  if (realPointerLocked) {
    const hintRealLocked = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="pointer-lock-hint"]');
      return { locked: el?.getAttribute('data-locked'), text: el?.textContent?.trim() };
    });
    await page.keyboard.down('w');
    await page.waitForFunction(
      () => (window.__netDebug?.getDebug?.()?.input?.lastMoveZ ?? 0) < 0,
      undefined,
      { timeout: 5_000 },
    );
    const heldRealMoveZ = (await readNet(page)).input.lastMoveZ;
    await page.evaluate(() => document.exitPointerLock?.());
    await page.waitForFunction(
      () => document.pointerLockElement === null,
      undefined,
      { timeout: 5_000 },
    );
    await page.keyboard.up('w');
    await page.waitForTimeout(200);
    const afterRealRelease = await readNet(page);
    summary.pointerLock.realRelease = {
      hintWhileLocked: hintRealLocked,
      heldMoveZ: heldRealMoveZ,
      pointerLocked: afterRealRelease.input.pointerLocked,
      lastMoveZ: afterRealRelease.input.lastMoveZ,
      lastButtons: afterRealRelease.input.lastButtons,
      hintAfterRelease: await page.evaluate(() => {
        const el = document.querySelector('[data-testid="pointer-lock-hint"]');
        return { locked: el?.getAttribute('data-locked'), text: el?.textContent?.trim() };
      }),
    };
  }
  // 模拟指针锁（headless 通常无法真实锁定）：验证提示切换、粘键释放与 look 输入。
  await page.evaluate(() => {
    window.__feelAcceptanceCanvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => window.__feelAcceptanceCanvas ?? null,
    });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForFunction(() => window.__netDebug?.getDebug?.()?.input?.pointerLocked === true, undefined, { timeout: 5_000 });
  summary.pointerLock.hintLocked = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="pointer-lock-hint"]');
    return { locked: el?.getAttribute('data-locked'), text: el?.textContent?.trim() };
  });
  await page.keyboard.down('w');
  await page.waitForFunction(
    () => (window.__netDebug?.getDebug?.()?.input?.lastMoveZ ?? 0) < 0,
    undefined,
    { timeout: 5_000 },
  );
  const heldMoveZ = (await readNet(page)).input.lastMoveZ;
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => null,
    });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.keyboard.up('w');
  await page.waitForTimeout(200);
  const releasedNet = await readNet(page);
  summary.pointerLock.loss = {
    heldMoveZ,
    pointerLocked: releasedNet.input.pointerLocked,
    lastMoveZ: releasedNet.input.lastMoveZ,
    lastButtons: releasedNet.input.lastButtons,
    hint: await page.evaluate(() => {
      const el = document.querySelector('[data-testid="pointer-lock-hint"]');
      return { locked: el?.getAttribute('data-locked'), text: el?.textContent?.trim() };
    }),
  };
  // 重新模拟锁定并用于 look 敏感度测试。
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => window.__feelAcceptanceCanvas ?? null,
    });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForFunction(() => window.__netDebug?.getDebug?.()?.input?.pointerLocked === true, undefined, { timeout: 5_000 });

  // --------------------------------------------------------- look / ADS ratio
  const pose = () => page.evaluate(() => {
    const session = window.__netDebug?.session;
    const p = session?.getLocalPose?.();
    return p ? { yaw: p.yaw, pitch: p.pitch, aiming: p.aiming } : null;
  });
  await page.evaluate(() => {
    window.__feelAcceptanceMoveLog = [];
    window.addEventListener('mousemove', (e) => {
      if (e.movementX !== 0 || e.movementY !== 0) {
        window.__feelAcceptanceMoveLog.push({ dx: e.movementX, dy: e.movementY, source: 'dom' });
      }
    });
  });
  const aspect = viewport.width / viewport.height;
  const ratio105 = expectedAdsRatio(105, aspect, 0.7);
  const expectedHipRadPerPx = 0.0022 * 1.5;
  const expectedAdsRadPerPx = expectedHipRadPerPx * ratio105 * 0.8;

  // 真实鼠标移动（模拟锁定下派发 mousemove/movementX）；若浏览器不给 movementX 则回退合成事件。
  let lookMethod = 'real-mouse';
  let hipMeasure;
  {
    // 先把鼠标移到起点（此段位移不计入测量），再测 500→700。
    await page.mouse.move(500, 360);
    await page.waitForTimeout(120);
    const before = await pose();
    await page.evaluate(() => { window.__feelAcceptanceMoveLog = []; });
    await page.mouse.move(700, 360, { steps: 1 });
    await page.waitForTimeout(250);
    const after = await pose();
    const log = await page.evaluate(() => window.__feelAcceptanceMoveLog ?? []);
    const dx = log.reduce((sum, item) => sum + item.dx, 0);
    const deltaYaw = after.yaw - before.yaw;
    if (Math.abs(dx) > 1 && Math.abs(deltaYaw) > 1e-4) {
      hipMeasure = { dx, dy: 0, deltaYaw, deltaPitch: after.pitch - before.pitch, method: lookMethod };
    } else {
      lookMethod = 'synthetic-mousemove';
      const b2 = await pose();
      await simulateMouseMove(page, 200, 0);
      await page.waitForTimeout(200);
      const a2 = await pose();
      hipMeasure = { dx: 200, dy: 0, deltaYaw: a2.yaw - b2.yaw, deltaPitch: a2.pitch - b2.pitch, method: lookMethod };
    }
  }
  const hipRadPerPx = Math.abs(hipMeasure.deltaYaw) / Math.abs(hipMeasure.dx);

  // ADS 画面与 FOV
  const hipGap = Number(await page.getByTestId('hud-crosshair').getAttribute('data-gap'));
  await page.mouse.down({ button: 'right' });
  await page.waitForFunction(
    () => (window.__worldDebug?.getWeaponFeelDebug?.()?.adsBlend ?? 0) > 0.9,
    undefined,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(250);
  await settleFrames(page, 2);
  const adsCamera = await page.evaluate(() => window.__worldDebug.getCameraFeelDebug());
  const adsGap = Number(await page.getByTestId('hud-crosshair').getAttribute('data-gap'));
  await capture(page, '03-ads');
  let adsMeasure;
  {
    // 鼠标当前在 700：反向移动到 500 测 ADS 灵敏度（dx=-200）。
    const adsBefore = await pose();
    await page.evaluate(() => { window.__feelAcceptanceMoveLog = []; });
    await page.mouse.move(500, 360, { steps: 1 });
    await page.waitForTimeout(250);
    const adsAfter = await pose();
    const log = await page.evaluate(() => window.__feelAcceptanceMoveLog ?? []);
    const dx = log.reduce((sum, item) => sum + item.dx, 0);
    let deltaYaw = adsAfter.yaw - adsBefore.yaw;
    let measuredDx = dx;
    let method = 'real-mouse';
    if (Math.abs(dx) <= 1 || Math.abs(deltaYaw) <= 1e-5) {
      method = 'synthetic-mousemove';
      const b2 = await pose();
      await simulateMouseMove(page, 200, 0);
      await page.waitForTimeout(200);
      const a2 = await pose();
      deltaYaw = a2.yaw - b2.yaw;
      measuredDx = 200;
    }
    adsMeasure = {
      dx: measuredDx,
      method,
      deltaYaw,
      adsBlend: await page.evaluate(() => window.__worldDebug.getWeaponFeelDebug()?.adsBlend ?? null),
      cameraHorizontalFov: adsCamera.horizontalFov,
      expectedAdsHorizontalFov: (() => {
        const hipVertical = 2 * Math.atan(Math.tan((105 * Math.PI) / 360) / aspect);
        const adsVertical = hipVertical * 0.7;
        return (2 * Math.atan(Math.tan(adsVertical / 2) * aspect) * 180) / Math.PI;
      })(),
      hipCrosshairGap: hipGap,
      adsCrosshairGap: adsGap,
    };
  }
  await page.mouse.up({ button: 'right' });
  await page.waitForFunction(
    () => (window.__worldDebug?.getWeaponFeelDebug?.()?.adsBlend ?? 1) < 0.1,
    undefined,
    { timeout: 15_000 },
  );

  // Y 轴反转（invertY=true）：真实鼠标 dy=80 应使 pitch 增加。
  const pitchBefore = await pose();
  await page.evaluate(() => { window.__feelAcceptanceMoveLog = []; });
  await page.mouse.move(500, 440, { steps: 1 });
  await page.waitForTimeout(250);
  const pitchAfter = await pose();
  const verticalLog = await page.evaluate(() => window.__feelAcceptanceMoveLog ?? []);
  const dyObserved = verticalLog.reduce((sum, item) => sum + item.dy, 0);
  const adsRadPerPx = Math.abs(adsMeasure.deltaYaw) / Math.abs(adsMeasure.dx);
  summary.ads = {
    lookMethod: hipMeasure.method ?? lookMethod,
    adsLookMethod: adsMeasure.method,
    hip: {
      dx: hipMeasure.dx,
      deltaYaw: hipMeasure.deltaYaw,
      measuredRadPerPx: hipRadPerPx,
      expectedRadPerPx: expectedHipRadPerPx,
      errorPct: ((hipRadPerPx / expectedHipRadPerPx - 1) * 100),
    },
    ads: {
      dx: adsMeasure.dx,
      deltaYaw: adsMeasure.deltaYaw,
      measuredRadPerPx: adsRadPerPx,
      expectedRadPerPx: expectedAdsRadPerPx,
      errorPct: ((adsRadPerPx / expectedAdsRadPerPx - 1) * 100),
      expectedRatio105: ratio105,
      expectedRatioWithAdsMultiplier: ratio105 * 0.8,
      measuredRatio: adsRadPerPx / hipRadPerPx,
      cameraHorizontalFov: adsMeasure.cameraHorizontalFov,
      expectedAdsFov: adsMeasure.expectedAdsHorizontalFov,
      hipCrosshairGap: adsMeasure.hipCrosshairGap,
      adsCrosshairGap: adsMeasure.adsCrosshairGap,
      adsBlend: adsMeasure.adsBlend,
    },
    invertY: {
      dy: dyObserved,
      deltaPitch: pitchAfter.pitch - pitchBefore.pitch,
      expectedDeltaPitch: dyObserved * expectedHipRadPerPx,
    },
  };
  summary.ads.ok =
    Math.abs(summary.ads.hip.errorPct) < 8 &&
    Math.abs(summary.ads.ads.errorPct) < 8 &&
    Math.abs(summary.ads.ads.cameraHorizontalFov - summary.ads.ads.expectedAdsFov) < 1.5 &&
    summary.ads.ads.adsCrosshairGap < summary.ads.ads.hipCrosshairGap &&
    summary.ads.invertY.deltaPitch > 0 &&
    Math.abs(summary.ads.invertY.deltaPitch - summary.ads.invertY.expectedDeltaPitch) < 0.05;

  // ------------------------------------------------------------------- fire
  const fireBefore = await page.evaluate(() => ({
    ammo: window.__netDebug.getDebug().combat.hud.ammo,
    feel: window.__worldDebug.getWeaponFeelDebug(),
    animation: window.__worldDebug.getWeaponAnimation(),
  }));
  await page.mouse.down({ button: 'left' });
  try {
    await page.waitForFunction(
      (start) => (window.__worldDebug.getWeaponFeelDebug()?.totalShots ?? 0) > start + 1,
      fireBefore.feel.totalShots,
      { timeout: 15_000 },
    );
    const firing = await page.evaluate(() => ({
      feel: window.__worldDebug.getWeaponFeelDebug(),
      animation: window.__worldDebug.getWeaponAnimation(),
      ammo: window.__netDebug.getDebug().combat.hud.ammo,
      crosshairGap: Number(document.querySelector('[data-testid="hud-crosshair"]')?.getAttribute('data-gap') ?? 0),
      hitStop: window.__worldDebug.getCombatFeedbackDebug(),
    }));
    await capture(page, '02-fire-hip');
    summary.fire = {
      before: fireBefore,
      firing,
      ammoConsumed: fireBefore.ammo - firing.ammo,
    };
  } finally {
    await page.mouse.up({ button: 'left' });
  }
  // 停火后后坐/连发序号复位（SwiftShader 低帧放宽等待）。
  await page.waitForFunction(
    () => (window.__worldDebug.getWeaponFeelDebug()?.shotIndex ?? -1) === 0,
    undefined,
    { timeout: 45_000, polling: 500 },
  ).then(() => { summary.fire.recoilRecovered = true; }).catch(() => { summary.fire.recoilRecovered = false; });
  summary.fire.afterRecover = await page.evaluate(() => window.__worldDebug.getWeaponFeelDebug());
  summary.fire.ok =
    summary.fire.firing.feel.totalShots > 1 &&
    summary.fire.firing.feel.shotIndex > 0 &&
    summary.fire.firing.feel.aimOffsetPitch > 0 &&
    summary.fire.firing.feel.spreadRad > 0.012 &&
    summary.fire.ammoConsumed > 0 &&
    summary.fire.recoilRecovered === true;

  // --------------------------------------------------------- reload rebind T
  const ammoBeforeReload = (await readNet(page)).combat.hud.ammo;
  await page.keyboard.press('KeyR'); // 旧键已解绑：不应触发换弹
  await page.waitForTimeout(700);
  const afterOldKey = await readNet(page);
  await page.keyboard.press('KeyT'); // 新绑定：触发换弹
  await page.waitForFunction(
    () => window.__netDebug?.getDebug?.()?.combat?.hud?.reloading === true,
    undefined,
    { timeout: 15_000 },
  );
  const reloadTriggerState = await page.evaluate(() => ({
    reloading: window.__netDebug.getDebug().combat.hud.reloading,
    hudReloading: Boolean(document.querySelector('[data-testid="hud-reload"]')),
  }));
  await page.waitForFunction(
    () => (window.__worldDebug.getWeaponAnimation()?.reloadBlend ?? 0) > 0.05,
    undefined,
    { timeout: 20_000 },
  );
  await capture(page, '04-reload');
  summary.reload = {
    ammoBeforeReload,
    oldKeyTriggered: Boolean(afterOldKey.combat.hud.reloading),
    newKeyTriggered: reloadTriggerState.reloading,
    hudReloadingAtTrigger: reloadTriggerState.hudReloading,
    animation: await page.evaluate(() => window.__worldDebug.getWeaponAnimation()),
    hudReloadingAtCapture: await page.getByTestId('hud-reload').isVisible().catch(() => false),
  };
  await page.waitForFunction(
    () => window.__netDebug?.getDebug?.()?.combat?.hud?.reloading === false,
    undefined,
    { timeout: 60_000, polling: 500 },
  );
  summary.reload.ok = summary.reload.oldKeyTriggered === false && summary.reload.newKeyTriggered === true;

  // ----------------------------------------------------- switch Q + Digit1/2
  const weaponBeforeQ = await page.evaluate(() => ({
    numericId: window.__netDebug.getDebug().combat.hud.weaponNumericId,
    modelId: window.__worldDebug.getModelInfo().weaponId,
    switchCount: window.__worldDebug.getWeaponAnimation().switchCount,
  }));
  await page.keyboard.press('KeyQ');
  await page.waitForFunction(
    (before) => window.__netDebug?.getDebug?.()?.combat?.hud?.weaponNumericId !== before,
    weaponBeforeQ.numericId,
    { timeout: 20_000 },
  );
  await page.waitForFunction(
    () => window.__netDebug?.getDebug?.()?.combat?.hud?.switching === false,
    undefined,
    { timeout: 15_000 },
  ).catch(() => {});
  await settleFrames(page, 2);
  const afterQ = await page.evaluate(() => ({
    numericId: window.__netDebug.getDebug().combat.hud.weaponNumericId,
    modelId: window.__worldDebug.getModelInfo().weaponId,
    hudName: document.querySelector('[data-testid="hud-weapon-name"]')?.textContent?.trim() ?? '',
    switchCount: window.__worldDebug.getWeaponAnimation().switchCount,
    animation: window.__worldDebug.getWeaponAnimation(),
  }));
  await capture(page, '05-switch');
  // 真实数字键切回主武器，再切副武器，确认槽位键有效。
  await page.keyboard.press('Digit1');
  await page.waitForFunction(
    (id) => window.__netDebug?.getDebug?.()?.combat?.hud?.weaponNumericId === id,
    weaponBeforeQ.numericId,
    { timeout: 20_000 },
  );
  const afterSlot1 = await page.evaluate(() => ({
    numericId: window.__netDebug.getDebug().combat.hud.weaponNumericId,
    modelId: window.__worldDebug.getModelInfo().weaponId,
    hudName: document.querySelector('[data-testid="hud-weapon-name"]')?.textContent?.trim() ?? '',
  }));
  await page.waitForFunction(
    () => window.__netDebug?.getDebug?.()?.combat?.hud?.switching === false,
    undefined,
    { timeout: 15_000 },
  ).catch(() => {});
  await page.waitForTimeout(400);
  await page.keyboard.press('Digit2');
  await page.waitForFunction(
    (id) => window.__netDebug?.getDebug?.()?.combat?.hud?.weaponNumericId === id,
    afterQ.numericId,
    { timeout: 20_000 },
  );
  const afterSlot2 = await page.evaluate(() => ({
    numericId: window.__netDebug.getDebug().combat.hud.weaponNumericId,
    modelId: window.__worldDebug.getModelInfo().weaponId,
    hudName: document.querySelector('[data-testid="hud-weapon-name"]')?.textContent?.trim() ?? '',
  }));
  await page.waitForFunction(
    () => window.__netDebug?.getDebug?.()?.combat?.hud?.switching === false,
    undefined,
    { timeout: 15_000 },
  ).catch(() => {});
  await page.waitForTimeout(400);
  await page.keyboard.press('Digit1');
  await page.waitForFunction(
    (id) => window.__netDebug?.getDebug?.()?.combat?.hud?.weaponNumericId === id,
    weaponBeforeQ.numericId,
    { timeout: 20_000 },
  );
  const afterSlot1Back = await page.evaluate(() => ({
    numericId: window.__netDebug.getDebug().combat.hud.weaponNumericId,
    modelId: window.__worldDebug.getModelInfo().weaponId,
  }));
  summary.switch = {
    before: weaponBeforeQ,
    afterQ,
    afterSlot1,
    afterSlot2,
    afterSlot1Back,
    ok:
      afterQ.numericId !== weaponBeforeQ.numericId &&
      afterQ.switchCount > weaponBeforeQ.switchCount &&
      afterSlot1.numericId === weaponBeforeQ.numericId &&
      afterSlot2.numericId === afterQ.numericId &&
      afterSlot1Back.numericId === weaponBeforeQ.numericId,
  };

  // -------------------------------------------------------------- feedback
  const damage = await page.evaluate(() =>
    window.__worldDebug.triggerCombatFeedback('damage', { angleDeg: 90 }),
  );
  await page.getByTestId('hud-damage-arc').waitFor({ state: 'visible', timeout: 5_000 });
  await page.getByTestId('hud-damage-vignette').waitFor({ state: 'visible', timeout: 5_000 });
  const damageVignetteVisible = await page.getByTestId('hud-damage-vignette').isVisible();
  summary.hudLayout.damage = await measureHud(page);
  summary.hudLayout.damage.arcAngle = await page.getByTestId('hud-damage-arc').getAttribute('data-angle');
  await capture(page, '06-damage-direction');
  // 等受击红弧过期后再截击杀反馈帧，避免旧红弧混入证据图。
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="hud-damage-arc"]'),
    undefined,
    { timeout: 10_000 },
  );

  const kill = await page.evaluate(() =>
    window.__worldDebug.triggerCombatFeedback('kill', { headshot: true }),
  );
  summary.feedback.kill = {
    hitStopRemaining: kill?.hitStopRemaining ?? null,
    timeScale: kill?.timeScale ?? null,
    expected: 0.08 * 0.5 * 0.25,
    hitStopScaleSetting: 0.5,
    reducedMotion: true,
  };
  await capture(page, '07-kill-hitstop');
  await page.waitForFunction(
    () => (window.__worldDebug.getCombatFeedbackDebug()?.timeScale ?? 1) === 1,
    undefined,
    { timeout: 5_000 },
  );

  // SwiftShader 下帧间隔较长，抖动默认 9/s 可能在下一渲染帧前衰减到 0；
  // 仅截图/采样瞬间临时放慢衰减（默认值由单测与还原后断言保证）。
  await page.evaluate(() => window.__worldDebug.applyCombatFeedbackConfig({ shake: { decayRate: 0.2 } }));
  const explosion = await page.evaluate(() =>
    window.__worldDebug.triggerCombatFeedback('explosion', { distance: 2 }),
  );
  await page.waitForFunction(
    () => {
      const shake = window.__worldDebug.getCameraFeelDebug()?.shake;
      return Boolean(shake && (Math.abs(shake.pitch) + Math.abs(shake.x) > 1e-6));
    },
    undefined,
    { timeout: 3_000 },
  );
  const explosionCamera = await page.evaluate(() => ({
    camera: window.__worldDebug.getCameraFeelDebug(),
    feedback: window.__worldDebug.getCombatFeedbackDebug(),
  }));
  summary.feedback.explosion = {
    hitStopRemaining: explosion?.hitStopRemaining ?? null,
    expectedHitStop: 0.14 * 0.5 * 0.25,
    shakePitch: explosion?.shake?.pitch ?? null,
    cameraShake: explosionCamera.camera.shake,
    feedbackShake: explosionCamera.feedback?.shake ?? null,
    shakeIntensity: explosionCamera.camera.shakeIntensity,
    reducedMotion: explosionCamera.camera.reducedMotion,
    note: 'decayRate temporarily slowed to 0.2/s for SwiftShader still capture; restored below; defaults asserted by unit tests',
  };
  await capture(page, '08-explosion');
  await page.evaluate(() => {
    window.__worldDebug.applyCombatFeedbackConfig({ shake: { decayRate: 9 } });
    // 清理残留外部抖动，避免影响后续测点。
    window.__worldDebug.clearCameraShake?.();
  });
  await page.waitForFunction(
    () => (window.__worldDebug.getCombatFeedbackDebug()?.timeScale ?? 1) === 1,
    undefined,
    { timeout: 5_000 },
  );
  await page.waitForTimeout(200);
  summary.feedback.damage = {
    arcAngle: summary.hudLayout.damage.arcAngle,
    flashRemaining: damage?.flashRemaining ?? null,
    damageDirection: damage?.damageDirection ?? null,
    vignetteVisible: damageVignetteVisible,
    arcPointerEvents: summary.hudLayout.damage.arcPointerEvents,
    vignettePointerEvents: summary.hudLayout.damage.vignettePointerEvents,
  };
  summary.feedback.ok =
    summary.feedback.damage.arcAngle === '90' &&
    (summary.feedback.damage.flashRemaining ?? 0) > 0 &&
    summary.feedback.damage.vignetteVisible === true &&
    summary.feedback.damage.arcPointerEvents === 'none' &&
    summary.feedback.damage.vignettePointerEvents === 'none' &&
    summary.feedback.kill.hitStopRemaining > 0 &&
    summary.feedback.kill.hitStopRemaining <= 0.08 &&
    Math.abs(summary.feedback.kill.hitStopRemaining - 0.01) < 0.002 &&
    summary.feedback.kill.timeScale === 0 &&
    summary.feedback.explosion.hitStopRemaining > 0 &&
    Math.abs(summary.feedback.explosion.hitStopRemaining - 0.0175) < 0.003 &&
    (Math.abs(explosionCamera.camera.shake.pitch) + Math.abs(explosionCamera.camera.shake.x)) > 0 &&
    explosionCamera.camera.shakeIntensity === 0.4 &&
    explosionCamera.camera.reducedMotion === true;

  // 释放模拟指针锁，避免影响后面的点击/菜单。
  await page.evaluate(() => {
    try { delete document.pointerLockElement; } catch {}
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(200);

  // ------------------------------------------------------- focus isolation
  const snapshot = async () => {
    const net = await readNet(page);
    return {
      pos: net.displayedPos,
      ammo: net.combat.hud.ammo,
      weaponNumericId: net.combat.hud.weaponNumericId,
      reloading: net.combat.hud.reloading,
      inputBlocked: net.input?.inputBlocked ?? null,
      lastMoveX: net.input?.lastMoveX ?? null,
      lastMoveZ: net.input?.lastMoveZ ?? null,
    };
  };
  const posDelta = (a, b) =>
    a && b ? Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) : Infinity;

  // 游戏菜单打开时冻结输入
  const menuBefore = await snapshot();
  await page.getByTestId('game-menu-button').click();
  await page.getByTestId('game-menu').waitFor({ state: 'visible', timeout: 5_000 });
  const menuOpenSnap = await snapshot();
  await page.keyboard.down('w');
  await page.waitForTimeout(250);
  await page.keyboard.press('KeyR');
  await page.keyboard.press('KeyQ');
  await page.keyboard.up('w');
  await page.waitForTimeout(250);
  const menuAfter = await snapshot();
  await page.getByTestId('game-menu-close').click();
  await page.getByTestId('game-menu').waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForTimeout(150);
  const menuClosedSnap = await snapshot();
  summary.focusIsolation.menu = {
    inputBlockedWhileOpen: menuOpenSnap.inputBlocked,
    inputBlockedAfterClose: menuClosedSnap.inputBlocked,
    posDelta: posDelta(menuBefore.pos, menuAfter.pos),
    ammoDelta: menuBefore.ammo - menuAfter.ammo,
    weaponChanged: menuBefore.weaponNumericId !== menuAfter.weaponNumericId,
    reloadTriggered: menuAfter.reloading,
    lastMoveZ: menuAfter.lastMoveZ,
  };

  // 设置弹窗打开时冻结输入
  const settingsBefore = await snapshot();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-modal').waitFor({ state: 'visible', timeout: 5_000 });
  const settingsOpenSnap = await snapshot();
  await page.keyboard.down('w');
  await page.waitForTimeout(250);
  await page.keyboard.press('KeyR');
  await page.keyboard.press('KeyQ');
  await page.keyboard.up('w');
  await page.waitForTimeout(250);
  const settingsAfter = await snapshot();
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-backdrop').waitFor({ state: 'hidden', timeout: 5_000 });
  summary.focusIsolation.settings = {
    inputBlockedWhileOpen: settingsOpenSnap.inputBlocked,
    posDelta: posDelta(settingsBefore.pos, settingsAfter.pos),
    ammoDelta: settingsBefore.ammo - settingsAfter.ammo,
    weaponChanged: settingsBefore.weaponNumericId !== settingsAfter.weaponNumericId,
    reloadTriggered: settingsAfter.reloading,
    lastMoveZ: settingsAfter.lastMoveZ,
  };

  // 聊天输入框聚焦时键盘不触发游戏动作
  const chatBefore = await snapshot();
  await page.getByTestId('chat-input').click();
  await page.getByTestId('chat-input').fill('');
  await page.keyboard.type('rwq12', { delay: 30 });
  await page.waitForTimeout(300);
  const chatAfter = await snapshot();
  const chatValue = await page.getByTestId('chat-input').inputValue();
  summary.focusIsolation.chat = {
    value: chatValue,
    posDelta: posDelta(chatBefore.pos, chatAfter.pos),
    ammoDelta: chatBefore.ammo - chatAfter.ammo,
    weaponChanged: chatBefore.weaponNumericId !== chatAfter.weaponNumericId,
    reloadTriggered: chatAfter.reloading,
    lastMoveZ: chatAfter.lastMoveZ,
  };
  // blur 聊天输入框（点击顶栏非交互文本）
  await page.getByTestId('join-joined').click();
  await page.waitForTimeout(150);
  summary.focusIsolation.ok =
    summary.focusIsolation.menu.inputBlockedWhileOpen === true &&
    summary.focusIsolation.menu.inputBlockedAfterClose === false &&
    summary.focusIsolation.menu.posDelta < 0.1 &&
    summary.focusIsolation.menu.ammoDelta === 0 &&
    summary.focusIsolation.menu.weaponChanged === false &&
    summary.focusIsolation.menu.reloadTriggered === false &&
    summary.focusIsolation.settings.inputBlockedWhileOpen === true &&
    summary.focusIsolation.settings.posDelta < 0.1 &&
    summary.focusIsolation.settings.ammoDelta === 0 &&
    summary.focusIsolation.settings.weaponChanged === false &&
    summary.focusIsolation.settings.reloadTriggered === false &&
    summary.focusIsolation.chat.value === 'rwq12' &&
    summary.focusIsolation.chat.posDelta < 0.1 &&
    summary.focusIsolation.chat.ammoDelta === 0 &&
    summary.focusIsolation.chat.weaponChanged === false &&
    summary.focusIsolation.chat.reloadTriggered === false;

  // Esc 开关游戏菜单 + 提示语义
  await page.keyboard.press('Escape');
  await page.getByTestId('game-menu').waitFor({ state: 'visible', timeout: 5_000 });
  const escOpened = await page.getByTestId('game-menu').isVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId('game-menu').waitFor({ state: 'hidden', timeout: 5_000 });
  const escClosed = !(await page.getByTestId('game-menu').isVisible().catch(() => false));
  summary.pointerLock.escape = {
    menuOpened: escOpened,
    menuClosedByEsc: escClosed,
    hintText: (await page.getByTestId('pointer-lock-hint').textContent())?.trim(),
    note: 'Real pointer lock was attempted via a real canvas click (see realHeadlessLock/realRelease); release was additionally verified through pointerlockchange. Real desktop Esc + OS pointer-lock behavior still needs hardware sign-off.',
  };
  summary.pointerLock.simulated =
    summary.pointerLock.hintLocked.locked === 'true' &&
    summary.pointerLock.hintLocked.text?.includes('按 Esc 释放鼠标') &&
    summary.pointerLock.loss.pointerLocked === false &&
    summary.pointerLock.loss.lastMoveZ === 0 &&
    summary.pointerLock.loss.lastButtons === 0 &&
    summary.pointerLock.loss.hint.locked === 'false';
  const realReleaseOk =
    summary.pointerLock.realHeadlessLock !== true ||
    (summary.pointerLock.realRelease?.hintWhileLocked?.locked === 'true' &&
      summary.pointerLock.realRelease?.pointerLocked === false &&
      summary.pointerLock.realRelease?.lastMoveZ === 0 &&
      summary.pointerLock.realRelease?.lastButtons === 0 &&
      summary.pointerLock.realRelease?.hintAfterRelease?.locked === 'false');
  summary.pointerLock.ok =
    summary.pointerLock.simulated === true && realReleaseOk && escOpened === true && escClosed === true;

  summary.hudLayout.final = await measureHud(page);
  summary.hudLayout.ok =
    summary.hudLayout.hip.centerHits.length === 0 &&
    summary.hudLayout.hip.overlaps.length === 0 &&
    summary.hudLayout.hip.overflow.length === 0 &&
    summary.hudLayout.hip.crossCenter.dx === 0 &&
    summary.hudLayout.hip.crossCenter.dy === 0 &&
    summary.hudLayout.damage.centerHits.length === 0 &&
    summary.hudLayout.final.centerHits.length === 0 &&
    summary.hudLayout.final.overlaps.length === 0;

  await context.close();
  summary.ok =
    summary.settings.afterChange.fov === 105 &&
    summary.settings.afterChange.reducedMotion === true &&
    summary.settings.afterChange.htmlReducedMotion === 'true' &&
    summary.settings.afterReload.fov === '105' &&
    summary.settings.afterReload.sensitivity === '1.5' &&
    summary.settings.afterReload.adsSensitivity === '0.8' &&
    summary.settings.afterReload.invertY === true &&
    summary.settings.afterReload.reducedMotion === true &&
    summary.settings.afterReload.shakeIntensity === '0.4' &&
    summary.settings.afterReload.hitStopScale === '0.5' &&
    summary.settings.afterReload.reloadBinding === 'T' &&
    summary.rebinding.reloadToT.label === 'T' &&
    summary.rebinding.reloadToT.stored === 'KeyT' &&
    summary.rebinding.conflictText?.includes('前进') &&
    summary.rebinding.afterSwap.switchWeapon === 'W' &&
    summary.rebinding.afterSwap.moveForward === 'Q' &&
    summary.rebinding.pttSpatial.label === 'M' &&
    summary.rebinding.pttSpatial.voiceStorage?.pttSpatialKey === 'KeyM' &&
    summary.rebinding.pttSquad.label === 'U' &&
    summary.rebinding.pttSquad.voiceStorage?.pttSquadKey === 'KeyU' &&
    summary.rebinding.afterReset.reload === 'R' &&
    summary.rebinding.afterReset.switchWeapon === 'Q' &&
    summary.rebinding.afterReset.moveForward === 'W' &&
    summary.rebinding.afterReset.voiceSpatial === 'V' &&
    summary.rebinding.afterReset.voiceSquad === 'B' &&
    summary.rebinding.afterReset.voiceStorage?.pttSpatialKey === 'KeyV' &&
    summary.rebinding.afterReset.voiceStorage?.pttSquadKey === 'KeyB' &&
    summary.camera.initial.camera.targetHorizontalFov === 105 &&
    summary.camera.initial.camera.reducedMotion === true &&
    summary.camera.initial.camera.shakeIntensity === 0.4 &&
    summary.ads.ok &&
    summary.fire.ok &&
    summary.reload.ok &&
    summary.switch.ok &&
    summary.feedback.ok &&
    summary.focusIsolation.ok &&
    summary.pointerLock.ok &&
    summary.hudLayout.ok;
} finally {
  await browser.close();
}

summary.errors = [
  ...summary.pageErrors,
  ...summary.consoleErrors,
  ...summary.failedRequests,
  ...summary.httpErrors,
];
writeFileSync(resolve(outDir, 'browser-acceptance.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(
  `feel-acceptance: ok=${summary.ok} shots=${summary.screenshots.length} errors=${summary.errors.length} ` +
    `adsOk=${summary.ads?.ok} fireOk=${summary.fire?.ok} reloadOk=${summary.reload?.ok} switchOk=${summary.switch?.ok} ` +
    `feedbackOk=${summary.feedback?.ok} focusOk=${summary.focusIsolation?.ok} pointerLockOk=${summary.pointerLock?.ok} hudOk=${summary.hudLayout?.ok}`,
);
if (summary.errors.length) console.log(summary.errors.join('\n'));
if (!summary.ok || summary.errors.length) process.exitCode = 1;
