import { AudioEngine, VOICE_DUCK_AMB_DB, VOICE_DUCK_SFX_DB, busForCategory, computeStereoPan, isCriticalFeedbackSlot, isFeedbackSlot } from './engine';
import { FakeAudioContext } from './fake-context';
import { defaultAudioAssetUrls, defaultAudioManifest } from './manifest-data';
import {
  AUDIO_SETTINGS_KEY,
  AudioSettingsStore,
  dbToGain,
  gainToDb,
  sanitizeAudioSettings,
  sliderToDb,
  sliderToGain,
} from './settings';
import { synthesizeFallbackSamples } from './synthesis';
import type { AudioBufferLike, AudioCategory, AudioContextLike, AudioLoader, AudioManifest, AudioSlot } from './types';

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    map,
  };
}

function makeSlot(overrides: Partial<AudioSlot> & { id: string }): AudioSlot {
  const category: AudioCategory = overrides.category ?? 'combat';
  return {
    id: overrides.id,
    category,
    key: overrides.key ?? false,
    loop: overrides.loop ?? false,
    spatial: overrides.spatial ?? true,
    maxConcurrent: overrides.maxConcurrent ?? 4,
    priority: overrides.priority ?? 5,
    refDistance: overrides.refDistance ?? 4,
    maxDistance: overrides.maxDistance ?? 100,
    rolloff: overrides.rolloff ?? 1,
    volume: overrides.volume ?? 0.8,
    description: overrides.description ?? 'test slot',
    synth: overrides.synth,
    variation: overrides.variation,
    asset:
      overrides.asset ?? {
        file: `${overrides.id}.wav`,
        sha256: '0'.repeat(64),
        format: {
          container: 'wav',
          codec: 'pcm_s16le',
          sampleRate: 22050,
          channels: 1,
          durationSeconds: 0.2,
          peak: 0.89,
        },
        source: {
          type: 'procedural',
          origin: 'project-generated',
          description: 'test',
          license: 'CC0-1.0',
        },
        processing: [{ step: 'procedural_dsp_synthesis', summary: 'test' }],
      },
  };
}

function makeManifest(slots: AudioSlot[]): AudioManifest {
  return {
    schemaVersion: 'battlebit.audio-manifest/v1',
    compliance: { rawGameAssetsIncluded: false, rawAudioPolicy: 'test', riskNotice: 'test' },
    slots,
  };
}

function makeBuffer(ctx: AudioContextLike): AudioBufferLike {
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.1));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = 0.5;
  return buffer;
}

const readyLoader: AudioLoader = async (_slot, ctx) => makeBuffer(ctx);

describe('audio settings: slider gain² → dB, mute, persistence', () => {
  it('maps 0..1 sliders to gain² and dB with silence at 0', () => {
    expect(sliderToGain(0)).toBe(0);
    expect(sliderToGain(0.5)).toBeCloseTo(0.25, 8);
    expect(sliderToGain(1)).toBe(1);
    expect(sliderToGain(2)).toBe(1);
    expect(sliderToGain(-1)).toBe(0);
    expect(sliderToDb(0)).toBeNull();
    expect(sliderToDb(0.5)).toBeCloseTo(20 * Math.log10(0.25), 6);
    expect(gainToDb(0)).toBeNull();
    expect(gainToDb(1)).toBeCloseTo(0, 8);
    expect(dbToGain(-6)).toBeCloseTo(0.501187, 5);
  });

  it('sanitizes and persists through localStorage', () => {
    const storage = fakeStorage();
    const store = new AudioSettingsStore(storage);
    expect(store.get()).toEqual({ master: 1, sfx: 1, ui: 1, voice: 1, ambience: 1, muted: false });
    store.update({ master: 0.5, sfx: 0, ui: 2, voice: -3, ambience: 0.8, muted: true });
    expect(store.get()).toEqual({ master: 0.5, sfx: 0, ui: 1, voice: 0, ambience: 0.8, muted: true });
    const raw = JSON.parse(storage.getItem(AUDIO_SETTINGS_KEY) ?? '{}');
    expect(raw).toMatchObject({ master: 0.5, sfx: 0, muted: true });
    const restored = new AudioSettingsStore(storage);
    expect(restored.get()).toMatchObject({ master: 0.5, sfx: 0, ambience: 0.8, muted: true });
    expect(sanitizeAudioSettings(null)).toEqual({ master: 1, sfx: 1, ui: 1, voice: 1, ambience: 1, muted: false });
    expect(sanitizeAudioSettings({ master: 'x', muted: 'yes' })).toMatchObject({ master: 1, muted: false });
  });
});

