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

export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNodeLike;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceLike;
  createGain(): GainNodeLike;
  createConvolver?(): ConvolverNodeLike;
  decodeAudioData?(audioData: ArrayBuffer): Promise<AudioBufferLike>;
  resume?(): Promise<void>;
  close?(): Promise<void>;
}

export type SlotLoadStatus = 'pending' | 'loading' | 'ready' | 'fallback' | 'failed';

export interface PlayOptions {
  volume?: number;
  priority?: number;
  position?: Vec3Position;
  listener?: Vec3Position;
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
}

export type AudioLoader = (slot: AudioSlot, context: AudioContextLike) => Promise<AudioBufferLike>;
