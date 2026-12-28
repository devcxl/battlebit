import { test, expect } from '@playwright/test';

type DebugState = {
  contextState: string;
  unlocked: boolean;
  totalKeySlots: number;
  readyKeySlots: number;
  totalPlayed: number;
  totalFallbacks: number;
  lastPlayed: { slotId: string; played: boolean; fallback?: boolean } | null;
  muted?: boolean;
};

type EventDebugState = {
  attempted: number;
  played: number;
  throttled: number;
  merged: number;
};

test.describe('runtime audio engine', () => {
  test('lazily loads audio after the first user gesture unlocks it', async ({ page }) => {
    const pageErrors: string[] = [];
    const wavRequests: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('request', (request) => {
      if (request.url().endsWith('.wav')) wavRequests.push(request.url());
    });

    await page.goto('/');
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-audio').click();
    const unlockButton = page.getByTestId('audio-unlock');
    await expect(unlockButton).toBeVisible();

    // Page load must not fetch any WAV assets before a user gesture.
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      const state = api?.getDebugState();
      return !!state && state.totalKeySlots > 0;
    });
    await page.waitForTimeout(250);
    const before = await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      return api!.getDebugState();
    });
    expect(before.readyKeySlots).toBe(0);
    expect(before.unlocked).toBe(false);
    expect(wavRequests).toHaveLength(0);

    // The click is a real browser user gesture that unlocks/resumes AudioContext
    // and starts loading key slots first; remaining slots load asynchronously.
    await unlockButton.click();

    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      const state = api?.getDebugState();
      return (
        !!state &&
        state.unlocked &&
        state.contextState === 'running' &&
        state.readyKeySlots === state.totalKeySlots &&
        state.lastPlayed?.slotId === 'ui_confirm' &&
        state.lastPlayed?.played === true &&
        state.totalPlayed >= 1
      );
    });
    expect(wavRequests.some((url) => url.includes('weapon_fire_rifle'))).toBe(true);

    const state = await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      return api!.getDebugState();
    });
    expect(state.unlocked).toBe(true);
    expect(state.contextState).toBe('running');
    expect(state.lastPlayed?.slotId).toBe('ui_confirm');
    expect(state.lastPlayed?.played).toBe(true);
    expect(state.readyKeySlots).toBe(state.totalKeySlots);
    expect(state.totalFallbacks).toBe(0);
    expect(pageErrors).toEqual([]);
  });

  test('maps gameplay/UI events to audio slots and respects volume/mute controls', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/');
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-audio').click();
    await page.getByTestId('audio-unlock').click();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      const state = api?.getDebugState();
      return !!state && state.unlocked && state.contextState === 'running';
    });

    const results = await page.evaluate(() => {
      const api = (
        window as unknown as {
          __battlebitAudio?: {
            playEvent?: (key: string, options?: Record<string, unknown>) => boolean;
            getDebugState?: () => DebugState;
            getEventDebugState?: () => EventDebugState;
          };
        }
      ).__battlebitAudio;
      if (!api?.playEvent) throw new Error('playEvent debug API missing');
      const before = api.getDebugState?.().totalPlayed ?? 0;
      const fire = api.playEvent('weapon_fire_ar', { position: { x: 0, y: 1.4, z: -2 } });
      const explosion = api.playEvent('explosion', { position: { x: 6, y: 0, z: 4 } });
      const capture = api.playEvent('ui_capture');
      const footstep = api.playEvent('footstep', { position: { x: 0, y: 0, z: 0 } });
      return {
        fire,
        explosion,
        capture,
        footstep,
        before,
        after: api.getDebugState?.().totalPlayed ?? 0,
        lastPlayed: api.getDebugState?.().lastPlayed ?? null,
        eventDebug: api.getEventDebugState?.() ?? null,
      };
    });
    expect(results.fire).toBe(true);
    expect(results.explosion).toBe(true);
    expect(results.capture).toBe(true);
    expect(results.footstep).toBe(true);
    expect(results.after).toBeGreaterThan(results.before);
    expect(['player_footstep', 'player_footstep_alt']).toContain(results.lastPlayed?.slotId ?? '');
    expect(results.lastPlayed?.played).toBe(true);
    expect(results.eventDebug?.attempted).toBeGreaterThanOrEqual(4);
    expect(results.eventDebug?.played).toBeGreaterThanOrEqual(4);

    // Mute/volume UI controls wire into the engine state.
    await page.getByTestId('audio-mute').check();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      return api?.getDebugState().muted === true;
    });
    await page.getByTestId('audio-mute').uncheck();
    await page.getByTestId('audio-master-volume').fill('0.4');
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      const state = api?.getDebugState();
      return !!state && Math.abs(state.masterVolume - 0.4) < 0.01 && state.muted === false;
    });
    expect(pageErrors).toEqual([]);
  });

  test('degrades to procedural synthesis when an asset fails to load', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    let failedOnce = false;
    await page.route('**/*weapon_fire_rifle*.wav', async (route) => {
      failedOnce = true;
      await route.fulfill({ status: 500, body: 'audio unavailable' });
    });
    await page.goto('/');
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-audio').click();
    await page.getByTestId('audio-unlock').click();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      const state = api?.getDebugState();
      return (
        !!state &&
        state.unlocked &&
        state.lastPlayed?.played === true &&
        state.totalFallbacks >= 1
      );
    });
    const state = await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      return api!.getDebugState();
    });
    expect(failedOnce).toBe(true);
    expect(state.totalFallbacks).toBeGreaterThanOrEqual(1);
    expect(state.lastPlayed?.slotId).toBe('ui_confirm');
    expect(state.lastPlayed?.played).toBe(true);
    expect(pageErrors).toEqual([]);
  });
});
