import * as THREE from 'three';

/**
 * 静态世界材质调色板与材质缓存。
 * 材质名来自 prefab 部件（如 concrete / wood / metal），未知材质回退到默认色。
 * 所有表面使用自生成的小尺寸程序化细节贴图（DataTexture，无外部资源），
 * 地形额外启用顶点色（见 terrain-style.ts）。
 */
export interface MaterialPaletteEntry {
  color: number;
  roughness: number;
  metalness: number;
}

export const MATERIAL_PALETTE: Record<string, MaterialPaletteEntry> = {
  terrain: { color: 0xffffff, roughness: 0.96, metalness: 0 },
  concrete: { color: 0x9a9c98, roughness: 0.86, metalness: 0 },
  wood: { color: 0x96663a, roughness: 0.8, metalness: 0 },
  metal: { color: 0x7c8894, roughness: 0.55, metalness: 0.4 },
  foliage: { color: 0x4f7f47, roughness: 0.9, metalness: 0 },
  sand: { color: 0xb8a16a, roughness: 0.95, metalness: 0 },
  default: { color: 0x8d9299, roughness: 0.85, metalness: 0 },
};

export type MaterialCache = Map<string, THREE.MeshStandardMaterial>;

const DETAIL_TEXTURE_SIZE = 64;

