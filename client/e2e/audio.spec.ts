import { test, expect } from '@playwright/test';

type DebugState = {
  contextState: string;
  unlocked: boolean;
  totalKeySlots: number;
  readyKeySlots: number;
  totalPlayed: number;
  totalFallbacks: number;
  lastPlayed: { slotId: string; played: boolean; fallback?: boolean } | null;
};

test.describe('runtime audio engine', () => {
  test('plays a key sound after a user gesture unlocks audio', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/');
    const unlockButton = page.getByTestId('audio-unlock');
    await expect(unlockButton).toBeVisible();

    // Key slots are loaded first; remaining slots load asynchronously later.
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      if (!api) return false;
      const state = api.getDebugState();
      return state.totalKeySlots > 0 && state.readyKeySlots === state.totalKeySlots;
    });

    // The click is a real browser user gesture that unlocks/resumes AudioContext.
    await unlockButton.click();

    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: { getDebugState: () => DebugState } })
        .__battlebitAudio;
      const state = api?.getDebugState();
      return (
        !!state &&
        state.unlocked &&
        state.contextState === 'running' &&
        state.lastPlayed?.slotId === 'ui_confirm' &&
        state.lastPlayed?.played === true &&
        state.totalPlayed >= 1
      );
    });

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
});
