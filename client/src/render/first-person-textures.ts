import * as THREE from 'three';

/**
 * Deterministic procedural PBR texture sets for the V2 first-person weapon and
 * tactical gloves. Generated on a 2D canvas at runtime (no external image
 * assets / network requests); falls back to null in non-DOM test environments
 * (jsdom) where materials keep their flat PBR factors.
 */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canUseCanvas(): boolean {
  if (typeof document === 'undefined') return false;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false;
  return true;
}

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (!canUseCanvas()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) return null;
  return { canvas, ctx };
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function heightToNormalCanvas(height: Float32Array, size: number): HTMLCanvasElement | null {
  const out = makeCanvas(size);
  if (!out) return null;
  const { canvas, ctx } = out;
  const image = ctx.createImageData(size, size);
  const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  const strength = 2.6;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      image.data[i] = clampByte(((-dx / len) * 0.5 + 0.5) * 255);
      image.data[i + 1] = clampByte(((-dy / len) * 0.5 + 0.5) * 255);
      image.data[i + 2] = clampByte(((1 / len) * 0.5 + 0.5) * 255);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function grayCanvas(values: Float32Array, size: number): HTMLCanvasElement | null {
  const out = makeCanvas(size);
  if (!out) return null;
  const { canvas, ctx } = out;
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i += 1) {
    const v = clampByte(values[i] * 255);
    image.data[i * 4] = v;
    image.data[i * 4 + 1] = v;
    image.data[i * 4 + 2] = v;
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function colorCanvas(
  size: number,
  fill: (x: number, y: number, px: number, py: number) => Rgb,
): HTMLCanvasElement | null {
  const out = makeCanvas(size);
  if (!out) return null;
  const { canvas, ctx } = out;
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const c = fill(x, y, x / size, y / size);
      const i = (y * size + x) * 4;
      image.data[i] = clampByte(c.r);
      image.data[i + 1] = clampByte(c.g);
      image.data[i + 2] = clampByte(c.b);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export type SurfaceStyle = 'metal' | 'polymer' | 'glove' | 'sleeve';

export interface SurfaceTextureSet {
  map: THREE.CanvasTexture | null;
  roughnessMap: THREE.CanvasTexture | null;
  normalMap: THREE.CanvasTexture | null;
}

function toTexture(
  canvas: HTMLCanvasElement | null,
  srgb: boolean,
  repeat: [number, number],
): THREE.CanvasTexture | null {
  if (!canvas) return null;
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeat[0], repeat[1]);
  texture.anisotropy = 4;
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function buildMetal(size: number): SurfaceTextureSet {
  const rand = mulberry32(1337);
  const grain = new Float32Array(size * size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    const n = rand();
    const streak = Math.sin((i % size) * 0.5 + Math.floor(i / size) * 0.13) * 0.08;
    grain[i] = n;
    height[i] = n * 0.22;
    rough[i] = 0.4 + n * 0.16 + streak;
  }
  const map = colorCanvas(size, (x, y) => {
    const base = 64 + grain[y * size + x] * 18;
    return { r: base * 0.94, g: base * 0.98, b: base * 1.06 };
  });
  return {
    map: toTexture(map, true, [2, 2]),
    roughnessMap: toTexture(grayCanvas(rough, size), false, [2, 2]),
    normalMap: toTexture(heightToNormalCanvas(height, size), false, [2, 2]),
  };
}

function buildPolymer(size: number): SurfaceTextureSet {
  const rand = mulberry32(4242);
  const grain = new Float32Array(size * size);
  const height = new Float32Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    const n = rand();
    const stipple = n > 0.82 ? 1 : n < 0.18 ? 0 : 0.45;
    grain[i] = n;
    height[i] = stipple * 0.5 + rand() * 0.2;
  }
  const map = colorCanvas(size, (x, y) => {
    const n = grain[y * size + x];
    const base = 27 + n * 12;
    return { r: base, g: base * 1.02, b: base * 1.05 };
  });
  const rough = new Float32Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    rough[i] = 0.72 + grain[i] * 0.2 + (height[i] > 0.5 ? -0.12 : 0);
  }
  return {
    map: toTexture(map, true, [3, 3]),
    roughnessMap: toTexture(grayCanvas(rough, size), false, [3, 3]),
    normalMap: toTexture(heightToNormalCanvas(height, size), false, [3, 3]),
  };
}

function buildWeave(size: number, seed: number, palette: Rgb[]): SurfaceTextureSet {
  const rand = mulberry32(seed);
  const grain = new Float32Array(size * size);
  const height = new Float32Array(size * size);
  const blotches: { x: number; y: number; r: number; tone: number }[] = [];
  for (let i = 0; i < 14; i += 1) {
    blotches.push({
      x: rand() * size,
      y: rand() * size,
      r: size * (0.08 + rand() * 0.14),
      tone: Math.floor(rand() * palette.length),
    });
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const weaveX = Math.sin((x / size) * Math.PI * 2 * 28);
      const weaveY = Math.sin((y / size) * Math.PI * 2 * 34);
      const weave = (weaveX * weaveY + 1) / 2;
      grain[i] = rand();
      height[i] = weave * 0.45 + rand() * 0.25;
    }
  }
  const toneAt = (x: number, y: number): number => {
    let best = palette.length - 1;
    let bestD = Infinity;
    for (const b of blotches) {
      const dx = Math.min(Math.abs(x - b.x), size - Math.abs(x - b.x));
      const dy = Math.min(Math.abs(y - b.y), size - Math.abs(y - b.y));
      const d = Math.hypot(dx, dy) - b.r;
      if (d < bestD) {
        bestD = d;
        best = b.tone;
      }
    }
    return best;
  };
  const map = colorCanvas(size, (x, y) => {
    const i = y * size + x;
    const weave = height[i];
    const p = palette[toneAt(x, y)];
    const shade = 0.86 + weave * 0.18 + (grain[i] - 0.5) * 0.06;
    return { r: p.r * shade, g: p.g * shade, b: p.b * shade };
  });
  const rough = new Float32Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    rough[i] = 0.84 + (grain[i] - 0.5) * 0.1;
  }
  return {
    map: toTexture(map, true, [3, 3]),
    roughnessMap: toTexture(grayCanvas(rough, size), false, [3, 3]),
    normalMap: toTexture(heightToNormalCanvas(height, size), false, [3, 3]),
  };
}

