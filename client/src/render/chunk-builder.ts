import * as THREE from 'three';
import {
  buildTerrainSliceGeometry,
  createMaterialCache,
  disposeMaterialCache,
  getWorldMaterial,
  mergeBoxGeometries,
  type MaterialCache,
} from './material-batching';
import { applyTerrainStyle } from './terrain-style';
import { goldenPartTint } from './golden-tint';
import type {
  ChunkDef,
  ChunkInstance,
  PrefabDef,
  PrefabPartDef,
  RenderPackage,
} from './world-package';

export type WorldRenderable = THREE.Mesh | THREE.InstancedMesh;

export interface TerrainLodLevel {
  mesh: THREE.Mesh;
  /** 相机到 tile 中心距离不超过该值时使用此 LOD（最后一档为 Infinity）。 */
  maxDistance: number;
  triangles: number;
}

export interface TerrainTile {
  id: string;
  coord: [number, number];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  center: THREE.Vector3;
  levels: TerrainLodLevel[];
}

export interface BuiltChunk {
  id: string;
  coord: [number, number];
  origin: [number, number, number];
  group: THREE.Group;
  terrainMesh: THREE.Mesh | null;
  staticMeshes: THREE.Mesh[];
  destructibleMeshes: THREE.Mesh[];
  instancedMeshes: THREE.InstancedMesh[];
  renderables: WorldRenderable[];
  triangleCount: number;
  instanceCount: number;
  materialNames: string[];
}

export interface WorldBuildTotals {
  chunks: number;
  chunksWithGeometry: number;
  /** 地形 mesh 数量（大图按 4x4 chunk 合并 tile 计 1，不含 LOD 副本；小图按 chunk 计）。 */
  terrainMeshes: number;
  staticMeshes: number;
  destructibleMeshes: number;
  instancedMeshes: number;
  /** InstancedMesh 内部实例总数（重复 prefab）。 */
  instances: number;
  /** 去重后实际渲染的 prefab 实例总数。 */
  uniqueInstances: number;
  /** 逻辑全精度三角形数（地形按 LOD0 计）。 */
  triangles: number;
  terrainTriangles: number;
  prefabTriangles: number;
}

export interface MergedPartRange {
  partId: string;
  /** 在合并索引缓冲中的起始索引（以索引元素计，不是三角形数）。 */
  indexStart: number;
  /** 该部件占用的索引元素数量（三角形数 × 3）。 */
  indexCount: number;
}

/**
 * 一个合批 Mesh 的可按部件隐藏记录：保留原始索引副本，隐藏/恢复时
 * 仅原地重写索引缓冲并调整 drawRange，不重新创建几何/材质。
 */
export interface MergedMeshParts {
  mesh: THREE.Mesh;
  indexAttribute: THREE.BufferAttribute;
  originalIndices: Uint32Array;
  ranges: MergedPartRange[];
  hidden: Set<string>;
}

export interface PartVisualHandle {
  record: MergedMeshParts;
  range: MergedPartRange;
}

export interface BuiltWorld {
  package: RenderPackage;
  group: THREE.Group;
  chunks: BuiltChunk[];
  prefabById: Map<string, PrefabDef>;
  materialCache: MaterialCache;
  renderables: WorldRenderable[];
  totals: WorldBuildTotals;
  /** 合并网格部件 id -> 可见性范围（可破坏/可坍塌部件独立控制）。 */
  partVisuals: Map<string, PartVisualHandle>;
  mergedPartMeshes: MergedMeshParts[];
  /** 大图地形 LOD tile（小图为空，地形按 chunk 单网格渲染）。 */
  terrainTiles: TerrainTile[];
}

/** 大图（>64 chunks）按 4x4 chunk 合并地形 tile，并跨 chunk 全局合批静态/可破坏网格。 */
export const LARGE_MAP_CHUNK_THRESHOLD = 64;
export const TERRAIN_TILE_CHUNK_SPAN = 4;
/** 地形 LOD 相机距离阈值（米）：LOD0 / LOD1 / LOD2。 */
export const TERRAIN_LOD_DISTANCES: [number, number] = [320, 800];

