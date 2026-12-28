import { test, expect, type Page } from '@playwright/test';

function trackPage(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => requests.push(request.url()));
  return { consoleErrors, pageErrors, requests };
}

async function waitWorldReady(page: Page, mapId: string) {
  await page.waitForFunction(
    (expected) => {
      const debug = (window as unknown as { __worldDebug?: { mapId?: string; getStats?: () => unknown } })
        .__worldDebug;
      return debug?.mapId === expected && debug.getStats?.() != null;
    },
    mapId,
    { timeout: 60_000 },
  );
}

test.describe('perf loading budget & lazy assets', () => {
  test('anonymous first screen uses compact lazy assets, no WAV, zero console errors', async ({
    page,
  }, testInfo) => {
    const { consoleErrors, pageErrors, requests } = trackPage(page);
    await page.goto('/?map=saltline-2km');
    await waitWorldReady(page, 'saltline-2km');

    const urls = requests.join('\n');
    expect(urls).toContain('/maps/saltline-2km/render.meta.json');
    expect(urls).toContain('/maps/saltline-2km/terrain.bin.gz');
    expect(urls).toContain('/models/models.baked.json.gz');
    // Raw 15MB baked packages or old ?raw JS chunks must never be requested.
    expect(urls).not.toMatch(/render\.json(?!\?)/);
    expect(urls).not.toMatch(/collision\.json(?!\?)/);
    expect(urls).not.toMatch(/\/assets\/(render|collision)-.*\.js/);
    // Audio assets wait for the first unlock gesture.
    expect(requests.filter((url) => url.endsWith('.wav'))).toHaveLength(0);
    // E4: anonymous /api/auth/refresh must not emit a 401 console error.
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);

    await page.screenshot({ path: testInfo.outputPath('world-ready.png') });
    const timing = await page.evaluate(() => {
      const mark = (name: string) => performance.getEntriesByName(name)[0]?.startTime ?? null;
      return {
        interactiveMs: mark('battlebit:interactive'),
        worldReadyMs: mark('battlebit:world-ready'),
      };
    });
    expect(timing.interactiveMs).not.toBeNull();
    expect(timing.worldReadyMs).not.toBeNull();
  });

  test('loads WAV assets only after the audio unlock gesture', async ({ page }) => {
    const { requests } = trackPage(page);
    await page.goto('/?map=saltline-2km');
    await waitWorldReady(page, 'saltline-2km');
    expect(requests.filter((url) => url.endsWith('.wav'))).toHaveLength(0);
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-audio').click();
    expect(requests.filter((url) => url.endsWith('.wav'))).toHaveLength(0);
    await page.getByTestId('audio-unlock').click();
    await page.waitForFunction(() => {
      const api = (
        window as unknown as {
          __battlebitAudio?: {
            getDebugState: () => { readyKeySlots: number; totalKeySlots: number; unlocked: boolean };
          };
        }
      ).__battlebitAudio;
      const state = api?.getDebugState();
      return !!state && state.unlocked && state.readyKeySlots === state.totalKeySlots;
    });
    expect(requests.filter((url) => url.endsWith('.wav')).length).toBeGreaterThanOrEqual(5);
  });

  test('training-400m loads on demand without requesting saltline data', async ({ page }) => {
    const { requests } = trackPage(page);
    await page.goto('/?map=training-400m');
    await waitWorldReady(page, 'training-400m');
    const urls = requests.join('\n');
    expect(urls).toContain('/maps/training-400m/render.meta.json');
    expect(urls).toContain('/maps/training-400m/terrain.bin.gz');
    expect(urls).not.toContain('/maps/saltline-2km/');
  });

  test('shows loading skeleton/progress and retries after a map load failure', async ({ page }, testInfo) => {
    let terrainRequests = 0;
    let delayFirst = true;
    await page.route('**/maps/saltline-2km/terrain.bin.gz', async (route) => {
      terrainRequests += 1;
      if (terrainRequests === 1) {
        if (delayFirst) await new Promise((resolve) => setTimeout(resolve, 150));
        await route.abort();
        return;
      }
      await route.continue();
    });

    await page.goto('/?map=saltline-2km');
    // Loading overlay is visible with progress while the delayed fetch is in flight.
    await expect(page.getByTestId('world-loading-overlay')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('world-loading.png') });

    await expect(page.getByTestId('world-load-error')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('world-load-error.png') });
    await page.getByTestId('world-load-retry').click();
    await waitWorldReady(page, 'saltline-2km');
    await expect(page.getByTestId('world-loading-overlay')).toHaveCount(0);
    expect(terrainRequests).toBeGreaterThanOrEqual(2);
  });

  test('degrades to placeholder models when model data fails and can retry', async ({ page }) => {
    let modelRequests = 0;
    await page.route('**/models/models.baked.json.gz', async (route) => {
      modelRequests += 1;
      if (modelRequests === 1) {
        await route.abort();
        return;
      }
      await route.continue();
    });

    await page.goto('/?map=training-400m');
    await waitWorldReady(page, 'training-400m');
    await expect(page.getByTestId('world-load-warning')).toBeVisible();
    const fallback = await page.evaluate(() => {
      const debug = (window as unknown as {
        __worldDebug?: { getModelInfo: () => { characters: { fallback: boolean } } };
      }).__worldDebug;
      return debug?.getModelInfo().characters.fallback;
    });
    expect(fallback).toBe(true);

    await page.getByTestId('world-model-retry').click();
    await page.waitForFunction(() => {
      const debug = (window as unknown as {
        __worldDebug?: { getModelInfo: () => { characters: { fallback: boolean } } };
      }).__worldDebug;
      return debug?.getModelInfo().characters.fallback === false;
    });
    await expect(page.getByTestId('world-load-warning')).toHaveCount(0);
    expect(modelRequests).toBeGreaterThanOrEqual(2);
  });
});
