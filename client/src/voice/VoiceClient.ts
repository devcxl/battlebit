import {
  VoiceChannel,
  VoiceFrameType,
  type VoiceFrame,
} from '../protocol';
import { probeWebCodecsOpus, type CodecProbeResult } from './capabilities';
import {
  WebCodecsOpusDecoder,
  WebCodecsOpusEncoder,
  type DecoderHooks,
  type EncoderHooks,
  type VoiceDecoder,
  type VoiceDecoderFactory,
  type VoiceEncoder,
  type VoiceEncoderFactory,
} from './codec';
import { startAudioCapture, type CaptureHandle } from './capture';
import { AdaptiveJitterBuffer, type JitterBufferStats } from './jitter-buffer';
import { defaultAudioContextFactory, WebAudioPlayback, type AudioContextFactory, type PlaybackSink } from './playback';
import {
  RnnoiseProcessor,
  loadDefaultRnnoise,
  tryCreateRnnoise,
  type RnnoiseLoader,
  type RnnoiseMode,
} from './rnnoise';
import { VoiceSettingsStore, type VoiceSettings } from './settings';
import {
  createLoopbackTransport,
  type VoiceTransport,
  type VoiceTransportKind,
} from './transport';

export type VoiceLifecycle =
  | 'idle'
  | 'probing'
  | 'unsupported'
  | 'disabled'
  | 'requesting-mic'
  | 'listening-only'
  | 'ready'
  | 'error';

export interface MicEffectiveSettings {
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  sampleRate?: number;
  channelCount?: number;
  deviceId?: string;
}

export const VOICE_SPEAKING_TIMEOUT_MS = 1000;

export interface ActiveSpeaker {
  speakerId: number;
  channel: VoiceChannel;
  lastFrameAt: number;
  expiresInMs: number;
}

export interface VoiceStatus {
  lifecycle: VoiceLifecycle;
  voiceSupported: boolean;
  codecReason: string | null;
  message: string | null;
  micPermission: 'unknown' | 'granted' | 'denied' | 'unavailable';
  micSettings: MicEffectiveSettings | null;
  captureMode: 'audioworklet' | 'scriptprocessor' | null;
  rnnoiseEnabled: boolean;
  rnnoiseActive: boolean;
  rnnoiseFailed: boolean;
  noiseSuppressionMode: RnnoiseMode;
  transmitting: boolean;
  activeChannel: VoiceChannel | null;
  transportKind: VoiceTransportKind;
  /** Friendly transport/reconnect hint (ws fallback, disconnect, restored). */
  transportNotice?: string | null;
  settings: VoiceSettings;
  framesSent: number;
  framesReceived: number;
  framesDecoded: number;
  framesPlayed: number;
  mutedDropped: number;
  selfSpeakerId: number;
  activeSpeakers: ActiveSpeaker[];
  knownSpeakerIds: number[];
  speakers: Array<{ key: string; speakerId: number; channel: VoiceChannel; stats: JitterBufferStats }>;
}

interface MediaStreamTrackLike {
  stop(): void;
  getSettings?: () => MediaTrackSettings;
}

export interface MediaStreamLike {
  getTracks(): MediaStreamTrackLike[];
}