interface InstanceWithTransform extends ChunkInstance {
  prefab: PrefabDef;
  matrix: THREE.Matrix4;
}

interface TransformedPart {
  part: PrefabPartDef;
  matrix: THREE.Matrix4;
  partKey: string;
  prefabId: string;
}

function instanceMatrix(instance: ChunkInstance): THREE.Matrix4 {
  const yaw = ((instance.yawDeg ?? 0) * Math.PI) / 180;
  const matrix = new THREE.Matrix4().makeRotationY(yaw);
  matrix.setPosition(instance.position[0], instance.position[1], instance.position[2]);
  return matrix;
}

export function trianglesOf(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  const pos = geometry.getAttribute('position');
  const total = index ? index.count : (pos?.count ?? 0);
  const range = geometry.drawRange;
  const start = Math.min(Math.max(range.start ?? 0, 0), total);
  const limit = Number.isFinite(range.count) ? Math.min(range.count, total - start) : total - start;
  const usable = Math.max(0, Math.min(total - start, limit));
  return (usable / 3) | 0;
}

function chunkKey(cx: number, cz: number): string {
  return `${cx}_${cz}`;
}

/**
 * 将渲染包实例按 chunk 去重分配。
 * 大实例会出现在多个相交 chunk 中，优先归属到其位置所在 chunk；
 * 若该 chunk 未声明此实例则退回第一个声明它的 chunk，保证只渲染一次。
 */
function assignInstancesToChunks(pkg: RenderPackage): Map<string, ChunkInstance[]> {
  const chunkByCoord = new Map<string, ChunkDef>();
  for (const chunk of pkg.chunks) {
    chunkByCoord.set(chunkKey(chunk.coord[0], chunk.coord[1]), chunk);
  }
  const chunkInstanceIds = new Map<string, Set<string>>();
  const assigned = new Map<string, ChunkInstance[]>();
  for (const chunk of pkg.chunks) {
    chunkInstanceIds.set(
      chunk.id,
      new Set(chunk.instances.map((inst) => inst.id)),
    );
    assigned.set(chunk.id, []);
  }

  const seen = new Set<string>();
  for (const chunk of pkg.chunks) {
    for (const instance of chunk.instances) {
      if (seen.has(instance.id)) continue;
      const cx = Math.floor(instance.position[0] / pkg.chunkSize);
      const cz = Math.floor(instance.position[2] / pkg.chunkSize);
      let target = chunkByCoord.get(chunkKey(cx, cz));
      if (!target || !chunkInstanceIds.get(target.id)?.has(instance.id)) {
        target = chunk;
      }
      assigned.get(target.id)?.push(instance);
      seen.add(instance.id);
    }
  }
  return assigned;
}

