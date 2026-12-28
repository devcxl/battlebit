import { test, expect, type Page } from '@playwright/test';

type VoiceStatus = {
  lifecycle: string;
  voiceSupported: boolean;
  message: string | null;
  micPermission: string;
  micSettings: Record<string, unknown> | null;
  captureMode: string | null;
  rnnoiseEnabled: boolean;
  rnnoiseActive: boolean;
  rnnoiseFailed: boolean;
  noiseSuppressionMode: string;
  transmitting: boolean;
  activeChannel: number | null;
  transportKind: string;
  framesSent: number;
  framesReceived: number;
  framesDecoded: number;
  framesPlayed: number;
  speakers: Array<{ key: string; speakerId: number; channel: number }>;
  activeSpeakers: Array<{ speakerId: number; channel: number }>;
  knownSpeakerIds: number[];
};

type VoiceDebug = {
  getDebugState: () => VoiceStatus;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  setRnnoiseEnabled: (enabled: boolean) => Promise<void>;
  pressPTT: (channel: 'spatial' | 'squad') => boolean;
  releasePTT: () => void;
  setEcho: (echo: boolean) => void;
  setTransportKind: (kind: 'wt-datagram' | 'ws-fallback') => void;
  setMutedPlayer: (playerId: string | number, muted: boolean) => void;
};

async function voiceState(page: Page): Promise<VoiceStatus> {
  return page.evaluate(() => {
    const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
    if (!api) throw new Error('voice debug api missing');
    return api.getDebugState();
  });
}

async function openVoiceSettings(page: Page): Promise<void> {
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-voice').click();
}

async function waitReady(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
    return api?.getDebugState().lifecycle === 'ready';
  });
}

