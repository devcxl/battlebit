import { AudioEngine } from './engine';
import { FakeAudioContext } from './fake-context';
import { defaultAudioAssetUrls, defaultAudioManifest } from './manifest-data';
import { synthesizeFallbackBuffer, synthesizeFallbackSamples } from './synthesis';
import type {
  AudioBufferLike,
  AudioCategory,
  AudioContextLike,
  AudioLoader,
  AudioManifest,
  AudioSlot,
} from './types';

function makeSlot(overrides: Partial<AudioSlot> & { id: string }): AudioSlot {
  const category: AudioCategory = overrides.category ?? 'combat';
  return {
    id: overrides.id,
    category,
    key: overrides.key ?? false,
    loop: overrides.loop ?? false,
    spatial: overrides.spatial ?? true,
    maxConcurrent: overrides.maxConcurrent ?? 2,
    priority: overrides.priority ?? 5,
    refDistance: overrides.refDistance ?? 4,
    maxDistance: overrides.maxDistance ?? 100,
    rolloff: overrides.rolloff ?? 1,
    volume: overrides.volume ?? 0.8,
    description: overrides.description ?? 'test slot',
    synth: overrides.synth,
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
    compliance: {
      rawGameAssetsIncluded: false,
      rawAudioPolicy: 'test',
      riskNotice: 'test',
    },
    slots,
  };
}

function makeBuffer(ctx: AudioContextLike, durationSeconds = 0.1): AudioBufferLike {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = Math.sin((2 * Math.PI * 220 * i) / ctx.sampleRate) * 0.5;
  }
  return buffer;
}

const readyLoader: AudioLoader = async (_slot, ctx) => makeBuffer(ctx);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('audio manifest and assets', () => {
  it('has provenance records for every slot and URLs for all files', () => {
    expect(defaultAudioManifest.schemaVersion).toBe('battlebit.audio-manifest/v1');
    expect(defaultAudioManifest.compliance.rawGameAssetsIncluded).toBe(false);
    expect(defaultAudioManifest.slots.length).toBeGreaterThanOrEqual(10);
    const keySlots = defaultAudioManifest.slots.filter((slot) => slot.key);
    expect(keySlots.length).toBeGreaterThanOrEqual(5);
    expect(keySlots.map((s) => s.id)).toEqual(
      expect.arrayContaining([
        'ui_confirm',
        'weapon_fire_rifle',
        'weapon_reload',
        'player_footstep',
        'hit_marker',
      ]),
    );
    for (const slot of defaultAudioManifest.slots) {
      expect(slot.asset.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(slot.asset.source.license).toBeTruthy();
      expect(slot.asset.processing.length).toBeGreaterThan(0);
      expect(slot.asset.file.endsWith('.wav')).toBe(true);
      expect(defaultAudioAssetUrls[slot.id]).toBeTruthy();
    }
    for (const id of Object.keys(defaultAudioAssetUrls)) {
      expect(defaultAudioManifest.slots.some((slot) => slot.id === id)).toBe(true);
    }
  });
});

describe('AudioEngine loading', () => {
  it('loads key slots first and remaining slots asynchronously after key readiness', async () => {
    const ctx = new FakeAudioContext();
    const deferreds = {
      key_a: deferred<void>(),
      key_b: deferred<void>(),
      rest_a: deferred<void>(),
      rest_b: deferred<void>(),
    };
    const order: string[] = [];
    const manifest = makeManifest([
      makeSlot({ id: 'key_a', key: true }),
      makeSlot({ id: 'rest_a', key: false }),
      makeSlot({ id: 'key_b', key: true }),
      makeSlot({ id: 'rest_b', key: false }),
    ]);
    const loader: AudioLoader = async (slot, c) => {
      order.push(slot.id);
      await deferreds[slot.id as keyof typeof deferreds].promise;
      return makeBuffer(c);
    };
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader });
    const startPromise = engine.start();
    await flush();
    expect(order.sort()).toEqual(['key_a', 'key_b']);
    expect(order).not.toContain('rest_a');
    expect(order).not.toContain('rest_b');

    deferreds.key_a.resolve();
    await flush();
    expect(order).not.toContain('rest_a');
    deferreds.key_b.resolve();
    await engine.whenKeyReady();
    expect(engine.getDebugState().readyKeySlots).toBe(2);
    await flush();
    expect(order).toContain('rest_a');
    expect(order).toContain('rest_b');
    expect(engine.getDebugState().readyKeySlots).toBe(2);

    const allPromise = engine.whenAllReady();
    deferreds.rest_a.resolve();
    deferreds.rest_b.resolve();
    await allPromise;
    await startPromise;
    const state = engine.getDebugState();
    expect(state.totalFallbacks).toBe(0);
    expect(state.slots.every((s) => s.status === 'ready')).toBe(true);
  });

  it('falls back to procedural DSP when an asset is missing or fails to load', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({ id: 'missing_key', key: true, spatial: false, category: 'ui' }),
      makeSlot({ id: 'missing_other', key: false }),
    ]);
    const loader: AudioLoader = async () => {
      throw new Error('404 missing');
    };
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader });
    await engine.whenAllReady();
    let state = engine.getDebugState();
    expect(state.totalFallbacks).toBe(2);
    expect(state.readyKeySlots).toBe(1);
    const missingKey = state.slots.find((s) => s.id === 'missing_key');
    expect(missingKey?.status).toBe('fallback');
    expect(missingKey?.fallback).toBe(true);

    const result = engine.play('missing_key');
    expect(result.played).toBe(true);
    expect(result.fallback).toBe(true);
    expect(result.voiceId).toBeGreaterThan(0);
    const source = ctx.createdSources[0];
    expect(source.started).toBe(true);
    expect(source.buffer?.length).toBeGreaterThan(0);

    const unknown = engine.play('does_not_exist');
    expect(unknown.played).toBe(false);
    expect(unknown.reason).toBe('unknown-slot');
  });

  it('does not crash when no AudioContext is available', async () => {
    const manifest = makeManifest([makeSlot({ id: 'ui', key: true, spatial: false, category: 'ui' })]);
    const engine = new AudioEngine({ manifest, createContext: () => null, loader: readyLoader });
    await expect(engine.whenAllReady()).resolves.toBeUndefined();
    expect(await engine.unlock()).toBe(false);
    const result = engine.play('ui');
    expect(result.played).toBe(false);
    expect(result.reason).toBe('no-context');
    expect(engine.getDebugState().contextState).toBe('unavailable');
  });
});