/** 将带实例变换的盒体部件合并为一个世界坐标 BufferGeometry，并记录每个部件的索引范围。 */
function mergeTransformedParts(entries: TransformedPart[], worldUv = false): {
  geometry: THREE.BufferGeometry;
  ranges: MergedPartRange[];
} {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const ranges: MergedPartRange[] = [];
  let vertexOffset = 0;
  for (const { part, matrix, partKey, prefabId } of entries) {
    const partGeometry = mergeBoxGeometries([
      { min: part.localBox.min, max: part.localBox.max },
    ]);
    partGeometry.applyMatrix4(matrix);
    const pos = partGeometry.getAttribute('position');
    const norm = partGeometry.getAttribute('normal');
    const uv = partGeometry.getAttribute('uv');
    const tint = worldUv
      ? goldenPartTint(prefabId, partKey.split('/')[0], part.material)
      : null;
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
      if (tint) colors.push(tint[0], tint[1], tint[2]);
    }
    const idx = partGeometry.getIndex();
    const indexStart = indices.length;
    let indexCount = 0;
    if (idx) {
      for (let i = 0; i < idx.count; i += 1) {
        indices.push(idx.getX(i) + vertexOffset);
      }
      indexCount = idx.count;
    }
    if (indexCount > 0) {
      ranges.push({ partId: partKey, indexStart, indexCount });
    }
    vertexOffset += pos.count;
    partGeometry.dispose();
  }
  if (worldUv) {
    // Golden-frontline: world-scale box-projected UVs so CC0 PBR wall textures
    // tile consistently across differently sized prefab boxes.
    const tile = 4.0;
    for (let i = 0; i < positions.length / 3; i += 1) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      const nx = Math.abs(normals[i * 3]);
      const ny = Math.abs(normals[i * 3 + 1]);
      const nz = Math.abs(normals[i * 3 + 2]);
      let u: number;
      let v: number;
      if (ny >= nx && ny >= nz) {
        u = x / tile;
        v = z / tile;
      } else if (nx >= nz) {
        u = z / tile;
        v = y / tile;
      } else {
        u = x / tile;
        v = y / tile;
      }
      uvs[i * 2] = u;
      uvs[i * 2 + 1] = v;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (worldUv) {
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, ranges };
}

function addPart(
  map: Map<string, TransformedPart[]>,
  part: PrefabPartDef,
  matrix: THREE.Matrix4,
  instanceId: string,
  prefabId: string,
): void {
  const list = map.get(part.material);
  const entry = { part, matrix, partKey: `${instanceId}/${part.id}`, prefabId };
  if (list) list.push(entry);
  else map.set(part.material, [entry]);
}

/** Golden maps tint prefab parts through vertex colors, so the shared material is white. */
function prefabMaterial(
  materialCache: MaterialCache,
  material: string,
  goldenTint: boolean,
): THREE.MeshStandardMaterial {
  const mat = getWorldMaterial(materialCache, material);
  if (goldenTint && material !== 'terrain') {
    mat.color.setRGB(1, 1, 1);
    mat.vertexColors = true;
    mat.needsUpdate = true;
  }
  return mat;
}

interface MergedBuildResult {
  mesh: THREE.Mesh;
  triangles: number;
}

function createMergedMesh(
  material: string,
  entries: TransformedPart[],
  kind: 'static' | 'destructible',
  chunkId: string,
  materialCache: MaterialCache,
  partVisuals: Map<string, PartVisualHandle>,
  mergedPartMeshes: MergedMeshParts[],
  worldUv = false,
): MergedBuildResult {
  const { geometry, ranges } = mergeTransformedParts(entries, worldUv);
  const mesh = new THREE.Mesh(geometry, prefabMaterial(materialCache, material, worldUv));
  mesh.name = `${kind}:${material}:${chunkId}`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData = { kind, material, chunkId };
  const indexAttribute = geometry.getIndex();
  if (indexAttribute && ranges.length > 0) {
    const record: MergedMeshParts = {
      mesh,
      indexAttribute,
      originalIndices: Uint32Array.from(indexAttribute.array as ArrayLike<number>),
      ranges,
      hidden: new Set(),
    };
    mergedPartMeshes.push(record);
    for (const range of ranges) {
      partVisuals.set(range.partId, { record, range });
    }
  }
  return { mesh, triangles: trianglesOf(geometry) };
}

