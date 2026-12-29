import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

interface RectBox {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  right: number;
  bottom: number;
}

async function measureHud(page: Page) {
  return page.evaluate(() => {
    const selectors: Array<[string, string]> = [
      ['topbar', '.game-topbar'],
      ['top', '.hud-top'],
      ['bottom', '.hud-bottom'],
      ['side', '.hud-side-left'],
      ['feed', '.hud-feed'],
      ['social', '.hud-social'],
    ];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rects: RectBox[] = [];
    const isVisible = (el: Element) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || el.hasAttribute('hidden')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    for (const [key, sel] of selectors) {
      const el = document.querySelector(sel);
      if (!el || !isVisible(el)) continue;
      if (el.closest('[hidden]')) continue;
      const r = el.getBoundingClientRect();
      rects.push({
        key,
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
      });
    }
    const overlaps: string[] = [];
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i];
        const b = rects[j];
        if (a.x < b.right - 1 && b.x < a.right - 1 && a.y < b.bottom - 1 && b.y < a.bottom - 1) {
          overlaps.push(`${a.key}/${b.key}`);
        }
      }
    }
    const overflow: string[] = [];
    for (const r of rects) {
      if (r.x < 0 || r.y < 0 || r.right > vw + 1 || r.bottom > vh + 1) overflow.push(r.key);
    }
    // 中心准星安全区：屏幕中心 140x140 区域不得被任何常驻面板覆盖。
    const center = { x: vw / 2 - 70, y: vh / 2 - 70, right: vw / 2 + 70, bottom: vh / 2 + 70 };
    const centerHits = rects
      .filter((r) => r.x < center.right && center.x < r.right && r.y < center.bottom && center.y < r.bottom)
      .map((r) => r.key);
    const cross = document.querySelector('[data-testid="hud-crosshair"]');
    const crossRect = cross ? cross.getBoundingClientRect() : null;
    const crossCenter = crossRect
      ? {
          dx: Math.round(crossRect.left + crossRect.width / 2 - vw / 2),
          dy: Math.round(crossRect.top + crossRect.height / 2 - vh / 2),
        }
      : null;
    return {
      vw,
      vh,
      rects,
      overlaps,
      overflow,
      centerHits,
      crossCenter,
      compact: document.querySelector('[data-testid="battle-hud"]')?.getAttribute('data-compact') ?? null,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    };
  });
}

async function registerAndJoin(page: Page) {
  const suffix = uniqueSuffix();
  const username = `hud_${suffix}`;
  const nickname = `HUD_${suffix}`;
  const password = 'Passw0rd123';
  const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  try {
    const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
    expect(created.status()).toBe(201);
  } finally {
    await api.dispose();
  }

  await page.goto('/');
  await expect(page.getByTestId('api-health')).toHaveText('正常', { timeout: 20_000 });
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByTestId('auth-submit').click();
  await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
  await page.getByTestId('net-connect').click();
  await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const w = window as unknown as {
            __netDebug?: { getDebug: () => { match?: unknown; squad?: unknown; loadout?: unknown } };
          };
          const d = w.__netDebug?.getDebug();
          return Boolean(d && d.match && d.squad && d.loadout);
        }),
      { timeout: 20_000 },
    )
    .toBe(true);
}