describe('bus graph (Master / SFX / UI / Voice / Ambience)', () => {
  it('routes categories to buses and applies per-bus gain² with persistence and 0 mute', async () => {
    const storage = fakeStorage();
    const store = new AudioSettingsStore(storage);
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({ id: 'ui_s', category: 'ui', spatial: false, priority: 6 }),
      makeSlot({ id: 'amb', category: 'ambient', spatial: false, loop: true, priority: 2 }),
      makeSlot({ id: 'shot_s', category: 'combat', spatial: false, priority: 9 }),
    ]);
    const engine = new AudioEngine({
      manifest,
      createContext: () => ctx,
      loader: readyLoader,
      settingsStore: store,
    });
    await engine.whenAllReady();
    engine.setListener({ x: 0, y: 0, z: 0 }, 0);

    const ui = engine.play('ui_s');
    const amb = engine.play('amb');
    const shot = engine.play('shot_s');
    expect(ui.played && amb.played && shot.played).toBe(true);
    expect(ui.bus).toBe('ui');
    expect(amb.bus).toBe('ambience');
    expect(shot.bus).toBe('sfx');
    expect(busForCategory('ui')).toBe('ui');
    expect(busForCategory('ambient')).toBe('ambience');
    expect(busForCategory('weapon')).toBe('sfx');
    expect(busForCategory('medical')).toBe('sfx');

    // createdGains[0] is master, then ui, voice, sfx, sfxCritical, sfxDuck, ambience, ambDuck.
    const masterNode = ctx.createdGains[0];
    const uiBus = ctx.createdGains[1];
    const voiceBus = ctx.createdGains[2];
    const sfxBus = ctx.createdGains[3];
    const ambBus = ctx.createdGains[6];

    engine.setBusVolume('master', 0.5);
    engine.setBusVolume('sfx', 0.5);
    engine.setBusVolume('ui', 0);
    engine.setBusVolume('voice', 0.3);
    engine.setBusVolume('ambience', 1);
    expect(masterNode.gain.value).toBeCloseTo(0.25, 8);
    expect(sfxBus.gain.value).toBeCloseTo(0.25, 8);
    expect(uiBus.gain.value).toBe(0);
    expect(voiceBus.gain.value).toBeCloseTo(0.09, 8);
    expect(ambBus.gain.value).toBeCloseTo(1, 8);
    expect(sliderToDb(0)).toBeNull();
    expect(engine.getDebugState().busVolumes).toMatchObject({ master: 0.5, sfx: 0.5, ui: 0 });
    expect(engine.getDebugState().busGains.sfx).toBeCloseTo(0.25, 8);
    expect(engine.getDebugState().busDb.master).toBeCloseTo(20 * Math.log10(0.25), 6);
    expect(engine.getDebugState().busDb.ui).toBeNull();
    expect(engine.getVoiceOutputGain()).toBeCloseTo(0.09, 8);

    // Persisted values survive a new store / engine instance.
    const restored = new AudioSettingsStore(storage);
    expect(restored.get()).toMatchObject({ master: 0.5, sfx: 0.5, ui: 0, voice: 0.3, ambience: 1 });

    engine.setMuted(true);
    expect(masterNode.gain.value).toBe(0);
    expect(engine.getVoiceOutputGain()).toBe(0);
    expect(engine.getDebugState().degraded).toBeNull();
    // Player bus slider unchanged by mute.
    expect(sfxBus.gain.value).toBeCloseTo(0.25, 8);
    engine.setMuted(false);
    expect(masterNode.gain.value).toBeCloseTo(0.25, 8);
  });

  it('routes critical feedback through the un-ducked branch while normal SFX ducks', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({ id: 'low_combat', category: 'movement', spatial: false, priority: 3 }),
      makeSlot({ id: 'high_combat', category: 'combat', spatial: false, priority: 9 }),
    ]);
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader: readyLoader });
    await engine.whenAllReady();
    const lowSlot = engine.manifest.slots.find((s) => s.id === 'low_combat')!;
    const highSlot = engine.manifest.slots.find((s) => s.id === 'high_combat')!;
    expect(isCriticalFeedbackSlot(lowSlot)).toBe(false);
    expect(isCriticalFeedbackSlot(highSlot)).toBe(true);
    expect(isFeedbackSlot(highSlot)).toBe(true);
    expect(isFeedbackSlot(lowSlot)).toBe(false);

    // gains: 0 master, 1 ui, 2 voice, 3 sfx, 4 sfxCritical, 5 sfxDuck, 6 ambience, 7 ambDuck.
    const sfxBus = ctx.createdGains[3];
    const sfxCritical = ctx.createdGains[4];
    const sfxDuck = ctx.createdGains[5];
    const ambDuck = ctx.createdGains[7];
    engine.setBusVolume('sfx', 0.8);
    engine.setVoiceActivity(true);
    expect(engine.getDebugState().voiceDucking).toBe(true);
    expect(sfxDuck.gain.value).toBeCloseTo(dbToGain(VOICE_DUCK_SFX_DB), 6);
    expect(ambDuck.gain.value).toBeCloseTo(dbToGain(VOICE_DUCK_AMB_DB), 6);
    expect(sfxCritical.gain.value).toBe(1);
    // Ducking never overwrites player's SFX slider.
    expect(sfxBus.gain.value).toBeCloseTo(sliderToGain(0.8), 8);
    expect(engine.getBusVolumes().sfx).toBe(0.8);

    engine.setVoiceActivity(false);
    expect(sfxDuck.gain.value).toBe(1);
    expect(ambDuck.gain.value).toBe(1);
    expect(sfxBus.gain.value).toBeCloseTo(sliderToGain(0.8), 8);
  });
});

