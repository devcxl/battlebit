import type { AudioBufferLike, AudioContextLike, AudioSlot } from './types';

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function makeRng(seed: number): () => number {
  let state = seed || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  };
}

export function fallbackDuration(slot: AudioSlot): number {
  const manifestDuration = slot.asset?.format?.durationSeconds;
  if (typeof manifestDuration === 'number' && manifestDuration > 0) {
    return Math.min(1.2, Math.max(0.05, manifestDuration));
  }
  return slot.loop ? 0.5 : 0.18;
}

/**
 * Pure JS procedural DSP fallback used when an audio asset is missing, fails to
 * decode, or is still loading. Deterministic per slot id and category; never
 * throws for a valid slot.
 */
export function synthesizeFallbackSamples(
  slot: AudioSlot,
  sampleRate: number,
): Float32Array {
  const sr = sampleRate > 0 ? sampleRate : 22050;
  const duration = fallbackDuration(slot);
  const length = Math.max(1, Math.floor(duration * sr));
  const samples = new Float32Array(length);
  const rng = makeRng(fnv1a(slot.id));
  const id = slot.id;
  const isLoop = slot.loop;

  const baseFreq =
    id.includes('ui') ? 880 :
    id.includes('rifle') ? 180 :
    id.includes('pistol') ? 220 :
    id.includes('step') || id.includes('jump') ? 120 :
    id.includes('hit') ? 1900 :
    id.includes('explosion') ? 55 :
    id.includes('engine') ? 75 :
    id.includes('wind') ? 150 :
    slot.category === 'combat' ? 240 :
    slot.category === 'weapon' ? 170 :
    slot.category === 'movement' ? 130 :
    slot.category === 'vehicle' ? 90 :
    slot.category === 'ambient' ? 160 : 660;

  let lowpass = 0;
  for (let i = 0; i < length; i += 1) {
    const t = i / sr;
    let value = 0;
    switch (slot.category) {
      case 'ui': {
        const env = Math.exp(-t / (duration * 0.35));
        value = Math.sin(2 * Math.PI * baseFreq * t) * env;
        if (id.includes('confirm')) {
          value += 0.5 * Math.sin(2 * Math.PI * baseFreq * 1.33 * t) * env;
        }
        break;
      }
      case 'weapon': {
        const noise = rng();
        lowpass += 0.22 * (noise - lowpass);
        const env = Math.exp(-t / (duration * 0.22));
        value = (0.7 * lowpass + 0.6 * Math.sin(2 * Math.PI * baseFreq * t)) * env;
        value = Math.tanh(value * 1.8) / Math.tanh(1.8);
        break;
      }
      case 'movement': {
        const noise = rng();
        lowpass += 0.12 * (noise - lowpass);
        const env = Math.exp(-t / (duration * 0.3));
        value = (0.45 * lowpass + 0.65 * Math.sin(2 * Math.PI * baseFreq * t)) * env;
        break;
      }
      case 'combat': {
        const noise = rng();
        lowpass += 0.18 * (noise - lowpass);
        if (id.includes('hit')) {
          const env = Math.exp(-t / 0.016);
          value = (0.5 * Math.sin(2 * Math.PI * 1900 * t) + 0.5 * Math.sin(2 * Math.PI * 2600 * t)) * env;
        } else if (id.includes('explosion')) {
          const env = Math.exp(-t / (duration * 0.3));
          value = Math.tanh(2.2 * (0.8 * lowpass + 0.7 * Math.sin(2 * Math.PI * 48 * t))) / Math.tanh(2.2);
          value *= env;
        } else {
          const env = Math.exp(-t / (duration * 0.3));
          value = (0.6 * Math.sin(2 * Math.PI * baseFreq * t) + 0.35 * lowpass) * env;
        }
        break;
      }
      case 'vehicle': {
        const harmonics =
          0.5 * Math.sin(2 * Math.PI * 75 * t) +
          0.28 * Math.sin(2 * Math.PI * 150 * t) +
          0.16 * Math.sin(2 * Math.PI * 225 * t);
        value = harmonics * (0.85 + 0.15 * Math.sin(2 * Math.PI * 4 * t * duration));
        break;
      }
      case 'ambient': {
        const partials =
          0.45 * Math.sin(2 * Math.PI * 110 * t) +
          0.3 * Math.sin(2 * Math.PI * 137 * t) +
          0.2 * Math.sin(2 * Math.PI * 183 * t);
        value = partials * (0.7 + 0.3 * Math.sin(2 * Math.PI * 2 * t * duration));
        break;
      }
      default:
        value = Math.sin(2 * Math.PI * baseFreq * t) * Math.exp(-t / (duration * 0.4));
    }
    if (!isLoop) {
      const attack = Math.min(1, i / (0.002 * sr));
      const release = Math.min(1, (length - i) / (0.004 * sr));
      value *= attack * release;
    }
    samples[i] = value;
  }

  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (peak > 1e-6) {
    const scale = 0.8 / peak;
    for (let i = 0; i < samples.length; i += 1) samples[i] *= scale;
  } else {
    samples[0] = 0.01;
  }
  return samples;
}

export function synthesizeFallbackBuffer(
  context: AudioContextLike,
  slot: AudioSlot,
): AudioBufferLike {
  const sr = context.sampleRate > 0 ? context.sampleRate : 22050;
  const samples = synthesizeFallbackSamples(slot, sr);
  const buffer = context.createBuffer(1, samples.length, sr);
  const target = buffer.getChannelData(0);
  target.set(samples.subarray(0, target.length));
  return buffer;
}

/** Creates a short deterministic decaying-noise impulse for lightweight reverb. */
export function createReverbImpulse(
  context: AudioContextLike,
  seconds = 0.45,
): AudioBufferLike {
  const sr = context.sampleRate > 0 ? context.sampleRate : 22050;
  const length = Math.max(1, Math.floor(seconds * sr));
  const buffer = context.createBuffer(1, length, sr);
  const data = buffer.getChannelData(0);
  const rng = makeRng(0x51f15e);
  for (let i = 0; i < length; i += 1) {
    const decay = Math.exp(-i / (length * 0.18));
    data[i] = rng() * decay * 0.6;
  }
  return buffer;
}