describe('AudioEngine voice pool, limits and priority', () => {
  it('enforces per-slot and global concurrency limits', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({ id: 'same', maxConcurrent: 2, priority: 5 }),
    ]);
    const engine = new AudioEngine({
      manifest,
      createContext: () => ctx,
      loader: readyLoader,
      maxVoices: 10,
    });
    await engine.whenAllReady();

    const a = engine.play('same');
    const b = engine.play('same');
    const c = engine.play('same');
    expect(a.played && b.played && c.played).toBe(true);
    expect(engine.getDebugState().activeVoices).toBe(2);
    expect(engine.getDebugState().preempted).toBe(1);
    expect(ctx.createdSources[0].stopCalls).toBe(1);
    expect(ctx.createdSources[1].stopCalls).toBe(0);
    expect(ctx.createdSources[2].started).toBe(true);

    // Ending a voice frees capacity for new plays.
    ctx.createdSources[2].finish();
    expect(engine.getDebugState().activeVoices).toBe(1);
  });

  it('preempts low-priority voices for higher priority and drops low priority when full', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({ id: 'low', priority: 2, maxConcurrent: 4 }),
      makeSlot({ id: 'mid', priority: 5, maxConcurrent: 4 }),
      makeSlot({ id: 'high', priority: 9, maxConcurrent: 4 }),
    ]);
    const engine = new AudioEngine({
      manifest,
      createContext: () => ctx,
      loader: readyLoader,
      maxVoices: 3,
    });
    await engine.whenAllReady();

    const low1 = engine.play('low');
    const low2 = engine.play('low');
    const mid = engine.play('mid');
    expect(low1.played && low2.played && mid.played).toBe(true);
    expect(engine.getDebugState().activeVoices).toBe(3);

    const high = engine.play('high');
    expect(high.played).toBe(true);
    expect(high.priority).toBe(9);
    expect(engine.getDebugState().activeVoices).toBe(3);
    expect(engine.getDebugState().preempted).toBe(1);
    // The oldest low-priority voice was stolen.
    expect(ctx.createdSources[low1.voiceId! - 1].stopCalls).toBe(1);
    expect(ctx.createdSources[high.voiceId! - 1].started).toBe(true);

    // Pool is full; incoming equal/low priority is dropped instead of preempting.
    const dropped = engine.play('low');
    expect(dropped.played).toBe(false);
    expect(dropped.reason).toBe('pool-full');
    expect(engine.getDebugState().totalDropped).toBe(1);
    expect(engine.getDebugState().activeVoices).toBe(3);

    // After a voice ends, the pool accepts new sounds again.
    ctx.createdSources[mid.voiceId! - 1].finish();
    const again = engine.play('low');
    expect(again.played).toBe(true);
    expect(engine.getDebugState().activeVoices).toBe(3);
  });
});

