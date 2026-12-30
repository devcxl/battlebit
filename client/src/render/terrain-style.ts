import * as THREE from 'three';
import type { RenderPackage, TerrainPackage } from './world-package';

/**
 * 地形程序化着色：世界尺度 UV（供细节噪声贴图平铺）+ 顶点色混合。
 * 纯 CPU、确定性哈希噪声，不依赖 DOM/外部图片，可在 vitest 中直接运行。
 */

interface LinearRgb {
  r: number;
  g: number;
  b: number;
}

function linear(hex: number): LinearRgb {
  const c = new THREE.Color(hex);
  return { r: c.r, g: c.g, b: c.b };
}

const PALETTE = {
  grassDark: linear(0x3d5a33),
  grass: linear(0x57793f),
  grassLight: linear(0x7a8f4d),
  dryGrass: linear(0x8f8a5a),
  sand: linear(0xb7a878),
  dirt: linear(0x6c604b),
  pad: linear(0x8b7f63),
  rock: linear(0x6c706c),
  rockLight: linear(0x8a8d85),
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a: LinearRgb, b: LinearRgb, t: number): LinearRgb {
  const k = clamp01(t);
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** 2D 值噪声（0..1），确定性、无分配。 */
export function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smooth(x - ix);
  const fz = smooth(z - iz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fz;
}

export function fbm2D(x: number, z: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += valueNoise2D(x * freq, z * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

const terrainRangeCache = new WeakMap<TerrainPackage, { min: number; max: number }>();

function terrainRange(terrain: TerrainPackage): { min: number; max: number } {
  const cached = terrainRangeCache.get(terrain);
  if (cached) return cached;
  let min = Infinity;
  let max = -Infinity;
  for (const h of terrain.heights) {
    if (h < min) min = h;
    if (h > max) max = h;
  }
  if (!Number.isFinite(min)) {
    min = 0;
    max = 0;
  }
  const range = { min, max };
  terrainRangeCache.set(terrain, range);
  return range;
}

/** 地表基础色（不含贴图）：高度/坡度/噪声 + 据点/出生区压实土色。sRGB 传入，返回线性 RGB。 */
export function sampleTerrainColor(
  pkg: RenderPackage,
  x: number,
  z: number,
  y: number,
  normalY: number,
): LinearRgb {
  const range = terrainRange(pkg.terrain);
  const span = Math.max(range.max - range.min, 1);
  const elevation = clamp01((y - range.min) / span);
  const slope = clamp01(1 - normalY);

  const macro = fbm2D(x * 0.004 + 17.3, z * 0.004 - 9.1, 3);
  const detail = valueNoise2D(x * 0.035, z * 0.035);
  const fine = valueNoise2D(x * 0.12 + 5.7, z * 0.12 - 2.3);

  // 草地基调：低频斑块 + 高频细碎变化
  let color = mix(PALETTE.grassDark, PALETTE.grass, 0.3 + macro * 0.7);
  color = mix(color, PALETTE.grassLight, clamp01((detail - 0.42) * 1.5) * 0.6);
  // 大尺度干草/裸土斑块，避免 2km 草地大面积均一
  const dryPatch = clamp01((valueNoise2D(x * 0.009 + 31.7, z * 0.009 - 12.4) - 0.56) * 2.6);
  color = mix(color, PALETTE.dryGrass, dryPatch * 0.5);
  const barePatch = clamp01((valueNoise2D(x * 0.006 - 4.3, z * 0.006 + 8.9) - 0.66) * 3.2);
  color = mix(color, PALETTE.dirt, barePatch * 0.4);
  // 高海拔偏干草/裸土，低洼偏湿绿
  color = mix(color, PALETTE.dryGrass, clamp01((elevation - 0.58) * 1.6) * 0.6);
  color = mix(color, PALETTE.sand, clamp01((0.18 - elevation) * 2.2) * 0.35);
  // 陡坡露岩
  const rockMix = clamp01((slope - 0.08) * 2.6);
  const rockTone = mix(PALETTE.rock, PALETTE.rockLight, detail);
  color = mix(color, rockTone, rockMix * 0.85);

  // 据点与出生区：压实土/砂砾色提升可读性
  let pad = 0;
  for (const cp of pkg.controlPoints) {
    const d = Math.hypot(x - cp.position[0], z - cp.position[2]);
    const r = cp.radius * 1.12;
    if (d < r) pad = Math.max(pad, 1 - smooth(d / r));
  }
  for (const zone of pkg.spawnZones) {
    const minX = Math.min(zone.min[0], zone.max[0]) - 18;
    const maxX = Math.max(zone.min[0], zone.max[0]) + 18;
    const minZ = Math.min(zone.min[2], zone.max[2]) - 18;
    const maxZ = Math.max(zone.min[2], zone.max[2]) + 18;
    if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
      const edge = Math.min(x - minX, maxX - x, z - minZ, maxZ - z) / 24;
      pad = Math.max(pad, clamp01(edge) * 0.85);
    }
  }
  if (pad > 0) {
    const padColor = mix(PALETTE.dirt, PALETTE.pad, detail);
    color = mix(color, padColor, pad * 0.8);
  }

  // 细节明暗（±6%），避免大面积纯色
  const shade = 0.94 + fine * 0.12;
  return { r: color.r * shade, g: color.g * shade, b: color.b * shade };
}

export const GOLDEN_TERRAIN_MAP_ID = 'golden-frontline';

export interface GoldenTerrainDetail {
  tint: LinearRgb;
  /** 0 = PBR grass texture, 1 = PBR mud texture (used by the golden terrain splat shader). */
  surf: number;
}

/**
 * Golden-frontline terrain surface sample: neutral texture tint (keeps the
 * CC0 grass/mud albedo readable instead of multiplying it by a dark palette)
 * plus a mud/pad/rock blend weight for the splat shader.
 */
export function sampleGoldenTerrainDetail(
  pkg: RenderPackage,
  x: number,
  z: number,
  y: number,
  normalY: number,
): GoldenTerrainDetail {
  const range = terrainRange(pkg.terrain);
  const span = Math.max(range.max - range.min, 1);
  const elevation = clamp01((y - range.min) / span);
  const slope = clamp01(1 - normalY);
  const macro = fbm2D(x * 0.004 + 17.3, z * 0.004 - 9.1, 3);
  const detail = valueNoise2D(x * 0.035, z * 0.035);
  const fine = valueNoise2D(x * 0.12 + 5.7, z * 0.12 - 2.3);
  const dryPatch = clamp01((valueNoise2D(x * 0.009 + 31.7, z * 0.009 - 12.4) - 0.5) * 2.6);
  const barePatch = clamp01((valueNoise2D(x * 0.006 - 4.3, z * 0.006 + 8.9) - 0.57) * 3.2);
  const rockMix = clamp01((slope - 0.08) * 2.6);

  let pad = 0;
  for (const cp of pkg.controlPoints) {
    const d = Math.hypot(x - cp.position[0], z - cp.position[2]);
    const r = cp.radius * 1.28;
    if (d < r) pad = Math.max(pad, 1 - smooth(d / r));
  }
  for (const zone of pkg.spawnZones) {
    const minX = Math.min(zone.min[0], zone.max[0]) - 18;
    const maxX = Math.max(zone.min[0], zone.max[0]) + 18;
    const minZ = Math.min(zone.min[2], zone.max[2]) - 18;
    const maxZ = Math.max(zone.min[2], zone.max[2]) + 18;
    if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
      const edge = Math.min(x - minX, maxX - x, z - minZ, maxZ - z) / 24;
      pad = Math.max(pad, clamp01(edge) * 0.85);
    }
  }

  // V3: grass/olive ground dominates; compacted pad soil and bare patches are
  // subtle accents instead of turning the whole field into orange mud.
  const surf = clamp01(
    barePatch * 0.42 +
      dryPatch * 0.3 +
      rockMix * 0.7 +
      pad * 0.55 +
      clamp01((elevation - 0.64) * 1.6) * 0.25 +
      clamp01((detail - 0.58) * 1.6) * 0.2,
  );
  const shade = 0.92 + macro * 0.14 + (detail - 0.5) * 0.07 + (fine - 0.5) * 0.04;
  const warm = clamp01((surf - 0.35) * 0.9);
  const tint = {
    r: shade * (1.0 + warm * 0.03),
    g: shade * (1.0 - warm * 0.01),
    b: shade * (0.98 - warm * 0.05),
  };
  return { tint, surf };
}

/**
 * 给地形几何写入世界尺度平铺 UV 与顶点色（顶点色为线性空间）。
 * 需要几何已含 position/normal/uv。
 */
export function applyTerrainStyle(geometry: THREE.BufferGeometry, pkg: RenderPackage): void {
  const pos = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const uv = geometry.getAttribute('uv');
  const colors = new Float32Array(pos.count * 3);
  const tileSize = 12;
  const golden = pkg.mapId === GOLDEN_TERRAIN_MAP_ID;
  const surfValues = golden ? new Float32Array(pos.count) : null;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = normal ? normal.getY(i) : 1;
    if (uv) {
      uv.setXY(i, x / tileSize, z / tileSize);
    }
    const color = sampleTerrainColor(pkg, x, z, y, ny);
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
    if (golden && surfValues) {
      surfValues[i] = sampleGoldenTerrainDetail(pkg, x, z, y, ny).surf;
    }
  }
  if (uv) uv.needsUpdate = true;
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (surfValues) {
    geometry.setAttribute('aSurf', new THREE.BufferAttribute(surfValues, 1));
  }
}