function hashByte(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix + seed * 131, 374761393) + Math.imul(iz + seed * 71, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

/** 周期性值噪声（0..1），保证 64px 贴图可无缝平铺。 */
function tileNoise(x: number, z: number, period: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const wrap = (v: number) => ((v % period) + period) % period;
  const x0 = wrap(ix);
  const x1 = wrap(ix + 1);
  const z0 = wrap(iz);
  const z1 = wrap(iz + 1);
  const a = hashByte(x0, z0, seed);
  const b = hashByte(x1, z0, seed);
  const c = hashByte(x0, z1, seed);
  const d = hashByte(x1, z1, seed);
  const top = a + (b - a) * sx;
  const bottom = c + (d - c) * sx;
  return top + (bottom - top) * sz;
}

function tileFbm(x: number, z: number, period: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = period;
  let freq = 1;
  for (let i = 0; i < octaves; i += 1) {
    sum += tileNoise(x * freq, z * freq, p, seed + i * 17) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
    p *= 2;
  }
  return sum / norm;
}

/** 生成可平铺的程序化灰度细节贴图（sRGB 颜色贴图，围绕 0.85 附近变化）。 */
export function createDetailTexture(kind: string): THREE.DataTexture {
  const size = DETAIL_TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = (x / size) * 8;
      const v = (y / size) * 8;
      let tone = 0.9;
      let r = tone;
      let g = tone;
      let b = tone;
      if (kind === 'terrain') {
        const macro = tileFbm(u * 0.5, v * 0.5, 4, 11, 3);
        const fine = tileNoise(u * 2, v * 2, 16, 23);
        tone = 0.82 + macro * 0.16 + (fine - 0.5) * 0.1;
        r = tone * (0.97 + fine * 0.03);
        g = tone;
        b = tone * (0.95 + macro * 0.05);
      } else if (kind === 'concrete') {
        const blot = tileFbm(u * 0.75, v * 0.75, 6, 31, 3);
        const grit = tileNoise(u * 3, v * 3, 24, 37);
        tone = 0.8 + blot * 0.18 + (grit - 0.5) * 0.12;
        r = tone;
        g = tone;
        b = tone * 1.01;
      } else if (kind === 'wood') {
        const plank = Math.floor((x / size) * 8) % 2 === 0 ? 0.96 : 0.88;
        const seam = x % (size / 8) === 0 ? 0.7 : 1;
        const grain = tileFbm(u * 3, v * 0.35, 24, 41, 3);
        tone = (0.78 + grain * 0.2) * plank * seam;
        r = tone * 1.03;
        g = tone * 0.98;
        b = tone * 0.9;
      } else if (kind === 'metal') {
        const brushed = tileNoise(u * 4, v * 0.4, 32, 53);
        const rust = tileFbm(u * 0.8, v * 0.8, 6, 59, 2);
        tone = 0.84 + (brushed - 0.5) * 0.12 + (rust - 0.5) * 0.08;
        r = tone * 0.98;
        g = tone;
        b = tone * 1.04;
      } else if (kind === 'foliage') {
        const leaf = tileFbm(u * 2.2, v * 2.2, 18, 61, 3);
        const clump = tileNoise(u * 0.8, v * 0.8, 6, 67);
        tone = 0.76 + leaf * 0.2 + (clump - 0.5) * 0.14;
        r = tone * 0.86;
        g = tone;
        b = tone * 0.82;
      } else {
        const grain = tileNoise(u * 2, v * 2, 16, 71);
        tone = 0.82 + grain * 0.16;
        r = tone;
        g = tone;
        b = tone;
      }
      const idx = (y * size + x) * 4;
      const toByte = (c: number) => Math.max(0, Math.min(255, Math.round(c * 255)));
      data[idx] = toByte(r);
      data[idx + 1] = toByte(g);
      data[idx + 2] = toByte(b);
      data[idx + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.name = `detail:${kind}`;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export function createMaterialCache(): MaterialCache {
  return new Map();
}

export function getWorldMaterial(cache: MaterialCache, name: string): THREE.MeshStandardMaterial {
  const existing = cache.get(name);
  if (existing) return existing;
  const entry = MATERIAL_PALETTE[name] ?? MATERIAL_PALETTE.default;
  const material = new THREE.MeshStandardMaterial({
    name,
    color: entry.color,
    roughness: entry.roughness,
    metalness: entry.metalness,
  });
  const textureKind =
    name === 'terrain' || name === 'concrete' || name === 'wood' || name === 'metal' || name === 'foliage'
      ? name
      : 'default';
  material.map = createDetailTexture(textureKind);
  if (name === 'terrain') {
    material.vertexColors = true;
    material.color.setHex(0xffffff);
  }
  cache.set(name, material);
  return material;
}

export function disposeMaterialCache(cache: MaterialCache): void {
  for (const material of cache.values()) {
    material.map?.dispose();
    material.dispose();
  }
  cache.clear();
}

export interface BoxPart {
  min: [number, number, number];
  max: [number, number, number];
}

/** 由多个轴对齐盒体合并成单个 BufferGeometry（局部/世界坐标由 matrix 决定）。 */
export function mergeBoxGeometries(
  boxes: BoxPart[],
  matrix?: THREE.Matrix4,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vertexOffset = 0;

  for (const box of boxes) {
    const dx = box.max[0] - box.min[0];
    const dy = box.max[1] - box.min[1];
    const dz = box.max[2] - box.min[2];
    if (dx === 0 || dy === 0 || dz === 0) continue;
    const geometry = new THREE.BoxGeometry(dx, dy, dz);
    geometry.translate(
      (box.min[0] + box.max[0]) / 2,
      (box.min[1] + box.max[1]) / 2,
      (box.min[2] + box.max[2]) / 2,
    );
    if (matrix) geometry.applyMatrix4(matrix);

    const pos = geometry.getAttribute('position');
    const norm = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
    }
    const index = geometry.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i += 1) {
        indices.push(index.getX(i) + vertexOffset);
      }
    } else {
      for (let i = 0; i < pos.count; i += 1) {
        indices.push(i + vertexOffset);
      }
    }
    vertexOffset += pos.count;
    geometry.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setIndex(indices);
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

export interface TerrainSliceOptions {
  /** 在基础渲染采样步长上再倍增的 LOD 系数（1=最高精度，2/4=更粗）。 */
  stepMultiplier?: number;
}

/** 为 chunk 高度场切片构建带法线的地形网格几何（世界坐标）。 */
export function buildTerrainSliceGeometry(
  terrain: {
    size: number;
    resolution: number;
    samplesPerSide: number;
    heights: number[] | Float32Array;
    renderResolution?: number;
  },
  worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  options: TerrainSliceOptions = {},
): THREE.BufferGeometry | null {
  const half = terrain.size / 2;
  const xStart = Math.max(worldBounds.minX, -half);
  const xEnd = Math.min(worldBounds.maxX, half);
  const zStart = Math.max(worldBounds.minZ, -half);
  const zEnd = Math.min(worldBounds.maxZ, half);
  if (xEnd <= xStart || zEnd <= zStart) return null;

  const renderResolution = terrain.renderResolution ?? terrain.resolution;
  const baseStep = Math.max(1, Math.round(renderResolution / terrain.resolution));
  const multiplier = Math.max(1, Math.floor(options.stepMultiplier ?? 1));
  const step = baseStep * multiplier;
  const eps = 1e-6;
  const rawIx0 = Math.max(0, Math.ceil((xStart + half) / terrain.resolution - eps));
  const rawIx1 = Math.min(
    terrain.samplesPerSide - 1,
    Math.floor((xEnd + half) / terrain.resolution + eps),
  );
  const rawIz0 = Math.max(0, Math.ceil((zStart + half) / terrain.resolution - eps));
  const rawIz1 = Math.min(
    terrain.samplesPerSide - 1,
    Math.floor((zEnd + half) / terrain.resolution + eps),
  );
  const ix0 = Math.ceil(rawIx0 / step) * step;
  const ix1 = Math.floor(rawIx1 / step) * step;
  const iz0 = Math.ceil(rawIz0 / step) * step;
  const iz1 = Math.floor(rawIz1 / step) * step;
  if (ix1 <= ix0 || iz1 <= iz0) return null;

  const cols = (ix1 - ix0) / step + 1;
  const rows = (iz1 - iz0) / step + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  let ptr = 0;
  let uvPtr = 0;
  for (let iz = iz0; iz <= iz1; iz += step) {
    const z = -half + iz * terrain.resolution;
    for (let ix = ix0; ix <= ix1; ix += step) {
      const x = -half + ix * terrain.resolution;
      const y = terrain.heights[iz * terrain.samplesPerSide + ix] ?? 0;
      positions[ptr] = x;
      positions[ptr + 1] = y;
      positions[ptr + 2] = z;
      ptr += 3;
      uvs[uvPtr] = (x + half) / terrain.size;
      uvs[uvPtr + 1] = (z + half) / terrain.size;
      uvPtr += 2;
    }
  }

  const indices: number[] = [];
  for (let row = 0; row < rows - 1; row += 1) {
    for (let col = 0; col < cols - 1; col += 1) {
      const a = row * cols + col;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