describe('AudioEngine distance attenuation', () => {
  it('attenuates spatial sounds by listener distance and drops out-of-range', async () => {
    const ctx = new FakeAudioContext();
    const manifest = makeManifest([
      makeSlot({
        id: 'shot',
        spatial: true,
        maxConcurrent: 10,
        priority: 5,
        refDistance: 4,
        maxDistance: 100,
        rolloff: 1,
        volume: 0.8,
      }),
      makeSlot({
        id: 'ui',
        spatial: false,
        category: 'ui',
        maxConcurrent: 10,
        priority: 5,
        volume: 0.6,
      }),
    ]);
    const engine = new AudioEngine({
      manifest,
      createContext: () => ctx,
      loader: readyLoader,
      maxVoices: 20,
    });
    await engine.whenAllReady();
    engine.setListener({ x: 0, y: 0, z: 0 });

    const close = engine.play('shot', { position: { x: 0, y: 0, z: 0 } });
    const far = engine.play('shot', { position: { x: 8, y: 0, z: 0 } });
    expect(close.played && far.played).toBe(true);
    expect(close.gain).toBeCloseTo(0.8, 6);
    expect(far.attenuation).toBeCloseTo(0.5, 6);
    expect(far.gain).toBeCloseTo(0.4, 6);
    expect(far.distance).toBeCloseTo(8, 6);

    const out = engine.play('shot', { position: { x: 120, y: 0, z: 0 } });
    expect(out.played).toBe(false);
    expect(out.reason).toBe('out-of-range');
    expect(out.gain).toBe(0);

    const ui = engine.play('ui', { position: { x: 500, y: 0, z: 0 } });
    expect(ui.played).toBe(true);
    expect(ui.attenuation).toBe(1);
    expect(ui.gain).toBeCloseTo(0.6, 6);

    // Updating the listener moves the reference point.
    engine.setListener({ x: 10, y: 0, z: 0 });
    const moved = engine.play('shot', { position: { x: 18, y: 0, z: 0 } });
    expect(moved.played).toBe(true);
    expect(moved.distance).toBeCloseTo(8, 6);
    expect(moved.gain).toBeCloseTo(0.4, 6);

    // Explicit listener override is respected.
    const overridden = engine.play('shot', {
      position: { x: 8, y: 0, z: 0 },
      listener: { x: 0, y: 0, z: 0 },
    });
    expect(overridden.gain).toBeCloseTo(0.4, 6);
  });
});

