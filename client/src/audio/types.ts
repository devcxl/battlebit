import type { AudioBus } from './settings';

export type { AudioBus } from './settings';

export type AudioCategory = 'ui' | 'weapon' | 'movement' | 'combat' | 'vehicle' | 'ambient' | 'destruction' | 'medical';

export interface AudioSourceRecord {
  type: 'cc0' | 'converted-original' | 'procedural';
  origin?: string;
  description: string;
  author?: string;
  license: string;
  licenseUrl?: string;
  sourceUrl?: string;
  gameVersion?: string;
  inputSha256?: string;
  inputName?: string;
}

export interface AudioProcessingStep {
  step: string;
  summary: string;
}

export interface AudioFormat {
  container: string;
  codec: string;
  sampleRate: number;
  channels: number;
  durationSeconds: number;
  peak: number;
  /** Optional BS.1770-style integrated loudness recorded by audio-import. */
  integratedLufs?: number;
  /** Optional 4x oversampled true peak in dBTP. */
  truePeakDb?: number;
  /** Measurement method name; absent on legacy manifest entries. */
  loudnessMethod?: string;
}

export interface AudioVariation {
  /** Max ± pitch jitter in semitones applied per playback. */
  pitchSemitones: number;
  /** Max ± volume jitter in dB applied per playback. */
  volumeDb: number;
}

export interface AudioAssetRef {
  file: string;
  sha256: string;
  format: AudioFormat;
  source: AudioSourceRecord;
  processing: AudioProcessingStep[];
}

export interface AudioSlot {
  id: string;
  category: AudioCategory;
  key: boolean;
  loop: boolean;
  spatial: boolean;
  maxConcurrent: number;
  priority: number;
  refDistance: number;
  maxDistance: number;
  rolloff: number;
  volume: number;
  description: string;
  synth?: string;
  /** Optional per-playback pitch/volume randomization metadata (T19). */
  variation?: AudioVariation;
  asset: AudioAssetRef;
}

export interface AudioManifest {
  schemaVersion: string;
  compliance: {
    rawGameAssetsIncluded: boolean;
    rawAudioPolicy: string;
    riskNotice: string;
  };
  slots: AudioSlot[];
}

export interface Vec3Position {
  x: number;
  y: number;
  z: number;
}

export interface AudioParamLike {
  value: number;
  setTargetAtTime?(target: number, startTime: number, timeConstant: number): void;
  linearRampToValueAtTime?(value: number, when: number): void;
  cancelScheduledValues?(startTime: number): void;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): unknown;
  disconnect?(): void;
}

export interface AudioBufferLike {
  readonly duration: number;
  readonly length: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  playbackRate: AudioParamLike;
  onended: (() => void) | null;
  start(when?: number, offset?: number): void;
  stop(when?: number): void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface ConvolverNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
}

export interface StereoPannerNodeLike extends AudioNodeLike {
  pan: AudioParamLike;
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize?: number;
  getFloatTimeDomainData(array: Float32Array): void;
}

export interface DynamicsCompressorNodeLike extends AudioNodeLike {
  threshold: AudioParamLike;
  knee: AudioParamLike;
  ratio: AudioParamLike;
  attack: AudioParamLike;
  release: AudioParamLike;
}

export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNodeLike;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceLike;
  createGain(): GainNodeLike;
  createConvolver?(): ConvolverNodeLike;
  createStereoPanner?(): StereoPannerNodeLike;
  createAnalyser?(): AnalyserNodeLike;
  createDynamicsCompressor?(): DynamicsCompressorNodeLike;
  decodeAudioData?(audioData: ArrayBuffer): Promise<AudioBufferLike>;
  resume?(): Promise<void>;
  suspend?(): Promise<void>;
  close?(): Promise<void>;
}

export type SlotLoadStatus = 'pending' | 'loading' | 'ready' | 'fallback' | 'failed';

export interface PlayVariationOverride {
  pitchSemitones?: number;
  volumeDb?: number;
}

export interface PlayOptions {
  volume?: number;
  priority?: number;
  position?: Vec3Position;
  listener?: Vec3Position;
  listenerYaw?: number;
  variation?: PlayVariationOverride;
}

export interface PlayResult {
  slotId: string;
  played: boolean;
  reason?: string;
  voiceId?: number;
  gain?: number;
  attenuation?: number;
  distance?: number;
  fallback?: boolean;
  priority?: number;
  bus?: AudioBus;
  pan?: number;
  pitchSemitones?: number;
  volumeDb?: number;
}

export interface AudioDebugState {
  contextState: string;
  unlocked: boolean;
  activeVoices: number;
  maxVoices: number;
  masterVolume: number;
  muted: boolean;
  reverbEnabled: boolean;
  totalKeySlots: number;
  readyKeySlots: number;
  totalPlayed: number;
  totalDropped: number;
  totalFallbacks: number;
  preempted: number;
  lastPlayed: PlayResult | null;
  slots: Array<{
    id: string;
    category: AudioCategory;
    key: boolean;
    status: SlotLoadStatus;
    fallback: boolean;
  }>;
  /** 滑条值 0..1（gain² 前的界面值）。 */
  busVolumes: Record<AudioBus, number>;
  /** 总线线性增益（slider²，静音时 master 为 0）。 */
  busGains: Record<AudioBus, number>;
  /** 总线 dB；null 表示静音/0。 */
  busDb: Record<AudioBus, number | null>;
  voiceDucking: boolean;
  paused: boolean;
  degraded: string | null;
  panSupported: boolean;
  analyserAvailable: boolean;
  feedbackScale: number;
  /** Named continuous loops managed through setLoop/stopLoop (#184). */
  loops: Array<{
    id: string;
    slotId: string;
    active: boolean;
    gain: number;
    attenuation: number;
    distance?: number;
    pan: number;
  }>;
}

export type AudioLoader = (slot: AudioSlot, context: AudioContextLike) => Promise<AudioBufferLike>;
