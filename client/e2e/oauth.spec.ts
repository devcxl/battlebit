import { request as playwrightRequest, test, expect } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

test.describe('GitHub OAuth login and explicit binding (mock provider)', () => {
  test.setTimeout(120_000);

  test('GitHub login exchanges one-time code and keeps JWT out of URL', async ({ page, context }) => {
    const suffix = uniqueSuffix();
    const mockSubject = `gh${suffix}`;
    await context.addCookies([
      { name: 'mock_github_user', value: mockSubject, domain: 'localhost', path: '/' },
    ]);

    const seenUrls: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) seenUrls.push(frame.url());
    });

    await page.goto('/');
    await page.getByTestId('github-login').click();
    await expect(page.getByTestId('profile-nickname')).toBeVisible({ timeout: 20_000 });

    // Callback page and final URL never expose tokens.
    for (const u of seenUrls) {
      expect(u).not.toContain('access_token');
      expect(u).not.toContain('eyJ');
      if (u.includes('/auth/callback')) {
        expect(u).toContain('code=');
        expect(u).not.toContain('refresh');
      }
    }
    const finalUrl = new URL(page.url());
    expect(finalUrl.pathname).toBe('/');
    expect(finalUrl.search).toBe('');

    const refresh = (await context.cookies()).find((c) => c.name === 'bb_refresh');
    expect(refresh).toBeTruthy();
    expect(refresh?.httpOnly).toBe(true);

    // Fresh reload restores the OAuth-created account through refresh rotation.
    await page.reload();
    await expect(page.getByTestId('profile-nickname')).toBeVisible();
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('identity-github')).toHaveText('GitHub：已绑定');
  });

  test('bind/unbind GitHub, reject unauthenticated calls, reset password via GitHub login', async ({
    page,
    context,
  }) => {
    const suffix = uniqueSuffix();
    const username = `oauth_${suffix}`;
    const nickname = `OAuth_${suffix}`;
    const oldPassword = 'OldPass123';
    const newPassword = 'NewPass456';
    const mockSubject = `bind${suffix}`;
    await context.addCookies([
      { name: 'mock_github_user', value: mockSubject, domain: 'localhost', path: '/' },
    ]);

    // Anonymous bind/unbind is rejected.
    const anon = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      const bindRes = await anon.post('/api/me/identities/github/bind', {
        data: { redirectUri: `${baseURL}/auth/callback` },
      });
      expect(bindRes.status()).toBe(401);
      const unbindRes = await anon.delete('/api/me/identities/github');
      expect(unbindRes.status()).toBe(401);
    } finally {
      await anon.dispose();
    }

    // Register + login local account.
    await page.goto('/');
    await page.getByTestId('tab-register').click();
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('昵称').fill(nickname);
    await page.getByLabel('密码').fill(oldPassword);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-notice')).toContainText('注册成功');

    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(oldPassword);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('identity-github')).toHaveText('GitHub：未绑定');

    // Bind GitHub through the mock provider (callback opens the account settings tab).
    await page.getByTestId('bind-github').click();
    await expect(page.getByTestId('profile-notice')).toContainText('GitHub 已绑定', { timeout: 20_000 });
    await expect(page.getByTestId('identity-github')).toHaveText('GitHub：已绑定');

    // Unbind then bind again.
    await page.getByTestId('unbind-github').click();
    await expect(page.getByTestId('profile-notice')).toContainText('已解绑 GitHub');
    await expect(page.getByTestId('identity-github')).toHaveText('GitHub：未绑定');
    await page.getByTestId('bind-github').click();
    await expect(page.getByTestId('identity-github')).toHaveText('GitHub：已绑定', { timeout: 20_000 });

    // Logout, then login through the bound GitHub identity.
    await page.getByTestId('logout-button').click();
    await expect(page.getByTestId('github-login')).toBeVisible();
    await page.getByTestId('github-login').click();
    await expect(page.getByTestId('profile-nickname')).toHaveText(nickname, { timeout: 20_000 });
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('identity-github')).toHaveText('GitHub：已绑定');

    // Reset the local password from the recent OAuth session.
    await page.getByLabel('GitHub 新密码').fill(newPassword);
    await page.getByTestId('reset-password-submit').click();
    await expect(page.getByTestId('profile-notice')).toContainText('已通过 GitHub 重设密码');

    // Old password fails, new password works.
    await page.getByTestId('logout-button').click();
    await expect(page.getByTestId('tab-login')).toBeVisible();
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(oldPassword);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-error')).toHaveText('invalid credentials');

    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(newPassword);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
  });
});