test.describe('In-game HUD progressive disclosure, responsive safe area and tactical dark system (#158)', () => {
  test('core HUD is visible, center crosshair is unobstructed and real mouse controls work', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await registerAndJoin(page);

    // 核心常驻：准星、血量/护甲、弹药/武器、票数/计时/据点、击杀播报、目标朝向。
    await expect(page.getByTestId('hud-crosshair')).toHaveCount(1);
    await expect(page.getByTestId('hud-crosshair').locator('.ch-line').first()).toBeVisible();
    await expect(page.getByTestId('hud-vitals')).toBeVisible();
    await expect(page.getByTestId('hud-health')).toBeVisible();
    await expect(page.getByTestId('hud-armor')).toBeVisible();
    await expect(page.getByTestId('hud-weapon')).toBeVisible();
    await expect(page.getByTestId('hud-ammo')).toBeVisible();
    await expect(page.getByTestId('match-tickets-blue')).toBeVisible();
    await expect(page.getByTestId('match-timer')).toBeVisible();
    await expect(page.getByTestId('hud-objectives')).toBeVisible();
    await expect(page.getByTestId('hud-objective-direction')).toBeVisible();
    await expect(page.getByTestId('hud-feed')).toHaveCount(1);

    // 调试面板默认不出现；HUD 不再显示开发者调试字段。
    await expect(page.getByTestId('world-debug')).toHaveCount(0);
    await expect(page.getByTestId('net-panel')).toBeHidden();
    await expect(page.getByTestId('hud-meta')).toHaveCount(0);
    const hudText = await page.getByTestId('battle-hud').innerText();
    expect(hudText).not.toContain('准星间距');
    expect(hudText).not.toMatch(/\bT\d+\b/);

    // #207：进入对局默认只保留核心 HUD；医疗/小队/信标/兵种装备/通讯全部收起。
    await expect(page.getByTestId('medical-hud')).toHaveCount(0);
    await expect(page.getByTestId('placeables-hud')).toHaveCount(0);
    await expect(page.getByTestId('hud-side-left')).toHaveCount(0);
    await expect(page.getByTestId('special-hud')).toHaveCount(0);
    await expect(page.getByTestId('hud-panels-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('hud-panels-edge-toggle')).toBeVisible();
    await expect(page.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('chat-hud')).toBeHidden();

    const initial = await measureHud(page);
    expect(initial.compact).toBe('false');
    expect(initial.overlaps).toEqual([]);
    expect(initial.overflow).toEqual([]);
    expect(initial.centerHits).toEqual([]);
    expect(initial.crossCenter).toEqual({ dx: 0, dy: 0 });
    expect(initial.scrollWidth).toBeLessThanOrEqual(initial.vw);

    // 真实鼠标点击：按键帮助可展开/收起，展示统一 keycap。
    await page.getByTestId('hud-help-toggle').click();
    await expect(page.getByTestId('hud-key-help')).toBeVisible();
    await expect(page.getByTestId('hud-key-help').locator('.keycap').first()).toBeVisible();
    await expect(page.getByTestId('hud-help-toggle')).toHaveAttribute('aria-expanded', 'true');
    await page.getByTestId('hud-help-toggle').click();
    await expect(page.getByTestId('hud-key-help')).toHaveCount(0);

    // 社交/语音/标记/聊天默认收起，真实鼠标点击展开后可再收起并保留功能可达。
    await expect(page.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('hud-social-toggle').click();
    await expect(page.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('chat-hud')).toBeVisible();
    await page.getByTestId('hud-chat-toggle').click();
    await expect(page.getByTestId('chat-hud')).toBeHidden();
    await page.getByTestId('hud-chat-toggle').click();
    await expect(page.getByTestId('chat-hud')).toBeVisible();
    await page.getByTestId('hud-social-toggle').click();
    await expect(page.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('chat-hud')).toBeHidden();

    // 场景面板默认收起：真实鼠标点击边缘按钮展开，顶栏按钮收起；小队按钮可用。
    await page.getByTestId('hud-panels-edge-toggle').click();
    await expect(page.getByTestId('hud-side-left')).toBeVisible();
    await expect(page.getByTestId('special-hud')).toBeVisible();
    await expect(page.getByTestId('hud-panels-edge-toggle')).toHaveCount(0);
    await expect(page.getByTestId('hud-panels-toggle')).toHaveAttribute('aria-expanded', 'true');
    await page.getByTestId('squad-create').click();
    await expect(page.getByTestId('squad-status')).toContainText('当前小队：', { timeout: 5000 });
    await page.getByTestId('hud-panels-toggle').click();
    await expect(page.getByTestId('hud-panels-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('hud-side-left')).toHaveCount(0);
    await page.getByTestId('hud-panels-edge-toggle').click();
    await expect(page.getByTestId('hud-side-left')).toBeVisible();
    const expandedPanelLayout = await measureHud(page);
    expect(expandedPanelLayout.overlaps).toEqual([]);
    expect(expandedPanelLayout.overflow).toEqual([]);
    expect(expandedPanelLayout.centerHits).toEqual([]);
    await page.getByTestId('hud-panels-toggle').click();
    await expect(page.getByTestId('hud-side-left')).toHaveCount(0);

    // 顶部菜单真实鼠标可点且不被 HUD 拦截。
    await page.getByTestId('game-menu-button').click();
    await expect(page.getByTestId('game-menu')).toBeVisible();
    await page.getByTestId('game-menu-close').click();
    await expect(page.getByTestId('game-menu')).toHaveCount(0);

    // HUD 开关真实鼠标可点。
    await page.getByTestId('hud-toggle').click();
    await expect(page.getByTestId('battle-hud')).toHaveCount(0);
    await page.getByTestId('hud-toggle').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible();
  });

  test('three viewports have no overflow/overlap, compact auto-folds and center stays clear', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const evidenceDir = process.env.HUD_EVIDENCE_DIR;
    await page.setViewportSize({ width: 1280, height: 720 });
    await registerAndJoin(page);

    for (const [width, height] of [
      [1280, 720],
      [1024, 600],
      [1920, 1080],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(500);
      const label = `${width}x${height}`;
      const measured = await measureHud(page);
      expect(measured.vw).toBe(width);
      expect(measured.vh).toBe(height);
      expect(measured.scrollWidth).toBeLessThanOrEqual(width);
      expect(measured.scrollHeight).toBeLessThanOrEqual(height);
      expect(measured.overflow, `${label} overflow`).toEqual([]);
      expect(measured.overlaps, `${label} overlap`).toEqual([]);
      expect(measured.centerHits, `${label} center obstructed`).toEqual([]);
      expect(measured.crossCenter, `${label} crosshair offset`).toEqual({ dx: 0, dy: 0 });

      if (width === 1024 && height === 600) {
        expect(measured.compact).toBe('true');
        // 小窗口自动折叠非核心面板；场景面板/通讯可通过真实点击展开且仍不溢出。
        await expect(page.getByTestId('hud-panels-toggle')).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByTestId('hud-side-left')).toHaveCount(0);
        await expect(page.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByTestId('chat-hud')).toBeHidden();

        await page.getByTestId('hud-panels-toggle').click();
        await expect(page.getByTestId('hud-side-left')).toBeVisible();
        await expect(page.getByTestId('squad-create')).toBeVisible();
        const expandedPanels = await measureHud(page);
        expect(expandedPanels.overlaps, 'compact panels overlap').toEqual([]);
        expect(expandedPanels.overflow, 'compact panels overflow').toEqual([]);
        expect(expandedPanels.centerHits, 'compact panels center').toEqual([]);

        if (evidenceDir) {
          await page.screenshot({ path: `${evidenceDir}/hud-1024x600-panels-open.jpg`, type: 'jpeg', quality: 70 });
        }
        await page.getByTestId('hud-panels-toggle').click();
        await expect(page.getByTestId('hud-side-left')).toHaveCount(0);

        await page.getByTestId('hud-social-toggle').click();
        await expect(page.getByTestId('chat-hud')).toBeVisible();
        const expandedSocial = await measureHud(page);
        expect(expandedSocial.overlaps, 'compact social overlap').toEqual([]);
        expect(expandedSocial.overflow, 'compact social overflow').toEqual([]);
        expect(expandedSocial.centerHits, 'compact social center').toEqual([]);
        await page.getByTestId('hud-social-toggle').click();
        await expect(page.getByTestId('chat-hud')).toBeHidden();

        // 真实鼠标点击按键帮助，面板在视口内。
        await page.getByTestId('hud-help-toggle').click();
        await expect(page.getByTestId('hud-key-help')).toBeVisible();
        const helpBox = await page.getByTestId('hud-key-help').boundingBox();
        expect(helpBox).not.toBeNull();
        expect(helpBox!.x).toBeGreaterThanOrEqual(0);
        expect(helpBox!.y).toBeGreaterThanOrEqual(0);
        expect(helpBox!.x + helpBox!.width).toBeLessThanOrEqual(width);
        expect(helpBox!.y + helpBox!.height).toBeLessThanOrEqual(height);
        await page.getByTestId('hud-help-toggle').click();
      } else {
        expect(measured.compact).toBe('false');
        await expect(page.getByTestId('hud-side-left')).toHaveCount(0);
        await expect(page.getByTestId('hud-panels-edge-toggle')).toBeVisible();
        await expect(page.getByTestId('hud-social-toggle')).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByTestId('chat-hud')).toBeHidden();
        // 宽屏同样可通过真实鼠标点击边缘按钮展开，且展开后不遮挡中心/不溢出。
        await page.getByTestId('hud-panels-edge-toggle').click();
        await expect(page.getByTestId('hud-side-left')).toBeVisible();
        const wideOpen = await measureHud(page);
        expect(wideOpen.overlaps, `${label} panels overlap`).toEqual([]);
        expect(wideOpen.overflow, `${label} panels overflow`).toEqual([]);
        expect(wideOpen.centerHits, `${label} panels center`).toEqual([]);
        await page.getByTestId('hud-panels-toggle').click();
        await expect(page.getByTestId('hud-side-left')).toHaveCount(0);
        await page.getByTestId('hud-social-toggle').click();
        await expect(page.getByTestId('chat-hud')).toBeVisible();
        const wideSocial = await measureHud(page);
        expect(wideSocial.overlaps, `${label} social overlap`).toEqual([]);
        expect(wideSocial.overflow, `${label} social overflow`).toEqual([]);
        expect(wideSocial.centerHits, `${label} social center`).toEqual([]);
        await page.getByTestId('hud-social-toggle').click();
        await expect(page.getByTestId('chat-hud')).toBeHidden();
      }

      if (evidenceDir) {
        await page.screenshot({ path: `${evidenceDir}/hud-${label}.jpg`, type: 'jpeg', quality: 70 });
      }
    }
  });
});
