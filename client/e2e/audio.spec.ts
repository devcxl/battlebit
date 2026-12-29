import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const EVIDENCE_DIR = resolve(
  process.cwd(),
  process.env.E2E_AUDIO_EVIDENCE_DIR ?? '../docs/dev/audio-b',
);

type PlayResult = {
  slotId: string;
  played: boolean;
  reason?: string;
  gain?: number;
  bus?: string;
  pan?: number;
  pitchSemitones?: number;
  volumeDb?: number;
  attenuation?: number;
};

type DebugState = {
  contextState: string;
  unlocked: boolean;
  totalKeySlots: number;
  readyKeySlots: number;
  totalPlayed: number;
  totalFallbacks: number;
  lastPlayed: PlayResult | null;
  muted?: boolean;
  masterVolume?: number;
  busVolumes?: Record<string, number>;
  busGains?: Record<string, number>;
  busDb?: Record<string, number | null>;
  voiceDucking?: boolean;
  paused?: boolean;
  degraded?: string | null;
  panSupported?: boolean;
  analyserAvailable?: boolean;
  feedbackScale?: number;
  slots?: Array<{ id: string; status: string; fallback: boolean; key: boolean }>;
};

type AudioApi = {
  getDebugState: () => DebugState;
  play: (slotId: string, options?: Record<string, unknown>) => PlayResult;
  unlock: () => Promise<boolean>;
  setMasterVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
  setBusVolume?: (bus: string, volume: number) => void;
  setVoiceActivity?: (active: boolean) => void;
  setFeedbackIntensity?: (patch: Record<string, unknown>) => void;
  setListener?: (position: { x: number; y: number; z: number }, yaw?: number) => void;
  sampleMasterPeak?: () => number | null;
  playEvent?: (key: string, options?: Record<string, unknown>) => boolean;
  getEventDebugState?: () => EventDebugState;
  engine?: { stopAll: () => void };
};

async function audioState(page: Page): Promise<DebugState> {
  return page.evaluate(() => {
    const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
    if (!api) throw new Error('audio debug api missing');
    return api.getDebugState();
  });
}

async function openAudioTab(page: Page): Promise<void> {
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-audio').click();
}

async function unlockAudio(page: Page): Promise<void> {
  await page.getByTestId('audio-unlock').click();
  await page.waitForFunction(() => {
    const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
    const state = api?.getDebugState();
    return !!state && state.unlocked && state.contextState === 'running' && state.readyKeySlots === state.totalKeySlots;
  });
}

async function samplePeak(page: Page, durationMs: number): Promise<number> {
  return page.evaluate(async (ms) => {
    const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
    let max = 0;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const peak = api?.sampleMasterPeak?.();
      if (typeof peak === 'number' && peak > max) max = peak;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    return max;
  }, durationMs);
}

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

    // #168 新增 3 个 UI 槽位同样只在解锁后按需加载（非关键音）。
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      const slots = api?.getDebugState().slots ?? [];
      return ['ui_ticket_warning', 'ui_victory', 'ui_defeat'].every((id) => {
        const slot = slots.find((s) => s.id === id);
        return slot && (slot.status === 'ready' || slot.status === 'fallback');
      });
    });
    expect(wavRequests.some((url) => url.includes('ui_ticket_warning'))).toBe(true);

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