describe('spatial panning, variation and feedback scaling', () => {
  it('computes stereo pan from listener yaw and creates StereoPanner nodes', async () => {
    expect(computeStereoPan({ x: 4, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, 4)).toBeCloseTo(0.75, 6);
    expect(computeStereoPan({ x: -4, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, 4)).toBeCloseTo(-0.75, 6);
    expect(computeStereoPan({ x: 0, y: 0, z: -4 }, { x: 0, y: 0, z: 0 }, 0, 4)).toBeCloseTo(0, 6);
    expect(computeStereoPan({ x: 0, y: 0, z: -4 }, { x: 0, y: 0, z: 0 }, Math.PI / 2, 4)).toBeCloseTo(0.75, 6);

    const ctx = new FakeAudioContext({ withPanner: true });
    const manifest = makeManifest([makeSlot({ id: 'shot', spatial: true, volume: 0.8, maxConcurrent: 8 })]);
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader: readyLoader });
    await engine.whenAllReady();
    engine.setListener({ x: 0, y: 0, z: 0 }, 0);
    const right = engine.play('shot', { position: { x: 4, y: 0, z: 0 } });
    const front = engine.play('shot', { position: { x: 0, y: 0, z: -4 } });
    expect(right.played && front.played).toBe(true);
    expect(right.pan).toBeCloseTo(0.75, 6);
    expect(front.pan).toBeCloseTo(0, 6);
    expect(ctx.createdPanners).toHaveLength(2);
    expect(ctx.createdPanners[0].pan.value).toBeCloseTo(0.75, 6);
    expect(engine.getDebugState().panSupported).toBe(true);
    // Listener yaw override in PlayOptions.
    const rotated = engine.play('shot', {
      position: { x: 0, y: 0, z: -4 },
      listenerYaw: Math.PI / 2,
    });
    expect(rotated.pan).toBeCloseTo(0.75, 6);
  });

  it('applies clamped ±1 semitone / ±2 dB variation and ignores variation on loops', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({
        id: 'gun',
        spatial: false,
        maxConcurrent: 10,
        loop: false,
        variation: { pitchSemitones: 3, volumeDb: 6 },
        volume: 0.8,
      }),
      makeSlot({
        id: 'loop_gun',
        spatial: false,
        maxConcurrent: 10,
        loop: true,
        variation: { pitchSemitones: 3, volumeDb: 6 },
        volume: 0.8,
      }),
    ]);
    let values = [1, 1];
    const engine = new AudioEngine({
      manifest,
      createContext: () => ctx,
      loader: readyLoader,
      random: () => {
        const next = values[0];
        values = values.slice(1);
        return next;
      },
    });
    await engine.whenAllReady();
    const hard = engine.play('gun');
    expect(hard.played).toBe(true);
    expect(hard.pitchSemitones).toBeCloseTo(1, 8);
    expect(hard.volumeDb).toBeCloseTo(2, 8);
    expect(ctx.createdSources[0].playbackRate.value).toBeCloseTo(Math.pow(2, 1 / 12), 8);
    expect(hard.gain).toBeCloseTo(0.8 * dbToGain(2), 6);

    values = [0, 0];
    const low = engine.play('gun');
    expect(low.pitchSemitones).toBeCloseTo(-1, 8);
    expect(low.volumeDb).toBeCloseTo(-2, 8);
    expect(low.gain).toBeCloseTo(0.8 * dbToGain(-2), 6);

    // Explicit override also clamped to the same bounds.
    const override = engine.play('gun', { variation: { pitchSemitones: 9, volumeDb: -9 } });
    expect(override.pitchSemitones).toBe(1);
    expect(override.volumeDb).toBe(-2);

    values = [1, 1];
    const loop = engine.play('loop_gun');
    expect(loop.pitchSemitones).toBe(0);
    expect(loop.volumeDb).toBe(0);
    expect(ctx.createdSources[ctx.createdSources.length - 1].playbackRate.value).toBe(1);
  });

  it('scales graded feedback with reduced-motion/shake/hit-stop settings while keeping UI intact', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({ id: 'hit', category: 'combat', spatial: false, priority: 10, volume: 0.8 }),
      makeSlot({ id: 'ui', category: 'ui', spatial: false, priority: 8, volume: 0.6 }),
    ]);
    const engine = new AudioEngine({
      manifest,
      createContext: () => ctx,
      loader: readyLoader,
      random: () => 0.5,
    });
    await engine.whenAllReady();
    const full = engine.play('hit');
    const uiFull = engine.play('ui');
    expect(full.gain).toBeCloseTo(0.8, 6);
    expect(uiFull.gain).toBeCloseTo(0.6, 6);

    engine.setFeedbackIntensity({ reducedMotion: true, shakeIntensity: 0, hitStopScale: 0 });
    const scale = engine.getFeedbackScale();
    expect(scale).toBeGreaterThanOrEqual(0.4);
    expect(scale).toBeLessThan(1);
    const reduced = engine.play('hit');
    const uiReduced = engine.play('ui');
    expect(reduced.gain).toBeCloseTo(0.8 * scale, 6);
    // UI/voice feedback is not dimmed by gameplay dynamic settings.
    expect(uiReduced.gain).toBeCloseTo(0.6, 6);
    expect(engine.getDebugState().feedbackScale).toBeCloseTo(scale, 8);
  });
});

