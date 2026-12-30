import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';
const SHOT_DIR = resolve(process.cwd(), '../docs/dev/feel-b');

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
      const w = window as unknown as { __worldDebug?: { getStats: () => unknown } };
      return Boolean(w.__worldDebug && w.__worldDebug.getStats());
    },
    undefined,
    { timeout: 60_000 },
  );
}

async function shot(page: Page, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: resolve(SHOT_DIR, `${name}.jpg`), type: 'jpeg', quality: 72 });
}

type DebugWindow = {
  __worldDebug?: {
    getFirstPerson?: () => boolean;
    getWeaponFeelDebug?: () => {
      totalShots: number;
      shotIndex: number;
      aimOffsetPitch: number;
      aimOffsetYaw: number;
      spreadRad: number;
      adsBlend: number;
      crosshairGapPx: number;
    } | null;
    getCombatFeedbackDebug?: () => {
      hitStopRemaining: number;
      timeScale: number;
      flashRemaining: number;
      damageDirection: { angleDeg: number; ttl: number } | null;
      shake: { x: number; y: number; pitch: number; yaw: number };
    } | null;
    triggerCombatFeedback?: (
      kind: string,
      options?: { headshot?: boolean; angleDeg?: number; distance?: number },
    ) => {
      hitStopRemaining: number;
      timeScale: number;
      flashRemaining: number;
      damageDirection: { angleDeg: number; ttl: number } | null;
      shake: { x: number; y: number; pitch: number; yaw: number };
    } | null;
    getWeaponAnimation?: () => {
      reloadProgress: number;
      reloadBlend: number;
      switchBlend: number;
      muzzleVisible: boolean;
      recoil: { pitch: number; back: number };
      bobAmount: number;
      sprintBlend: number;
      switchCount: number;
    };
    getCameraFeelDebug?: () => { reducedMotion: boolean; shakeIntensity: number; pitch: number; position: [number, number, number] } | null;
  };
  __netDebug?: {
    getDebug: () => {
      combat: { hud: { ammo: number; reloading: boolean; switching: boolean; weaponNumericId: number } };
    };
  };
};

