import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';
const evidenceDir = process.env.UI_ACCEPTANCE_EVIDENCE_DIR
  ? resolve(process.cwd(), process.env.UI_ACCEPTANCE_EVIDENCE_DIR)
  : '';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

async function shot(page: Page, name: string) {
  if (!evidenceDir) return;
  mkdirSync(evidenceDir, { recursive: true });
  await page.screenshot({ path: resolve(evidenceDir, `${name}.jpg`), type: 'jpeg', quality: 70 });
}

async function waitWorldReady(page: Page, expectedMap?: string) {
  await page.waitForFunction(
    (map) => {
      const w = window as unknown as { __worldDebug?: { mapId: string; getStats: () => unknown } };
      return Boolean(
        w.__worldDebug &&
          w.__worldDebug.getStats() &&
          (!map || w.__worldDebug.mapId === map),
      );
    },
    expectedMap,
    { timeout: 60_000 },
  );
}

type DebugWindow = {
  __worldDebug?: {
    mapId?: string;
    getFirstPerson?: () => boolean;
  };
  __netDebug?: {
    getDebug: () => {
      mapId?: string;
      roomId: string;
      displayedPos: { x: number; y: number; z: number } | null;
      combat: { hud: { ammo: number; dead: boolean } };
    };
  };
};

async function readDebug(page: Page) {
  return page.evaluate(() => (window as unknown as DebugWindow).__netDebug?.getDebug() ?? null);
}

async function firstPerson(page: Page) {
  return page.evaluate(
    () => (window as unknown as DebugWindow).__worldDebug?.getFirstPerson?.() ?? false,
  );
}

async function registerUser(prefix: string, password: string) {
  const suffix = uniqueSuffix();
  const username = `${prefix}_${suffix}`;
  const nickname = `${prefix.toUpperCase()}_${suffix}`;
  const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  try {
    const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
    expect(created.status()).toBe(201);
  } finally {
    await api.dispose();
  }
  return { username, nickname };
}

async function loginThroughUi(page: Page, username: string, password: string, nickname: string) {
  await page.goto('/');
  await expect(page.getByTestId('api-health')).toHaveText('正常', { timeout: 20_000 });
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  // 真实鼠标点击登录按钮。
  await page.getByTestId('auth-submit').click();
  await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
}

async function watchErrors(page: Page) {
  const errors: string[] = [];
  const failedRequests: string[] = [];
  const httpErrors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('requestfailed', (req) => {
    const failure = req.failure()?.errorText ?? 'failed';
    if (failure.includes('ERR_ABORTED')) return;
    failedRequests.push(`${req.method()} ${req.url()} ${failure}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`);
  });
  return { errors, failedRequests, httpErrors };
}

async function measureCard(page: Page) {
  return page.evaluate(() => {
    const card = document.querySelector('[data-testid="onboarding-card"]') as HTMLElement | null;
    const r = card?.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const center = { x: vw / 2 - 70, y: vh / 2 - 70, right: vw / 2 + 70, bottom: vh / 2 + 70 };
    return {
      visible: Boolean(r && r.width > 0 && r.height > 0),
      coversCenter: r
        ? r.left < center.right && center.x < r.right && r.top < center.bottom && center.y < r.bottom
        : false,
      overflow: r ? r.left < 0 || r.top < 0 || r.right > vw + 1 || r.bottom > vh + 1 : false,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    };
  });
}

