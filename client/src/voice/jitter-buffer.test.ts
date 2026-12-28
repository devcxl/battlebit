import { VoiceChannel } from '../protocol';
import {
  AdaptiveJitterBuffer,
  JITTER_MAX_BUFFER_MS,
  JITTER_MAX_TARGET_MS,
  JITTER_MIN_TARGET_MS,
  seqDiff16,
} from './jitter-buffer';
import { makeVoiceFrame } from './testing/fakes';

function frame(seq: number, timestamp = seq * 960, speakerId = 9) {
  return makeVoiceFrame({
    seq: seq & 0xffff,
    timestamp: timestamp >>> 0,
    speakerId,
    channel: VoiceChannel.Spatial,
    payload: Uint8Array.from([seq & 0xff]),
  });
}

describe('AdaptiveJitterBuffer', () => {
  it('waits for the 60ms target delay then plays frames in order', () => {
    const jb = new AdaptiveJitterBuffer();
    expect(jb.targetDelayMs).toBe(JITTER_MIN_TARGET_MS);
    jb.push(frame(0), 0);
    jb.push(frame(1), 20);
    jb.push(frame(2), 40);
    expect(jb.pop(0)).toBeNull();
    expect(jb.pop(59)).toBeNull();
    const first = jb.pop(60);
    expect(first?.frame?.seq).toBe(0);
    expect(first?.conceal).toBe('none');
    expect(jb.pop(60)).toBeNull();
    const second = jb.pop(80);
    expect(second?.frame?.seq).toBe(1);
    const third = jb.pop(100);
    expect(third?.frame?.seq).toBe(2);
    expect(jb.stats.played).toBe(3);
  });

  it('reorders out-of-order arrivals by seq and handles wrap-around', () => {
    const jb = new AdaptiveJitterBuffer();
    expect(jb.push(frame(1, 960), 0)).toBe(true);
    expect(jb.push(frame(0, 0), 5)).toBe(true);
    expect(jb.push(frame(2, 1920), 10)).toBe(true);
    const played: number[] = [];
    for (let t = 60; t <= 140; t += 20) {
      const out = jb.pop(t);
      if (out?.frame) played.push(out.frame.seq);
    }
    expect(played).toEqual([0, 1, 2]);

    const wrapped = new AdaptiveJitterBuffer();
    wrapped.push(frame(65534), 0);
    wrapped.push(frame(0), 10);
    wrapped.push(frame(65535), 20);
    const seqs: number[] = [];
    for (let t = 60; t <= 140; t += 20) {
      const out = wrapped.pop(t);
      if (out?.frame) seqs.push(out.frame.seq);
    }
    expect(seqs).toEqual([65534, 65535, 0]);
  });

  it('conceals lost frames by decaying the previous frame and never requests retransmit', () => {
    const jb = new AdaptiveJitterBuffer({ maxConsecutiveLoss: 3 });
    jb.push(frame(0), 0);
    jb.push(frame(1), 20);
    jb.push(frame(3), 40);
    expect(jb.pop(60)?.frame?.seq).toBe(0);
    expect(jb.pop(80)?.frame?.seq).toBe(1);
    const loss = jb.pop(100);
    expect(loss?.conceal).toBe('decay');
    expect(loss?.silent).toBe(false);
    expect(loss?.payload).toBeNull();
    expect(loss?.decay).toBe(0.5);
    expect(loss?.seq).toBe(2);
    const recovered = jb.pop(120);
    expect(recovered?.frame?.seq).toBe(3);
    expect(jb.stats.concealedFrames).toBe(1);
  });

  it('emits silence and skips after consecutive loss exceeds threshold', () => {
    const jb = new AdaptiveJitterBuffer({ maxConsecutiveLoss: 2 });
    jb.push(frame(0), 0);
    jb.push(frame(10), 20);
    expect(jb.pop(60)?.frame?.seq).toBe(0);
    const first = jb.pop(80);
    expect(first?.conceal).toBe('decay');
    expect(first?.decay).toBe(0.5);
    expect(first?.seq).toBe(1);
    const second = jb.pop(100);
    expect(second?.conceal).toBe('decay');
    expect(second?.decay).toBe(0.25);
    expect(second?.seq).toBe(2);
    const silent = jb.pop(120);
    expect(silent?.conceal).toBe('silence');
    expect(silent?.silent).toBe(true);
    expect(silent?.payload).toBeNull();
    expect(silent?.decay).toBe(0);
    const resumed = jb.pop(140);
    expect(resumed?.frame?.seq).toBe(10);
    expect(resumed?.conceal).toBe('none');
    expect(jb.stats.silentFrames).toBe(1);
  });

  it('returns nothing when the buffer is empty after a played frame', () => {
    const jb = new AdaptiveJitterBuffer();
    jb.push(frame(0), 0);
    expect(jb.pop(60)?.frame?.seq).toBe(0);
    expect(jb.pop(80)).toBeNull();
    expect(jb.pop(200)).toBeNull();
  });

  it('drops duplicate, late/expired and overflow frames', () => {
    const jb = new AdaptiveJitterBuffer();
    jb.push(frame(0), 0);
    jb.push(frame(1), 20);
    expect(jb.push(frame(1), 25)).toBe(false);
    expect(jb.stats.duplicateDropped).toBe(1);
    expect(jb.pop(60)?.frame?.seq).toBe(0);
    expect(jb.push(frame(0), 70)).toBe(false);
    expect(jb.stats.lateDropped).toBe(1);
    const maxFrames = Math.floor(JITTER_MAX_BUFFER_MS / 20);
    // Buffer already started at nextSeq=1; anything more than 150ms ahead overflows.
    expect(jb.push(frame(2 + maxFrames, (2 + maxFrames) * 960), 90)).toBe(false);
    expect(jb.stats.overflowDropped).toBe(1);
  });

  it('adapts target delay upward with jitter and back toward 60ms when stable', () => {
    const jb = new AdaptiveJitterBuffer();
    // Big arrival-time deviation: expected 20ms per frame, delivered 45ms late.
    jb.push(frame(0), 0);
    jb.push(frame(1), 65);
    expect(jb.targetDelayMs).toBeGreaterThan(60);
    expect(jb.targetDelayMs).toBeLessThanOrEqual(JITTER_MAX_TARGET_MS);
    jb.push(frame(2), 120);
    jb.push(frame(3), 175);
    expect(jb.targetDelayMs).toBeLessThanOrEqual(JITTER_MAX_TARGET_MS);
    let arrival = 175;
    for (let seq = 4; seq < 40; seq++) {
      arrival += 20;
      jb.push(frame(seq), arrival);
    }
    expect(jb.targetDelayMs).toBe(JITTER_MIN_TARGET_MS);
    expect(jb.jitterEmaMs).toBeLessThan(1);
  });

  it('bounds buffered delay to the 150ms cap', () => {
    const jb = new AdaptiveJitterBuffer();
    expect(jb.maxBufferMs).toBe(JITTER_MAX_BUFFER_MS);
    expect(jb.maxTargetMs).toBe(JITTER_MAX_TARGET_MS);
  });

  it('computes signed 16-bit seq differences', () => {
    expect(seqDiff16(0, 65535)).toBe(1);
    expect(seqDiff16(65535, 0)).toBe(-1);
    expect(seqDiff16(100, 100)).toBe(0);
  });

  it('clear() resets playout state', () => {
    const jb = new AdaptiveJitterBuffer();
    jb.push(frame(0), 0);
    jb.clear();
    expect(jb.stats.bufferedFrames).toBe(0);
    expect(jb.pop(100)).toBeNull();
    jb.push(frame(5), 200);
    expect(jb.pop(259)).toBeNull();
    expect(jb.pop(260)?.frame?.seq).toBe(5);
  });
});
