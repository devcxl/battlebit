import { defaultAudioAssetUrls, defaultAudioManifest } from './manifest-data';
import type {
  LocalSoundAction,
  LocalSoundOptions,
  SoundEventRouterDebug,
  SoundTriggerOptions,
} from './event-mapping';
import { createReverbImpulse, synthesizeFallbackBuffer } from './synthesis';
import {
  AudioSettingsStore,
  dbToGain,
  gainToDb,
  sliderToGain,
  type AudioBus,
  type AudioRuntimeSettings,
} from './settings';
import type {
  AnalyserNodeLike,
  AudioBufferLike,
  AudioCategory,
  AudioContextLike,
  AudioDebugState,
  AudioLoader,
  AudioManifest,
  AudioNodeLike,
  AudioParamLike,
  AudioSlot,
  ConvolverNodeLike,
  GainNodeLike,
  PlayOptions,
  PlayResult,
  SlotLoadStatus,
  StereoPannerNodeLike,
  Vec3Position,
} from './types';

interface SlotRuntime {
  status: SlotLoadStatus;
  buffer: AudioBufferLike | null;
  fallbackUsed: boolean;
  promise?: Promise<void>;
}

interface Voice {
  id: number;
  seq: number;
  slotId: string;
  priority: number;
  source: ReturnType<AudioContextLike['createBufferSource']>;
  gain: GainNodeLike;
  panner?: StereoPannerNodeLike;
  active: boolean;
  loop: boolean;
}

interface LoopSpec {
  id: string;
  slotId: string;
  options: PlayOptions;
  targetGain: number;
  attenuation: number;
  distance?: number;
  pan: number;
  voice?: Voice;
}

interface CategoryNodes {
  normal: GainNodeLike;
  critical: GainNodeLike;
}

export interface AudioEngineOptions {
  manifest?: AudioManifest;
  assetUrls?: Record<string, string>;
  fetchImpl?: typeof fetch;
  createContext?: () => AudioContextLike | null;
  loader?: AudioLoader;
  maxVoices?: number;
  reverb?: boolean;
  masterVolume?: number;
  settingsStore?: AudioSettingsStore;
  random?: () => number;
}

export type AudioDebugApi = {
  engine: AudioEngine;
  getDebugState: () => AudioDebugState;
  play: (slotId: string, options?: PlayOptions) => PlayResult;
  unlock: () => Promise<boolean>;
  setMasterVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
  setBusVolume?: (bus: AudioBus, volume: number) => void;
  setVoiceActivity?: (active: boolean) => void;
  setFeedbackIntensity?: (patch: { reducedMotion?: boolean; shakeIntensity?: number; hitStopScale?: number }) => void;
  setListener?: (position: Vec3Position, yaw?: number) => void;
  sampleMasterPeak?: () => number | null;
  setLoop?: (id: string, slotId: string, options?: PlayOptions) => PlayResult;
  stopLoop?: (id: string) => void;
  playEvent?: (key: string, options?: SoundTriggerOptions) => boolean;
  handleLocalAction?: (action: LocalSoundAction, options?: LocalSoundOptions) => boolean[];
  getEventDebugState?: () => SoundEventRouterDebug;
  setCategoryVolume?: (category: AudioCategory, volume: number) => void;
};

/** ±1 semitone / ±2 dB hard runtime caps (#147/#169), even if metadata allows more. */
export const MAX_VARIATION_SEMITONES = 1;
export const MAX_VARIATION_DB = 2;
/** Voice ducking on SFX/Ambience only; player sliders are never overwritten. */
export const VOICE_DUCK_SFX_DB = -6;
export const VOICE_DUCK_AMB_DB = -9;
export const FEEDBACK_SCALE_MIN = 0.4;
/** Loop gain/pan smoothing time (seconds) for enter/exit/speed/position updates. */
export const LOOP_FADE_SECONDS = 0.15;