/** Build deterministic runtime PBR texture sets for the V2 weapon rig. */
export function createWeaponTextureSets(): Record<SurfaceStyle, SurfaceTextureSet> {
  const size = 128;
  return {
    metal: buildMetal(size),
    polymer: buildPolymer(size),
    glove: buildWeave(size, 777, [
      { r: 62, g: 64, b: 54 },
      { r: 52, g: 54, b: 46 },
      { r: 72, g: 70, b: 58 },
    ]),
    sleeve: buildWeave(size, 2025, [
      { r: 66, g: 74, b: 56 },
      { r: 52, g: 59, b: 45 },
      { r: 78, g: 82, b: 66 },
      { r: 44, g: 50, b: 39 },
    ]),
  };
}

export function disposeTextureSets(sets: Record<SurfaceStyle, SurfaceTextureSet>): void {
  for (const set of Object.values(sets)) {
    set.map?.dispose();
    set.roughnessMap?.dispose();
    set.normalMap?.dispose();
  }
}

/** Additive star-burst muzzle flash texture (RGBA, transparent background). */
export function createMuzzleFlashTexture(): THREE.CanvasTexture | null {
  const out = makeCanvas(128);
  if (!out) return null;
  const { canvas, ctx } = out;
  ctx.clearRect(0, 0, 128, 128);
  const cx = 64;
  const cy = 64;
  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, 62);
  gradient.addColorStop(0, 'rgba(255,255,235,1)');
  gradient.addColorStop(0.2, 'rgba(255,224,140,0.95)');
  gradient.addColorStop(0.5, 'rgba(255,150,50,0.55)');
  gradient.addColorStop(1, 'rgba(255,90,20,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = 'rgba(255,235,180,0.85)';
  for (let i = 0; i < 4; i += 1) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((i / 4) * Math.PI);
    ctx.fillRect(-52, -2, 104, 4);
    ctx.restore();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Soft red-dot glow sprite texture for the optic reticle. */
export function createRedDotTexture(): THREE.CanvasTexture | null {
  const out = makeCanvas(64);
  if (!out) return null;
  const { canvas, ctx } = out;
  ctx.clearRect(0, 0, 64, 64);
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 30);
  gradient.addColorStop(0, 'rgba(255,120,90,1)');
  gradient.addColorStop(0.18, 'rgba(255,40,30,0.95)');
  gradient.addColorStop(0.45, 'rgba(255,20,10,0.35)');
  gradient.addColorStop(1, 'rgba(255,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