test.describe('runtime mixer, spatialisation, visibility and signal evidence (#169)', () => {
  test('mixer buses persist, analyser shows nonzero→mute→unmute, pan/variation/ducking/feedback and visibility pause', async ({ page }) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await openAudioTab(page);

    // 滑条 gain²→dB 并持久化到 localStorage。
    await page.getByTestId('audio-bus-sfx').fill('0.5');
    await page.getByTestId('audio-master-volume').fill('0.8');
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      const state = api?.getDebugState();
      return !!state && Math.abs((state.busVolumes?.sfx ?? 0) - 0.5) < 0.01;
    });
    const persisted = await audioState(page);
    expect(persisted.busVolumes?.sfx).toBeCloseTo(0.5, 2);
    expect(persisted.busGains?.sfx).toBeCloseTo(0.25, 2);
    expect(persisted.busDb?.sfx).toBeCloseTo(20 * Math.log10(0.25), 1);
    expect(persisted.busGains?.master).toBeCloseTo(0.64, 2);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('battlebit.audio.settings.v1') ?? '{}'));
    expect(stored).toMatchObject({ sfx: 0.5, master: 0.8 });

    // 刷新后设置保留，且仍未预加载 WAV。
    await page.reload();
    await openAudioTab(page);
    await expect(page.getByTestId('audio-bus-sfx')).toHaveValue('0.5');
    await expect(page.getByTestId('audio-master-volume')).toHaveValue('0.8');
    const restored = await audioState(page);
    expect(restored.busVolumes?.sfx).toBeCloseTo(0.5, 2);
    expect(restored.readyKeySlots).toBe(0);
    await unlockAudio(page);
    await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      api?.setBusVolume?.('master', 1);
      api?.setBusVolume?.('sfx', 1);
    });

    // 信号路径：AnalyserNode 在 Master 之后，非零 → 静音归零 → 恢复非零。
    const analyserReady = await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      return api?.getDebugState().analyserAvailable === true;
    });
    expect(analyserReady).toBeTruthy();
    await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      api?.play('ambience_wind');
    });
    await page.waitForTimeout(200);
    const peakBefore = await samplePeak(page, 350);
    expect(peakBefore).toBeGreaterThan(0.002);

    await page.getByTestId('audio-mute').check();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      return api?.getDebugState().muted === true;
    });
    await page.waitForTimeout(250);
    const peakMuted = await samplePeak(page, 250);
    expect(peakMuted).toBeLessThan(0.001);

    await page.getByTestId('audio-mute').uncheck();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      return api?.getDebugState().muted === false;
    });
    await page.waitForTimeout(150);
    const peakAfter = await samplePeak(page, 350);
    expect(peakAfter).toBeGreaterThan(0.002);
    await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      api?.engine?.stopAll();
    });

    // 空间声像、变体限幅、ducking 独立、反馈强度缩放。
    const runtime = await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      if (!api) throw new Error('missing audio api');
      api.setListener?.({ x: 0, y: 0, z: 0 }, 0);
      const right = api.play('weapon_fire_rifle', {
        position: { x: 4, y: 0, z: 0 },
        variation: { pitchSemitones: 9, volumeDb: -9 },
      });
      const left = api.play('weapon_fire_pistol', { position: { x: -4, y: 0, z: 0 } });
      const randomFire = [0, 1, 2, 3, 4].map(() =>
        api.play('ui_click', { variation: undefined as never }),
      );
      const beforeDuck = api.getDebugState();
      api.setVoiceActivity?.(true);
      const ducking = api.getDebugState();
      api.setVoiceActivity?.(false);
      const afterDuck = api.getDebugState();
      const beforeFeedback = api.getDebugState().feedbackScale ?? 1;
      api.setFeedbackIntensity?.({ reducedMotion: true, shakeIntensity: 0, hitStopScale: 0 });
      const feedback = api.getDebugState();
      return {
        right,
        left,
        randomFire: randomFire.map((r) => ({ pitch: r.pitchSemitones, vol: r.volumeDb, gain: r.gain })),
        panSupported: beforeDuck.panSupported,
        beforeSfx: beforeDuck.busVolumes?.sfx,
        ducking: ducking.voiceDucking,
        duckedSfx: ducking.busVolumes?.sfx,
        duckedGains: ducking.busGains,
        afterDuck: afterDuck.voiceDucking,
        beforeFeedback,
        afterFeedback: feedback.feedbackScale,
        busUi: api.getDebugState().busVolumes?.ui,
      };
    });
    expect(runtime.right.played).toBe(true);
    expect(runtime.right.pan).toBeGreaterThan(0.7);
    // 变体超出 ±1 半音 / ±2 dB 时被硬限幅。
    expect(runtime.right.pitchSemitones).toBe(1);
    expect(runtime.right.volumeDb).toBe(-2);
    expect(runtime.left.played).toBe(true);
    expect(runtime.left.pan).toBeLessThan(-0.7);
    expect(Math.abs(runtime.left.pitchSemitones ?? 0)).toBeLessThanOrEqual(1);
    expect(Math.abs(runtime.left.volumeDb ?? 0)).toBeLessThanOrEqual(2);
    for (const sample of runtime.randomFire) {
      expect(Math.abs(sample.pitch ?? 0)).toBeLessThanOrEqual(1);
      expect(Math.abs(sample.vol ?? 0)).toBeLessThanOrEqual(2);
    }
    expect(runtime.panSupported).toBe(true);
    expect(runtime.ducking).toBe(true);
    expect(runtime.duckedSfx).toBeCloseTo(runtime.beforeSfx ?? 1, 5);
    expect(runtime.afterDuck).toBe(false);
    expect(runtime.afterFeedback ?? 1).toBeLessThan(runtime.beforeFeedback);
    expect(runtime.afterFeedback ?? 0).toBeGreaterThanOrEqual(0.4);

    // 切标签页（visibilitychange）暂停/恢复，不叠播不静音。
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      const state = api?.getDebugState();
      return state?.paused === true && state.contextState === 'suspended';
    });
    const pausedPlay = await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      return api?.play('ui_confirm');
    });
    expect(pausedPlay?.played).toBe(false);
    expect(pausedPlay?.reason).toBe('paused');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      const state = api?.getDebugState();
      return state?.paused === false && state.contextState === 'running';
    });
    const afterResume = await page.evaluate(() => {
      const api = (window as unknown as { __battlebitAudio?: AudioApi }).__battlebitAudio;
      return api?.play('ui_confirm');
    });
    expect(afterResume?.played).toBe(true);
    expect((await audioState(page)).muted).toBe(false);

    // 截图 + 信号证据落盘（docs/dev/audio-b，体积受控）。
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    await page.getByTestId('settings-tab-audio').click();
    await page.screenshot({
      path: resolve(EVIDENCE_DIR, 'mixer-settings.jpg'),
      type: 'jpeg',
      quality: 72,
    });
    writeFileSync(
      resolve(EVIDENCE_DIR, 'signal-evidence.json'),
      JSON.stringify(
        {
          browser: 'Chromium headless (SwiftShader)',
          signal: { peakBefore, peakMuted, peakAfter },
          buses: {
            sfxSlider: 0.5,
            sfxGain: 0.25,
            sfxDb: 20 * Math.log10(0.25),
            masterSlider: 0.8,
            masterGain: 0.64,
          },
          spatial: { rightPan: runtime.right.pan, leftPan: runtime.left.pan },
          variation: { rightPitch: runtime.right.pitchSemitones, rightVolumeDb: runtime.right.volumeDb },
          ducking: { active: runtime.ducking, sfxSliderAfterDuck: runtime.duckedSfx },
          feedbackScale: runtime.afterFeedback,
          visibility: { pausedPlay: pausedPlay?.reason, resumedPlay: afterResume?.played },
          notes:
            'AnalyserNode sample peak after Master (digital sample peak, not BS.1770 true-peak); assets measured offline by Go audio-import (independently verified in docs/dev/audio-b.md).',
        },
        null,
        2,
      ),
    );
    expect(pageErrors).toEqual([]);
  });

  test('degrades with clear prompt when Web Audio is unavailable', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(window, 'AudioContext', { value: undefined, configurable: true });
      Object.defineProperty(window, 'webkitAudioContext', { value: undefined, configurable: true });
    });
    await page.goto('/');
    await openAudioTab(page);
    await page.getByTestId('audio-unlock').click();
    await expect(page.getByTestId('audio-degraded')).toBeVisible();
    await expect(page.getByTestId('audio-degraded')).toContainText('Web Audio 不可用');
    await expect(page.getByTestId('audio-degraded')).toContainText('降级');
    expect((await audioState(page)).contextState).toBe('unavailable');
    expect(pageErrors).toEqual([]);
  });
});