test.describe('voice client browser chain', () => {
  test('local loopback: capture -> RNNoise -> Opus encode -> decode -> playback, with RNNoise toggle', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto('/');
    await openVoiceSettings(page);
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return api?.getDebugState().lifecycle === 'disabled' || api?.getDebugState().lifecycle === 'unsupported';
    });

    await page.getByTestId('voice-enable').click();
    await waitReady(page);
    let state = await voiceState(page);
    expect(state.captureMode).toBe('audioworklet');
    expect(state.micSettings).toMatchObject({ channelCount: 1, sampleRate: 48000 });
    expect(state.rnnoiseEnabled).toBe(true);
    expect(state.rnnoiseActive).toBe(true);
    expect(state.noiseSuppressionMode).toBe('rnnoise');

    // Single-tab self-listen loopback exercises encode + transport + decode + playback.
    await page.evaluate(() => {
      (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.setEcho(true);
    });
    expect(await page.evaluate(() => (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.pressPTT('spatial'))).toBe(true);
    await page.waitForFunction(
      () => {
        const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
        const s = api?.getDebugState();
        return !!s && s.framesSent > 0 && s.framesReceived > 0 && s.framesDecoded > 0 && s.framesPlayed > 0;
      },
      undefined,
      { timeout: 15_000 },
    );
    await page.evaluate(() => {
      (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.releasePTT();
    });
    state = await voiceState(page);
    expect(state.transportKind).toBe('wt-datagram');
    expect(state.speakers.length).toBeGreaterThan(0);

    // RNNoise off -> native suppression; on again -> RNNoise active.
    await page.getByTestId('voice-rnnoise').click();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return api?.getDebugState().rnnoiseActive === false;
    });
    state = await voiceState(page);
    expect(state.rnnoiseEnabled).toBe(false);
    expect(state.noiseSuppressionMode).toBe('native');
    await page.getByTestId('voice-rnnoise').click();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return api?.getDebugState().rnnoiseActive === true;
    });
    state = await voiceState(page);
    expect(state.noiseSuppressionMode).toBe('rnnoise');

    // PTT key remap + squad channel flags in status.
    await page.keyboard.down('KeyB');
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return api?.getDebugState().transmitting === true;
    });
    state = await voiceState(page);
    expect(state.activeChannel).toBe(1);
    await page.keyboard.up('KeyB');
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return api?.getDebugState().transmitting === false;
    });
    expect(pageErrors).toEqual([]);
  });

  test('two tabs: tab A microphone transmits over loopback and tab B decodes/plays', async ({ browser }) => {
    const context = await browser.newContext({ permissions: ['microphone'] });
    const pageA = await context.newPage();
    const pageB = await context.newPage();
    const errorsA: string[] = [];
    const errorsB: string[] = [];
    pageA.on('pageerror', (err) => errorsA.push(err.message));
    pageB.on('pageerror', (err) => errorsB.push(err.message));

    await pageA.goto('/');
    await pageB.goto('/');
    await Promise.all([openVoiceSettings(pageA), openVoiceSettings(pageB)]);
    await Promise.all([pageA.getByTestId('voice-enable').click(), pageB.getByTestId('voice-enable').click()]);
    await Promise.all([waitReady(pageA), waitReady(pageB)]);

    expect(await pageA.evaluate(() => (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.pressPTT('squad'))).toBe(true);
    await pageB.waitForFunction(
      () => {
        const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
        const s = api?.getDebugState();
        return !!s && s.framesReceived > 0 && s.framesDecoded > 0 && s.framesPlayed > 0;
      },
      undefined,
      { timeout: 15_000 },
    );
    await pageA.evaluate(() => {
      (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.releasePTT();
    });
    const stateB = await voiceState(pageB);
    expect(stateB.speakers.some((s) => s.channel === 1)).toBe(true);
    expect(stateB.framesSent).toBe(0);
    expect(errorsA).toEqual([]);
    expect(errorsB).toEqual([]);
    await context.close();
  });

  test('two tabs WS fallback: tab A transmits over ws-fallback and tab B decodes, shows speaking and persists mute', async ({ browser }) => {
    const context = await browser.newContext({ permissions: ['microphone'] });
    const pageA = await context.newPage();
    const pageB = await context.newPage();
    const errorsA: string[] = [];
    const errorsB: string[] = [];
    pageA.on('pageerror', (err) => errorsA.push(err.message));
    pageB.on('pageerror', (err) => errorsB.push(err.message));
    await pageA.goto('/');
    await pageB.goto('/');
    await Promise.all([openVoiceSettings(pageA), openVoiceSettings(pageB)]);
    await Promise.all([pageA.getByTestId('voice-enable').click(), pageB.getByTestId('voice-enable').click()]);
    await Promise.all([waitReady(pageA), waitReady(pageB)]);
    await Promise.all([
      pageA.evaluate(() => (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.setTransportKind('ws-fallback')),
      pageB.evaluate(() => (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.setTransportKind('ws-fallback')),
    ]);

    expect(await pageA.evaluate(() => (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.pressPTT('spatial'))).toBe(true);
    await pageB.waitForFunction(
      () => {
        const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
        const s = api?.getDebugState();
        return !!s && s.framesReceived > 0 && s.framesDecoded > 0 && s.framesPlayed > 0 && s.transportKind === 'ws-fallback';
      },
      undefined,
      { timeout: 15_000 },
    );
    await pageB.waitForSelector('[data-testid="voice-speaking-1"]');
    await pageB.getByTestId('voice-mute-1').click();
    await pageB.waitForSelector('[data-testid="voice-player-1"][data-muted="true"]');
    const muted = await pageB.evaluate(() => {
      const raw = localStorage.getItem('battlebit.voice.settings.v1');
      return raw ? (JSON.parse(raw) as { mutedPlayers?: string[] }).mutedPlayers ?? [] : [];
    });
    expect(muted).toContain('1');

    await pageA.evaluate(() => {
      (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice.releasePTT();
    });
    const stateB = await voiceState(pageB);
    expect(stateB.transportKind).toBe('ws-fallback');
    expect(stateB.knownSpeakerIds).toContain(1);
    expect(stateB.framesSent).toBe(0);
    expect(errorsA).toEqual([]);
    expect(errorsB).toEqual([]);
    await context.close();
  });

  test('RNNoise load failure falls back to native noise suppression and keeps voice working', async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __battlebitForceRnnoiseFailure?: boolean }).__battlebitForceRnnoiseFailure = true;
    });
    await page.goto('/');
    await openVoiceSettings(page);
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return !!api && api.getDebugState().lifecycle === 'disabled';
    });
    await page.getByTestId('voice-enable').click();
    await waitReady(page);
    const state = await voiceState(page);
    expect(state.rnnoiseActive).toBe(false);
    expect(state.rnnoiseFailed).toBe(true);
    expect(state.noiseSuppressionMode).toBe('native');
    expect(state.message ?? '').toContain('回退浏览器原生降噪');
    await page.evaluate(() => {
      const api = (window as unknown as { __battlebitVoice: VoiceDebug }).__battlebitVoice;
      api.setEcho(true);
      api.pressPTT('spatial');
    });
    await page.waitForFunction(
      () => {
        const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
        const s = api?.getDebugState();
        return !!s && s.framesSent > 0 && s.framesDecoded > 0 && s.framesPlayed > 0;
      },
      undefined,
      { timeout: 15_000 },
    );
  });

  test('disables voice and prompts when WebCodecs Opus is unavailable', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'AudioEncoder', { value: undefined, configurable: true });
      Object.defineProperty(window, 'AudioDecoder', { value: undefined, configurable: true });
    });
    await page.goto('/');
    await openVoiceSettings(page);
    await expect(page.getByTestId('voice-unsupported')).toBeVisible();
    await expect(page.getByTestId('voice-unsupported')).toContainText('语音已禁用');
    await expect(page.getByTestId('voice-enable')).toBeDisabled();
    const state = await voiceState(page);
    expect(state.voiceSupported).toBe(false);
    expect(state.lifecycle).toBe('unsupported');
  });

  test('microphone denial shows listen-only notice and disables transmit', async ({ page }) => {
    await page.addInitScript(() => {
      const denied = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      Object.defineProperty(navigator, 'mediaDevices', {
        value: { getUserMedia: denied },
        configurable: true,
      });
    });
    await page.goto('/');
    await openVoiceSettings(page);
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return !!api && api.getDebugState().lifecycle === 'disabled';
    });
    await page.getByTestId('voice-enable').click();
    await page.waitForFunction(() => {
      const api = (window as unknown as { __battlebitVoice?: VoiceDebug }).__battlebitVoice;
      return api?.getDebugState().lifecycle === 'listening-only';
    });
    await expect(page.getByTestId('voice-status')).toContainText('仅能收听语音');
    await expect(page.getByTestId('voice-ptt-spatial')).toBeDisabled();
    const state = await voiceState(page);
    expect(state.micPermission).toBe('denied');
    expect(state.transmitting).toBe(false);
  });
});
