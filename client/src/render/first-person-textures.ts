import * as THREE from 'three';

/**
 * Deterministic procedural PBR texture sets for the V3 first-person weapon and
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

/** Tileable value-noise field sampled from a seeded random lattice. */
function latticeNoise(size: number, cells: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rand();
  const out = new Float32Array(size * size);
  const at = (ix: number, iy: number) => grid[((iy + cells) % cells) * cells + ((ix + cells) % cells)];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < size; y += 1) {
    const fy = (y / size) * cells;
    const iy = Math.floor(fy);
    const ty = smooth(fy - iy);
    for (let x = 0; x < size; x += 1) {
      const fx = (x / size) * cells;
      const ix = Math.floor(fx);
      const tx = smooth(fx - ix);
      const a = at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx;
      const b = at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx;
      out[y * size + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

function fbm(size: number, seed: number, octaves: number[] = [4, 9, 21]): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 0.55;
  let total = 0;
  for (let i = 0; i < octaves.length; i += 1) {
    const layer = latticeNoise(size, octaves[i], seed + i * 977);
    for (let p = 0; p < out.length; p += 1) out[p] += layer[p] * amp;
    total += amp;
    amp *= 0.5;
  }
  for (let p = 0; p < out.length; p += 1) out[p] /= total;
  return out;
}

function heightToNormalCanvas(height: Float32Array, size: number, strength = 3.2): HTMLCanvasElement | null {
  const out = makeCanvas(size);
  if (!out) return null;
  const { canvas, ctx } = out;
  const image = ctx.createImageData(size, size);
  const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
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

export type SurfaceStyle = 'metal' | 'polymer' | 'fde' | 'glove' | 'leather' | 'sleeve';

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

function addScratches(
  canvas: HTMLCanvasElement | null,
  seed: number,
  count: number,
  palette: string[],
): void {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rand = mulberry32(seed);
  const size = canvas.width;
  ctx.save();
  for (let i = 0; i < count; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 2 + rand() * 16;
    const angle = (rand() - 0.5) * 0.5 + (i % 3 === 0 ? Math.PI / 2 : 0);
    ctx.strokeStyle = palette[Math.floor(rand() * palette.length)];
    ctx.lineWidth = 0.6 + rand() * 0.9;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
    ctx.stroke();
  }
  ctx.restore();
}

function buildMetal(size: number): SurfaceTextureSet {
  const grain = fbm(size, 1337, [12, 30, 70]);
  const blotch = fbm(size, 5521, [3, 7]);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const brushed = Math.sin((y / size) * Math.PI * 2 * 40 + blotch[i] * 3.5) * 0.1;
      const scratch = grain[i] > 0.72 ? 0.12 : 0;
      height[i] = 0.4 + grain[i] * 0.18 + brushed * 0.25 + scratch;
      rough[i] = 0.37 + grain[i] * 0.12 + blotch[i] * 0.1 - scratch * 0.3;
    }
  }
  const map = colorCanvas(size, (x, y) => {
    const i = y * size + x;
    const wear = Math.max(0, blotch[i] - 0.64) * 1.5;
    const base = 44 + grain[i] * 10 + Math.sin((y / size) * Math.PI * 2 * 40) * 2;
    return {
      r: base * 0.96 + wear * 38,
      g: base * 1.0 + wear * 37,
      b: base * 1.07 + wear * 34,
    };
  });
  addScratches(map, 9001, 28, [
    'rgba(170,178,190,0.16)',
    'rgba(140,148,160,0.12)',
    'rgba(16,18,22,0.24)',
  ]);
  return {
    map: toTexture(map, true, [2, 2]),
    roughnessMap: toTexture(grayCanvas(rough, size), false, [2, 2]),
    normalMap: toTexture(heightToNormalCanvas(height, size, 1.5), false, [2, 2]),
  };
}

function buildStipplePolymer(
  size: number,
  seed: number,
  baseColor: Rgb,
  wearColor: Rgb,
  roughBase: number,
  repeat: [number, number],
): SurfaceTextureSet {
  const grain = fbm(size, seed, [12, 31, 73]);
  const blotch = fbm(size, seed + 311, [3, 8]);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    const stipple = grain[i] > 0.55 ? 0.6 : grain[i] < 0.42 ? 0.12 : 0.34;
    height[i] = stipple * 0.8 + grain[i] * 0.25;
    rough[i] = roughBase + (grain[i] - 0.5) * 0.22 + (blotch[i] - 0.5) * 0.12;
  }
  const map = colorCanvas(size, (x, y) => {
    const i = y * size + x;
    const n = grain[i];
    const wear = Math.max(0, blotch[i] - 0.55) * 2.2;
    const shade = 0.86 + n * 0.24;
    return {
      r: (baseColor.r * shade) * (1 - wear * 0.6) + wearColor.r * wear * 0.6,
      g: (baseColor.g * shade) * (1 - wear * 0.6) + wearColor.g * wear * 0.6,
      b: (baseColor.b * shade) * (1 - wear * 0.6) + wearColor.b * wear * 0.6,
    };
  });
  return {
    map: toTexture(map, true, repeat),
    roughnessMap: toTexture(grayCanvas(rough, size), false, repeat),
    normalMap: toTexture(heightToNormalCanvas(height, size, 3.6), false, repeat),
  };
}

