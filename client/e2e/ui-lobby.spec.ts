import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

async function waitWorldReady(page: Page, mapId?: string): Promise<void> {
  await page.waitForFunction(
    (expectedMap) => {
      const w = window as unknown as { __worldDebug?: { mapId: string; getStats: () => unknown } };
      return Boolean(w.__worldDebug && w.__worldDebug.getStats() && (!expectedMap || w.__worldDebug.mapId === expectedMap));
    },
    mapId,
    { timeout: 60_000 },
  );
}

test.describe('UI refactor A: single join flow, scene state and lobby IA (#157)', () => {
  test('lobby start-first, settings modal, debug hidden by default and Esc/focus behaviour', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const username = `ui_${suffix}`;
    const nickname = `UI_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
      expect(created.status()).toBe(201);
    } finally {
      await api.dispose();
    }

    await page.goto('/');
    await expect(page.getByTestId('api-health')).toHaveText('正常');
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(password);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

    // Lobby start-first IA: quick join + server list + loadout are visible first;
    // account/voice/audio/stats are collected into the settings modal.
    await expect(page.getByTestId('start-game')).toBeVisible();
    await expect(page.getByTestId('net-connect')).toBeVisible();
    await expect(page.getByTestId('servers-panel')).toBeVisible();
    await expect(page.getByTestId('lobby-loadout-summary')).toBeVisible();
    await expect(page.getByTestId('loadout-panel')).toHaveCount(0);
    await page.getByTestId('lobby-loadout-open').click();
    await expect(page.getByTestId('loadout-panel')).toBeVisible();
    await page.getByTestId('loadout-modal-close').click();
    await expect(page.getByTestId('lobby-loadout-modal')).toHaveCount(0);
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();

    // No developer / outdated copy in the lobby.
    const lobbyText = await page.getByTestId('lobby-panel').innerText();
    expect(lobbyText).not.toContain('后续里程碑接入');
    expect(lobbyText).not.toMatch(/T8|T12|T15|T28/);
    expect(lobbyText).not.toContain('占位实体');

    // Debug panels are hidden by default (not present for world-debug).
    await waitWorldReady(page);
    await expect(page.getByTestId('world-debug')).toHaveCount(0);
    await expect(page.getByTestId('net-panel')).toBeHidden();

    // Settings modal tabs + Escape closes the modal.
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await expect(page.getByTestId('account-settings')).toBeVisible();
    await page.getByTestId('settings-tab-game').click();
    await expect(page.getByTestId('settings-game')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();

    // F3 explicitly toggles debug readouts.
    await page.keyboard.press('F3');
    await expect(page.getByTestId('net-panel')).toBeVisible();
    await expect(page.getByTestId('world-debug')).toBeVisible();
    await page.keyboard.press('F3');
    await expect(page.getByTestId('net-panel')).toBeHidden();
    await expect(page.getByTestId('world-debug')).toHaveCount(0);
  });

  test('single join flow: quick join enters first person once, hides workbench/debug, menu opens loadout/settings, leave restores lobby map', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const suffix = uniqueSuffix();
    const username = `uijoin_${suffix}`;
    const nickname = `UIJoin_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
      expect(created.status()).toBe(201);
    } finally {
      await api.dispose();
    }

    const wsUrls: string[] = [];
    page.on('websocket', (ws) => {
      if (ws.url().endsWith('/ws')) wsUrls.push(ws.url());
    });

    // Non-default map preselection must be restored when leaving a room.
    await page.goto('/?map=training-400m');
    await expect(page.getByTestId('api-health')).toHaveText('正常');
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('密码').fill(password);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

    // Double click must still create only one GameSession connection.
    await page.getByTestId('net-connect').evaluate((el) => {
      (el as HTMLButtonElement).click();
      (el as HTMLButtonElement).click();
    });
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 20_000 });
    expect(wsUrls).toHaveLength(1);

    // Scene state: lobby workbench hidden, HUD visible, debug hidden by default.
    await expect(page.getByTestId('lobby-panel')).toHaveCount(0);
    await expect(page.getByTestId('world-debug')).toHaveCount(0);
    await expect(page.getByTestId('net-panel')).toBeHidden();
    await expect(page.getByTestId('game-topbar')).toBeVisible();
    await expect(page.getByTestId('join-joined')).toContainText('房间');
    await expect(page.getByTestId('pointer-lock-hint')).toContainText('按 Esc');

    // First person is entered automatically once the room map world is attached.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as { __worldDebug?: { getFirstPerson: () => boolean } };
            return w.__worldDebug?.getFirstPerson() ?? false;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);
    await waitWorldReady(page);

    // In-game menu opens loadout & settings; changing loadout sends to the live session.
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
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('game-menu')).toHaveCount(0);

    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();

    // Leave room: back to lobby, single session closed, map preselection restored.
    await page.getByTestId('game-menu-button').click();
    await page.getByTestId('net-disconnect').click();
    await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('battle-hud')).toHaveCount(0);
    await expect(page.getByTestId('join-status')).toHaveCount(0);
    await waitWorldReady(page, 'training-400m');
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as { __worldDebug?: { getFirstPerson: () => boolean } };
            return w.__worldDebug?.getFirstPerson() ?? false;
          }),
        { timeout: 15_000 },
      )
      .toBe(false);

    // Joining from the server list uses the same single flow.
    await expect
      .poll(async () => page.locator('[data-testid^="join-room"]').count(), { timeout: 10_000 })
      .toBeGreaterThan(0);
    await page.locator('[data-testid^="join-room"]').first().click();
    await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('lobby-panel')).toHaveCount(0);
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as { __worldDebug?: { getFirstPerson: () => boolean } };
            return w.__worldDebug?.getFirstPerson() ?? false;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);
    expect(wsUrls).toHaveLength(2);
  });
});
