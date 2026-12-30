import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

async function waitWorldReady(page: Page, mapId?: string) {
  await page.waitForFunction(
    (expectedMap) => {
      const w = window as unknown as {
        __worldDebug?: { mapId: string; getStats: () => unknown };
      };
      return Boolean(
        w.__worldDebug &&
          w.__worldDebug.getStats() &&
          (!expectedMap || w.__worldDebug.mapId === expectedMap),
      );
    },
    mapId,
    { timeout: 60_000 },
  );
}

async function login(page: Page, prefix: string): Promise<{ username: string; nickname: string; token: string }> {
  const suffix = uniqueSuffix();
  const username = `${prefix}_${suffix}`;
  const nickname = `${prefix.toUpperCase()}_${suffix}`;
  const password = 'Passw0rd123';
  const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  let token = '';
  try {
    const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
    expect(created.status()).toBe(201);
    const loginRes = await api.post('/api/auth/login', { data: { username, password } });
    expect(loginRes.status()).toBe(200);
    token = ((await loginRes.json()) as { accessToken: string }).accessToken;
  } finally {
    await api.dispose();
  }
  await page.goto('/');
  await expect(page.getByTestId('api-health')).toHaveText('正常', { timeout: 20_000 });
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByTestId('auth-submit').click();
  await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
  return { username, nickname, token };
}

async function readDebug(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as {
      __netDebug?: {
        getDebug: () => {
          mapId?: string;
          roomId: string;
          entities: number;
          displayedPos: { x: number; y: number; z: number } | null;
          predictedYaw: number;
          combat: { hud: { ammo: number; dead: boolean; ads: boolean; reloading: boolean } };
          match: {
            team: number;
            dead: boolean;
            points: Array<{
              id: string;
              owner: number;
              progress: number;
              progressTeam: number;
              radius: number;
              posX: number;
              posZ: number;
            }>;
          } | null;
        };
      };
    };
    return w.__netDebug?.getDebug() ?? null;
  });
}

async function measureOnboarding(page: Page) {
  return page.evaluate(() => {
    const card = document.querySelector('[data-testid="onboarding-card"]') as HTMLElement | null;
    const cross = document.querySelector('[data-testid="hud-crosshair"]') as HTMLElement | null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = card?.getBoundingClientRect();
    const c = cross?.getBoundingClientRect();
    const center = { x: vw / 2 - 70, y: vh / 2 - 70, right: vw / 2 + 70, bottom: vh / 2 + 70 };
    return {
      card: r ? { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom } : null,
      crossCenter: c
        ? { dx: Math.round(c.left + c.width / 2 - vw / 2), dy: Math.round(c.top + c.height / 2 - vh / 2) }
        : null,
      coversCenter: r
        ? r.left < center.right && center.x < r.right && r.top < center.bottom && center.y < r.bottom
        : false,
      overflow: r ? r.left < 0 || r.top < 0 || r.right > vw + 1 || r.bottom > vh + 1 : false,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    };
  });
}

async function driveToNearestObjective(page: Page) {
  await page.evaluate(() => {
    const win = window as unknown as {
      __e2eOnboard?: ReturnType<typeof setInterval>;
      __e2eRespawnAt?: number;
      __netDebug?: {
        getDebug: () => {
          displayedPos: { x: number; y: number; z: number } | null;
          combat?: { hud: { dead: boolean } };
          match: { team: number; dead?: boolean; points: Array<{ id: string; owner: number; posX: number; posZ: number; radius: number }> } | null;
        };
        setVirtualInput: (input: {
          moveX?: number;
          moveZ?: number;
          yaw?: number;
          pitch?: number;
          buttons?: number;
        }) => void;
      };
    };
    if (win.__e2eOnboard) clearInterval(win.__e2eOnboard);
    win.__e2eOnboard = setInterval(() => {
      const dbg = win.__netDebug?.getDebug();
      const pos = dbg?.displayedPos;
      const match = dbg?.match;
      if (!dbg || !pos || !match || match.points.length === 0) return;
      // SwiftShader 下 Bot 可能击杀固定路线的测试玩家；阵亡后点击出生点重生再继续寻路。
      if (dbg.combat?.hud.dead || match.dead) {
        win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
        const now = Date.now();
        if (!win.__e2eRespawnAt || now - win.__e2eRespawnAt > 1000) {
          win.__e2eRespawnAt = now;
          const button = document.querySelector('[data-testid^="respawn-option-"]') as HTMLElement | null;
          button?.click();
        }
        return;
      }
      const candidates = match.points.filter((p) => p.owner !== match.team);
      const pool = candidates.length > 0 ? candidates : match.points;
      let best = pool[0];
      let bestDist = Math.hypot(best.posX - pos.x, best.posZ - pos.z);
      for (const p of pool.slice(1)) {
        const dist = Math.hypot(p.posX - pos.x, p.posZ - pos.z);
        if (dist < bestDist) {
          best = p;
          bestDist = dist;
        }
      }
      const dx = best.posX - pos.x;
      const dz = best.posZ - pos.z;
      if (bestDist > Math.max(6, best.radius * 0.4)) {
        win.__netDebug?.setVirtualInput({
          moveX: 0,
          moveZ: -1,
          yaw: Math.atan2(-dx, -dz),
          pitch: 0,
          buttons: 1 << 8,
        });
      } else {
        win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
      }
    }, 80);
  });
}

