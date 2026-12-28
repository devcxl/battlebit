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

export interface BuiltWorld {
  package: RenderPackage;
  group: THREE.Group;
  chunks: BuiltChunk[];
  prefabById: Map<string, PrefabDef>;
  materialCache: MaterialCache;
  renderables: WorldRenderable[];
  totals: WorldBuildTotals;
}

interface InstanceWithTransform extends ChunkInstance {
  prefab: PrefabDef;
  matrix: THREE.Matrix4;
}

interface TransformedPart {
  part: PrefabPartDef;
  matrix: THREE.Matrix4;
}

function instanceMatrix(instance: ChunkInstance): THREE.Matrix4 {
  const yaw = ((instance.yawDeg ?? 0) * Math.PI) / 180;
  const matrix = new THREE.Matrix4().makeRotationY(yaw);
  matrix.setPosition(instance.position[0], instance.position[1], instance.position[2]);
  return matrix;
}

export function trianglesOf(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) return (index.count / 3) | 0;
  const pos = geometry.getAttribute('position');
  return ((pos?.count ?? 0) / 3) | 0;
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

/** 将带实例变换的盒体部件合并为一个世界坐标 BufferGeometry。 */
function mergeTransformedParts(entries: TransformedPart[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vertexOffset = 0;
  for (const { part, matrix } of entries) {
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
    if (idx) {
      for (let i = 0; i < idx.count; i += 1) {
        indices.push(idx.getX(i) + vertexOffset);
      }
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
  return geometry;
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
    ) => {
      const list = map.get(part.material);
      const entry = { part, matrix };
      if (list) list.push(entry);
      else map.set(part.material, [entry]);
    };

    for (const [, prefabInstances] of byPrefab) {
      const prefab = prefabInstances[0].prefab;
      const staticParts = prefab.parts.filter((p) => !p.destructible);
      const destructibleParts = prefab.parts.filter((p) => p.destructible);

      if (prefabInstances.length > 1 && staticParts.length > 0) {
        // 重复 prefab 静态部分 -> 按材质 InstancedMesh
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
          for (const part of staticParts) addPart(staticPartsByMaterial, part, inst.matrix);
        }
      }

      // 可破坏部件独立于静态合批
      for (const inst of prefabInstances) {
        for (const part of destructibleParts) {
          addPart(destructiblePartsByMaterial, part, inst.matrix);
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
        const geometry = mergeTransformedParts(entries);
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
  };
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