export type UserMediaGetter = (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>;

export interface CaptureFactoryArgs {
  context: unknown;
  stream: unknown;
  onFrame: (frame: Float32Array) => void;
  onError: (err: Error) => void;
}

export type CaptureFactory = (args: CaptureFactoryArgs) => Promise<CaptureHandle>;

export interface VoiceClientDeps {
  settingsStore?: VoiceSettingsStore;
  probeCodecs?: (bitrate: number) => Promise<CodecProbeResult>;
  getUserMedia?: UserMediaGetter;
  audioContextFactory?: AudioContextFactory;
  playback?: PlaybackSink;
  playbackFactory?: (context: unknown) => PlaybackSink;
  createEncoder?: VoiceEncoderFactory;
  createDecoder?: VoiceDecoderFactory;
  rnnoiseLoader?: RnnoiseLoader;
  transport?: VoiceTransport;
  captureFactory?: CaptureFactory;
  clock?: () => number;
  scheduleTick?: (cb: () => void) => () => void;
  selfSpeakerId?: number;
}

interface SpeakerState {
  key: string;
  speakerId: number;
  channel: VoiceChannel;
  buffer: AdaptiveJitterBuffer;
  decoder: VoiceDecoder | null;
  decoderReady: boolean;
  lastSamples: Float32Array | null;
  lastFrameAt: number;
}

interface PendingEncode {
  channel: VoiceChannel;
  timestampUs: number;
}

export class VoiceClient {
  private readonly settingsStore: VoiceSettingsStore;
  private readonly probeCodecs: (bitrate: number) => Promise<CodecProbeResult>;
  private readonly getUserMedia: UserMediaGetter;
  private readonly audioContextFactory: AudioContextFactory;
  private readonly playbackFactory: ((context: unknown) => PlaybackSink) | null;
  private readonly createEncoder: VoiceEncoderFactory;
  private readonly createDecoder: VoiceDecoderFactory;
  private readonly rnnoiseLoader: RnnoiseLoader;
  private readonly captureFactory: CaptureFactory;
  private readonly clock: () => number;
  private readonly scheduleTick: (cb: () => void) => () => void;
  private selfSpeakerId: number;
  private readonly injectedTransport: VoiceTransport | null;
  private readonly injectedPlayback: PlaybackSink | null;
  private gatewayTransport: VoiceTransport | null = null;

  private listeners = new Set<(status: VoiceStatus) => void>();
  private lifecycle: VoiceLifecycle = 'idle';
  private voiceSupported = false;
  private codecReason: string | null = null;
  private message: string | null = null;
  private micPermission: VoiceStatus['micPermission'] = 'unknown';
  private micSettings: MicEffectiveSettings | null = null;
  private captureMode: VoiceStatus['captureMode'] = null;
  private rnnoiseActive = false;
  private rnnoiseFailed = false;
  private transmitted = false;
  private activeChannel: VoiceChannel | null = null;
  private heldChannels = new Set<VoiceChannel>();
  private transportKind: VoiceTransportKind = 'wt-datagram';
  private transportNotice: string | null = null;
  private outputGain = 1;

  private probePromise: Promise<boolean> | null = null;
  private transport: VoiceTransport | null = null;
  private unsubscribeTransport: (() => void) | null = null;
  private context: unknown = null;
  private playback: PlaybackSink | null = null;
  private encoder: VoiceEncoder | null = null;
  private stream: MediaStreamLike | null = null;
  private capture: CaptureHandle | null = null;
  private rnnoise: RnnoiseProcessor | null = null;
  private stopTicker: (() => void) | null = null;
  private enablePromise: Promise<void> | null = null;

  private timestampSamples = 0;
  private nextSeq = 0;
  private framesSent = 0;
  private framesReceived = 0;
  private framesDecoded = 0;
  private framesPlayed = 0;
  private mutedDropped = 0;
  private readonly speakers = new Map<string, SpeakerState>();
  private readonly knownSpeakers = new Set<number>();
  private readonly pendingEncode: PendingEncode[] = [];

  constructor(deps: VoiceClientDeps = {}) {
    this.settingsStore = deps.settingsStore ?? new VoiceSettingsStore();
    this.probeCodecs = deps.probeCodecs ?? ((bitrate) => probeWebCodecsOpus(undefined, bitrate));
    this.getUserMedia =
      deps.getUserMedia ??
      ((constraints) => {
        const md = (globalThis as unknown as { navigator?: Navigator }).navigator?.mediaDevices;
        if (!md?.getUserMedia) {
          return Promise.reject(new Error('getUserMedia unavailable'));
        }
        return md.getUserMedia(constraints) as Promise<MediaStreamLike>;
      });
    this.audioContextFactory = deps.audioContextFactory ?? defaultAudioContextFactory;
    this.playbackFactory = deps.playbackFactory ?? null;
    this.createEncoder =
      deps.createEncoder ?? ((hooks: EncoderHooks) => new WebCodecsOpusEncoder(hooks));
    this.createDecoder =
      deps.createDecoder ?? ((hooks: DecoderHooks) => new WebCodecsOpusDecoder(hooks));
    this.rnnoiseLoader = deps.rnnoiseLoader ?? loadDefaultRnnoise;
    this.captureFactory =
      deps.captureFactory ??
      ((args) =>
        startAudioCapture({
          context: args.context,
          stream: args.stream,
          onFrame: args.onFrame,
          onError: args.onError,
        }));
    this.clock = deps.clock ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.scheduleTick =
      deps.scheduleTick ??
      ((cb) => {
        const handle = setInterval(cb, 20);
        return () => clearInterval(handle);
      });
    this.selfSpeakerId = deps.selfSpeakerId ?? 1;
    this.injectedTransport = deps.transport ?? null;
    this.injectedPlayback = deps.playback ?? null;
  }

  subscribe(listener: (status: VoiceStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runtime capability probe. Does not request microphone access. */
  async probe(): Promise<boolean> {
    if (this.probePromise) return this.probePromise;
    this.lifecycle = 'probing';
    this.emit();
    this.probePromise = this.probeCodecs(this.settingsStore.get().bitrate).then((result) => {
      if (result.supported) {
        this.voiceSupported = true;
        this.codecReason = null;
        if (this.lifecycle === 'probing') {
          this.lifecycle = 'disabled';
          this.message = null;
        }
        return true;
      }
      this.voiceSupported = false;
      this.codecReason = result.reason;
      this.lifecycle = 'unsupported';
      this.message = result.reason ?? '当前浏览器不支持 WebCodecs Opus，语音已禁用';
      return false;
    });
    const ok = await this.probePromise;
    this.emit();
    return ok;
  }

  /** Probe (if needed) + request microphone + start capture & loopback transport. */
  async enable(): Promise<void> {
    if (this.enablePromise) return this.enablePromise;
    this.enablePromise = this.doEnable().finally(() => {
      this.enablePromise = null;
    });
    return this.enablePromise;
  }

  private async doEnable(): Promise<void> {
    if (this.lifecycle === 'ready' && this.capture) return;
    if (this.lifecycle === 'idle' || this.lifecycle === 'probing') {
      await this.probe();
    }
    if (!this.voiceSupported) {
      this.lifecycle = 'unsupported';
      this.message = this.codecReason ?? '当前浏览器不支持 WebCodecs Opus，语音已禁用';
      this.settingsStore.update({ enabled: false });
      this.emit();
      return;
    }
    this.settingsStore.update({ enabled: true });
    this.lifecycle = 'requesting-mic';
    this.message = null;
    this.emit();

    try {
      await this.setupAudioAndTransport();
    } catch (err) {
      this.lifecycle = 'error';
      this.message = `语音初始化失败：${errorMessage(err)}`;
      this.emit();
      return;
    }
    await this.acquireCapture();
  }

  private async acquireCapture(): Promise<void> {
    this.stopMedia();
    const settings = this.settingsStore.get();
    let stream: MediaStreamLike;
    try {
      const audio: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: settings.agc,
        channelCount: 1,
      };
      if (settings.inputDeviceId) {
        audio.deviceId = { exact: settings.inputDeviceId } as ConstrainDOMStringParameters;
      }
      stream = await this.getUserMedia({ audio });
    } catch (err) {
      this.micPermission = 'denied';
      this.micSettings = null;
      this.lifecycle = 'listening-only';
      this.message = `麦克风权限被拒绝或不可用（${errorMessage(err)}），仅能收听语音`;
      this.emit();
      return;
    }

    this.stream = stream;
    this.micPermission = 'granted';
    const track = stream.getTracks()[0];
    const raw = track?.getSettings?.() ?? {};
    this.micSettings = {
      echoCancellation: boolOrUndefined(raw.echoCancellation),
      noiseSuppression: boolOrUndefined(raw.noiseSuppression),
      autoGainControl: boolOrUndefined(raw.autoGainControl),
      sampleRate: typeof raw.sampleRate === 'number' ? raw.sampleRate : undefined,
      channelCount: typeof raw.channelCount === 'number' ? raw.channelCount : undefined,
      deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : undefined,
    };

    try {
      this.encoder = this.createEncoder({
        onChunk: (chunk) => this.handleEncodedChunk(chunk.payload, chunk.timestampUs),
        onError: (err) => this.handleEncoderError(err),
      });
      await this.encoder.configure(this.settingsStore.get().bitrate);
    } catch (err) {
      this.encoder = null;
      this.stopMedia();
      this.lifecycle = 'error';
      this.message = `Opus 编码器初始化失败：${errorMessage(err)}，语音已禁用`;
      this.emit();
      return;
    }

    await this.syncRnnoise();

    try {
      this.capture = await this.captureFactory({
        context: this.context,
        stream: this.stream,
        onFrame: (frame) => this.handlePcmFrame(frame),
        onError: (err) => {
          this.message = `音频采集回调错误：${errorMessage(err)}`;
          this.emit();
        },
      });
      this.captureMode = this.capture.mode;
    } catch (err) {
      this.capture = null;
      this.captureMode = null;
      this.lifecycle = 'listening-only';
      this.message = `麦克风采集初始化失败：${errorMessage(err)}，仅能收听语音`;
      this.emit();
      return;
    }

    this.lifecycle = 'ready';
    if (!this.rnnoiseFailed) this.message = null;
    this.emit();
  }

  private async setupAudioAndTransport(): Promise<void> {
    if (!this.context) {
      this.context = this.audioContextFactory();
    }
    if (!this.playback) {
      if (this.injectedPlayback) {
        this.playback = this.injectedPlayback;
      } else if (this.playbackFactory) {
        this.playback = this.playbackFactory(this.context);
      } else {
        const ctx = this.context;
        this.playback = new WebAudioPlayback(() => ctx as never);
      }
    }
    await this.playback.resume?.();
    this.playback.setMasterVolume?.(this.settingsStore.get().masterVolume * this.outputGain);

    if (!this.transport) {
      const transport =
        this.injectedTransport ?? this.gatewayTransport ?? createLoopbackTransport({ echo: false });
      this.transport = transport;
      const kindFn = (transport as unknown as { getKind?: () => VoiceTransportKind }).getKind;
      if (kindFn) this.transportKind = kindFn.call(transport);
      this.unsubscribeTransport = transport.onFrame((frame, meta) => {
        this.transportKind = meta.transport;
        this.handleRemoteFrame(frame);
      });
    }
    if (!this.stopTicker) {
      this.stopTicker = this.scheduleTick(() => this.tick());
    }
  }

  private async syncRnnoise(): Promise<void> {
    const settings = this.settingsStore.get();
    if (!settings.rnnoiseEnabled) {
      this.destroyRnnoise();
      this.rnnoiseActive = false;
      this.rnnoiseFailed = false;
      this.emit();
      return;
    }
    if (this.rnnoise && this.rnnoiseActive) {
      this.emit();
      return;
    }
    const { processor, error } = await tryCreateRnnoise(this.rnnoiseLoader, 960);
    if (processor) {
      this.rnnoise = processor;
      this.rnnoiseActive = true;
      this.rnnoiseFailed = false;
    } else {
      this.rnnoise = null;
      this.rnnoiseActive = false;
      this.rnnoiseFailed = true;
      this.message = `RNNoise 加载失败（${errorMessage(error)}），已回退浏览器原生降噪`;
    }
    this.emit();
  }

  /** Toggle RNNoise at runtime; load failure falls back to native suppression. */
  async setRnnoiseEnabled(enabled: boolean): Promise<void> {
    this.settingsStore.update({ rnnoiseEnabled: enabled });
    // Reflect the requested toggle immediately; WASM loading may be async.
    this.emit();
    if (!enabled) {
      this.destroyRnnoise();
      this.rnnoiseActive = false;
      this.rnnoiseFailed = false;
      this.message = null;
      this.emit();
      return;
    }
    if (this.capture && this.lifecycle === 'ready') {
      await this.syncRnnoise();
    } else {
      this.emit();
    }
  }

  private destroyRnnoise(): void {
    try {
      this.rnnoise?.destroy();
    } catch {
      // Ignore destruction errors.
    }
    this.rnnoise = null;
  }

  private handleRnnoiseFailure(err: Error): void {
    this.destroyRnnoise();
    this.rnnoiseActive = false;
    this.rnnoiseFailed = true;
    this.message = `RNNoise 运行失败（${errorMessage(err)}），已回退浏览器原生降噪`;
    this.emit();
  }

  private handleEncoderError(err: Error): void {
    this.message = `Opus 编码失败：${errorMessage(err)}`;
    this.emit();
  }

  private handlePcmFrame(frame: Float32Array): void {
    const settings = this.settingsStore.get();
    const ts = this.timestampSamples;
    this.timestampSamples = (this.timestampSamples + frame.length) >>> 0;
    if (!this.transmitted || !this.encoder || this.activeChannel === null) return;
    const samples = new Float32Array(frame.length);
    const gain = settings.inputGain;
    for (let i = 0; i < frame.length; i++) samples[i] = frame[i] * gain;
    if (this.rnnoise && this.rnnoiseActive) {
      try {
        this.rnnoise.process(samples);
      } catch (err) {
        this.handleRnnoiseFailure(err instanceof Error ? err : new Error(String(err)));
      }
    }
    const channel = this.activeChannel;
    this.pendingEncode.push({
      channel,
      timestampUs: Math.round((ts * 1_000_000) / 48000),
    });
    if (this.pendingEncode.length > 32) this.pendingEncode.shift();
    try {
      this.encoder.encode(samples, ts);
    } catch (err) {
      this.handleEncoderError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private handleEncodedChunk(payload: Uint8Array, timestampUs: number): void {
    let channel = this.activeChannel;
    let timestampSamples = 0;
    const idx = this.pendingEncode.findIndex((p) => Math.abs(p.timestampUs - timestampUs) < 1500);
    if (idx >= 0) {
      const entry = this.pendingEncode[idx];
      this.pendingEncode.splice(idx, 1);
      channel = entry.channel;
      timestampSamples = Math.round((entry.timestampUs * 48000) / 1_000_000);
    } else if (this.pendingEncode.length > 0) {
      const entry = this.pendingEncode.shift()!;
      channel = entry.channel;
      timestampSamples = Math.round((entry.timestampUs * 48000) / 1_000_000);
    }
    if (channel === null || channel === undefined) return;
    const seq = this.nextSeq & 0xffff;
    this.nextSeq = (this.nextSeq + 1) & 0xffff;
    const frame: VoiceFrame = {
      channel,
      frameType: VoiceFrameType.Opus,
      seq,
      timestamp: timestampSamples >>> 0,
      speakerId: this.selfSpeakerId,
      payload: payload.slice(),
    };
    this.framesSent += 1;
    this.transport?.send(frame);
  }

  private handleRemoteFrame(frame: VoiceFrame): void {
    this.framesReceived += 1;
    this.knownSpeakers.add(frame.speakerId);
    if (this.settingsStore.isPlayerMuted(frame.speakerId)) {
      this.mutedDropped += 1;
      return;
    }
    const now = this.clock();
    const key = `${frame.speakerId}:${frame.channel}`;
    let state = this.speakers.get(key);
    const wasInactive = !state || now - state.lastFrameAt > VOICE_SPEAKING_TIMEOUT_MS;
    if (!state) {
      const decoder = this.createDecoder({
        onSamples: (decoded) => this.handleDecodedSamples(key, decoded.samples),
        onError: (err) => {
          this.message = `Opus 解码失败：${errorMessage(err)}`;
          this.emit();
        },
      });
      state = {
        key,
        speakerId: frame.speakerId,
        channel: frame.channel,
        buffer: new AdaptiveJitterBuffer(),
        decoder,
        decoderReady: false,
        lastSamples: null,
        lastFrameAt: now,
      };
      this.speakers.set(key, state);
      decoder.configure().then(
        () => {
          state!.decoderReady = true;
        },
        (err) => {
          this.message = `Opus 解码器初始化失败：${errorMessage(err)}`;
          this.emit();
        },
      );
    }
    state.lastFrameAt = now;
    state.buffer.push(frame, now);
    if (wasInactive) this.emit();
  }

  private handleDecodedSamples(key: string, samples: Float32Array): void {
    const state = this.speakers.get(key);
    if (!state) return;
    if (this.settingsStore.isPlayerMuted(state.speakerId)) {
      return;
    }
    state.lastSamples = samples.slice();
    this.framesDecoded += 1;
    this.playSamples(state.channel, samples, 1);
    this.framesPlayed += 1;
  }

  private playSamples(channel: VoiceChannel, samples: Float32Array, scale: number): void {
    const settings = this.settingsStore.get();
    const channelVolume = channel === VoiceChannel.Squad ? settings.squadVolume : settings.spatialVolume;
    const volume = settings.masterVolume * channelVolume * scale;
    this.playback?.play(samples, { volume });
  }

  /** Playout scheduler tick; exposed for deterministic tests. */
  tick(nowMs: number = this.clock()): void {
    for (const state of this.speakers.values()) {
      if (!state.decoderReady || !state.decoder) continue;
      const out = state.buffer.pop(nowMs);
      if (!out) continue;
      if (out.conceal === 'none' && out.payload && out.frame) {
        if (this.settingsStore.isPlayerMuted(state.speakerId)) continue;
        state.decoder.decode(out.payload, out.frame.timestamp);
      } else if (out.conceal === 'decay' && state.lastSamples) {
        if (this.settingsStore.isPlayerMuted(state.speakerId)) continue;
        const decayed = new Float32Array(state.lastSamples.length);
        for (let i = 0; i < decayed.length; i++) decayed[i] = state.lastSamples[i] * out.decay;
        this.playSamples(state.channel, decayed, 1);
        this.framesPlayed += 1;
      } else if (out.silent) {
        // Silence concealment: intentionally output nothing.
      }
    }
  }

  pressPTT(channel: VoiceChannel): boolean {
    if (!this.voiceSupported || !this.capture || this.lifecycle !== 'ready') return false;
    this.heldChannels.add(channel);
    this.activeChannel = channel;
    this.transmitted = true;
    this.emit();
    return true;
  }

  releasePTT(channel?: VoiceChannel): void {
    if (channel !== undefined) this.heldChannels.delete(channel);
    else this.heldChannels.clear();
    if (this.heldChannels.size > 0 && channel !== undefined) {
      const next = Array.from(this.heldChannels)[this.heldChannels.size - 1];
      this.activeChannel = next;
      this.transmitted = true;
    } else {
      this.activeChannel = null;
      this.transmitted = false;
    }
    this.emit();
  }

  handleKeyDown(code: string): boolean {
    const settings = this.settingsStore.get();
    if (code === settings.pttSpatialKey) return this.pressPTT(VoiceChannel.Spatial);
    if (code === settings.pttSquadKey) return this.pressPTT(VoiceChannel.Squad);
    return false;
  }

  handleKeyUp(code: string): void {
    const settings = this.settingsStore.get();
    if (code === settings.pttSpatialKey) this.releasePTT(VoiceChannel.Spatial);
    else if (code === settings.pttSquadKey) this.releasePTT(VoiceChannel.Squad);
  }

  setPTTKeys(spatialKey: string, squadKey: string): void {
    this.settingsStore.update({ pttSpatialKey: spatialKey, pttSquadKey: squadKey });
    this.emit();
  }

  setVolumes(patch: { masterVolume?: number; spatialVolume?: number; squadVolume?: number }): void {
    const settings = this.settingsStore.update(patch);
    this.playback?.setMasterVolume?.(settings.masterVolume * this.outputGain);
    this.emit();
  }

  /** Output bus gain from the shared audio mixer (0..2); multiplies voice master volume. */
  setOutputGain(gain: number): void {
    this.outputGain = Number.isFinite(gain) ? Math.min(2, Math.max(0, gain)) : 1;
    this.playback?.setMasterVolume?.(this.settingsStore.get().masterVolume * this.outputGain);
    this.emit();
  }

  getOutputGain(): number {
    return this.outputGain;
  }

  setMutedPlayer(playerId: string | number, muted: boolean): void {
    this.settingsStore.setPlayerMuted(playerId, muted);
    if (muted) {
      for (const [key, state] of this.speakers.entries()) {
        if (String(state.speakerId) === String(playerId)) {
          state.buffer.clear();
          state.lastSamples = null;
          this.speakers.delete(key);
          state.decoder?.close();
        }
      }
    }
    this.emit();
  }

  isPlayerMuted(playerId: string | number): boolean {
    return this.settingsStore.isPlayerMuted(playerId);
  }

  setSelfSpeakerId(id: number): void {
    if (Number.isInteger(id) && id > 0 && id <= 0xffff) {
      this.selfSpeakerId = id;
      this.emit();
    }
  }

  /** Switch the active voice transport when a real gateway session connects. */
  setGatewayTransport(transport: VoiceTransport | null): void {
    const previousGateway = this.gatewayTransport;
    this.gatewayTransport = transport;
    if (this.injectedTransport) return;
    if (previousGateway !== transport) {
      if (!transport) {
        this.transportNotice = '语音链路已断开，重新连接成功后会自动恢复语音（收听不受影响）';
      } else {
        const kindFn = (transport as unknown as { getKind?: () => VoiceTransportKind }).getKind;
        const kind = kindFn ? kindFn.call(transport) : 'wt-datagram';
        if (kind === 'ws-fallback') {
          this.transportNotice = previousGateway
            ? '已切换到 WebSocket 回退语音链路（弱网或重连时可能短暂断续，会自动恢复）'
            : '当前使用 WebSocket 回退语音链路（弱网或重连时可能短暂断续，会自动恢复）';
        } else if (previousGateway) {
          this.transportNotice = '语音链路已恢复，继续实时传输';
        }
      }
    }
    if (!this.transport) {
      if (previousGateway && previousGateway !== transport) {
        try {
          previousGateway.close();
        } catch {
          // Ignore close errors from the previous gateway transport.
        }
      }
      const kindFn = (transport as unknown as { getKind?: () => VoiceTransportKind } | null)?.getKind;
      if (kindFn && transport) this.transportKind = kindFn.call(transport);
      this.emit();
      return;
    }
    const old = this.transport;
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    try {
      old.close();
    } catch {
      // Ignore close errors from the previous transport.
    }
    const next = transport ?? createLoopbackTransport({ echo: false });
    this.transport = next;
    this.transportKind = 'wt-datagram';
    const kindFn = (next as unknown as { getKind?: () => VoiceTransportKind }).getKind;
    if (kindFn) this.transportKind = kindFn.call(next);
    this.unsubscribeTransport = next.onFrame((frame, meta) => {
      const changed = this.transportKind !== meta.transport;
      this.transportKind = meta.transport;
      if (meta.transport === 'ws-fallback') {
        if (changed || !this.transportNotice) {
          this.transportNotice = '当前使用 WebSocket 回退语音链路（弱网或重连时可能短暂断续，会自动恢复）';
        }
      } else if (this.transportNotice?.includes('回退')) {
        this.transportNotice = '语音链路已恢复实时传输';
      }
      this.handleRemoteFrame(frame);
    });
    this.emit();
  }

  setTransportKind(kind: VoiceTransportKind): void {
    const transport = this.transport as unknown as {
      setTransportKind?: (k: VoiceTransportKind) => void;
      kind?: VoiceTransportKind;
    } | null;
    transport?.setTransportKind?.(kind);
    if (transport && 'kind' in transport) transport.kind = kind;
    this.transportKind = kind;
    this.emit();
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (enabled) await this.enable();
    else await this.disable();
  }

  async setInputDevice(deviceId: string): Promise<void> {
    this.settingsStore.update({ inputDeviceId: deviceId });
    this.emit();
    if (this.lifecycle === 'ready' || this.lifecycle === 'listening-only') {
      await this.acquireCapture();
    }
  }

  async setAgc(enabled: boolean): Promise<void> {
    this.settingsStore.update({ agc: enabled });
    this.emit();
    if (this.lifecycle === 'ready') {
      await this.acquireCapture();
    }
  }

  setInputGain(value: number): void {
    this.settingsStore.update({ inputGain: value });
    this.emit();
  }

  setEcho(echo: boolean): void {
    const transport = this.transport as unknown as { setEcho?: (v: boolean) => void } | null;
    transport?.setEcho?.(echo);
    this.emit();
  }

  async disable(): Promise<void> {
    this.settingsStore.update({ enabled: false });
    this.stopMedia();
    this.releasePTT();
    this.stopTicker?.();
    this.stopTicker = null;
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    if (this.transport && this.transport !== this.gatewayTransport) {
      this.transport.close();
    }
    this.transport = null;
    for (const state of this.speakers.values()) {
      state.decoder?.close();
    }
    this.speakers.clear();
    this.playback?.close?.();
    this.playback = null;
    this.context = null;
    this.lifecycle = this.voiceSupported ? 'disabled' : 'unsupported';
    this.message = this.voiceSupported ? null : this.codecReason;
    this.transportNotice = null;
    this.emit();
  }

  private stopMedia(): void {
    this.capture?.stop();
    this.capture = null;
    this.captureMode = null;
    this.encoder?.close();
    this.encoder = null;
    for (const track of this.stream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        // Ignore.
      }
    }
    this.stream = null;
    this.destroyRnnoise();
    this.rnnoiseActive = false;
    this.pendingEncode.length = 0;
  }

  async dispose(): Promise<void> {
    await this.disable();
    this.listeners.clear();
  }

  getStatus(): VoiceStatus {
    const settings = this.settingsStore.get();
    return {
      lifecycle: this.lifecycle,
      voiceSupported: this.voiceSupported,
      codecReason: this.codecReason,
      message: this.message,
      micPermission: this.micPermission,
      micSettings: this.micSettings,
      captureMode: this.captureMode,
      rnnoiseEnabled: settings.rnnoiseEnabled,
      rnnoiseActive: this.rnnoiseActive,
      rnnoiseFailed: this.rnnoiseFailed,
      noiseSuppressionMode: this.noiseMode(),
      transmitting: this.transmitted,
      activeChannel: this.activeChannel,
      transportKind: this.transportKind,
      transportNotice: this.transportNotice,
      settings,
      framesSent: this.framesSent,
      framesReceived: this.framesReceived,
      framesDecoded: this.framesDecoded,
      framesPlayed: this.framesPlayed,
      mutedDropped: this.mutedDropped,
      selfSpeakerId: this.selfSpeakerId,
      activeSpeakers: this.activeSpeakers(),
      knownSpeakerIds: Array.from(
        new Set([
          ...Array.from(this.knownSpeakers),
          ...settings.mutedPlayers
            .map((id) => Number(id))
            .filter((id) => Number.isFinite(id)),
        ]),
      ).sort((a, b) => a - b),
      speakers: Array.from(this.speakers.values()).map((s) => ({
        key: s.key,
        speakerId: s.speakerId,
        channel: s.channel,
        stats: s.buffer.stats,
      })),
    };
  }

  private activeSpeakers(): ActiveSpeaker[] {
    const now = this.clock();
    const out: ActiveSpeaker[] = [];
    for (const state of this.speakers.values()) {
      const elapsed = now - state.lastFrameAt;
      if (elapsed > VOICE_SPEAKING_TIMEOUT_MS) continue;
      if (this.settingsStore.isPlayerMuted(state.speakerId)) continue;
      out.push({
        speakerId: state.speakerId,
        channel: state.channel,
        lastFrameAt: state.lastFrameAt,
        expiresInMs: Math.max(0, VOICE_SPEAKING_TIMEOUT_MS - elapsed),
      });
    }
    return out;
  }

  private noiseMode(): RnnoiseMode {
    if (this.rnnoise && this.rnnoiseActive) return 'rnnoise';
    if (this.micSettings) {
      return this.micSettings.noiseSuppression === false ? 'none' : 'native';
    }
    return this.micSettings ? 'native' : 'none';
  }

  private emit(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) listener(status);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function boolOrUndefined(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}