function buildWeave(
  size: number,
  seed: number,
  palette: Rgb[],
  camo: boolean,
  repeat: [number, number],
): SurfaceTextureSet {
  const low = fbm(size, seed, [3, 6]);
  const mid = fbm(size, seed + 71, [5, 11]);
  const fine = fbm(size, seed + 173, [18, 37, 79]);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const weaveFreq = 30;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const weaveX = Math.sin((x / size) * Math.PI * 2 * weaveFreq);
      const weaveY = Math.sin((y / size) * Math.PI * 2 * (weaveFreq + 6));
      const weave = (weaveX * weaveY + 1) * 0.5;
      height[i] = weave * 0.42 + fine[i] * 0.34;
      rough[i] = 0.84 + (fine[i] - 0.5) * 0.12;
    }
  }
  const map = colorCanvas(size, (x, y) => {
    const i = y * size + x;
    let p: Rgb;
    if (camo) {
      const a = low[i];
      const b = mid[i];
      const pick =
        a > 0.6 ? (b > 0.52 ? 0 : 1) : a > 0.47 ? (b > 0.55 ? 2 : 1) : b > 0.58 ? 3 : 2;
      p = palette[pick % palette.length];
    } else {
      const pick = low[i] > 0.58 ? 0 : mid[i] > 0.5 ? 1 : 2;
      p = palette[pick % palette.length];
    }
    const weave = Math.sin((x / size) * Math.PI * 2 * weaveFreq) * Math.sin((y / size) * Math.PI * 2 * (weaveFreq + 6));
    const shade = 0.84 + (weave * 0.5 + 0.5) * 0.16 + (fine[i] - 0.5) * 0.12;
    return { r: p.r * shade, g: p.g * shade, b: p.b * shade };
  });
  return {
    map: toTexture(map, true, repeat),
    roughnessMap: toTexture(grayCanvas(rough, size), false, repeat),
    normalMap: toTexture(heightToNormalCanvas(height, size, 2.2), false, repeat),
  };
}

function buildLeather(size: number): SurfaceTextureSet {
  const grain = fbm(size, 8021, [6, 15, 37, 83]);
  const blotch = fbm(size, 9311, [3, 7]);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    height[i] = grain[i] * 0.7;
    rough[i] = 0.56 + grain[i] * 0.2 + blotch[i] * 0.1;
  }
  const map = colorCanvas(size, (x, y) => {
    const i = y * size + x;
    const base = 34 + grain[i] * 16 + blotch[i] * 10;
    return { r: base * 1.08, g: base * 0.98, b: base * 0.82 };
  });
  return {
    map: toTexture(map, true, [2, 2]),
    roughnessMap: toTexture(grayCanvas(rough, size), false, [2, 2]),
    normalMap: toTexture(heightToNormalCanvas(height, size, 2.8), false, [2, 2]),
  };
}

/** Build deterministic runtime PBR texture sets for the V3 weapon rig. */
export function createWeaponTextureSets(): Record<SurfaceStyle, SurfaceTextureSet> {
  const size = 256;
  return {
    metal: buildMetal(size),
    polymer: buildStipplePolymer(
      size,
      4242,
      { r: 30, g: 32, b: 35 },
      { r: 70, g: 72, b: 76 },
      0.72,
      [3, 3],
    ),
    fde: buildStipplePolymer(
      size,
      7331,
      { r: 122, g: 108, b: 82 },
      { r: 84, g: 74, b: 56 },
      0.64,
      [2, 2],
    ),
    glove: buildWeave(
      size,
      777,
      [
        { r: 58, g: 61, b: 50 },
        { r: 47, g: 50, b: 42 },
        { r: 68, g: 66, b: 54 },
      ],
      false,
      [3, 3],
    ),
    leather: buildLeather(size),
    sleeve: buildWeave(
      size,
      2025,
      [
        { r: 78, g: 88, b: 62 },
        { r: 51, g: 60, b: 43 },
        { r: 96, g: 86, b: 62 },
        { r: 112, g: 106, b: 80 },
      ],
      true,
      [2, 2],
    ),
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
  const out = makeCanvas(256);
  if (!out) return null;
  const { canvas, ctx } = out;
  ctx.clearRect(0, 0, 256, 256);
  const cx = 128;
  const cy = 128;
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 124);
  glow.addColorStop(0, 'rgba(255,255,240,1)');
  glow.addColorStop(0.16, 'rgba(255,232,160,0.95)');
  glow.addColorStop(0.42, 'rgba(255,160,60,0.5)');
  glow.addColorStop(1, 'rgba(255,90,20,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 256, 256);
  // Irregular flame tongues radiating from the hot core.
  const rand = mulberry32(6161);
  for (let i = 0; i < 9; i += 1) {
    const angle = (i / 9) * Math.PI * 2 + (rand() - 0.5) * 0.25;
    const len = 74 + rand() * 40;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const grad = ctx.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, 'rgba(255,246,210,0.95)');
    grad.addColorStop(0.45, 'rgba(255,190,90,0.62)');
    grad.addColorStop(1, 'rgba(255,110,30,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -6 - rand() * 4);
    ctx.quadraticCurveTo(len * 0.55, -10, len, 0);
    ctx.quadraticCurveTo(len * 0.55, 10, 0, 6 + rand() * 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  const hot = ctx.createRadialGradient(cx, cy, 0, cx, cy, 34);
  hot.addColorStop(0, 'rgba(255,255,250,1)');
  hot.addColorStop(1, 'rgba(255,240,190,0)');
  ctx.fillStyle = hot;
  ctx.fillRect(0, 0, 256, 256);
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
  gradient.addColorStop(0, 'rgba(255,140,110,1)');
  gradient.addColorStop(0.16, 'rgba(255,50,36,0.96)');
  gradient.addColorStop(0.42, 'rgba(255,24,14,0.34)');
  gradient.addColorStop(1, 'rgba(255,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