describe('tab visibility pause/resume, degradation and signal tap', () => {
  it('suspends on hidden, resumes on visible without duplicating voices or muting', async () => {
    const ctx = new FakeAudioContext({ state: 'suspended' });
    const manifest = makeManifest([
      makeSlot({ id: 'loop', category: 'ambient', spatial: false, loop: true, maxConcurrent: 1 }),
    ]);
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader: readyLoader });
    await engine.whenAllReady();
    expect(await engine.unlock()).toBe(true);
    const played = engine.play('loop');
    expect(played.played).toBe(true);
    expect(engine.getDebugState().activeVoices).toBe(1);

    await engine.setPageHidden(true);
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.state).toBe('suspended');
    expect(engine.getDebugState().paused).toBe(true);
    // Repeated hidden transitions are idempotent.
    await engine.setPageHidden(true);
    expect(ctx.suspendCalls).toBe(1);
    expect(engine.play('loop').reason).toBe('paused');

    await engine.setPageHidden(false);
    // 1 resume from unlock + 1 resume from visibility restore; never duplicated.
    expect(ctx.resumeCalls).toBe(2);
    expect(ctx.state).toBe('running');
    expect(engine.getDebugState().paused).toBe(false);
    expect(engine.getDebugState().muted).toBe(false);
    // Existing loop voice continues; no duplicate voice is created.
    expect(engine.getDebugState().activeVoices).toBe(1);
    expect(ctx.createdSources).toHaveLength(1);
    expect(engine.play('loop').played).toBe(true);
  });

  it('reports clear degradation when Web Audio is unavailable or resume fails', async () => {
    const manifest = makeManifest([makeSlot({ id: 'ui', category: 'ui', spatial: false })]);
    const unavailable = new AudioEngine({ manifest, createContext: () => null, loader: readyLoader });
    expect(await unavailable.unlock()).toBe(false);
    expect(unavailable.play('ui').reason).toBe('no-context');
    const degraded = unavailable.getDebugState().degraded;
    expect(degraded).toContain('Web Audio 不可用');
    expect(degraded).toContain('降级');

    let resumeCalls = 0;
    const failing: AudioContextLike = {
      state: 'suspended',
      currentTime: 0,
      sampleRate: 22050,
      destination: new FakeAudioContext().destination,
      createBuffer: (c, l, sr) => {
        const buf = new Float32Array(l);
        return {
          duration: l / sr,
          length: l,
          numberOfChannels: c,
          sampleRate: sr,
          getChannelData: () => buf,
        };
      },
      createBufferSource: () => ({
        buffer: null,
        loop: false,
        playbackRate: { value: 1 },
        onended: null,
        connect: () => undefined,
        start: () => undefined,
        stop: () => undefined,
      }),
      createGain: () => ({ gain: { value: 1 }, connect: () => undefined }),
      createConvolver: () => ({ buffer: null, connect: () => undefined }),
      resume: () => {
        resumeCalls += 1;
        return Promise.reject(new Error('no device'));
      },
      close: async () => undefined,
    };
    const engine = new AudioEngine({ manifest, createContext: () => failing, loader: readyLoader });
    await engine.whenAllReady();
    expect(await engine.unlock()).toBe(false);
    expect(resumeCalls).toBeGreaterThanOrEqual(1);
    expect(engine.getDebugState().degraded).toContain('音频设备不可用');
  });

  it('taps Master with an AnalyserNode after limiter without adding another speaker path', async () => {
    const ctx = new FakeAudioContext({ withAnalyser: true, withCompressor: true });
    const manifest = makeManifest([makeSlot({ id: 'ui', category: 'ui', spatial: false })]);
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader: readyLoader });
    await engine.whenAllReady();
    expect(ctx.createdCompressors).toHaveLength(1);
    expect(ctx.createdAnalysers).toHaveLength(1);
    const master = ctx.createdGains[0];
    const compressor = ctx.createdCompressors[0];
    const analyser = ctx.createdAnalysers[0];
    expect(master.connections).toContain(compressor);
    expect(compressor.connections).toContain(analyser);
    expect(analyser.connections).toContain(ctx.destination);
    expect(engine.getDebugState().analyserAvailable).toBe(true);
    analyser.signal = 0.25;
    expect(engine.sampleMasterPeak()).toBeCloseTo(0.25, 6);
    expect(engine.getDebugState().analyserAvailable).toBe(true);
  });
});

