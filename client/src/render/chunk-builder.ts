import * as THREE from 'three';
import {
  buildTerrainSliceGeometry,
  createMaterialCache,
  getWorldMaterial,
  mergeBoxGeometries,
  type MaterialCache,
} from './material-batching';
import type {
  ChunkDef,
  ChunkInstance,
  PrefabDef,
  PrefabPartDef,
  RenderPackage,
} from './world-package';

export type WorldRenderable = THREE.Mesh | THREE.InstancedMesh;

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
  terrainMeshes: number;
  staticMeshes: number;
  destructibleMeshes: number;
  instancedMeshes: number;
  /** InstancedMesh 内部实例总数（重复 prefab）。 */
  instances: number;
  /** 去重后实际渲染的 prefab 实例总数。 */
  uniqueInstances: number;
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
}

interface InstanceWithTransform extends ChunkInstance {
  prefab: PrefabDef;
  matrix: THREE.Matrix4;
}

interface TransformedPart {
  part: PrefabPartDef;
  matrix: THREE.Matrix4;
  partKey: string;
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
function mergeTransformedParts(entries: TransformedPart[]): {
  geometry: THREE.BufferGeometry;
  ranges: MergedPartRange[];
} {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ranges: MergedPartRange[] = [];
  let vertexOffset = 0;
  for (const { part, matrix, partKey } of entries) {
    const partGeometry = mergeBoxGeometries([
      { min: part.localBox.min, max: part.localBox.max },
    ]);
    partGeometry.applyMatrix4(matrix);
    const pos = partGeometry.getAttribute('position');
    const norm = partGeometry.getAttribute('normal');
    const uv = partGeometry.getAttribute('uv');
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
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
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, ranges };
}

export function buildWorld(pkg: RenderPackage): BuiltWorld {
  const prefabById = new Map<string, PrefabDef>();
  for (const prefab of pkg.prefabs) prefabById.set(prefab.id, prefab);
  const materialCache = createMaterialCache();
  const root = new THREE.Group();
  root.name = `world:${pkg.mapId}`;
  const assigned = assignInstancesToChunks(pkg);

  const builtChunks: BuiltChunk[] = [];
  const allRenderables: WorldRenderable[] = [];
  const partVisuals = new Map<string, PartVisualHandle>();
  const mergedPartMeshes: MergedMeshParts[] = [];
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

    // 1. 地形高度场切片网格
    let terrainMesh: THREE.Mesh | null = null;
    const terrainGeometry = buildTerrainSliceGeometry(pkg.terrain, chunkBounds);
    if (terrainGeometry) {
      terrainMesh = new THREE.Mesh(terrainGeometry, getWorldMaterial(materialCache, 'terrain'));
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
    const addPart = (
      map: Map<string, TransformedPart[]>,
      part: PrefabPartDef,
      matrix: THREE.Matrix4,
      instanceId: string,
    ) => {
      const list = map.get(part.material);
      const entry = { part, matrix, partKey: `${instanceId}/${part.id}` };
      if (list) list.push(entry);
      else map.set(part.material, [entry]);
    };

    for (const [, prefabInstances] of byPrefab) {
      const prefab = prefabInstances[0].prefab;
      const staticParts = prefab.parts.filter((p) => !p.destructible);
      const destructibleParts = prefab.parts.filter((p) => p.destructible);

      if (
        prefabInstances.length > 1 &&
        staticParts.length > 0 &&
        destructibleParts.length === 0
      ) {
        // 纯静态重复 prefab -> 按材质 InstancedMesh（不可破坏实例不会被隐藏）
        const partsByMaterial = new Map<string, PrefabPartDef[]>();
        for (const part of staticParts) {
          const list = partsByMaterial.get(part.material);
          if (list) list.push(part);
          else partsByMaterial.set(part.material, [part]);
        }
        for (const [material, parts] of partsByMaterial) {
          const geometry = mergeBoxGeometries(
            parts.map((p) => ({ min: p.localBox.min, max: p.localBox.max })),
          );
          const mesh = new THREE.InstancedMesh(
            geometry,
            getWorldMaterial(materialCache, material),
            prefabInstances.length,
          );
          mesh.name = `inst:${prefab.id}:${material}:${chunk.id}`;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData = {
            kind: 'instanced',
            prefabId: prefab.id,
            material,
            chunkId: chunk.id,
            instanceIds: prefabInstances.map((inst) => inst.id),
          };
          for (let i = 0; i < prefabInstances.length; i += 1) {
            mesh.setMatrixAt(i, prefabInstances[i].matrix);
          }
          mesh.instanceMatrix.needsUpdate = true;
          mesh.computeBoundingBox();
          mesh.computeBoundingSphere();
          group.add(mesh);
          chunkRenderables.push(mesh);
          materialNames.add(material);
          const tris = trianglesOf(geometry) * prefabInstances.length;
          chunkTriangles += tris;
          totals.prefabTriangles += tris;
          totals.instancedMeshes += 1;
          chunkInstances += prefabInstances.length;
        }
      } else {
        for (const inst of prefabInstances) {
          for (const part of staticParts) {
            addPart(staticPartsByMaterial, part, inst.matrix, inst.id);
          }
        }
      }

      // 可破坏部件独立于静态合批；按部件 id 记录范围以便运行时隐藏/恢复
      for (const inst of prefabInstances) {
        for (const part of destructibleParts) {
          addPart(destructiblePartsByMaterial, part, inst.matrix, inst.id);
        }
      }
    }

    // 3. 单实例静态/可破坏部件按 chunk + 材质合批（每材质 1 mesh per chunk）
    const materialize = (
      buffers: Map<string, TransformedPart[]>,
      kind: 'static' | 'destructible',
    ): THREE.Mesh[] => {
      const meshes: THREE.Mesh[] = [];
      for (const [material, entries] of buffers) {
        const { geometry, ranges } = mergeTransformedParts(entries);
        const mesh = new THREE.Mesh(geometry, getWorldMaterial(materialCache, material));
        mesh.name = `${kind}:${material}:${chunk.id}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData = { kind, material, chunkId: chunk.id };
        group.add(mesh);
        chunkRenderables.push(mesh);
        materialNames.add(material);
        const tris = trianglesOf(geometry);
        chunkTriangles += tris;
        totals.prefabTriangles += tris;
        if (kind === 'static') totals.staticMeshes += 1;
        else totals.destructibleMeshes += 1;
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
        meshes.push(mesh);
      }
      return meshes;
    };

    const staticMeshes = materialize(staticPartsByMaterial, 'static');
    const destructibleMeshes = materialize(destructiblePartsByMaterial, 'destructible');
    const instancedMeshes = chunkRenderables.filter(
      (r): r is THREE.InstancedMesh => (r as THREE.InstancedMesh).isInstancedMesh === true,
    );

    if (chunkRenderables.length > 0) totals.chunksWithGeometry += 1;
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
  for (const material of world.materialCache.values()) material.dispose();
  world.materialCache.clear();
}