test.describe('Feel refactor B: learnable recoil, dynamic crosshair, first-person animation and graded feedback (#154)', () => {
  test('real input fire/ADS/reload/switch with feel state and feedback debug evidence', async ({
    page,
  }) => {
    test.setTimeout(200_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await registerUser(page, 'feelb');
    await waitWorldReady(page);

    // 设置中心命中停顿强度可调并持久化（与 #153 减少动态/震屏设置兼容）。
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-game').click();
    const setHitStop = async (value: number) => {
      await page.getByTestId('settings-hit-stop-scale').evaluate((el, next) => {
        const input = el as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, String(next));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
    };
    await setHitStop(0.5);
    await expect(page.getByTestId('settings-hit-stop-scale')).toHaveValue('0.5');
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem('battlebit.game.settings.v1') ?? '{}').hitStopScale,
      ),
    ).toBe(0.5);
    await setHitStop(1);
    await expect(page.getByTestId('settings-hit-stop-scale')).toHaveValue('1');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();

    await page.getByTestId('net-connect').click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 20_000 });

    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getFirstPerson?.() ?? false,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const d = (window as unknown as DebugWindow).__netDebug?.getDebug();
            return Boolean(d && d.combat.hud.weaponNumericId > 0);
          }),
        { timeout: 20_000 },
      )
      .toBe(true);

    // 真实鼠标按住开火：自动射速模拟 >1 发、后坐偏移/散布增大、准星扩散。
    // 第一下点击画布仅获取 Pointer Lock（不误射），之后再按住开火。
    const ammoBeforeLock = await page.evaluate(() => {
      const w = window as unknown as {
        __netDebug?: { getDebug: () => { combat: { hud: { ammo: number } } } };
      };
      return w.__netDebug!.getDebug().combat.hud.ammo;
    });
    await page.mouse.click(640, 360);
    await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
    await page.waitForTimeout(250);
    expect(
      await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug?: { getDebug: () => { combat: { hud: { ammo: number }; } } };
        };
        return w.__netDebug!.getDebug().combat.hud.ammo;
      }),
    ).toBe(ammoBeforeLock);
    await page.mouse.move(640, 360);
    await page.mouse.down();
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getWeaponFeelDebug?.()?.totalShots ?? 0,
          ),
        { timeout: 12_000 },
      )
      .toBeGreaterThan(1);
    const firing = await page.evaluate(() => {
      const dbg = (window as unknown as DebugWindow).__worldDebug!;
      return dbg.getWeaponFeelDebug?.() ?? null;
    });
    expect(firing).not.toBeNull();
    expect(firing!.shotIndex).toBeGreaterThan(0);
    expect(firing!.aimOffsetPitch).toBeGreaterThan(0);
    expect(firing!.spreadRad).toBeGreaterThan(0.012);
    await shot(page, 'fire-hip');
    await page.mouse.up();

    // 停火后后坐/散布复位（SwiftShader 低帧下逻辑 tick 墙钟较慢，放宽等待）。
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getWeaponFeelDebug?.()?.shotIndex ?? -1,
          ),
        { timeout: 45_000, intervals: [200, 500, 1000] },
      )
      .toBe(0);

    // 真实鼠标右键开镜：ADS 过渡平滑收敛、散布收窄、HUD 准星 gap 缩小。
    const hipGap = Number(await page.getByTestId('hud-crosshair').getAttribute('data-gap'));
    await page.mouse.down({ button: 'right' });
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getWeaponFeelDebug?.()?.adsBlend ?? 0,
          ),
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0.9);
    const adsFeel = await page.evaluate(
      () => (window as unknown as DebugWindow).__worldDebug?.getWeaponFeelDebug?.() ?? null,
    );
    expect(adsFeel!.spreadRad).toBeLessThan(0.012);
    await expect
      .poll(
        async () =>
          Number(await page.getByTestId('hud-crosshair').getAttribute('data-gap')),
        { timeout: 5_000 },
      )
      .toBeLessThan(hipGap);
    await shot(page, 'ads');
    await page.mouse.up({ button: 'right' });

    // 分级反馈：受击红弧（中）+ 闪白节流状态；击杀/近爆炸 hit-stop（大）。
    const damage = await page.evaluate(() => {
      const dbg = (window as unknown as DebugWindow).__worldDebug!;
      return dbg.triggerCombatFeedback?.('damage', { angleDeg: 90 }) ?? null;
    });
    expect(damage).not.toBeNull();
    expect(damage!.damageDirection?.angleDeg).toBe(90);
    expect(damage!.flashRemaining).toBeGreaterThan(0);
    await expect(page.getByTestId('hud-damage-arc')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('hud-damage-vignette')).toBeVisible();
    await shot(page, 'damage-direction');

    const kill = await page.evaluate(() => {
      const dbg = (window as unknown as DebugWindow).__worldDebug!;
      return dbg.triggerCombatFeedback?.('kill', { headshot: true }) ?? null;
    });
    expect(kill).not.toBeNull();
    expect(kill!.hitStopRemaining).toBeGreaterThanOrEqual(0.04);
    expect(kill!.timeScale).toBe(0);
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getCombatFeedbackDebug?.()?.timeScale ?? 1,
          ),
        { timeout: 5_000 },
      )
      .toBe(1);

    const nearExplosion = await page.evaluate(() => {
      const dbg = (window as unknown as DebugWindow).__worldDebug!;
      return dbg.triggerCombatFeedback?.('explosion', { distance: 2 }) ?? null;
    });
    expect(nearExplosion!.hitStopRemaining).toBeGreaterThanOrEqual(0.1);
    expect(
      Math.abs(nearExplosion!.shake.pitch) + Math.abs(nearExplosion!.shake.x),
    ).toBeGreaterThan(0);

    // 换弹/切枪曲线由服务器权威状态驱动（真实点按 R/Q）。
    await page.keyboard.press('KeyR');
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const d = (window as unknown as DebugWindow).__netDebug?.getDebug();
            return d?.combat.hud.reloading ?? false;
          }),
        { timeout: 15_000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getWeaponAnimation?.()?.reloadBlend ?? 0,
          ),
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0.05);
    await shot(page, 'reload');
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const d = (window as unknown as DebugWindow).__netDebug?.getDebug();
            return d?.combat.hud.reloading ?? false;
          }),
        { timeout: 60_000 },
      )
      .toBe(false);

    const weaponBefore = await page.evaluate(
      () => (window as unknown as DebugWindow).__netDebug!.getDebug().combat.hud.weaponNumericId,
    );
    const switchCountBefore = await page.evaluate(
      () => (window as unknown as DebugWindow).__worldDebug?.getWeaponAnimation?.()?.switchCount ?? 0,
    );
    await page.keyboard.press('KeyQ');
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__netDebug?.getDebug().combat.hud.weaponNumericId ?? 0,
          ),
        { timeout: 20_000 },
      )
      .not.toBe(weaponBefore);
    // 服务器权威切枪触发 #151 动画曲线计数（低帧下瞬时 curve 可能被跳过采样，用计数断言）。
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getWeaponAnimation?.()?.switchCount ?? 0,
          ),
        { timeout: 10_000 },
      )
      .toBeGreaterThan(switchCountBefore);
    // 以 1.2s 调试曲线捕捉静态截图证据（不改变服务器状态）。
    await page.evaluate(() => {
      const w = window as unknown as {
        __worldDebug?: { triggerWeaponSwitch?: (duration?: number) => unknown };
      };
      w.__worldDebug?.triggerWeaponSwitch?.(1.2);
    });
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => (window as unknown as DebugWindow).__worldDebug?.getWeaponAnimation?.()?.switchBlend ?? 0,
          ),
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0.3);
    await shot(page, 'switch');
  });
});