async function stopDrive(page: Page) {
  await page.evaluate(() => {
    const win = window as unknown as {
      __e2eOnboard?: ReturnType<typeof setInterval>;
      __e2eRespawnAt?: number;
      __netDebug?: { setVirtualInput: (input: { moveX?: number; moveZ?: number; buttons?: number }) => void };
    };
    if (win.__e2eOnboard) clearInterval(win.__e2eOnboard);
    win.__e2eOnboard = undefined;
    win.__e2eRespawnAt = undefined;
    win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
  });
}

test.describe('Onboarding task card, objective navigation and training range (#162)', () => {
  test('first-time player: training entry, three-step card, objective guidance, capture, persistence and leave', async ({
    page,
  }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });
    const evidenceDir = process.env.ONBOARDING_EVIDENCE_DIR;

    const { token } = await login(page, 'onboard');

    // 大厅训练场入口清晰可见，不改变正式快速加入按钮。
    await expect(page.getByTestId('training-enter')).toBeVisible();
    await expect(page.getByTestId('training-entry-hint')).toContainText('训练场');
    await expect(page.getByTestId('net-connect')).toBeVisible();
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/onboarding-01-lobby-training.jpg`, type: 'jpeg', quality: 70 });
    }

    // 进入训练场：握手返回 training-400m 地图，自动第一人称，无错位。
    await page.getByTestId('training-enter').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('training-badge')).toBeVisible();
    await expect(page.getByTestId('join-joined')).toContainText('training');
    await waitWorldReady(page, 'training-400m');
    await expect
      .poll(async () => {
        const d = await readDebug(page);
        return d?.mapId ?? '';
      }, { timeout: 20_000 })
      .toBe('training-400m');
    await expect
      .poll(async () => {
        const d = await readDebug(page);
        return { room: d?.roomId, hasPos: Boolean(d?.displayedPos) };
      }, { timeout: 20_000 })
      .toEqual({ room: 'training', hasPos: true });
    // 训练房自动填充练习 Bot（2/队，真人加入让位后红队 2 + 蓝队 1 = 3）。
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      await expect
        .poll(async () => {
          const res = await api.get('/api/servers', {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!res.ok()) return null;
          const rooms = ((await res.json()) as {
            servers: Array<{ id: string; map: string; mode: string; players: number; bots?: number }>;
          }).servers;
          const training = rooms.find((r) => r.id === 'training');
          return training ? { map: training.map, mode: training.mode, bots: training.bots ?? 0 } : null;
        }, { timeout: 10_000, intervals: [300] })
        .toEqual({ map: 'training-400m', mode: 'conquest', bots: 3 });
    } finally {
      await api.dispose();
    }
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as { __worldDebug?: { getFirstPerson?: () => boolean } };
            return w.__worldDebug?.getFirstPerson?.() ?? false;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);

    // 三步任务卡首次自动显示：不遮中心准星、不溢出、在安全区。
    await expect(page.getByTestId('onboarding-card')).toBeVisible();
    expect(await page.getByTestId('onboarding-card').getAttribute('data-step')).toBe('0');
    await expect(page.getByTestId('onboarding-progress')).toContainText('第 1 / 3 步');
    await expect(page.getByTestId('onboarding-text')).toContainText('移动');
    const layout = await measureOnboarding(page);
    expect(layout.coversCenter).toBe(false);
    expect(layout.overflow).toBe(false);
    expect(layout.crossCenter).toEqual({ dx: 0, dy: 0 });
    expect(layout.scrollWidth).toBeLessThanOrEqual(1280);
    expect(layout.scrollHeight).toBeLessThanOrEqual(720);

    // 目标导航：方向/距离/进度/下一步与模式说明均可见。
    await expect(page.getByTestId('hud-objective-direction')).toBeVisible();
    await expect(page.getByTestId('hud-objective-next')).toBeVisible();
    await expect(page.getByTestId('hud-objective-progress')).toBeVisible();
    await expect(page.getByTestId('match-mode-note')).toContainText('训练场');
    const initialDir = await page.getByTestId('hud-objective-direction').getAttribute('data-point');
    expect(initialDir).toBeTruthy();
    // 可切换/高亮目标
    await page.getByTestId('hud-objective-cycle').click();
    await expect(page.getByTestId('hud-objective-direction')).not.toHaveAttribute('data-point', initialDir!);
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/onboarding-02-card-and-objective.jpg`, type: 'jpeg', quality: 70 });
    }

    // Step 0 → 1: 真实键盘移动。
    await page.keyboard.down('KeyW');
    await expect
      .poll(async () => page.getByTestId('onboarding-card').getAttribute('data-step'), { timeout: 15_000 })
      .toBe('1');
    await page.keyboard.up('KeyW');
    await expect(page.getByTestId('onboarding-text')).toContainText('开镜');
    await expect(page.getByTestId('onboarding-text')).toContainText('换弹');

    // Step 1 → 2: 真实鼠标左键开火（服务器扣弹）。
    const beforeAmmo = (await readDebug(page))?.combat.hud.ammo ?? 0;
    await page.mouse.click(640, 320);
    await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
    await page.mouse.move(640, 320);
    await page.mouse.down({ button: 'left' });
    await page.waitForTimeout(600);
    await page.mouse.up({ button: 'left' });
    await expect
      .poll(async () => {
        const d = await readDebug(page);
        return (d?.combat.hud.ammo ?? 0) < beforeAmmo;
      }, { timeout: 15_000, intervals: [200] })
      .toBe(true);
    await expect
      .poll(async () => page.getByTestId('onboarding-card').getAttribute('data-step'), { timeout: 15_000 })
      .toBe('2');
    await expect(page.getByTestId('onboarding-text')).toContainText('据点');
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/onboarding-03-step3-capture.jpg`, type: 'jpeg', quality: 70 });
    }

    // Step 2 → 完成：跟随推荐目标（虚拟输入自动寻路到据点，服务器权威占领）。
    await driveToNearestObjective(page);
    await expect
      .poll(async () => page.evaluate(() => {
        const raw = localStorage.getItem('battlebit.onboarding.v1');
        return raw ? JSON.parse(raw).completed === true : false;
      }), { timeout: 300_000, intervals: [500] })
      .toBe(true);
    await stopDrive(page);
    await expect(page.getByTestId('onboarding-card')).toHaveCount(0);
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/onboarding-04-completed.jpg`, type: 'jpeg', quality: 70 });
    }

    // 真实鼠标开火后指针锁定已生效：先释放鼠标（等同桌面按 Esc 释放），顶部按钮才可点击。
    await page.evaluate(() => {
      if (document.pointerLockElement) document.exitPointerLock();
    });
    await expect(page.getByTestId('pointer-lock-hint')).toHaveAttribute('data-locked', 'false');

    // 离开训练场回大厅。
    await page.getByTestId('game-menu-button').click();
    await expect(page.getByTestId('game-menu')).toBeVisible();
    await page.getByTestId('net-disconnect').click();
    await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('battle-hud')).toHaveCount(0);
    await waitWorldReady(page);

    // 快速加入正式 conquest-256：非 training 房间、saltline-2km；已完成不再打扰。
    await page.getByTestId('net-connect').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('training-badge')).toHaveCount(0);
    await expect
      .poll(async () => (await readDebug(page))?.mapId ?? '', { timeout: 20_000 })
      .toBe('saltline-2km');
    await waitWorldReady(page, 'saltline-2km');
    await expect(page.getByTestId('match-mode-note')).toContainText('征服 2km');
    await expect(page.getByTestId('onboarding-card')).toHaveCount(0);
    await expect(page.getByTestId('hud-objective-direction')).toBeVisible();
    // 正式对局参数保持 30 分钟 / 500 票。
    await expect(page.getByTestId('match-tickets-blue')).toContainText('500');
    await expect(page.getByTestId('match-timer')).toContainText('29:');
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/onboarding-05-official-room.jpg`, type: 'jpeg', quality: 70 });
    }
    // 局内菜单可重看引导（重看后从前面的步骤开始，不覆盖已完成状态）。
    await page.getByTestId('game-menu-button').click();
    await page.getByTestId('menu-onboarding-replay').click();
    await expect(page.getByTestId('onboarding-card')).toBeVisible();
    await expect(page.getByTestId('onboarding-progress')).toContainText('第 1 / 3 步');
    await page.getByTestId('onboarding-skip').click();
    await expect(page.getByTestId('onboarding-card')).toHaveCount(0);

    // 离开回大厅。
    await page.getByTestId('game-menu-button').click();
    await page.getByTestId('net-disconnect').click();
    await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });

    // 大厅重看入口：选择后进入对局重新显示。
    await page.getByTestId('lobby-onboarding-replay').click();
    await expect(page.getByTestId('onboarding-replay-pending')).toBeVisible();
    await page.getByTestId('net-connect').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('onboarding-card')).toBeVisible();
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