function defaultCreateContext(): AudioContextLike | null {
  const g = globalThis as unknown as {
    AudioContext?: new () => unknown;
    webkitAudioContext?: new () => unknown;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor() as AudioContextLike;
  } catch {
    return null;
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function computeDistance(a: Vec3Position, b: Vec3Position): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function computeAttenuation(
  distance: number,
  refDistance: number,
  maxDistance: number,
  rolloff: number,
): number {
  if (distance >= maxDistance) return 0;
  const d = Math.max(distance, refDistance);
  if (refDistance <= 0) return 1;
  if (rolloff <= 0) return 1;
  return refDistance / (refDistance + rolloff * (d - refDistance));
}

/**
 * Stereo pan from the listener's right vector. Listener yaw 0 faces -Z, so
 * right = (cos(yaw), 0, -sin(yaw)). Returns -1..1 clamped (±0.75 headroom).
 */
export function computeStereoPan(
  position: Vec3Position,
  listener: Vec3Position,
  listenerYaw: number,
  distance: number,
): number {
  if (distance <= 1e-6) return 0;
  const relX = position.x - listener.x;
  const relZ = position.z - listener.z;
  const rightX = Math.cos(listenerYaw);
  const rightZ = -Math.sin(listenerYaw);
  const lateral = (relX * rightX + relZ * rightZ) / distance;
  return clamp(lateral, -1, 1) * 0.75;
}

export function busForCategory(category: AudioCategory): AudioBus {
  if (category === 'ui') return 'ui';
  if (category === 'ambient') return 'ambience';
  return 'sfx';
}

/** Graded game-feel feedback slots (#154) that attenuate with reduced-motion / shake settings. */
export function isFeedbackSlot(slot: AudioSlot): boolean {
  if (slot.category === 'combat' || slot.category === 'destruction' || slot.category === 'medical') {
    return true;
  }
  return slot.category === 'weapon' && slot.id.startsWith('weapon_fire_');
}

/** Key feedback that bypasses voice ducking so voice never masks critical cues. */
export function isCriticalFeedbackSlot(slot: AudioSlot): boolean {
  if (slot.category === 'ui' || slot.category === 'ambient') return false;
  if (slot.category === 'movement') return slot.priority >= 8;
  return slot.priority >= 8 || (slot.key && slot.category !== 'vehicle');
}

export interface FeedbackIntensitySettings {
  reducedMotion?: boolean;
  shakeIntensity?: number;
  hitStopScale?: number;
}

export class AudioEngine {
  readonly manifest: AudioManifest;
  readonly maxVoices: number;

  private readonly slots: AudioSlot[];
  private readonly slotMap: Map<string, AudioSlot>;
  private readonly slotStates = new Map<string, SlotRuntime>();
  private readonly playFallbackBuffers = new Map<string, AudioBufferLike>();
  private readonly activeVoices = new Map<number, Voice>();
  private readonly loopSpecs = new Map<string, LoopSpec>();
  private readonly categoryGains = new Map<AudioCategory, CategoryNodes>();
  private readonly categoryVolumes = new Map<string, number>();
  private readonly listeners = new Set<(state: AudioDebugState) => void>();

  private readonly assetUrls: Record<string, string>;
  private readonly fetchImpl?: typeof fetch;
  private readonly createContext: () => AudioContextLike | null;
  private readonly loader?: AudioLoader;
  private readonly reverbRequested: boolean;
  private readonly settingsStore: AudioSettingsStore;
  private readonly random: () => number;

  private context: AudioContextLike | null = null;
  private contextAttempted = false;
  private masterGain: GainNodeLike | null = null;
  private analyser: AnalyserNodeLike | null = null;
  private analyserBuffer: Float32Array | null = null;
  private busNodes: Partial<Record<AudioBus, GainNodeLike>> = {};
  private sfxDuckGain: GainNodeLike | null = null;
  private ambienceDuckGain: GainNodeLike | null = null;
  private sfxCriticalGain: GainNodeLike | null = null;
  private reverbBus: { send: GainNodeLike; convolver: ConvolverNodeLike } | null = null;
  private reverbInitialized = false;
  private reverbActive: boolean;
  private startPromise: Promise<void> | null = null;
  private keyReadyPromise: Promise<void> | null = null;
  private remainingPromise: Promise<void> | null = null;
  private unlocked = false;
  private resumeError: string | null = null;
  private masterVolume: number;
  private busVolumes: Record<AudioBus, number>;
  private muted = false;
  private voiceDucking = false;
  private pageHidden = false;
  private feedbackSettings: FeedbackIntensitySettings = {};
  private feedbackScale = 1;
  private listener: Vec3Position = { x: 0, y: 0, z: 0 };
  private listenerYaw = 0;
  private voiceSeq = 0;
  private lastPlayed: PlayResult | null = null;
  private totalPlayed = 0;
  private totalDropped = 0;
  private totalFallbacks = 0;
  private preempted = 0;
  private visibilityResumePromise: Promise<void> | null = null;

  constructor(options: AudioEngineOptions = {}) {
    this.manifest = options.manifest ?? defaultAudioManifest;
    this.slots = this.manifest.slots;
    this.slotMap = new Map(this.slots.map((slot) => [slot.id, slot]));
    this.assetUrls = options.assetUrls ?? defaultAudioAssetUrls;
    this.fetchImpl = options.fetchImpl;
    this.createContext = options.createContext ?? defaultCreateContext;
    this.loader = options.loader;
    this.maxVoices = Math.max(1, options.maxVoices ?? 24);
    this.reverbRequested = options.reverb !== false;
    this.reverbActive = this.reverbRequested;
    // Default to in-memory store; AudioControls injects a localStorage-backed store.
    this.settingsStore = options.settingsStore ?? new AudioSettingsStore(null);
    this.random = options.random ?? Math.random;
    const stored = this.settingsStore.get();
    this.busVolumes = {
      master: stored.master,
      sfx: stored.sfx,
      ui: stored.ui,
      voice: stored.voice,
      ambience: stored.ambience,
    };
    if (options.masterVolume !== undefined) {
      this.busVolumes.master = clamp01(options.masterVolume);
    }
    this.masterVolume = this.busVolumes.master;
    this.muted = stored.muted;
  }

  subscribe(listener: (state: AudioDebugState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getDebugState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const state = this.getDebugState();
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch {
        // Listener errors must never break audio playback.
      }
    }
  }

  private ensureContext(): AudioContextLike | null {
    if (this.contextAttempted) return this.context;
    this.contextAttempted = true;
    try {
      this.context = this.createContext();
    } catch {
      this.context = null;
    }
    if (this.context) {
      try {
        this.buildGraph(this.context);
      } catch {
        this.masterGain = null;
      }
    }
    return this.context;
  }

  private buildGraph(ctx: AudioContextLike): void {
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : sliderToGain(this.masterVolume);
    this.masterGain = master;

    // Master -> limiter (safety net, not the mixer) -> analyser (signal tap) -> destination.
    let tail: AudioNodeLike = master;
    if (ctx.createDynamicsCompressor) {
      try {
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.25;
        tail.connect(limiter);
        tail = limiter;
        // Limiter is a safety net after Master; kept in the graph only.
      } catch {
        // Fall through to un-limited output if compressor creation fails.
      }
    }
    if (ctx.createAnalyser) {
      try {
        const analyser = ctx.createAnalyser();
        if (typeof analyser.fftSize === 'number') analyser.fftSize = 2048;
        tail.connect(analyser);
        tail = analyser;
        this.analyser = analyser;
      } catch {
        this.analyser = null;
      }
    }
    tail.connect(ctx.destination);

    const gain = (value: number): GainNodeLike => {
      const node = ctx.createGain();
      node.gain.value = value;
      return node;
    };

    const ui = gain(sliderToGain(this.busVolumes.ui));
    ui.connect(master);
    this.busNodes.ui = ui;

    const voice = gain(sliderToGain(this.busVolumes.voice));
    voice.connect(master);
    this.busNodes.voice = voice;

    const sfx = gain(sliderToGain(this.busVolumes.sfx));
    sfx.connect(master);
    this.busNodes.sfx = sfx;
    const critical = gain(1);
    critical.connect(sfx);
    this.sfxCriticalGain = critical;
    const duck = gain(this.voiceDucking ? dbToGain(VOICE_DUCK_SFX_DB) : 1);
    duck.connect(sfx);
    this.sfxDuckGain = duck;

    const ambience = gain(sliderToGain(this.busVolumes.ambience));
    ambience.connect(master);
    this.busNodes.ambience = ambience;
    const ambDuck = gain(this.voiceDucking ? dbToGain(VOICE_DUCK_AMB_DB) : 1);
    ambDuck.connect(ambience);
    this.ambienceDuckGain = ambDuck;
  }

  private isUnlocked(): boolean {
    return this.unlocked || this.context?.state === 'running';
  }

  /** Starts loading key slots first; remaining slots begin after key slots resolve. */
  start(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.runLoad();
    }
    return this.startPromise;
  }

  private async runLoad(): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) {
      this.keyReadyPromise = Promise.resolve();
      this.remainingPromise = Promise.resolve();
      this.emit();
      return;
    }
    const keySlots = this.slots.filter((slot) => slot.key);
    const otherSlots = this.slots.filter((slot) => !slot.key);
    this.keyReadyPromise = Promise.all(keySlots.map((slot) => this.loadSlot(slot))).then(() => {
      this.emit();
    });
    await this.keyReadyPromise;
    // Non-key slots (including #168 ui_ticket_warning/ui_victory/ui_defeat) load asynchronously after key assets.
    this.remainingPromise = Promise.all(otherSlots.map((slot) => this.loadSlot(slot))).then(() => {
      this.emit();
    });
    this.emit();
  }

  whenKeyReady(): Promise<void> {
    return this.start().then(() => this.keyReadyPromise ?? Promise.resolve());
  }

  whenAllReady(): Promise<void> {
    return this.start().then(async () => {
      await (this.keyReadyPromise ?? Promise.resolve());
      await (this.remainingPromise ?? Promise.resolve());
    });
  }

  private async loadDefault(slot: AudioSlot, ctx: AudioContextLike): Promise<AudioBufferLike> {
    const url = this.assetUrls[slot.id];
    if (!url) throw new Error(`missing asset url for slot ${slot.id}`);
    const fetchFn = this.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
    if (!fetchFn) throw new Error('fetch unavailable');
    const response = await fetchFn(url);
    if (!response || !response.ok) {
      throw new Error(`fetch ${slot.id} failed: ${response?.status ?? 'no response'}`);
    }
    const data = await response.arrayBuffer();
    if (!ctx.decodeAudioData) throw new Error('decodeAudioData unavailable');
    return ctx.decodeAudioData(data);
  }

  private loadSlot(slot: AudioSlot): Promise<void> {
    const existing = this.slotStates.get(slot.id);
    if (existing?.promise) return existing.promise;
    const state: SlotRuntime = existing ?? {
      status: 'pending',
      buffer: null,
      fallbackUsed: false,
    };
    state.status = 'loading';
    this.slotStates.set(slot.id, state);

    const promise = (async () => {
      const ctx = this.ensureContext();
      if (!ctx) {
        state.status = 'failed';
        state.fallbackUsed = true;
        this.totalFallbacks += 1;
        this.emit();
        return;
      }
      try {
        const loader = this.loader ?? ((s, c) => this.loadDefault(s, c));
        const buffer = await loader(slot, ctx);
        if (!buffer || buffer.length <= 0) throw new Error('invalid audio buffer');
        state.buffer = buffer;
        state.status = 'ready';
        state.fallbackUsed = false;
      } catch {
        this.totalFallbacks += 1;
        state.fallbackUsed = true;
        try {
          state.buffer = synthesizeFallbackBuffer(ctx, slot);
          state.status = 'fallback';
        } catch {
          state.status = 'failed';
          state.buffer = null;
        }
      }
      if (this.loopSpecs.size > 0) this.reconcileLoops();
      this.emit();
    })();
    state.promise = promise;
    this.slotStates.set(slot.id, state);
    return promise;
  }

  private bufferForPlay(slot: AudioSlot): { buffer: AudioBufferLike | null; fallback: boolean } {
    const state = this.slotStates.get(slot.id);
    if (state?.status === 'ready' && state.buffer) {
      return { buffer: state.buffer, fallback: false };
    }
    if (state?.status === 'fallback' && state.buffer) {
      return { buffer: state.buffer, fallback: true };
    }
    if (!state || state.status === 'pending') {
      if (this.ensureContext()) void this.loadSlot(slot);
    }
    const ctx = this.ensureContext();
    if (!ctx) return { buffer: null, fallback: true };
    try {
      const cached = this.playFallbackBuffers.get(slot.id);
      if (cached) return { buffer: cached, fallback: true };
      const buffer = synthesizeFallbackBuffer(ctx, slot);
      this.playFallbackBuffers.set(slot.id, buffer);
      return { buffer, fallback: true };
    } catch {
      return { buffer: null, fallback: true };
    }
  }

  private destinationForCategory(ctx: AudioContextLike, category: AudioCategory, critical: boolean): AudioNodeLike {
    let pair = this.categoryGains.get(category);
    if (!pair) {
      const volume = this.categoryVolumes.get(category) ?? 1;
      const gain = (): GainNodeLike => {
        const node = ctx.createGain();
        node.gain.value = volume;
        return node;
      };
      const normal = gain();
      const criticalNode = gain();
      const bus = busForCategory(category);
      const normalDest =
        bus === 'ui'
          ? this.busNodes.ui
          : bus === 'ambience'
            ? this.ambienceDuckGain
            : this.sfxDuckGain;
      const criticalDest =
        bus === 'ui'
          ? this.busNodes.ui
          : bus === 'ambience'
            ? this.ambienceDuckGain
            : this.sfxCriticalGain;
      if (normalDest) normal.connect(normalDest);
      if (criticalDest) criticalNode.connect(criticalDest);
      pair = { normal, critical: criticalNode };
      this.categoryGains.set(category, pair);
    }
    return critical ? pair.critical : pair.normal;
  }

  private connectReverb(ctx: AudioContextLike, slot: AudioSlot, output: AudioNodeLike): void {
    if (!this.reverbRequested || !slot.spatial) return;
    if (!this.reverbInitialized) {
      this.reverbInitialized = true;
      try {
        if (!ctx.createConvolver) {
          this.reverbActive = false;
          return;
        }
        const convolver = ctx.createConvolver();
        convolver.buffer = createReverbImpulse(ctx);
        const send = ctx.createGain();
        send.gain.value = 0.18;
        send.connect(convolver);
        const reverbDest = this.busNodes.sfx ?? this.masterGain ?? ctx.destination;
        convolver.connect(reverbDest);
        this.reverbBus = { send, convolver };
        this.reverbActive = true;
      } catch {
        this.reverbActive = false;
        this.reverbBus = null;
      }
    }
    if (this.reverbBus) {
      try {
        output.connect(this.reverbBus.send);
      } catch {
        // Reverb is optional; ignore send connection failures.
      }
    }
  }

  private stopVoice(voice: Voice): void {
    if (!voice.active) return;
    voice.active = false;
    this.activeVoices.delete(voice.id);
    try {
      voice.source.onended = null;
    } catch {
      // ignore
    }
    try {
      voice.source.stop(0);
    } catch {
      // ignore
    }
    try {
      voice.source.disconnect?.();
    } catch {
      // ignore
    }
    try {
      voice.gain.disconnect?.();
    } catch {
      // ignore
    }
  }

  private finishVoice(voice: Voice): void {
    if (!voice.active) return;
    voice.active = false;
    this.activeVoices.delete(voice.id);
    try {
      voice.source.onended = null;
    } catch {
      // ignore
    }
    try {
      voice.source.disconnect?.();
    } catch {
      // ignore
    }
    try {
      voice.gain.disconnect?.();
    } catch {
      // ignore
    }
    this.emit();
  }

  private recordResult(result: PlayResult): PlayResult {
    if (!result.played && result.reason === 'pool-full') {
      this.totalDropped += 1;
    }
    return result;
  }

  private variationFor(
    slot: AudioSlot,
    override?: PlayOptions['variation'],
  ): { pitchSemitones: number; volumeDb: number } {
    if (slot.loop) return { pitchSemitones: 0, volumeDb: 0 };
    const metaPitch = clamp(slot.variation?.pitchSemitones ?? 0, 0, MAX_VARIATION_SEMITONES);
    const metaVol = clamp(slot.variation?.volumeDb ?? 0, 0, MAX_VARIATION_DB);
    if (override) {
      const pitch = clamp(override.pitchSemitones ?? 0, -MAX_VARIATION_SEMITONES, MAX_VARIATION_SEMITONES);
      const vol = clamp(override.volumeDb ?? 0, -MAX_VARIATION_DB, MAX_VARIATION_DB);
      return { pitchSemitones: pitch, volumeDb: vol };
    }
    const raw1 = this.random();
    const raw2 = this.random();
    const r1 = Number.isFinite(raw1) ? clamp01(raw1) * 2 - 1 : 0;
    const r2 = Number.isFinite(raw2) ? clamp01(raw2) * 2 - 1 : 0;
    return {
      pitchSemitones: metaPitch > 0 ? r1 * metaPitch : 0,
      volumeDb: metaVol > 0 ? r2 * metaVol : 0,
    };
  }

  private rampParam(
    param: AudioParamLike,
    target: number,
    ctx: AudioContextLike,
    duration = LOOP_FADE_SECONDS,
  ): void {
    const now = ctx.currentTime || 0;
    try {
      if (typeof param.cancelScheduledValues === 'function') param.cancelScheduledValues(now);
      if (typeof param.linearRampToValueAtTime === 'function') {
        param.linearRampToValueAtTime(target, now + Math.max(0, duration));
        return;
      }
      if (typeof param.setTargetAtTime === 'function') {
        param.setTargetAtTime(target, now, Math.max(0.001, duration / 3));
        return;
      }
    } catch {
      // Fall through to a direct assignment when automation is unavailable.
    }
    param.value = target;
  }

  private loopTarget(
    slot: AudioSlot,
    options: PlayOptions,
  ): { gain: number; attenuation: number; distance?: number; pan: number } {
    let attenuation = 1;
    let distance: number | undefined;
    let pan = 0;
    if (slot.spatial && options.position) {
      const listener = options.listener ?? this.listener;
      const yaw = options.listenerYaw ?? this.listenerYaw;
      distance = computeDistance(options.position, listener);
      if (distance >= slot.maxDistance) {
        attenuation = 0;
      } else {
        attenuation = computeAttenuation(distance, slot.refDistance, slot.maxDistance, slot.rolloff);
        pan = computeStereoPan(options.position, listener, yaw, distance);
      }
    }
    const gain = attenuation * slot.volume * (options.volume ?? 1);
    return { gain, attenuation, distance, pan };
  }

  private releaseLoopVoice(
    voice: Voice | undefined,
    ctx: AudioContextLike,
    fade = LOOP_FADE_SECONDS,
  ): void {
    if (!voice || !voice.active) return;
    voice.active = false;
    this.activeVoices.delete(voice.id);
    try {
      this.rampParam(voice.gain.gain, 0, ctx, fade);
    } catch {
      // ignore
    }
    const stopAt = (ctx.currentTime || 0) + Math.max(0, fade);
    const cleanup = () => {
      try {
        voice.source.disconnect?.();
        voice.gain.disconnect?.();
        voice.panner?.disconnect?.();
      } catch {
        // ignore disconnect failures
      }
    };
    try {
      voice.source.onended = cleanup;
    } catch {
      // ignore
    }
    try {
      voice.source.stop(stopAt);
    } catch {
      try {
        voice.source.stop();
      } catch {
        // ignore
      }
    }
  }

  private reconcileLoops(): void {
    if (this.muted || this.pageHidden || !this.isUnlocked()) return;
    const specs = [...this.loopSpecs.values()];
    for (const spec of specs) {
      if (spec.voice?.active) continue;
      const result = this.setLoop(spec.id, spec.slotId, spec.options);
      if (!result.played) {
        // Keep the spec; GameSession retries while loading/unavailable.
        const current = this.loopSpecs.get(spec.id);
        if (current && !current.voice) {
          current.targetGain = result.gain ?? current.targetGain;
        }
      }
    }
  }

  /**
   * Start or update a named continuous loop (ambience, vehicle engine).
   * Idempotent: updating the same id reuses the running source with smoothed
   * gain/pan; switching slot fades out the old source first. Specs requested
   * before unlock/mute are retained and reconciled automatically.
   */
  setLoop(id: string, slotId: string, options: PlayOptions = {}): PlayResult {
    const slot = this.slotMap.get(slotId);
    if (!slot) return this.recordResult({ slotId, played: false, reason: 'unknown-slot' });
    if (!slot.loop) return this.recordResult({ slotId, played: false, reason: 'not-loop' });
    const ctx = this.ensureContext();
    if (!ctx) return this.recordResult({ slotId, played: false, reason: 'no-context' });
    if (!this.masterGain) {
      return this.recordResult({ slotId, played: false, reason: 'no-context' });
    }
    const existing = this.loopSpecs.get(id);
    if (existing && existing.slotId !== slotId) {
      this.releaseLoopVoice(existing.voice, ctx);
    }
    const params = this.loopTarget(slot, options);
    const spec: LoopSpec = {
      id,
      slotId,
      options: { ...options, position: options.position ? { ...options.position } : undefined },
      targetGain: params.gain,
      attenuation: params.attenuation,
      distance: params.distance,
      pan: params.pan,
      voice: existing && existing.slotId === slotId ? existing.voice : undefined,
    };
    this.loopSpecs.set(id, spec);
    const baseResult = {
      slotId,
      attenuation: params.attenuation,
      distance: params.distance,
      gain: params.gain,
      priority: options.priority ?? slot.priority,
      bus: busForCategory(slot.category),
      pan: params.pan,
    };
    if (!this.isUnlocked()) {
      this.releaseLoopVoice(spec.voice, ctx);
      spec.voice = undefined;
      return this.recordResult({ ...baseResult, played: false, reason: 'locked' });
    }
    if (this.pageHidden) {
      return this.recordResult({ ...baseResult, played: false, reason: 'paused' });
    }
    if (this.muted) {
      this.releaseLoopVoice(spec.voice, ctx);
      spec.voice = undefined;
      return this.recordResult({ ...baseResult, played: false, reason: 'muted' });
    }
    if (slot.spatial && options.position && params.attenuation <= 0) {
      this.releaseLoopVoice(spec.voice, ctx);
      spec.voice = undefined;
      return this.recordResult({ ...baseResult, played: false, reason: 'out-of-range' });
    }
    const state = this.slotStates.get(slotId);
    if (!state || state.status === 'pending' || state.status === 'loading') {
      // Lazy load only after unlock; GameSession retries while the buffer loads.
      if (state?.status !== 'loading' || !state.promise) void this.loadSlot(slot);
      return this.recordResult({ ...baseResult, played: false, reason: 'loading' });
    }
    if (spec.voice?.active) {
      try {
        this.rampParam(spec.voice.gain.gain, spec.targetGain, ctx);
        if (spec.voice.panner) this.rampParam(spec.voice.panner.pan, spec.pan, ctx);
      } catch {
        // ignore update errors; keep existing voice
      }
      const result: PlayResult = {
        ...baseResult,
        played: true,
        voiceId: spec.voice.id,
      };
      this.lastPlayed = result;
      this.emit();
      return result;
    }
    const { buffer, fallback } = this.bufferForPlay(slot);
    if (!buffer) return this.recordResult({ ...baseResult, played: false, reason: 'no-buffer' });
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = 1;
      const gainNode = ctx.createGain();
      gainNode.gain.value = 0;
      source.connect(gainNode);
      let output: AudioNodeLike = gainNode;
      let panner: StereoPannerNodeLike | undefined;
      if (slot.spatial && ctx.createStereoPanner) {
        try {
          panner = ctx.createStereoPanner();
          panner.pan.value = spec.pan;
          gainNode.connect(panner);
          output = panner;
        } catch {
          panner = undefined;
        }
      }
      const categoryDest = this.destinationForCategory(ctx, slot.category, false);
      output.connect(categoryDest);
      this.connectReverb(ctx, slot, output);
      const voiceSeq = (this.voiceSeq += 1);
      const voice: Voice = {
        id: voiceSeq,
        seq: voiceSeq,
        slotId: slot.id,
        priority: options.priority ?? slot.priority,
        source,
        gain: gainNode,
        panner,
        active: true,
        loop: true,
      };
      this.activeVoices.set(voice.id, voice);
      source.onended = () => {
        if (spec.voice?.id === voice.id) spec.voice = undefined;
        this.finishVoice(voice);
      };
      source.start(0);
      this.rampParam(gainNode.gain, spec.targetGain, ctx);
      spec.voice = voice;
      this.totalPlayed += 1;
      const result: PlayResult = {
        ...baseResult,
        played: true,
        voiceId: voice.id,
        fallback,
      };
      this.lastPlayed = result;
      this.emit();
      return result;
    } catch {
      return this.recordResult({ ...baseResult, played: false, reason: 'start-error' });
    }
  }

  /** Stop a named continuous loop with a short fade-out. */
  stopLoop(id: string): void {
    const spec = this.loopSpecs.get(id);
    if (!spec) return;
    this.loopSpecs.delete(id);
    const ctx = this.context;
    if (ctx) this.releaseLoopVoice(spec.voice, ctx);
    this.emit();
  }

  /**
   * Plays a slot through the voice pool with per-slot and global concurrency
   * limits, priority preemption/drop, distance attenuation, stereo panning,
   * per-slot variation (±1 semitone / ±2 dB) and bus routing.
   */
  play(slotId: string, options: PlayOptions = {}): PlayResult {
    const slot = this.slotMap.get(slotId);
    if (!slot) return this.recordResult({ slotId, played: false, reason: 'unknown-slot' });
    const ctx = this.ensureContext();
    if (!ctx) return this.recordResult({ slotId, played: false, reason: 'no-context' });
    if (!this.masterGain) {
      return this.recordResult({ slotId, played: false, reason: 'no-context' });
    }
    if (!this.isUnlocked()) return this.recordResult({ slotId, played: false, reason: 'locked' });
    if (this.pageHidden) return this.recordResult({ slotId, played: false, reason: 'paused' });
    if (!this.startPromise) void this.start();

    let attenuation = 1;
    let distance: number | undefined;
    let pan = 0;
    if (slot.spatial && options.position) {
      const listener = options.listener ?? this.listener;
      const yaw = options.listenerYaw ?? this.listenerYaw;
      distance = computeDistance(options.position, listener);
      if (distance >= slot.maxDistance) {
        return this.recordResult({
          slotId,
          played: false,
          reason: 'out-of-range',
          gain: 0,
          attenuation: 0,
          distance,
          priority: options.priority ?? slot.priority,
          bus: busForCategory(slot.category),
          pan: 0,
        });
      }
      attenuation = computeAttenuation(distance, slot.refDistance, slot.maxDistance, slot.rolloff);
      pan = computeStereoPan(options.position, listener, yaw, distance);
    }
    const priority = options.priority ?? slot.priority;

    // Per-slot concurrency cap: steal the oldest voice of the same slot.
    const sameSlot = [...this.activeVoices.values()]
      .filter((voice) => voice.slotId === slot.id)
      .sort((a, b) => a.seq - b.seq);
    for (let i = 0; i < sameSlot.length - (slot.maxConcurrent - 1); i += 1) {
      this.stopVoice(sameSlot[i]);
      this.preempted += 1;
    }

    // Global voice pool: preempt the lowest-priority oldest voice only if the
    // incoming sound has strictly higher priority; otherwise drop the new sound.
    if (this.activeVoices.size >= this.maxVoices) {
      const active = [...this.activeVoices.values()];
      let minPriority = Number.POSITIVE_INFINITY;
      for (const voice of active) {
        if (voice.priority < minPriority) minPriority = voice.priority;
      }
      if (priority > minPriority) {
        const victim = active
          .filter((voice) => voice.priority === minPriority)
          .sort((a, b) => a.seq - b.seq)[0];
        if (victim) {
          this.stopVoice(victim);
          this.preempted += 1;
        }
      } else {
        return this.recordResult({
          slotId,
          played: false,
          reason: 'pool-full',
          attenuation,
          distance,
          priority,
          bus: busForCategory(slot.category),
          pan,
        });
      }
    }

    const { buffer, fallback } = this.bufferForPlay(slot);
    if (!buffer) {
      return this.recordResult({
        slotId,
        played: false,
        reason: 'no-buffer',
        attenuation,
        distance,
        priority,
        bus: busForCategory(slot.category),
        pan,
      });
    }

    const variation = this.variationFor(slot, options.variation);
    const variationGain = dbToGain(variation.volumeDb);
    const feedbackScale = isFeedbackSlot(slot) ? this.feedbackScale : 1;
    const effectiveGain =
      attenuation * slot.volume * (options.volume ?? 1) * feedbackScale * variationGain;
    const rate = Math.pow(2, variation.pitchSemitones / 12);
    const critical = isCriticalFeedbackSlot(slot);
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = slot.loop;
      source.playbackRate.value = rate;
      const gainNode = ctx.createGain();
      gainNode.gain.value = effectiveGain;
      source.connect(gainNode);
      let output: AudioNodeLike = gainNode;
      let pannerNode: StereoPannerNodeLike | undefined;
      if (slot.spatial && ctx.createStereoPanner) {
        try {
          const panner: StereoPannerNodeLike = ctx.createStereoPanner();
          panner.pan.value = pan;
          gainNode.connect(panner);
          pannerNode = panner;
          output = panner;
        } catch {
          // Panning is optional; keep mono path.
        }
      }
      const categoryDest = this.destinationForCategory(ctx, slot.category, critical);
      output.connect(categoryDest);
      this.connectReverb(ctx, slot, output);

      const voiceSeq = (this.voiceSeq += 1);
      const voice: Voice = {
        id: voiceSeq,
        seq: voiceSeq,
        slotId: slot.id,
        priority,
        source,
        gain: gainNode,
        panner: pannerNode,
        active: true,
        loop: slot.loop,
      };
      this.activeVoices.set(voice.id, voice);
      source.onended = () => {
        this.finishVoice(voice);
      };
      source.start(0);
      this.totalPlayed += 1;
      const result: PlayResult = {
        slotId,
        played: true,
        voiceId: voice.id,
        gain: effectiveGain,
        attenuation,
        distance,
        fallback,
        priority,
        bus: busForCategory(slot.category),
        pan,
        pitchSemitones: variation.pitchSemitones,
        volumeDb: variation.volumeDb,
      };
      this.lastPlayed = result;
      this.emit();
      return result;
    } catch {
      return this.recordResult({
        slotId,
        played: false,
        reason: 'start-error',
        attenuation,
        distance,
        priority,
        bus: busForCategory(slot.category),
        pan,
      });
    }
  }

  /** Must be called from a user gesture handler; resumes the AudioContext. */
  async unlock(): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    // Call resume synchronously inside the gesture call stack before awaiting.
    let resumePromise: Promise<void> = Promise.resolve();
    let resumeFailed = false;
    if (ctx.resume && ctx.state !== 'running') {
      try {
        resumePromise = ctx.resume().catch(() => {
          resumeFailed = true;
        });
      } catch {
        resumeFailed = true;
        resumePromise = Promise.resolve();
      }
    }
    await this.start();
    await resumePromise;
    if (resumeFailed) {
      this.resumeError = '音频设备不可用或被浏览器阻止（点击页面后可重试）';
      this.unlocked = false;
      this.emit();
      return false;
    }
    if (ctx.state === 'closed') {
      this.resumeError = '音频上下文已关闭';
      this.unlocked = false;
      this.emit();
      return false;
    }
    this.resumeError = null;
    this.unlocked = true;
    this.reconcileLoops();
    this.emit();
    return true;
  }

  /** Suspend audio while the tab is hidden, resume without duplicating playback. */
  async setPageHidden(hidden: boolean): Promise<void> {
    if (this.pageHidden === hidden) return;
    this.pageHidden = hidden;
    const ctx = this.context;
    this.emit();
    if (!ctx) return;
    if (hidden) {
      if (ctx.suspend && ctx.state === 'running') {
        try {
          await ctx.suspend();
        } catch {
          // Suspension failure is non-fatal.
        }
      }
      return;
    }
    if (!this.isUnlocked()) return;
    if (ctx.resume && ctx.state === 'suspended') {
      if (!this.visibilityResumePromise) {
        this.visibilityResumePromise = ctx
          .resume()
          .catch(() => {
            this.resumeError = '恢复音频失败，请重新点击启用音效';
          })
          .then(() => {
            this.visibilityResumePromise = null;
            this.reconcileLoops();
            this.emit();
          });
      }
      await this.visibilityResumePromise;
    } else {
      this.reconcileLoops();
    }
  }

  setListener(position: Vec3Position, yaw?: number): void {
    this.listener = { ...position };
    if (typeof yaw === 'number' && Number.isFinite(yaw)) this.listenerYaw = yaw;
  }

  getListener(): Vec3Position {
    return { ...this.listener };
  }

  getListenerYaw(): number {
    return this.listenerYaw;
  }

  getBusVolumes(): Record<AudioBus, number> {
    return { ...this.busVolumes };
  }

  getBusGains(): Record<AudioBus, number> {
    const gains = {
      master: this.muted ? 0 : sliderToGain(this.busVolumes.master),
      sfx: sliderToGain(this.busVolumes.sfx),
      ui: sliderToGain(this.busVolumes.ui),
      voice: sliderToGain(this.busVolumes.voice),
      ambience: sliderToGain(this.busVolumes.ambience),
    };
    return gains;
  }

  getBusDb(): Record<AudioBus, number | null> {
    const gains = this.getBusGains();
    return {
      master: gainToDb(gains.master),
      sfx: gainToDb(gains.sfx),
      ui: gainToDb(gains.ui),
      voice: gainToDb(gains.voice),
      ambience: gainToDb(gains.ambience),
    };
  }

  /** Voice output bus gain (slider², muted when master mute) for VoiceClient integration. */
  getVoiceOutputGain(): number {
    return this.muted ? 0 : sliderToGain(this.busVolumes.voice);
  }

  setMasterVolume(volume: number): void {
    this.setBusVolume('master', volume);
  }

  setBusVolume(bus: AudioBus, volume: number): void {
    const value = clamp01(volume);
    this.busVolumes = { ...this.busVolumes, [bus]: value };
    if (bus === 'master') this.masterVolume = value;
    this.settingsStore.update({ [bus]: value });
    this.applyBusGains();
    this.emit();
  }

  private applyBusGains(): void {
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : sliderToGain(this.busVolumes.master);
    }
    for (const bus of ['sfx', 'ui', 'voice', 'ambience'] as const) {
      const node = this.busNodes[bus];
      if (node) node.gain.value = sliderToGain(this.busVolumes[bus]);
    }
  }

  setCategoryVolume(category: AudioCategory, volume: number): void {
    const value = clamp01(volume);
    this.categoryVolumes.set(category, value);
    const pair = this.categoryGains.get(category);
    if (pair) {
      pair.normal.gain.value = value;
      pair.critical.gain.value = value;
    } else if (this.context) {
      // Materialize the legacy category bus node so getVolumes/debug reflects it.
      this.destinationForCategory(this.context, category, false);
    }
    this.emit();
  }

  setMuted(muted: boolean): void {
    const changed = this.muted !== muted;
    this.muted = muted;
    this.settingsStore.update({ muted });
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : sliderToGain(this.busVolumes.master);
    }
    if (changed && this.context) {
      if (muted) {
        for (const spec of this.loopSpecs.values()) {
          this.releaseLoopVoice(spec.voice, this.context);
          spec.voice = undefined;
        }
      } else {
        this.reconcileLoops();
      }
    }
    this.emit();
  }

  /** Duck SFX/Ambience under active voice; dedicated duck nodes never touch player sliders. */
  setVoiceActivity(active: boolean): void {
    if (this.voiceDucking === active) return;
    this.voiceDucking = active;
    const apply = (): void => {
      if (this.sfxDuckGain) {
        this.sfxDuckGain.gain.value = active ? dbToGain(VOICE_DUCK_SFX_DB) : 1;
      }
      if (this.ambienceDuckGain) {
        this.ambienceDuckGain.gain.value = active ? dbToGain(VOICE_DUCK_AMB_DB) : 1;
      }
    };
    if (this.context) apply();
    this.emit();
  }

  setVoiceDucking(active: boolean): void {
    this.setVoiceActivity(active);
  }

  /** Scale graded feedback (small/medium/large) with #153/#154 reduce-motion/shake settings. */
  setFeedbackIntensity(patch: FeedbackIntensitySettings): void {
    this.feedbackSettings = { ...this.feedbackSettings, ...patch };
    const reduced = this.feedbackSettings.reducedMotion ? 0.7 : 1;
    const shake = clamp01(this.feedbackSettings.shakeIntensity ?? 1);
    const hitStop = clamp01(this.feedbackSettings.hitStopScale ?? 1);
    const scale = reduced * (0.6 + 0.4 * shake) * (0.85 + 0.15 * hitStop);
    this.feedbackScale = Math.max(FEEDBACK_SCALE_MIN, Math.min(1, scale));
    this.emit();
  }

  getFeedbackScale(): number {
    return this.feedbackScale;
  }

  /** Test-only digital sample peak tap after Master (AnalyserNode, no extra speaker path). */
  sampleMasterPeak(samples = 2048): number | null {
    if (!this.analyser) return null;
    const size = Math.max(32, Math.floor(samples));
    if (!this.analyserBuffer || this.analyserBuffer.length !== size) {
      this.analyserBuffer = new Float32Array(size);
    }
    this.analyser.getFloatTimeDomainData(this.analyserBuffer);
    let peak = 0;
    for (let i = 0; i < this.analyserBuffer.length; i += 1) {
      const a = Math.abs(this.analyserBuffer[i]);
      if (a > peak) peak = a;
    }
    return peak;
  }

  getVolumes(): { master: number; muted: boolean; categories: Record<string, number>; buses: Record<AudioBus, number> } {
    return {
      master: this.masterVolume,
      muted: this.muted,
      categories: Object.fromEntries(this.categoryVolumes),
      buses: { ...this.busVolumes },
    };
  }

  stopSlot(slotId: string): number {
    let stopped = 0;
    for (const voice of [...this.activeVoices.values()]) {
      if (voice.slotId === slotId) {
        this.stopVoice(voice);
        stopped += 1;
      }
    }
    if (stopped > 0) this.emit();
    return stopped;
  }

  stopAll(): void {
    this.loopSpecs.clear();
    for (const voice of [...this.activeVoices.values()]) {
      this.stopVoice(voice);
    }
    if (this.activeVoices.size === 0) this.emit();
  }

  dispose(): void {
    this.stopAll();
    const ctx = this.context;
    if (ctx?.close) {
      try {
        void ctx.close();
      } catch {
        // ignore
      }
    }
    this.emit();
  }

  getDegradedReason(): string | null {
    if (this.contextAttempted && !this.context) {
      return 'Web Audio 不可用：当前浏览器或设备不支持音频输出，音效已降级为静音';
    }
    if (this.resumeError) return this.resumeError;
    if (this.context?.state === 'closed') return '音频上下文已关闭，音效不可用';
    return null;
  }

  getDebugState(): AudioDebugState {
    const keySlots = this.slots.filter((slot) => slot.key);
    let readyKeySlots = 0;
    const slots = this.slots.map((slot) => {
      const state = this.slotStates.get(slot.id);
      const status: SlotLoadStatus = state?.status ?? 'pending';
      if (slot.key && (status === 'ready' || status === 'fallback')) readyKeySlots += 1;
      return {
        id: slot.id,
        category: slot.category,
        key: slot.key,
        status,
        fallback: status === 'fallback',
      };
    });
    return {
      contextState: this.context?.state ?? 'unavailable',
      unlocked: this.isUnlocked(),
      activeVoices: this.activeVoices.size,
      maxVoices: this.maxVoices,
      masterVolume: this.masterVolume,
      muted: this.muted,
      reverbEnabled: this.reverbActive,
      totalKeySlots: keySlots.length,
      readyKeySlots,
      totalPlayed: this.totalPlayed,
      totalDropped: this.totalDropped,
      totalFallbacks: this.totalFallbacks,
      preempted: this.preempted,
      lastPlayed: this.lastPlayed,
      slots,
      busVolumes: { ...this.busVolumes },
      busGains: this.getBusGains(),
      busDb: this.getBusDb(),
      voiceDucking: this.voiceDucking,
      paused: this.pageHidden,
      degraded: this.getDegradedReason(),
      panSupported: Boolean(this.context?.createStereoPanner),
      analyserAvailable: Boolean(this.analyser),
      feedbackScale: this.feedbackScale,
      loops: [...this.loopSpecs.values()].map((spec) => ({
        id: spec.id,
        slotId: spec.slotId,
        active: Boolean(spec.voice?.active),
        gain: spec.targetGain,
        attenuation: spec.attenuation,
        distance: spec.distance,
        pan: spec.pan,
      })),
    };
  }
}

export function createDefaultAudioEngine(options: AudioEngineOptions = {}): AudioEngine {
  return new AudioEngine(options);
}

export function audioSettingsDefaults(): AudioRuntimeSettings {
  return new AudioSettingsStore(null).get();
}
