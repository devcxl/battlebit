import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

async function registerUser(page: Page, prefix: string) {
  const suffix = uniqueSuffix();
  const username = `${prefix}_${suffix}`;
  const nickname = `${prefix.toUpperCase()}_${suffix}`;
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
}

async function waitWorldReady(page: Page) {
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        __worldDebug?: { getStats: () => unknown };
      };
      return Boolean(w.__worldDebug && w.__worldDebug.getStats());
    },
    undefined,
    { timeout: 60_000 },
  );
}

async function setRange(page: Page, testId: string, value: number) {
  await page.getByTestId(testId).evaluate((el, next) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) throw new Error('range setter unavailable');
    setter.call(input, String(next));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test.describe('Feel refactor A: input edge queue, camera settings and rebinding (#153)', () => {
  test('settings center persists FOV/sensitivity/ADS/invert/reduced motion/shake, rebinding conflicts and reset', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await registerUser(page, 'feel');
    await waitWorldReady(page);

    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-game').click();
    await expect(page.getByTestId('settings-game-panel')).toBeVisible();

    await setRange(page, 'settings-fov', 105);
    await setRange(page, 'settings-sensitivity', 1.5);
    await setRange(page, 'settings-ads-sensitivity', 0.8);
    await page.getByTestId('settings-invert-y').check();
    await page.getByTestId('settings-reduced-motion').check();
    await setRange(page, 'settings-shake-intensity', 0.4);

    const persisted = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('battlebit.game.settings.v1') ?? '{}'),
    );
    expect(persisted).toMatchObject({
      fov: 105,
      sensitivity: 1.5,
      adsSensitivity: 0.8,
      invertY: true,
      reducedMotion: true,
      shakeIntensity: 0.4,
    });
    await expect(page.locator('html')).toHaveAttribute('data-reduced-motion', 'true');

    // 按键重绑定：真实点击后按 T。
    await page.getByTestId('binding-reload').click();
    await expect(page.getByTestId('binding-reload')).toContainText('按下新按键');
    await page.keyboard.press('KeyT');
    await expect(page.getByTestId('binding-reload')).toHaveText('T');
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem('battlebit.game.settings.v1') ?? '{}').bindings.reload,
      ),
    ).toBe('KeyT');

    // 冲突提示 + 交换：切枪绑到 W（前进已占用）。
    await page.getByTestId('binding-switchWeapon').click();
    await page.keyboard.press('KeyW');
    await expect(page.getByTestId('binding-conflict')).toContainText('前进');
    await page.getByTestId('binding-swap').click();
    await expect(page.getByTestId('binding-switchWeapon')).toHaveText('W');
    await expect(page.getByTestId('binding-moveForward')).toHaveText('Q');

    // 重置按键 → 默认 R/Q/W。
    await page.getByTestId('reset-bindings').click();
    await expect(page.getByTestId('binding-reload')).toHaveText('R');
    await expect(page.getByTestId('binding-switchWeapon')).toHaveText('Q');
    await expect(page.getByTestId('binding-moveForward')).toHaveText('W');

    // 刷新后设置仍保留（localStorage 持久化 + UI 回显）。
    await page.reload();
    await expect(page.getByTestId('api-health')).toHaveText('正常', { timeout: 20_000 });
    await waitWorldReady(page);
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-game').click();
    await expect(page.getByTestId('settings-fov')).toHaveValue('105');
    await expect(page.getByTestId('settings-invert-y')).toBeChecked();
    await expect(page.getByTestId('settings-reduced-motion')).toBeChecked();
    await page.getByTestId('reset-all-settings').click();
    await expect(page.getByTestId('settings-fov')).toHaveValue('90');
    await expect(page.locator('html')).not.toHaveAttribute('data-reduced-motion', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();
  });

  test('in-game camera uses saved FOV/reduced motion/shake hook and quick-tap R/Q are not dropped', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await registerUser(page, 'feeljoin');
    await waitWorldReady(page);

    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-game').click();
    await setRange(page, 'settings-fov', 105);
    await page.getByTestId('settings-reduced-motion').check();
    await setRange(page, 'settings-shake-intensity', 0.4);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();

    await page.getByTestId('net-connect').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 20_000 });
    await expect(page.getByTestId('pointer-lock-hint')).toContainText('按 Esc');

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __worldDebug?: {
                getFirstPerson?: () => boolean;
                getCameraFeelDebug?: () => {
                  firstPerson: boolean;
                  horizontalFov: number;
                  targetHorizontalFov: number;
                  reducedMotion: boolean;
                  shakeIntensity: number;
                  hardCutCount: number;
                } | null;
              };
            };
            return w.__worldDebug?.getFirstPerson?.() ?? false;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __worldDebug?: {
                getCameraFeelDebug?: () => {
                  horizontalFov: number;
                  targetHorizontalFov: number;
                } | null;
              };
            };
            return w.__worldDebug?.getCameraFeelDebug?.()?.horizontalFov ?? 0;
          }),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(103);

    const camera = await page.evaluate(async () => {
      const w = window as unknown as {
        __worldDebug?: {
          getCameraFeelDebug: () => {
            targetHorizontalFov: number;
            reducedMotion: boolean;
            shakeIntensity: number;
            position: [number, number, number];
            hardCutCount: number;
          };
          setCameraShakeOffset: (offset: { y: number }) => unknown;
          clearCameraShake: () => unknown;
        };
      };
      const dbg = w.__worldDebug!;
      const nextFrame = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const before = dbg.getCameraFeelDebug();
      dbg.setCameraShakeOffset({ y: 0.1 });
      await nextFrame();
      const shaken = dbg.getCameraFeelDebug();
      dbg.clearCameraShake();
      await nextFrame();
      const cleared = dbg.getCameraFeelDebug();
      return {
        targetHorizontalFov: before.targetHorizontalFov,
        reducedMotion: before.reducedMotion,
        shakeIntensity: before.shakeIntensity,
        beforeY: before.position[1],
        shakenY: shaken.position[1],
        clearedY: cleared.position[1],
        hardCutCount: before.hardCutCount,
      };
    });
    expect(camera.targetHorizontalFov).toBe(105);
    expect(camera.reducedMotion).toBe(true);
    expect(camera.shakeIntensity).toBeCloseTo(0.4, 2);
    // reducedMotion 下 shake 仍有 25% 的轻微偏移，清空后回到原位。
    expect(camera.shakenY).toBeGreaterThan(camera.beforeY);
    expect(camera.clearedY).toBeCloseTo(camera.beforeY, 2);

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __netDebug?: {
                getDebug: () => {
                  combat?: { hud?: { weaponNumericId?: number; ammo?: number; reloading?: boolean; switching?: boolean } };
                  loadout?: { primary?: string; secondary?: string } | null;
                };
              };
            };
            const d = w.__netDebug?.getDebug();
            return Boolean(d?.loadout && d?.combat?.hud && (d.combat.hud.weaponNumericId ?? 0) > 0);
          }),
        { timeout: 20_000 },
      )
      .toBe(true);

    // 先真实鼠标开火消耗一发，再快速点按 R（低帧下也应触发换弹）。
    const initial = await page.evaluate(() => {
      const w = window as unknown as {
        __netDebug?: {
          getDebug: () => {
            combat: { hud: { ammo: number; weaponNumericId: number } };
          };
        };
      };
      return w.__netDebug!.getDebug().combat.hud;
    });
    // 第一下点击画布仅锁定指针（不误射），随后点击/按住开火。
    await page.mouse.click(640, 360);
    await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
    await page.mouse.move(640, 360);
    await page.mouse.down();
    await page.waitForTimeout(250);
    await page.mouse.up();
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __netDebug?: { getDebug: () => { combat: { hud: { ammo: number } } } };
            };
            return w.__netDebug?.getDebug().combat.hud.ammo ?? initial.ammo;
          }),
        { timeout: 10_000 },
      )
      .toBeLessThan(initial.ammo);

    await page.keyboard.press('KeyR');
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __netDebug?: { getDebug: () => { combat: { hud: { reloading: boolean } } } };
            };
            return w.__netDebug?.getDebug().combat.hud.reloading ?? false;
          }),
        { timeout: 8_000 },
      )
      .toBe(true);

    // 等待换弹结束后快速点按 Q 切枪（不靠长按）。
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __netDebug?: { getDebug: () => { combat: { hud: { reloading: boolean } } } };
            };
            return w.__netDebug?.getDebug().combat.hud.reloading ?? false;
          }),
        { timeout: 15_000 },
      )
      .toBe(false);
    const weaponBefore = await page.evaluate(() => {
      const w = window as unknown as {
        __netDebug?: { getDebug: () => { combat: { hud: { weaponNumericId: number } } } };
      };
      return w.__netDebug!.getDebug().combat.hud.weaponNumericId;
    });
    await page.keyboard.press('KeyQ');
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __netDebug?: { getDebug: () => { combat: { hud: { weaponNumericId: number } } } };
            };
            return w.__netDebug?.getDebug().combat.hud.weaponNumericId ?? 0;
          }),
        { timeout: 10_000 },
      )
      .not.toBe(weaponBefore);
  });
});
