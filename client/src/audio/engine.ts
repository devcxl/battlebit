import { defaultAudioAssetUrls, defaultAudioManifest } from './manifest-data';
import type {
  LocalSoundAction,
  LocalSoundOptions,
  SoundEventRouterDebug,
  SoundTriggerOptions,
} from './event-mapping';
import { createReverbImpulse, synthesizeFallbackBuffer } from './synthesis';
import type {
  AudioBufferLike,
  AudioCategory,
  AudioContextLike,
  AudioDebugState,
  AudioLoader,
  AudioManifest,
  AudioSlot,
  ConvolverNodeLike,
  GainNodeLike,
  PlayOptions,
  PlayResult,
  SlotLoadStatus,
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
  active: boolean;
  loop: boolean;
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
}

export type AudioDebugApi = {
  engine: AudioEngine;
  getDebugState: () => AudioDebugState;
  play: (slotId: string, options?: PlayOptions) => PlayResult;
  unlock: () => Promise<boolean>;
  setMasterVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
  playEvent?: (key: string, options?: SoundTriggerOptions) => boolean;
  handleLocalAction?: (action: LocalSoundAction, options?: LocalSoundOptions) => boolean[];
  getEventDebugState?: () => SoundEventRouterDebug;
  setCategoryVolume?: (category: AudioCategory, volume: number) => void;
};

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

export class AudioEngine {
  readonly manifest: AudioManifest;
  readonly maxVoices: number;

  private readonly slots: AudioSlot[];
  private readonly slotMap: Map<string, AudioSlot>;
  private readonly slotStates = new Map<string, SlotRuntime>();
  private readonly playFallbackBuffers = new Map<string, AudioBufferLike>();
  private readonly activeVoices = new Map<number, Voice>();
  private readonly categoryGains = new Map<string, GainNodeLike>();
  private readonly categoryVolumes = new Map<string, number>();
  private readonly listeners = new Set<(state: AudioDebugState) => void>();

  private readonly assetUrls: Record<string, string>;
  private readonly fetchImpl?: typeof fetch;
  private readonly createContext: () => AudioContextLike | null;
  private readonly loader?: AudioLoader;
  private readonly reverbRequested: boolean;

  private context: AudioContextLike | null = null;
  private contextAttempted = false;
  private masterGain: GainNodeLike | null = null;
  private reverbBus: { send: GainNodeLike; convolver: ConvolverNodeLike } | null = null;
  private reverbInitialized = false;
  private reverbActive: boolean;
  private startPromise: Promise<void> | null = null;
  private keyReadyPromise: Promise<void> | null = null;
  private remainingPromise: Promise<void> | null = null;
  private unlocked = false;
  private masterVolume: number;
  private muted = false;
  private listener: Vec3Position = { x: 0, y: 0, z: 0 };
  private voiceSeq = 0;
  private lastPlayed: PlayResult | null = null;
  private totalPlayed = 0;
  private totalDropped = 0;
  private totalFallbacks = 0;
  private preempted = 0;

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
    this.masterVolume = clamp01(options.masterVolume ?? 1);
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
        this.masterGain = this.context.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
        this.masterGain.connect(this.context.destination);
      } catch {
        this.masterGain = null;
      }
    }
    return this.context;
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
    // Non-key slots load asynchronously after key assets are ready.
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

  private getCategoryBus(ctx: AudioContextLike, category: AudioCategory): GainNodeLike | null {
    if (!this.masterGain) return null;
    let node = this.categoryGains.get(category);
    if (!node) {
      try {
        node = ctx.createGain();
      } catch {
        return null;
      }
      node.gain.value = this.categoryVolumes.get(category) ?? 1;
      node.connect(this.masterGain);
      this.categoryGains.set(category, node);
    }
    return node;
  }

  private connectReverb(ctx: AudioContextLike, slot: AudioSlot, gainNode: GainNodeLike): void {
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
        if (this.masterGain) convolver.connect(this.masterGain);
        else convolver.connect(ctx.destination);
        this.reverbBus = { send, convolver };
        this.reverbActive = true;
      } catch {
        this.reverbActive = false;
        this.reverbBus = null;
      }
    }
    if (this.reverbBus) {
      try {
        gainNode.connect(this.reverbBus.send);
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

  /**
   * Plays a slot through the voice pool with per-slot and global concurrency
   * limits, priority preemption/drop and distance attenuation for spatial slots.
   */
  play(slotId: string, options: PlayOptions = {}): PlayResult {
    const slot = this.slotMap.get(slotId);
    if (!slot) return this.recordResult({ slotId, played: false, reason: 'unknown-slot' });
    const ctx = this.ensureContext();
    if (!ctx) return this.recordResult({ slotId, played: false, reason: 'no-context' });
    if (!this.isUnlocked()) return this.recordResult({ slotId, played: false, reason: 'locked' });
    if (!this.startPromise) void this.start();

    let attenuation = 1;
    let distance: number | undefined;
    if (slot.spatial && options.position) {
      const listener = options.listener ?? this.listener;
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
        });
      }
      attenuation = computeAttenuation(distance, slot.refDistance, slot.maxDistance, slot.rolloff);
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
      });
    }

    const effectiveGain = attenuation * slot.volume * (options.volume ?? 1);
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = slot.loop;
      const gainNode = ctx.createGain();
      gainNode.gain.value = effectiveGain;
      source.connect(gainNode);
      const bus = this.getCategoryBus(ctx, slot.category);
      if (bus) gainNode.connect(bus);
      else gainNode.connect(this.masterGain ?? ctx.destination);
      this.connectReverb(ctx, slot, gainNode);

      const voiceSeq = (this.voiceSeq += 1);
      const voice: Voice = {
        id: voiceSeq,
        seq: voiceSeq,
        slotId: slot.id,
        priority,
        source,
        gain: gainNode,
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
      });
    }
  }

  /** Must be called from a user gesture handler; resumes the AudioContext. */
  async unlock(): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    // Call resume synchronously inside the gesture call stack before awaiting.
    let resumePromise: Promise<void> = Promise.resolve();
    if (ctx.resume && ctx.state !== 'running') {
      try {
        resumePromise = ctx.resume().catch(() => undefined);
      } catch {
        resumePromise = Promise.resolve();
      }
    }
    await this.start();
    await resumePromise;
    this.unlocked = true;
    this.emit();
    return true;
  }

  setListener(position: Vec3Position): void {
    this.listener = { ...position };
  }

  getListener(): Vec3Position {
    return { ...this.listener };
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = clamp01(volume);
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    }
    this.emit();
  }

  setCategoryVolume(category: AudioCategory, volume: number): void {
    const value = clamp01(volume);
    this.categoryVolumes.set(category, value);
    const node = this.categoryGains.get(category);
    if (node) node.gain.value = value;
    this.emit();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    }
    this.emit();
  }

  getVolumes(): { master: number; muted: boolean; categories: Record<string, number> } {
    return {
      master: this.masterVolume,
      muted: this.muted,
      categories: Object.fromEntries(this.categoryVolumes),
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
    };
  }
}

export function createDefaultAudioEngine(options: AudioEngineOptions = {}): AudioEngine {
  return new AudioEngine(options);
}
