import { request as playwrightRequest, test, expect } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

test.describe('local account auth flow', () => {
  test('register → login → refresh rotation → logout invalidates session', async ({ page, context }) => {
    const suffix = uniqueSuffix();
    const username = `e2e_${suffix}`;
    const nickname = `E2E_${suffix}`;
    const password = 'Passw0rd123';

    await page.goto('/');
    await expect(page.getByTestId('api-health')).toHaveText('正常');

    // Register.
    await page.getByTestId('tab-register').click();
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('昵称').fill(nickname);
    await page.getByLabel('密码').fill(password);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-notice')).toContainText('注册成功');

    // Login.
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(password);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

    const firstCookies = await context.cookies();
    const firstRefresh = firstCookies.find((c) => c.name === 'bb_refresh');
    expect(firstRefresh).toBeTruthy();
    expect(firstRefresh?.httpOnly).toBe(true);
    expect(firstRefresh?.sameSite).toBe('Lax');
    expect(firstRefresh?.secure).toBe(true);

    // Reload: the client restores the session via /api/auth/refresh, which
    // rotates the refresh cookie.
    await page.reload();
    await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
    const secondCookies = await context.cookies();
    const secondRefresh = secondCookies.find((c) => c.name === 'bb_refresh');
    expect(secondRefresh).toBeTruthy();
    expect(secondRefresh?.value).not.toBe(firstRefresh?.value);

    // Logout through UI (设置弹窗 → 账号与资料).
    await page.getByTestId('open-settings').click();
    await page.getByTestId('logout-button').click();
    await expect(page.getByTestId('tab-login')).toBeVisible();
    const afterLogout = (await context.cookies()).find((c) => c.name === 'bb_refresh');
    expect(afterLogout).toBeFalsy();

    // The logged-out refresh cookie and the older rotated cookie are invalid.
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      const stale = await api.post('/api/auth/refresh', {
        headers: { Cookie: `bb_refresh=${secondRefresh?.value}` },
      });
      expect(stale.status()).toBe(401);
      const older = await api.post('/api/auth/refresh', {
        headers: { Cookie: `bb_refresh=${firstRefresh?.value}` },
      });
      expect(older.status()).toBe(401);
    } finally {
      await api.dispose();
    }
  });

  test('nickname conflict, weak password and wrong credentials use expected errors', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      const username = `conf_${suffix}`;
      const nickname = `Conf_${suffix}`;
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);

      await page.goto('/');
      await expect(page.getByTestId('tab-register')).toBeVisible();

      // Nickname conflict.
      await page.getByTestId('tab-register').click();
      await page.getByLabel('用户名').fill(`other_${suffix}`);
      await page.getByLabel('昵称').fill(nickname.toLowerCase());
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('auth-error')).toHaveText('nickname_taken');

      // Weak password.
      await page.getByTestId('tab-register').click();
      await page.getByLabel('用户名').fill(`weak_${suffix}`);
      await page.getByLabel('昵称').fill(`Weak_${suffix}`);
      await page.getByLabel('密码').fill('weakpass');
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('auth-error')).toHaveText('invalid credentials');

      // Wrong credentials in login.
      await page.getByTestId('tab-login').click();
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill('WrongPass123');
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('auth-error')).toHaveText('invalid credentials');

      // Repeated failures hit the account rate limit.
      let limited = false;
      for (let i = 0; i < 6; i += 1) {
        const res = await api.post('/api/auth/login', {
          data: { username: `rl_${suffix}`, password: 'WrongPass123' },
        });
        if (res.status() === 429) {
          limited = true;
          expect((await res.json()).error).toBe('too many requests');
          break;
        }
        expect(res.status()).toBe(401);
        expect((await res.json()).error).toBe('invalid credentials');
      }
      expect(limited).toBe(true);
    } finally {
      await api.dispose();
    }
  });
});