test.describe('UI acceptance (#159): first-time path, real mouse clicks, single session and debug controls', () => {
  test('debug is hidden by default, F3/?debug=1 toggles explicitly', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const password = 'Passw0rd123';
    const { username, nickname } = await registerUser('accdbg', password);
    await loginThroughUi(page, username, password, nickname);
    await waitWorldReady(page);

    await expect(page.getByTestId('world-debug')).toHaveCount(0);
    await expect(page.getByTestId('net-panel')).toBeHidden();

    await page.keyboard.press('F3');
    await expect(page.getByTestId('world-debug')).toBeVisible();
    await expect(page.getByTestId('net-panel')).toBeVisible();
    await page.keyboard.press('F3');
    await expect(page.getByTestId('world-debug')).toHaveCount(0);
    await expect(page.getByTestId('net-panel')).toBeHidden();

    await page.goto('/?debug=1');
    await expect(page.getByTestId('api-health')).toHaveText('正常', { timeout: 20_000 });
    await waitWorldReady(page);
    await expect(page.getByTestId('world-debug')).toBeVisible();
    await expect(page.getByTestId('net-panel')).toBeVisible();
  });

  test('first-time player real-mouse journey across lobby, room, HUD, settings, chat, menu, leave, server join and training', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const password = 'Passw0rd123';
    const { username, nickname } = await registerUser('accpath', password);
    const watch = await watchErrors(page);
    const wsUrls: string[] = [];
    page.on('websocket', (ws) => {
      if (ws.url().endsWith('/ws')) wsUrls.push(ws.url());
    });

    await loginThroughUi(page, username, password, nickname);
    await waitWorldReady(page);

    // 大厅信息架构：首屏开始游戏/训练场/服务器列表/配装；无开发者/过时文案。
    await expect(page.getByTestId('start-game')).toBeVisible();
    await expect(page.getByTestId('net-connect')).toBeVisible();
    await expect(page.getByTestId('net-connect')).toHaveCount(1);
    await expect(page.getByTestId('training-enter')).toBeVisible();
    await expect(page.getByTestId('servers-panel')).toBeVisible();
    await expect(page.getByTestId('lobby-loadout-summary')).toBeVisible();
    await page.getByTestId('lobby-loadout-open').click();
    await expect(page.getByTestId('loadout-panel')).toBeVisible();
    const lobbyText = await page.getByTestId('lobby-panel').innerText();
    expect(lobbyText).not.toContain('后续里程碑接入');
    expect(lobbyText).not.toMatch(/T8|T12|T15|T28/);
    expect(lobbyText).not.toContain('占位实体');
    expect(lobbyText).not.toContain('队伍队长');
    await page.getByTestId('loadout-modal-close').click();
    await expect(page.getByTestId('loadout-modal')).toHaveCount(0);
    await expect(page.getByTestId('world-debug')).toHaveCount(0);
    await expect(page.getByTestId('net-panel')).toBeHidden();
    await shot(page, 'accept-01-lobby');

    // 设置弹窗标签与 Esc 关闭。
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await expect(page.getByTestId('account-settings')).toBeVisible();
    await page.getByTestId('settings-tab-game').click();
    await expect(page.getByTestId('settings-game-panel')).toBeVisible();
    await shot(page, 'accept-02-settings');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();

    // 真实鼠标点击快速加入：单一连接、自动第一人称、隐藏大厅与调试面板。
    await page.getByTestId('net-connect').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 20_000 });
    expect(wsUrls).toHaveLength(1);
    await expect(page.getByTestId('lobby-panel')).toHaveCount(0);
    await expect(page.getByTestId('world-debug')).toHaveCount(0);
    await expect(page.getByTestId('net-panel')).toBeHidden();
    await expect(page.getByTestId('game-topbar')).toBeVisible();
    await expect(page.getByTestId('join-joined')).toContainText('房间');
    await expect
      .poll(async () => firstPerson(page), { timeout: 30_000 })
      .toBe(true);
    await waitWorldReady(page, 'saltline-2km');
    expect((await readDebug(page))?.mapId).toBe('saltline-2km');

    // 核心 HUD 常驻 + 默认非医疗兵不显示医疗面板。
    await expect(page.getByTestId('hud-crosshair')).toHaveCount(1);
    await expect(page.getByTestId('hud-vitals')).toBeVisible();
    await expect(page.getByTestId('hud-ammo')).toBeVisible();
    await expect(page.getByTestId('hud-weapon')).toBeVisible();
    await expect(page.getByTestId('match-tickets-blue')).toBeVisible();
    await expect(page.getByTestId('match-timer')).toBeVisible();
    await expect(page.getByTestId('hud-objectives')).toBeVisible();
    await expect(page.getByTestId('hud-objective-direction')).toBeVisible();
    await expect(page.getByTestId('hud-feed')).toHaveCount(1);
    await expect(page.getByTestId('medical-hud')).toHaveCount(0);
    const hudText = await page.getByTestId('battle-hud').innerText();
    expect(hudText).not.toContain('准星间距');
    expect(hudText).not.toMatch(/\bT\d+\b/);

    // 新引导卡在 1280x720 与 1024x600 安全区内，不遮中心准星、不溢出。
    await expect(page.getByTestId('onboarding-card')).toBeVisible();
    for (const [w, h] of [
      [1280, 720],
      [1024, 600],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      const card = await measureCard(page);
      expect(card.visible).toBe(true);
      expect(card.coversCenter).toBe(false);
      expect(card.overflow).toBe(false);
      expect(card.scrollWidth).toBeLessThanOrEqual(w);
      expect(card.scrollHeight).toBeLessThanOrEqual(h);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(300);

    // 真实键盘移动。
    const beforePos = (await readDebug(page))?.displayedPos;
    expect(beforePos).toBeTruthy();
    await page.keyboard.down('KeyW');
    await expect
      .poll(
        async () => {
          const pos = (await readDebug(page))?.displayedPos;
          if (!pos || !beforePos) return 0;
          return Math.hypot(pos.x - beforePos.x, pos.z - beforePos.z);
        },
        { timeout: 15_000, intervals: [200] },
      )
      .toBeGreaterThan(0.5);
    await page.keyboard.up('KeyW');

    // 真实鼠标左键开火（服务器扣弹）。
    const beforeAmmo = (await readDebug(page))?.combat.hud.ammo ?? 0;
    await page.mouse.click(640, 360);
    await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
    await page.mouse.move(640, 360);
    await page.mouse.down({ button: 'left' });
    await page.waitForTimeout(500);
    await page.mouse.up({ button: 'left' });
    await expect
      .poll(async () => (await readDebug(page))?.combat.hud.ammo ?? beforeAmmo, {
        timeout: 15_000,
        intervals: [200],
      })
      .toBeLessThan(beforeAmmo);

    // 释放鼠标：headless 下真实鼠标开火会获得 Pointer Lock，锁定后引导提示隐藏；
    // 使用桌面按 Esc 释放的等价 API 后提示重新出现。
    if (await page.evaluate(() => Boolean(document.pointerLockElement))) {
      await expect(page.getByTestId('pointer-lock-hint')).toHaveCount(0);
      await page.evaluate(() => document.exitPointerLock());
    }
    await expect
      .poll(() => page.evaluate(() => !document.pointerLockElement), { timeout: 5000 })
      .toBe(true);
    await expect(page.getByTestId('pointer-lock-hint')).toBeVisible();
    await expect(page.getByTestId('pointer-lock-hint')).toHaveAttribute('data-locked', 'false');
    if (await page.getByTestId('game-menu').isVisible().catch(() => false)) {
      await page.getByTestId('game-menu-close').click();
      await expect(page.getByTestId('game-menu')).toHaveCount(0);
    }

    // 聊天输入焦点隔离：点击边缘「通讯」展开后聚焦输入框键入移动键不驱动角色/开火。
    await page.getByTestId('hud-social-toggle').click();
    await expect(page.getByTestId('chat-input')).toBeVisible();
    const posBeforeType = (await readDebug(page))?.displayedPos;
    const ammoBeforeType = (await readDebug(page))?.combat.hud.ammo ?? 0;
    await page.getByTestId('chat-input').click();
    await page.keyboard.type('wwww dddd', { delay: 30 });
    await expect(page.getByTestId('chat-input')).toHaveValue('wwww dddd');
    await page.waitForTimeout(600);
    const posAfterType = (await readDebug(page))?.displayedPos;
    const ammoAfterType = (await readDebug(page))?.combat.hud.ammo ?? 0;
    if (posBeforeType && posAfterType) {
      expect(
        Math.hypot(posAfterType.x - posBeforeType.x, posAfterType.z - posBeforeType.z),
      ).toBeLessThan(0.25);
    }
    expect(ammoAfterType).toBe(ammoBeforeType);
    await shot(page, 'accept-03-hud-chat');
    // 清空输入并点击 HUD 交互区外不误触开火（点击顶部设置按钮）。
    await page.getByTestId('chat-input').fill('');

    // 顶栏设置弹窗：Esc 只关闭设置弹窗。
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();
    await expect(page.getByTestId('game-menu')).toHaveCount(0);

    // 局内菜单：配装可见、Esc 关闭。
    await page.getByTestId('game-menu-button').click();
    await expect(page.getByTestId('game-menu')).toBeVisible();
    await expect(page.getByTestId('loadout-panel')).toBeVisible();
    await page.getByTestId('loadout-class-medic').click();
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __netDebug?: { getDebug: () => { loadout?: { classId: string } | null } };
            };
            return w.__netDebug?.getDebug().loadout?.classId ?? '';
          }),
        { timeout: 10_000 },
      )
      .toBe('medic');
    await expect(page.getByTestId('medical-hud')).toBeVisible({ timeout: 5000 });
    await shot(page, 'accept-04-menu-loadout');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('game-menu')).toHaveCount(0);

    // 按键帮助可发现/可展开。
    await page.getByTestId('hud-help-toggle').click();
    await expect(page.getByTestId('hud-key-help')).toBeVisible();
    await expect(page.getByTestId('hud-key-help').locator('.keycap').first()).toBeVisible();
    await page.getByTestId('hud-help-toggle').click();
    await expect(page.getByTestId('hud-key-help')).toHaveCount(0);

    // 离开房间回大厅：世界观恢复默认 saltline-2km、overview 机位、HUD 消失。
    await page.getByTestId('game-menu-button').click();
    await page.getByTestId('net-disconnect').click();
    await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('battle-hud')).toHaveCount(0);
    await expect(page.getByTestId('join-status')).toHaveCount(0);
    await waitWorldReady(page, 'saltline-2km');
    await expect.poll(() => firstPerson(page), { timeout: 15_000 }).toBe(false);
    expect(wsUrls).toHaveLength(1);

    // 从服务器列表加入：同一单会话流程（生产单会话=1 下不能残留旧连接）。
    await expect
      .poll(async () => page.locator('[data-testid^="join-room"]').count(), { timeout: 10_000 })
      .toBeGreaterThan(0);
    await page.locator('[data-testid^="join-room"]').first().click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('lobby-panel')).toHaveCount(0);
    await expect.poll(() => firstPerson(page), { timeout: 30_000 }).toBe(true);
    expect(wsUrls).toHaveLength(2);
    await page.evaluate(() => {
      if (document.pointerLockElement) document.exitPointerLock();
    });
    await page.getByTestId('game-menu-button').click();
    await page.getByTestId('net-disconnect').click();
    await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });

    // 训练场入口可打开/离开：mapId=training-400m、训练场徽标、自动第一人称。
    await page.getByTestId('training-enter').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('training-badge')).toBeVisible();
    await expect(page.getByTestId('join-joined')).toContainText('training');
    await waitWorldReady(page, 'training-400m');
    expect((await readDebug(page))?.mapId).toBe('training-400m');
    await expect.poll(() => firstPerson(page), { timeout: 30_000 }).toBe(true);
    expect(wsUrls).toHaveLength(3);
    await shot(page, 'accept-05-training');
    await page.evaluate(() => {
      if (document.pointerLockElement) document.exitPointerLock();
    });
    await page.getByTestId('game-menu-button').click();
    await page.getByTestId('net-disconnect').click();
    await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });
    await waitWorldReady(page, 'saltline-2km');

    expect(watch.errors, watch.errors.join('\n')).toEqual([]);
    expect(watch.failedRequests, watch.failedRequests.join('\n')).toEqual([]);
    expect(watch.httpErrors, watch.httpErrors.join('\n')).toEqual([]);
  });
});
