import type { VoiceChannel, VoiceFrame } from '../protocol';

export const VOICE_FRAME_DURATION_MS = 20;
export const JITTER_MIN_TARGET_MS = 60;
export const JITTER_MAX_TARGET_MS = 80;
export const JITTER_MAX_BUFFER_MS = 150;
export const JITTER_DEFAULT_MAX_CONSECUTIVE_LOSS = 4;

export type JitterConcealMode = 'none' | 'decay' | 'silence';

export interface JitterOutput {
  seq: number;
  timestamp: number;
  channel: VoiceChannel;
  speakerId: number;
  /** Present when conceal is 'none'. */
  frame: VoiceFrame | null;
  payload: Uint8Array | null;
  conceal: JitterConcealMode;
  /** Attenuation factor applied to the previous decoded frame (1 for real frames). */
  decay: number;
  silent: boolean;
  targetDelayMs: number;
}

export interface JitterBufferStats {
  targetDelayMs: number;
  jitterEmaMs: number;
  bufferedFrames: number;
  bufferedDelayMs: number;
  received: number;
  played: number;
  lateDropped: number;
  duplicateDropped: number;
  overflowDropped: number;
  concealedFrames: number;
  silentFrames: number;
  consecutiveLoss: number;
  started: boolean;
}

export interface JitterBufferOptions {
  frameMs?: number;
  minTargetMs?: number;
  maxTargetMs?: number;
  maxBufferMs?: number;
  maxConsecutiveLoss?: number;
  initialSeq?: number;
}

interface BufferedFrame {
  frame: VoiceFrame;
  arrivalMs: number;
  extSeq: number;
}

/** Signed 16-bit sequence difference a - b. */
export function seqDiff16(a: number, b: number): number {
  let diff = (a - b) & 0xffff;
  if (diff >= 0x8000) diff -= 0x10000;
  return diff;
}

/**
 * Per-speaker adaptive jitter buffer.
 *
 * - Reorders frames by 16-bit seq (wrap-safe).
 * - Targets 60-80ms of buffering, adapting upward with measured arrival jitter
 *   and downward when stable; hard buffer cap 150ms.
 * - Drops duplicate, late/expired and overflow frames.
 * - Conceals loss with decaying replay of the last frame (no retransmission);
 *   after more than maxConsecutiveLoss consecutive missing frames it emits
 *   silence and skips to the next available frame.
 */
export class AdaptiveJitterBuffer {
  readonly frameMs: number;
  readonly minTargetMs: number;
  readonly maxTargetMs: number;
  readonly maxBufferMs: number;
  readonly maxConsecutiveLoss: number;

  private readonly frames = new Map<number, BufferedFrame>();
  private refExtSeq: number | null = null;
  private firstArrivalMs: number | null = null;
  private playoutStartMs: number | null = null;
  private started = false;
  private nextSeq: number | null = null;
  private nextPlayoutMs = 0;
  private lastPlayedExt: number | null = null;
  private lastFrame: VoiceFrame | null = null;
  private lastArrivalExt: number | null = null;
  private lastArrivalMs = 0;
  private _jitterEmaMs = 0;
  private _targetDelayMs: number;
  private consecutiveLoss = 0;
  private received = 0;
  private played = 0;
  private lateDropped = 0;
  private duplicateDropped = 0;
  private overflowDropped = 0;
  private concealedFrames = 0;
  private silentFrames = 0;

  constructor(options: JitterBufferOptions = {}) {
    this.frameMs = options.frameMs ?? VOICE_FRAME_DURATION_MS;
    this.minTargetMs = options.minTargetMs ?? JITTER_MIN_TARGET_MS;
    this.maxTargetMs = options.maxTargetMs ?? JITTER_MAX_TARGET_MS;
    this.maxBufferMs = options.maxBufferMs ?? JITTER_MAX_BUFFER_MS;
    this.maxConsecutiveLoss = options.maxConsecutiveLoss ?? JITTER_DEFAULT_MAX_CONSECUTIVE_LOSS;
    this._targetDelayMs = this.minTargetMs;
  }

  get targetDelayMs(): number {
    return this._targetDelayMs;
  }

  get jitterEmaMs(): number {
    return this._jitterEmaMs;
  }

  push(frame: VoiceFrame, arrivalMs: number): boolean {
    this.received += 1;
    let ext: number;
    if (this.refExtSeq === null) {
      ext = frame.seq;
    } else {
      ext = this.refExtSeq + seqDiff16(frame.seq, this.refExtSeq & 0xffff);
    }

    if (this.lastPlayedExt !== null && ext <= this.lastPlayedExt) {
      this.lateDropped += 1;
      return false;
    }
    if (this.started && this.nextSeq !== null && ext < this.nextSeq) {
      this.lateDropped += 1;
      return false;
    }
    if (this.frames.has(ext)) {
      this.duplicateDropped += 1;
      return false;
    }

    const maxBufferedFrames = Math.floor(this.maxBufferMs / this.frameMs);
    if (this.started && this.nextSeq !== null && ext - this.nextSeq > maxBufferedFrames) {
      this.overflowDropped += 1;
      return false;
    }

    if (this.refExtSeq === null || ext > this.refExtSeq) {
      this.refExtSeq = ext;
    }
    if (this.firstArrivalMs === null) {
      this.firstArrivalMs = arrivalMs;
      this.playoutStartMs = arrivalMs + this._targetDelayMs;
    }

    if (this.lastArrivalExt !== null) {
      const expectedDeltaMs = (ext - this.lastArrivalExt) * this.frameMs;
      const arrivalDeltaMs = arrivalMs - this.lastArrivalMs;
      const deviation = Math.abs(arrivalDeltaMs - expectedDeltaMs);
      this._jitterEmaMs = this._jitterEmaMs === 0 ? deviation : this._jitterEmaMs * 0.8 + deviation * 0.2;
      // Quantize adaptation to 5ms steps so tiny deviations stay at 60ms.
      const adapted = this.minTargetMs + Math.round(this._jitterEmaMs / 5) * 5;
      this._targetDelayMs = Math.min(this.maxTargetMs, Math.max(this.minTargetMs, adapted));
    }
    if (this.lastArrivalExt === null || ext > this.lastArrivalExt) {
      this.lastArrivalExt = ext;
      this.lastArrivalMs = arrivalMs;
    }

    this.frames.set(ext, { frame, arrivalMs, extSeq: ext });
    return true;
  }

