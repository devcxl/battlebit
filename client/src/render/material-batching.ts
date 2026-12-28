import * as THREE from 'three';

/**
 * 静态世界材质调色板与材质缓存。
 * 材质名来自 prefab 部件（如 concrete / wood / metal），未知材质回退到默认色。
 */
export interface MaterialPaletteEntry {
  color: number;
  roughness: number;
  metalness: number;
}

export const MATERIAL_PALETTE: Record<string, MaterialPaletteEntry> = {
  terrain: { color: 0x5c7048, roughness: 0.95, metalness: 0 },
  concrete: { color: 0x9a9c98, roughness: 0.85, metalness: 0 },
  wood: { color: 0x9c6b3c, roughness: 0.8, metalness: 0 },
  metal: { color: 0x7c8894, roughness: 0.55, metalness: 0.4 },
  foliage: { color: 0x2f6b3a, roughness: 0.9, metalness: 0 },
  sand: { color: 0xb8a16a, roughness: 0.95, metalness: 0 },
  default: { color: 0x8d9299, roughness: 0.85, metalness: 0 },
};

export type MaterialCache = Map<string, THREE.MeshStandardMaterial>;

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
  cache.set(name, material);
  return material;
}

export function disposeMaterialCache(cache: MaterialCache): void {
  for (const material of cache.values()) material.dispose();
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

/** 为 chunk 高度场切片构建带法线的地形网格几何（世界坐标）。 */
export function buildTerrainSliceGeometry(
  terrain: {
    size: number;
    resolution: number;
    samplesPerSide: number;
    heights: number[];
    renderResolution?: number;
  },
  worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number },
): THREE.BufferGeometry | null {
  const half = terrain.size / 2;
  const xStart = Math.max(worldBounds.minX, -half);
  const xEnd = Math.min(worldBounds.maxX, half);
  const zStart = Math.max(worldBounds.minZ, -half);
  const zEnd = Math.min(worldBounds.maxZ, half);
  if (xEnd <= xStart || zEnd <= zStart) return null;

  const renderResolution = terrain.renderResolution ?? terrain.resolution;
  const step = Math.max(1, Math.round(renderResolution / terrain.resolution));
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
