import { AudioEngine } from './engine';
import { FakeAudioContext } from './fake-context';
import { defaultAudioManifest } from './manifest-data';
import type { AudioLoader } from './types';

const readyLoader: AudioLoader = async (_slot, ctx) => ctx.createBuffer(1, 64, ctx.sampleRate);

describe('AudioEngine continuous loops (#184)', () => {
  it('stores loop specs while locked, starts after unlock, updates in place and stops on mute/stop', async () => {
    const ctx = new FakeAudioContext({ state: 'suspended', withPanner: true });
    const engine = new AudioEngine({
      manifest: defaultAudioManifest,
      createContext: () => ctx,
      loader: readyLoader,
      reverb: false,
    });
    // Requested before unlock: no source created, spec retained.
    const locked = engine.setLoop('amb', 'ambience_wind', { volume: 0.5 });
    expect(locked.played).toBe(false);
    expect(locked.reason).toBe('locked');
    expect(ctx.createdSources).toHaveLength(0);
    expect(engine.getDebugState().loops).toMatchObject([
      { id: 'amb', slotId: 'ambience_wind', active: false },
    ]);

    await engine.unlock();
    await engine.whenAllReady();
    let state = engine.getDebugState();
    expect(state.unlocked).toBe(true);
    expect(state.loops).toHaveLength(1);
    expect(state.loops[0].active).toBe(true);
    expect(state.activeVoices).toBe(1);
    expect(ctx.createdSources).toHaveLength(1);
    expect(ctx.createdSources[0].loop).toBe(true);

    // Same id/slot update reuses the running source and ramps gain to the new target.
    const firstGain = state.loops[0].gain;
    const firstVoiceId = state.loops[0].active ? engine.getDebugState().lastPlayed?.voiceId : undefined;
    const updated = engine.setLoop('amb', 'ambience_wind', { volume: 1 });
    expect(updated.played).toBe(true);
    expect(updated.voiceId).toBe(firstVoiceId);
    expect(ctx.createdSources).toHaveLength(1);
    state = engine.getDebugState();
    expect(state.loops[0].active).toBe(true);
    expect(state.loops[0].gain).toBeGreaterThan(firstGain);
    expect(
      ctx.createdGains.some((g) =>
        g.gain.ramps.some((r) => Math.abs(r.value - state.loops[0].gain) < 1e-6),
      ),
    ).toBe(true);

    // Mute stops loop voices (silence requirement); unmute reconciles the spec.
    engine.setMuted(true);
    state = engine.getDebugState();
    expect(state.muted).toBe(true);
    expect(state.loops[0].active).toBe(false);
    expect(state.activeVoices).toBe(0);
    expect(ctx.createdSources[0].stopCalls).toBeGreaterThanOrEqual(1);

    engine.setMuted(false);
    state = engine.getDebugState();
    expect(state.loops[0].active).toBe(true);
    expect(state.activeVoices).toBe(1);
    expect(ctx.createdSources).toHaveLength(2);

    engine.stopLoop('amb');
    state = engine.getDebugState();
    expect(state.loops).toHaveLength(0);
    expect(state.activeVoices).toBe(0);
  });

  it('switches vehicle loop slot smoothly, attenuates by distance and stops when out of range', async () => {
    const ctx = new FakeAudioContext({ state: 'running', withPanner: true });
    const engine = new AudioEngine({
      manifest: defaultAudioManifest,
      createContext: () => ctx,
      loader: readyLoader,
      reverb: false,
    });
    await engine.whenAllReady();
    engine.setListener({ x: 0, y: 0, z: 0 }, 0);
    const truck = engine.setLoop('vehicle', 'vehicle_engine', {
      position: { x: 0, y: 0, z: 0 },
      volume: 0.8,
    });
    expect(truck.played).toBe(true);
    expect(truck.pan).toBeCloseTo(0, 5);
    expect(ctx.createdSources).toHaveLength(1);

    // Same loop id switching to helicopter fades/stops the truck source and starts the heli loop.
    const heli = engine.setLoop('vehicle', 'vehicle_engine_heli', {
      position: { x: 0, y: 0, z: 0 },
      volume: 0.9,
    });
    expect(heli.played).toBe(true);
    expect(ctx.createdSources).toHaveLength(2);
    expect(ctx.createdSources[0].stopCalls).toBeGreaterThanOrEqual(1);
    let state = engine.getDebugState();
    expect(state.loops).toMatchObject([{ id: 'vehicle', slotId: 'vehicle_engine_heli', active: true }]);
    expect(state.activeVoices).toBe(1);

    // Moving to the right shifts pan and attenuates; out of range stops the voice but keeps the spec.
    const right = engine.setLoop('vehicle', 'vehicle_engine_heli', {
      position: { x: 20, y: 0, z: 0 },
      volume: 0.9,
    });
    expect(right.played).toBe(true);
    expect(right.pan).toBeGreaterThan(0.7);
    expect(right.attenuation).toBeLessThan(1);
    expect(right.attenuation).toBeGreaterThan(0);

    const far = engine.setLoop('vehicle', 'vehicle_engine_heli', {
      position: { x: 500, y: 0, z: 0 },
      volume: 0.9,
    });
    expect(far.played).toBe(false);
    expect(far.reason).toBe('out-of-range');
    state = engine.getDebugState();
    expect(state.loops[0].active).toBe(false);
    expect(state.activeVoices).toBe(0);

    engine.stopLoop('vehicle');
    expect(engine.getDebugState().loops).toHaveLength(0);
  });

  it('rejects non-loop slots and unknown slots without creating voices', async () => {
    const ctx = new FakeAudioContext();
    const engine = new AudioEngine({
      manifest: defaultAudioManifest,
      createContext: () => ctx,
      loader: readyLoader,
      reverb: false,
    });
    await engine.whenAllReady();
    expect(engine.setLoop('x', 'ui_confirm').reason).toBe('not-loop');
    expect(engine.setLoop('x', 'missing_slot').reason).toBe('unknown-slot');
    expect(engine.getDebugState().loops).toHaveLength(0);
    expect(engine.getDebugState().activeVoices).toBe(0);
  });
});