describe('AudioEngine unlock, volume and reverb', () => {
  it('requires a user gesture to unlock and resumes AudioContext before playing key sound', async () => {
    const ctx = new FakeAudioContext({ state: 'suspended' });
    const manifest = makeManifest([
      makeSlot({ id: 'ui_confirm', key: true, spatial: false, category: 'ui', priority: 8 }),
    ]);
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader: readyLoader });
    await engine.whenAllReady();

    const locked = engine.play('ui_confirm');
    expect(locked.played).toBe(false);
    expect(locked.reason).toBe('locked');
    expect(engine.getDebugState().unlocked).toBe(false);

    const unlockPromise = engine.unlock();
    // resume() must be invoked synchronously in the gesture call stack.
    expect(ctx.resumeCalls).toBe(1);
    expect(await unlockPromise).toBe(true);
    expect(ctx.state).toBe('running');
    expect(engine.getDebugState().unlocked).toBe(true);

    const played = engine.play('ui_confirm');
    expect(played.played).toBe(true);
    expect(engine.getDebugState().lastPlayed?.slotId).toBe('ui_confirm');
    expect(ctx.createdSources).toHaveLength(1);
    expect(ctx.createdSources[0].started).toBe(true);
  });

  it('supports volume controls and degrades gracefully without convolver reverb', async () => {
    const ctx = new FakeAudioContext({ withConvolver: false });
    const manifest = makeManifest([makeSlot({ id: 'shot', spatial: true, volume: 0.8 })]);
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader: readyLoader });
    await engine.whenAllReady();

    const result = engine.play('shot');
    expect(result.played).toBe(true);
    expect(engine.getDebugState().reverbEnabled).toBe(false);
    expect(ctx.createdConvolvers).toHaveLength(0);

    engine.setMasterVolume(0.4);
    engine.setCategoryVolume('combat', 0.5);
    engine.setMuted(true);
    const masterNode = ctx.createdGains[0];
    expect(masterNode.gain.value).toBe(0);
    expect(engine.getDebugState().masterVolume).toBe(0.4);
    expect(engine.getDebugState().muted).toBe(true);
    expect(engine.getVolumes().categories.combat).toBe(0.5);

    engine.setMuted(false);
    // 滑条 0.4 → gain² = 0.16（约 -15.9 dB）。
    expect(masterNode.gain.value).toBeCloseTo(0.16, 6);
    // The category bus gain reflects the category volume.
    const categoryNode = ctx.createdGains.find((node) => node !== masterNode && node.gain.value === 0.5);
    expect(categoryNode).toBeTruthy();
  });

  it('uses lightweight convolver reverb when available', async () => {
    const ctx = new FakeAudioContext({ withConvolver: true });
    const manifest = makeManifest([makeSlot({ id: 'shot', spatial: true, volume: 0.8 })]);
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader: readyLoader });
    await engine.whenAllReady();
    const result = engine.play('shot');
    expect(result.played).toBe(true);
    expect(engine.getDebugState().reverbEnabled).toBe(true);
    expect(ctx.createdConvolvers).toHaveLength(1);
    expect(ctx.createdConvolvers[0].buffer).toBeTruthy();
  });
});

describe('procedural DSP fallback', () => {
  it('synthesizes deterministic, non-silent buffers for any slot', () => {
    const slot = makeSlot({ id: 'proc_test', category: 'combat', spatial: false });
    const a = synthesizeFallbackSamples(slot, 22050);
    const b = synthesizeFallbackSamples(slot, 22050);
    expect(a.length).toBeGreaterThan(100);
    expect(Array.from(a)).toEqual(Array.from(b));
    let peak = 0;
    for (const sample of a) {
      expect(Number.isFinite(sample)).toBe(true);
      peak = Math.max(peak, Math.abs(sample));
    }
    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThanOrEqual(0.8001);

    const other = synthesizeFallbackSamples(makeSlot({ id: 'proc_other', category: 'ui', spatial: false }), 22050);
    expect(Array.from(other)).not.toEqual(Array.from(a));

    const ctx = new FakeAudioContext();
    const buffer = synthesizeFallbackBuffer(ctx, slot);
    expect(buffer.length).toBeGreaterThan(0);
    const data = buffer.getChannelData(0);
    expect(data.some((v) => Math.abs(v) > 0.01)).toBe(true);
  });

  it('can play a slot before its async asset finishes loading using fallback', async () => {
    const ctx = new FakeAudioContext();
    const pending = deferred<void>();
    const manifest = makeManifest([makeSlot({ id: 'instant', key: true })]);
    const loader: AudioLoader = async (_slot, c) => {
      await pending.promise;
      return makeBuffer(c);
    };
    const engine = new AudioEngine({ manifest, createContext: () => ctx, loader });
    void engine.start();
    const result = engine.play('instant');
    expect(result.played).toBe(true);
    expect(result.fallback).toBe(true);
    pending.resolve();
    await engine.whenAllReady();
    const loaded = engine.getDebugState().slots.find((s) => s.id === 'instant');
    expect(loaded?.status).toBe('ready');
  });
});