function createInstancedMesh(
  prefabId: string,
  material: string,
  parts: PrefabPartDef[],
  instances: InstanceWithTransform[],
  suffix: string,
  materialCache: MaterialCache,
  goldenTint = false,
): { mesh: THREE.InstancedMesh; triangles: number } {
  const geometry = mergeBoxGeometries(
    parts.map((p) => ({ min: p.localBox.min, max: p.localBox.max })),
  );
  if (goldenTint) {
    const count = geometry.getAttribute('position').count;
    const white = new Float32Array(count * 3);
    white.fill(1);
    geometry.setAttribute('color', new THREE.BufferAttribute(white, 3));
  }
  const mesh = new THREE.InstancedMesh(
    geometry,
    prefabMaterial(materialCache, material, goldenTint),
    instances.length,
  );
  mesh.name = `inst:${prefabId}:${material}:${suffix}`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData = {
    kind: 'instanced',
    prefabId,
    material,
    chunkId: suffix,
    instanceIds: instances.map((inst) => inst.id),
  };
  const tintColor = new THREE.Color();
  for (let i = 0; i < instances.length; i += 1) {
    mesh.setMatrixAt(i, instances[i].matrix);
    if (goldenTint) {
      const tint = goldenPartTint(prefabId, instances[i].id, material);
      tintColor.setRGB(tint[0], tint[1], tint[2]);
      mesh.setColorAt(i, tintColor);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return { mesh, triangles: trianglesOf(geometry) * instances.length };
}

/** 根据相机位置切换地形 tile LOD（隐藏其余 LOD 网格）。无地形 tile 时为空操作。 */
export function updateTerrainLod(world: BuiltWorld, camera: THREE.Camera): void {
  if (world.terrainTiles.length === 0) return;
  const pos = camera.position;
  for (const tile of world.terrainTiles) {
    const distance = Math.hypot(
      pos.x - tile.center.x,
      pos.y - tile.center.y,
      pos.z - tile.center.z,
    );
    let chosen = tile.levels.length - 1;
    for (let i = 0; i < tile.levels.length; i += 1) {
      if (distance <= tile.levels[i].maxDistance) {
        chosen = i;
        break;
      }
    }
    for (let i = 0; i < tile.levels.length; i += 1) {
      tile.levels[i].mesh.visible = i === chosen;
    }
  }
}

function buildTerrainTile(
  pkg: RenderPackage,
  tileId: string,
  coord: [number, number],
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  materialCache: MaterialCache,
  root: THREE.Group,
): {
  tile: TerrainTile;
  meshes: THREE.Mesh[];
  lod0Triangles: number;
  levels: TerrainLodLevel[];
} {
  const multipliers = [1, 2, 4];
  const maxDistances: number[] = [TERRAIN_LOD_DISTANCES[0], TERRAIN_LOD_DISTANCES[1], Infinity];
  const levels: TerrainLodLevel[] = [];
  const meshes: THREE.Mesh[] = [];
  let lod0Triangles = 0;
  for (let i = 0; i < multipliers.length; i += 1) {
    const geometry = buildTerrainSliceGeometry(pkg.terrain, bounds, {
      stepMultiplier: multipliers[i],
    });
    if (!geometry) continue;
    applyTerrainStyle(geometry, pkg);
    const mesh = new THREE.Mesh(geometry, getWorldMaterial(materialCache, 'terrain'));
    mesh.name = `terrain:${tileId}:lod${i}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.visible = i === 0;
    mesh.userData = { kind: 'terrain', material: 'terrain', tileId, lod: i };
    root.add(mesh);
    meshes.push(mesh);
    const triangles = trianglesOf(geometry);
    if (i === 0) lod0Triangles = triangles;
    levels.push({ mesh, maxDistance: maxDistances[i], triangles });
  }
  const center = new THREE.Vector3(
    (bounds.minX + bounds.maxX) / 2,
    (pkg.bounds.min[1] + pkg.bounds.max[1]) / 2,
    (bounds.minZ + bounds.maxZ) / 2,
  );
  return {
    tile: { id: tileId, coord, bounds, center, levels },
    meshes,
    lod0Triangles,
    levels,
  };
}

export function buildWorld(pkg: RenderPackage): BuiltWorld {
  const prefabById = new Map<string, PrefabDef>();
  for (const prefab of pkg.prefabs) prefabById.set(prefab.id, prefab);
  const materialCache = createMaterialCache();
  const root = new THREE.Group();
  root.name = `world:${pkg.mapId}`;
  const assigned = assignInstancesToChunks(pkg);
  const mergeGlobally = pkg.chunks.length > LARGE_MAP_CHUNK_THRESHOLD;
  const goldenWorldUv = pkg.mapId === 'golden-frontline';

  const builtChunks: BuiltChunk[] = [];
  const allRenderables: WorldRenderable[] = [];
  const partVisuals = new Map<string, PartVisualHandle>();
  const mergedPartMeshes: MergedMeshParts[] = [];
  const terrainTiles: TerrainTile[] = [];
  const totals: WorldBuildTotals = {
    chunks: pkg.chunks.length,
    chunksWithGeometry: 0,
    terrainMeshes: 0,
    staticMeshes: 0,
    destructibleMeshes: 0,
    instancedMeshes: 0,
    instances: 0,
    uniqueInstances: 0,
    triangles: 0,
    terrainTriangles: 0,
    prefabTriangles: 0,
  };
  const uniqueInstances = new Set<string>();
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) uniqueInstances.add(inst.id);
  }

  // 大图：按 4x4 chunk 合并地形 tile，每个 tile 生成 3 档 LOD，渲染时按相机距离切换。
  if (mergeGlobally) {
    const tiles = new Map<
      string,
      { coord: [number, number]; bounds: { minX: number; maxX: number; minZ: number; maxZ: number } }
    >();
    for (const chunk of pkg.chunks) {
      const tx = Math.floor(chunk.coord[0] / TERRAIN_TILE_CHUNK_SPAN);
      const tz = Math.floor(chunk.coord[1] / TERRAIN_TILE_CHUNK_SPAN);
      const key = chunkKey(tx, tz);
      const minX = chunk.origin[0];
      const minZ = chunk.origin[2];
      const maxX = chunk.origin[0] + chunk.size;
      const maxZ = chunk.origin[2] + chunk.size;
      const existing = tiles.get(key);
      if (existing) {
        existing.bounds.minX = Math.min(existing.bounds.minX, minX);
        existing.bounds.maxX = Math.max(existing.bounds.maxX, maxX);
        existing.bounds.minZ = Math.min(existing.bounds.minZ, minZ);
        existing.bounds.maxZ = Math.max(existing.bounds.maxZ, maxZ);
      } else {
        tiles.set(key, { coord: [tx, tz], bounds: { minX, maxX, minZ, maxZ } });
      }
    }
    for (const [tileId, info] of tiles) {
      const built = buildTerrainTile(
        pkg,
        tileId,
        info.coord,
        info.bounds,
        materialCache,
        root,
      );
      terrainTiles.push(built.tile);
      for (const mesh of built.meshes) allRenderables.push(mesh);
      totals.terrainMeshes += 1;
      totals.terrainTriangles += built.lod0Triangles;
      totals.triangles += built.lod0Triangles;
    }
  }

  // 大图的跨 chunk 合批缓冲区
  const globalStaticByMaterial = new Map<string, TransformedPart[]>();
  const globalDestructibleByMaterial = new Map<string, TransformedPart[]>();
  const globalStaticOnlyInstances = new Map<
    string,
    { prefab: PrefabDef; instances: InstanceWithTransform[] }
  >();

  for (const chunk of pkg.chunks) {
    const group = new THREE.Group();
    group.name = `chunk:${chunk.id}`;
    group.userData = { kind: 'chunk', chunkId: chunk.id, coord: chunk.coord };
    const chunkBounds = {
      minX: chunk.origin[0],
      maxX: chunk.origin[0] + chunk.size,
      minZ: chunk.origin[2],
      maxZ: chunk.origin[2] + chunk.size,
    };
    const chunkRenderables: WorldRenderable[] = [];
    const materialNames = new Set<string>();
    let chunkTriangles = 0;
    let chunkInstances = 0;
    let renderedInstanceCount = 0;

    // 1. 小图：地形高度场切片网格按 chunk 渲染（大图在上方按 tile+LOD 构建）
    let terrainMesh: THREE.Mesh | null = null;
    if (!mergeGlobally) {
      const terrainGeometry = buildTerrainSliceGeometry(pkg.terrain, chunkBounds);
      if (terrainGeometry) {
        applyTerrainStyle(terrainGeometry, pkg);
        terrainMesh = new THREE.Mesh(
          terrainGeometry,
          getWorldMaterial(materialCache, 'terrain'),
        );
        terrainMesh.name = `terrain:${chunk.id}`;
        terrainMesh.receiveShadow = true;
        terrainMesh.userData = { kind: 'terrain', material: 'terrain', chunkId: chunk.id };
        group.add(terrainMesh);
        chunkRenderables.push(terrainMesh);
        materialNames.add('terrain');
        const tris = trianglesOf(terrainGeometry);
        chunkTriangles += tris;
        totals.terrainTriangles += tris;
        totals.terrainMeshes += 1;
      }
    }

    // 2. 实例分组
    const instances: InstanceWithTransform[] = [];
    for (const raw of assigned.get(chunk.id) ?? []) {
      const prefab = prefabById.get(raw.prefabId);
      if (!prefab) continue;
      instances.push({ ...raw, prefab, matrix: instanceMatrix(raw) });
      renderedInstanceCount += 1;
    }
    const byPrefab = new Map<string, InstanceWithTransform[]>();
    for (const inst of instances) {
      const list = byPrefab.get(inst.prefab.id);
      if (list) list.push(inst);
      else byPrefab.set(inst.prefab.id, [inst]);
    }

    const staticPartsByMaterial = new Map<string, TransformedPart[]>();
    const destructiblePartsByMaterial = new Map<string, TransformedPart[]>();
    const addChunkPart = (
      map: Map<string, TransformedPart[]>,
      part: PrefabPartDef,
      matrix: THREE.Matrix4,
      instanceId: string,
      prefabId: string,
    ) => addPart(map, part, matrix, instanceId, prefabId);

    for (const [, prefabInstances] of byPrefab) {
      const prefab = prefabInstances[0].prefab;
      const staticParts = prefab.parts.filter(
        (p) => !p.destructible && !(goldenWorldUv && prefab.id === 'tree-pine' && p.material === 'foliage'),
      );
      const destructibleParts = prefab.parts.filter((p) => p.destructible);

      if (mergeGlobally) {
        if (destructibleParts.length === 0 && staticParts.length > 0) {
          // 纯静态 prefab（如瞭望塔）跨 chunk 合并实例
          const groupEntry = globalStaticOnlyInstances.get(prefab.id);
          if (groupEntry) groupEntry.instances.push(...prefabInstances);
          else globalStaticOnlyInstances.set(prefab.id, { prefab, instances: [...prefabInstances] });
        } else {
          for (const inst of prefabInstances) {
            for (const part of staticParts) {
              addPart(globalStaticByMaterial, part, inst.matrix, inst.id, inst.prefab.id);
            }
            for (const part of destructibleParts) {
              addPart(globalDestructibleByMaterial, part, inst.matrix, inst.id, inst.prefab.id);
            }
          }
        }
        continue;
      }

      if (
        prefabInstances.length > 1 &&
        staticParts.length > 0 &&
        destructibleParts.length === 0
      ) {
        // 纯静态重复 prefab -> 按材质 InstancedMesh（小图按 chunk）
        const partsByMaterial = new Map<string, PrefabPartDef[]>();
        for (const part of staticParts) {
          const list = partsByMaterial.get(part.material);
          if (list) list.push(part);
          else partsByMaterial.set(part.material, [part]);
        }
        for (const [material, parts] of partsByMaterial) {
          const built = createInstancedMesh(
            prefab.id,
            material,
            parts,
            prefabInstances,
            chunk.id,
            materialCache,
            goldenWorldUv,
          );
          group.add(built.mesh);
          chunkRenderables.push(built.mesh);
          materialNames.add(material);
          chunkTriangles += built.triangles;
          totals.prefabTriangles += built.triangles;
          totals.instancedMeshes += 1;
          chunkInstances += prefabInstances.length;
        }
      } else {
        for (const inst of prefabInstances) {
          for (const part of staticParts) {
            addChunkPart(staticPartsByMaterial, part, inst.matrix, inst.id, inst.prefab.id);
          }
        }
      }

      // 可破坏部件独立于静态合批；按部件 id 记录范围以便运行时隐藏/恢复
      for (const inst of prefabInstances) {
        for (const part of destructibleParts) {
          addChunkPart(destructiblePartsByMaterial, part, inst.matrix, inst.id, inst.prefab.id);
        }
      }
    }

    // 3. 小图：单实例静态/可破坏部件按 chunk + 材质合批（每材质 1 mesh per chunk）
    let staticMeshes: THREE.Mesh[] = [];
    let destructibleMeshes: THREE.Mesh[] = [];
    if (!mergeGlobally) {
      const materialize = (
        buffers: Map<string, TransformedPart[]>,
        kind: 'static' | 'destructible',
      ): THREE.Mesh[] => {
        const meshes: THREE.Mesh[] = [];
        for (const [material, entries] of buffers) {
          const built = createMergedMesh(
            material,
            entries,
            kind,
            chunk.id,
            materialCache,
            partVisuals,
            mergedPartMeshes,
            goldenWorldUv,
          );
          group.add(built.mesh);
          chunkRenderables.push(built.mesh);
          materialNames.add(material);
          chunkTriangles += built.triangles;
          totals.prefabTriangles += built.triangles;
          if (kind === 'static') totals.staticMeshes += 1;
          else totals.destructibleMeshes += 1;
          meshes.push(built.mesh);
        }
        return meshes;
      };
      staticMeshes = materialize(staticPartsByMaterial, 'static');
      destructibleMeshes = materialize(destructiblePartsByMaterial, 'destructible');
    }

    const instancedMeshes = chunkRenderables.filter(
      (r): r is THREE.InstancedMesh => (r as THREE.InstancedMesh).isInstancedMesh === true,
    );

    if (chunkRenderables.length > 0 || (mergeGlobally && instances.length > 0)) {
      totals.chunksWithGeometry += 1;
    }
    totals.triangles += chunkTriangles;
    totals.instances += chunkInstances;
    totals.uniqueInstances += renderedInstanceCount;
    for (const r of chunkRenderables) allRenderables.push(r);
    root.add(group);

    builtChunks.push({
      id: chunk.id,
      coord: chunk.coord,
      origin: chunk.origin,
      group,
      terrainMesh,
      staticMeshes,
      destructibleMeshes,
      instancedMeshes,
      renderables: chunkRenderables,
      triangleCount: chunkTriangles,
      instanceCount: chunkInstances,
      materialNames: Array.from(materialNames).sort(),
    });
  }

  // 4. 大图：全局合批静态/可破坏网格 + 跨 chunk 实例化纯静态 prefab
  if (mergeGlobally) {
    for (const [prefabId, entry] of globalStaticOnlyInstances) {
      const { prefab, instances } = entry;
      const staticParts = prefab.parts.filter((p) => !p.destructible);
      if (instances.length > 1) {
        const partsByMaterial = new Map<string, PrefabPartDef[]>();
        for (const part of staticParts) {
          const list = partsByMaterial.get(part.material);
          if (list) list.push(part);
          else partsByMaterial.set(part.material, [part]);
        }
        for (const [material, parts] of partsByMaterial) {
          const built = createInstancedMesh(
            prefabId,
            material,
            parts,
            instances,
            'global',
            materialCache,
            goldenWorldUv,
          );
          root.add(built.mesh);
          allRenderables.push(built.mesh);
          totals.prefabTriangles += built.triangles;
          totals.instancedMeshes += 1;
          totals.instances += instances.length;
        }
      } else {
        const single = instances[0];
        for (const part of staticParts) {
          addPart(globalStaticByMaterial, part, single.matrix, single.id, single.prefab.id);
        }
      }
    }
    const materializeGlobal = (
      buffers: Map<string, TransformedPart[]>,
      kind: 'static' | 'destructible',
    ): void => {
      for (const [material, entries] of buffers) {
        const built = createMergedMesh(
          material,
          entries,
          kind,
          'global',
          materialCache,
          partVisuals,
          mergedPartMeshes,
          goldenWorldUv,
        );
        root.add(built.mesh);
        allRenderables.push(built.mesh);
        totals.prefabTriangles += built.triangles;
        if (kind === 'static') totals.staticMeshes += 1;
        else totals.destructibleMeshes += 1;
      }
    };
    materializeGlobal(globalStaticByMaterial, 'static');
    materializeGlobal(globalDestructibleByMaterial, 'destructible');
  }

  // 去重校验：实际渲染实例数应等于渲染包唯一实例数（未引用 prefab 的除外）。
  totals.uniqueInstances = Math.min(totals.uniqueInstances, uniqueInstances.size);

  return {
    package: pkg,
    group: root,
    chunks: builtChunks,
    prefabById,
    materialCache,
    renderables: allRenderables,
    totals,
    partVisuals,
    mergedPartMeshes,
    terrainTiles,
  };
}

/** 重写合并网格的索引缓冲，跳过已隐藏部件；不分配新几何/索引对象。 */
function rebuildMergedPartMesh(record: MergedMeshParts): void {
  const target = record.indexAttribute.array as unknown as {
    length: number;
    [index: number]: number;
  };
  let cursor = 0;
  for (const range of record.ranges) {
    if (record.hidden.has(range.partId)) continue;
    for (let i = 0; i < range.indexCount; i += 1) {
      target[cursor] = record.originalIndices[range.indexStart + i];
      cursor += 1;
    }
  }
  record.mesh.geometry.setDrawRange(0, cursor);
  record.indexAttribute.needsUpdate = true;
  record.mesh.visible = cursor > 0;
}

/** 按部件 id 隐藏/显示合批中的部件几何（仅改索引与 drawRange，不重建网格）。 */
export function setPartVisualHidden(world: BuiltWorld, partId: string, hidden: boolean): boolean {
  const handle = world.partVisuals.get(partId);
  if (!handle) return false;
  const { record } = handle;
  const has = record.hidden.has(partId);
  if (has === hidden) return true;
  if (hidden) record.hidden.add(partId);
  else record.hidden.delete(partId);
  rebuildMergedPartMesh(record);
  return true;
}

export function isPartVisualHidden(world: BuiltWorld, partId: string): boolean {
  const handle = world.partVisuals.get(partId);
  return handle ? handle.record.hidden.has(partId) : false;
}

/** 恢复所有被隐藏部件（新局/关键帧重置）。 */
export function resetPartVisuals(world: BuiltWorld): void {
  for (const record of world.mergedPartMeshes) {
    if (record.hidden.size === 0) continue;
    record.hidden.clear();
    rebuildMergedPartMesh(record);
  }
}

export function disposeBuiltWorld(world: BuiltWorld): void {
  for (const renderable of world.renderables) {
    renderable.geometry.dispose();
    if (renderable instanceof THREE.InstancedMesh) renderable.dispose();
  }
  for (const chunk of world.chunks) chunk.group.removeFromParent();
  world.group.removeFromParent();
  disposeMaterialCache(world.materialCache);
}