  pop(nowMs: number): JitterOutput | null {
    if (this.frames.size === 0) return null;
    if (!this.started) {
      if (this.firstArrivalMs === null || this.playoutStartMs === null) return null;
      const startAt = this.playoutStartMs;
      if (nowMs < startAt) return null;
      this.started = true;
      this.nextSeq = this.minBufferedExt();
      this.nextPlayoutMs = startAt;
    }
    if (this.nextSeq === null || nowMs < this.nextPlayoutMs) return null;

    const entry = this.frames.get(this.nextSeq);
    if (entry) {
      this.frames.delete(this.nextSeq);
      const seq = this.nextSeq;
      this.lastPlayedExt = seq;
      this.lastFrame = entry.frame;
      this.played += 1;
      this.consecutiveLoss = 0;
      const out: JitterOutput = {
        seq: entry.frame.seq,
        timestamp: entry.frame.timestamp,
        channel: entry.frame.channel,
        speakerId: entry.frame.speakerId,
        frame: entry.frame,
        payload: entry.frame.payload,
        conceal: 'none',
        decay: 1,
        silent: false,
        targetDelayMs: this._targetDelayMs,
      };
      this.nextSeq += 1;
      this.nextPlayoutMs += this.frameMs;
      return out;
    }

    const nextAvailable = this.minBufferedExt();
    if (nextAvailable === null) {
      // No later frame yet: wait for data instead of inventing an endless gap.
      return null;
    }
    if (nextAvailable < this.nextSeq) {
      // Defensive: stale entry that was never dropped.
      this.frames.delete(nextAvailable);
      return this.pop(nowMs);
    }

    const missingExt = this.nextSeq;
    this.consecutiveLoss += 1;
    this.nextPlayoutMs += this.frameMs;

    if (this.consecutiveLoss <= this.maxConsecutiveLoss && this.lastFrame) {
      this.concealedFrames += 1;
      const decay = 0.5 ** this.consecutiveLoss;
      const baseTimestamp = this.lastFrame.timestamp + this.consecutiveLoss * 960;
      const out: JitterOutput = {
        seq: missingExt & 0xffff,
        timestamp: baseTimestamp >>> 0,
        channel: this.lastFrame.channel,
        speakerId: this.lastFrame.speakerId,
        frame: null,
        payload: null,
        conceal: 'decay',
        decay,
        silent: false,
        targetDelayMs: this._targetDelayMs,
      };
      this.nextSeq += 1;
      return out;
    }

    // Consecutive loss exceeded threshold: emit one silent frame then skip.
    this.silentFrames += 1;
    this.concealedFrames += 1;
    const channel = this.lastFrame?.channel ?? entryChannelFallback(this.frames.get(nextAvailable));
    const speakerId = this.lastFrame?.speakerId ?? entrySpeakerFallback(this.frames.get(nextAvailable));
    const timestamp = this.lastFrame
      ? (this.lastFrame.timestamp + this.consecutiveLoss * 960) >>> 0
      : 0;
    const out: JitterOutput = {
      seq: missingExt & 0xffff,
      timestamp,
      channel,
      speakerId,
      frame: null,
      payload: null,
      conceal: 'silence',
      decay: 0,
      silent: true,
      targetDelayMs: this._targetDelayMs,
    };
    this.lastPlayedExt = missingExt;
    this.nextSeq = nextAvailable;
    this.consecutiveLoss = 0;
    return out;
  }

  /** Drop all buffered frames (e.g. speaker muted or left). */
  clear(): void {
    this.frames.clear();
    this.started = false;
    this.nextSeq = null;
    this.lastPlayedExt = null;
    this.lastFrame = null;
    this.lastArrivalExt = null;
    this.firstArrivalMs = null;
    this.playoutStartMs = null;
    this.consecutiveLoss = 0;
  }

  get stats(): JitterBufferStats {
    const bufferedFrames = this.frames.size;
    return {
      targetDelayMs: this._targetDelayMs,
      jitterEmaMs: this._jitterEmaMs,
      bufferedFrames,
      bufferedDelayMs: bufferedFrames * this.frameMs,
      received: this.received,
      played: this.played,
      lateDropped: this.lateDropped,
      duplicateDropped: this.duplicateDropped,
      overflowDropped: this.overflowDropped,
      concealedFrames: this.concealedFrames,
      silentFrames: this.silentFrames,
      consecutiveLoss: this.consecutiveLoss,
      started: this.started,
    };
  }

  private minBufferedExt(): number | null {
    let min: number | null = null;
    for (const ext of this.frames.keys()) {
      if (min === null || ext < min) min = ext;
    }
    return min;
  }
}

function entryChannelFallback(entry: BufferedFrame | undefined): VoiceChannel {
  return entry?.frame.channel ?? (0 as VoiceChannel);
}

function entrySpeakerFallback(entry: BufferedFrame | undefined): number {
  return entry?.frame.speakerId ?? 0;
}