describe('lazy loading contract for #168 slots and fallback', () => {
  it('keeps #168 ticket/victory/defeat slots non-key, lazy, and with asset URLs', async () => {
    for (const id of ['ui_ticket_warning', 'ui_victory', 'ui_defeat']) {
      const slot = defaultAudioManifest.slots.find((s) => s.id === id);
      expect(slot).toBeTruthy();
      expect(slot?.key).toBe(false);
      expect(slot?.spatial).toBe(false);
      expect(defaultAudioAssetUrls[id]).toBeTruthy();
    }
    expect(defaultAudioManifest.slots).toHaveLength(53);

    const ctx = new FakeAudioContext();
    const requested: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) };
    });
    const engine = new AudioEngine({
      manifest: defaultAudioManifest,
      createContext: () => ctx,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    // Before any start/unlock, no asset is fetched.
    expect(requested).toHaveLength(0);
    await engine.whenAllReady();
    expect(requested.length).toBeGreaterThanOrEqual(53);
    const newSlots = engine.getDebugState().slots.filter((s) =>
      ['ui_ticket_warning', 'ui_victory', 'ui_defeat'].includes(s.id),
    );
    expect(newSlots.every((s) => s.status === 'ready')).toBe(true);
  });

  it('falls back to deterministic procedural DSP when a #168 slot fails to load', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({ id: 'ui_victory', category: 'ui', spatial: false, key: false }),
      makeSlot({ id: 'ui_defeat', category: 'ui', spatial: false, key: false }),
    ]);
    const loader: AudioLoader = async () => {
      throw new Error('network down');
    };
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader });
    await engine.whenAllReady();
    expect(engine.getDebugState().totalFallbacks).toBe(2);
    const played = engine.play('ui_victory');
    expect(played.played).toBe(true);
    expect(played.fallback).toBe(true);
    const a = synthesizeFallbackSamples(manifest.slots[0], 22050);
    const b = synthesizeFallbackSamples(manifest.slots[0], 22050);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(a.some((v) => Math.abs(v) > 0.05)).toBe(true);
  });
});
