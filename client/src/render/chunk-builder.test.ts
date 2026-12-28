import * as THREE from 'three';
import {
  buildWorld,
  disposeBuiltWorld,
  trianglesOf,
  updateTerrainLod,
  LARGE_MAP_CHUNK_THRESHOLD,
  TERRAIN_TILE_CHUNK_SPAN,
} from './chunk-builder';
import { loadWorldPackageById } from './map-registry';
import { computeFrameStats, RENDER_BUDGET } from './stats';
import { validateWorldPackage, type RenderPackage } from './world-package';
import { loadTrainingWorldPackageForTests } from '../test/world-fixtures';

const loadDefaultWorldPackage = loadTrainingWorldPackageForTests;

function makeTinyPackage(): RenderPackage {
  const heights = Array.from({ length: 9 }, () => 0);
  return validateWorldPackage({
    formatVersion: 1,
    mapId: 'tiny',
    sourceHash: '',
    contentHash: '',
    terrain: { size: 100, resolution: 50, samplesPerSide: 3, heights },
    bounds: { min: [-50, 0, -50], max: [50, 3, 50] },
    playableSize: 100,
    chunkSize: 128,
    chunkGrid: { minX: 0, minZ: 0, countX: 1, countZ: 1 },
    chunks: [
      {
        id: '0_0',
        coord: [0, 0],
        origin: [0, 0, 0],
        size: 128,
        instances: [
          {
            id: 'box-1',
            prefabId: 'box',
            position: [10, 0, 10],
            yawDeg: 90,
            bounds: { min: [8, 0, 8], max: [12, 3, 12] },
          },
        ],
      },
    ],
    prefabs: [
      {
        id: 'box',
        kind: 'box',
        parts: [
          {
            id: 'body',
            material: 'concrete',
            localBox: { min: [-2, 0, -1], max: [2, 3, 1] },
            collidable: true,
            destructible: false,
          },
        ],
      },
    ],
    controlPoints: [],
    spawnZones: [],
    vehicleSpawns: [],
  });
}

describe('chunk-builder', () => {
  it('builds 16 terrain chunks and batches static/destructible prefabs separately', () => {
    const pkg = loadDefaultWorldPackage();
    const world = buildWorld(pkg);
    try {
      expect(world.chunks).toHaveLength(16);
      expect(world.totals.chunks).toBe(16);
      expect(world.totals.chunksWithGeometry).toBe(16);
      expect(world.totals.terrainMeshes).toBe(16);

      // 每个 chunk 每材质最多 1 个静态合批 mesh 和 1 个可破坏 mesh
      for (const chunk of world.chunks) {
        const staticByMaterial = new Map<string, number>();
        for (const mesh of chunk.staticMeshes) {
          const material = mesh.userData.material as string;
          staticByMaterial.set(material, (staticByMaterial.get(material) ?? 0) + 1);
        }
        for (const count of staticByMaterial.values()) expect(count).toBeLessThanOrEqual(1);
        const destructibleByMaterial = new Map<string, number>();
        for (const mesh of chunk.destructibleMeshes) {
          const material = mesh.userData.material as string;
          destructibleByMaterial.set(
            material,
            (destructibleByMaterial.get(material) ?? 0) + 1,
          );
        }
        for (const count of destructibleByMaterial.values()) expect(count).toBeLessThanOrEqual(1);
      }

      // chunk 0_0：中心可破坏掩体独立于静态合批，且静态与可破坏同材质分开
      const chunk00 = world.chunks.find((c) => c.id === '0_0')!;
      expect(chunk00.terrainMesh).not.toBeNull();
      expect(chunk00.staticMeshes.map((m) => m.userData.material)).toContain('concrete');
      expect(chunk00.destructibleMeshes.map((m) => m.userData.material).sort()).toEqual([
        'concrete',
        'wood',
      ]);

      // 去重：所有渲染包片段中引用的唯一实例 = 21，实际渲染实例数 = 21
      const uniqueIds = new Set<string>();
      for (const chunk of pkg.chunks) {
        for (const inst of chunk.instances) uniqueIds.add(inst.id);
      }
      expect(uniqueIds.size).toBe(21);
      const referenced = pkg.chunks.reduce((sum, c) => sum + c.instances.length, 0);
      expect(referenced).toBeGreaterThan(uniqueIds.size);
      expect(world.totals.uniqueInstances).toBe(uniqueIds.size);
    } finally {
      disposeBuiltWorld(world);
    }
  });

  it('uses InstancedMesh for repeated prefabs within a chunk', () => {
    const pkg = loadDefaultWorldPackage();
    const world = buildWorld(pkg);
    try {
      expect(world.totals.instancedMeshes).toBe(2);
      expect(world.totals.instances).toBe(7);

      const chunk00 = world.chunks.find((c) => c.id === '0_0')!;
      const pillars = chunk00.instancedMeshes.find(
        (m) => m.userData.prefabId === 'pillar-2x3x2',
      );
      expect(pillars).toBeDefined();
      expect(pillars!.count).toBe(4);
      expect(pillars!.userData.instanceIds).toEqual([
        'pillar-a-1',
        'pillar-a-2',
        'pillar-a-3',
        'pillar-a-4',
      ]);

      const chunkNeg10 = world.chunks.find((c) => c.id === '-1_0')!;
      const stairs = chunkNeg10.instancedMeshes.find(
        (m) => m.userData.prefabId === 'stairs-step-4x0.5x4',
      );
      expect(stairs).toBeDefined();
      expect(stairs!.count).toBe(3);
    } finally {
      disposeBuiltWorld(world);
    }
  });

  it('slices terrain geometry per chunk clipped to terrain extent', () => {
    const pkg = loadDefaultWorldPackage();
    const world = buildWorld(pkg);
    try {
      const corner = world.chunks.find((c) => c.id === '-2_-2')!;
      const box = corner.terrainMesh!.geometry.boundingBox!;
      expect(box.min.x).toBe(-200);
      expect(box.max.x).toBe(-128);
      expect(box.min.z).toBe(-200);
      expect(box.max.z).toBe(-128);
      expect(corner.triangleCount).toBeGreaterThan(0);
      expect(world.totals.triangles).toBeGreaterThan(0);
    } finally {
      disposeBuiltWorld(world);
    }
  });

  it('applies yaw rotation and merges multiple parts per chunk', () => {
    const pkg = makeTinyPackage();
    const world = buildWorld(pkg);
    try {
      const chunk = world.chunks[0];
      expect(chunk.staticMeshes).toHaveLength(1);
      expect(chunk.terrainMesh).not.toBeNull();
      const bbox = chunk.staticMeshes[0].geometry.boundingBox!;
      // 2x1 底面绕 Y 旋转 90° 后，世界 AABB 变为 2x2（x∈[8,12], z∈[8,12]）
      expect(bbox.min.x).toBeCloseTo(9);
      expect(bbox.max.x).toBeCloseTo(11);
      expect(bbox.min.z).toBeCloseTo(8);
      expect(bbox.max.z).toBeCloseTo(12);
      expect(bbox.min.y).toBeCloseTo(0);
      expect(bbox.max.y).toBeCloseTo(3);
    } finally {
      disposeBuiltWorld(world);
    }
  });

  it('builds the 2km map with 256 logical chunks, terrain tiles/LOD and global batching', async () => {
    const pkg = await loadWorldPackageById('saltline-2km');
    const world = buildWorld(pkg);
    try {
      expect(pkg.chunks.length).toBeGreaterThan(LARGE_MAP_CHUNK_THRESHOLD);
      expect(world.chunks).toHaveLength(256);
      expect(world.totals.chunks).toBe(256);

      // 大图地形按 4x4 chunk 合并为 16 个 tile，每个 tile 3 档 LOD；draw call 由 256 降到 16。
      expect(TERRAIN_TILE_CHUNK_SPAN).toBe(4);
      expect(world.totals.terrainMeshes).toBe(16);
      expect(world.terrainTiles).toHaveLength(16);
      for (const tile of world.terrainTiles) {
        expect(tile.levels).toHaveLength(3);
        expect(tile.levels[0].triangles).toBeGreaterThan(tile.levels[1].triangles);
        expect(tile.levels[1].triangles).toBeGreaterThan(tile.levels[2].triangles);
        expect(tile.levels[0].mesh.userData.kind).toBe('terrain');
      }

      // 跨 chunk 全局合批：静态/可破坏按材质各 1 mesh；纯静态重复 prefab 全局实例化。
      expect(world.totals.staticMeshes).toBeGreaterThan(0);
      expect(world.totals.staticMeshes).toBeLessThanOrEqual(4);
      expect(world.totals.destructibleMeshes).toBeGreaterThan(0);
      expect(world.totals.destructibleMeshes).toBeLessThanOrEqual(4);
      expect(world.totals.instancedMeshes).toBeGreaterThan(0);
      expect(world.totals.instancedMeshes).toBeLessThanOrEqual(2);
      expect(world.totals.triangles).toBeLessThan(RENDER_BUDGET.maxTriangles);

      // 每个 chunk 仍满足每材质至多 1 个静态/可破坏合批 mesh（大图为空，全局 mesh 负责渲染）。
      for (const chunk of world.chunks) {
        for (const list of [chunk.staticMeshes, chunk.destructibleMeshes]) {
          const byMaterial = new Map<string, number>();
          for (const mesh of list) {
            const material = mesh.userData.material as string;
            byMaterial.set(material, (byMaterial.get(material) ?? 0) + 1);
          }
          for (const count of byMaterial.values()) expect(count).toBeLessThanOrEqual(1);
        }
      }

      // 地形 tile 角块精确裁剪到 [-1024,-512]（4x4 chunk），LOD0 32,768 三角形。
      const cornerTile = world.terrainTiles.find((t) => t.id === '-2_-2')!;
      expect(cornerTile).toBeDefined();
      const lod0Mesh = cornerTile.levels[0].mesh;
      const box = lod0Mesh.geometry.boundingBox!;
      expect(box.min.x).toBeCloseTo(-1024);
      expect(box.max.x).toBeCloseTo(-512);
      expect(box.min.z).toBeCloseTo(-1024);
      expect(box.max.z).toBeCloseTo(-512);
      expect(trianglesOf(lod0Mesh.geometry)).toBe(32768);
      expect(trianglesOf(cornerTile.levels[2].mesh.geometry)).toBe(2048);

      // 全图鸟瞰经地形 LOD 后大幅低于 600k 三角形 / 400 draw calls 预算。
      const overview = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 6000);
      overview.position.set(0, 2048 * 0.475, 2048 * 0.8);
      overview.lookAt(0, 0, 0);
      const stats = computeFrameStats(world, overview);
      expect(stats.chunks.visible).toBeGreaterThan(0);
      expect(stats.triangles).toBeLessThan(120_000);
      expect(stats.drawCalls).toBeLessThan(120);
      expect(stats.budget.withinBudget).toBe(true);
      // 鸟瞰距离下全部使用最粗 LOD
      for (const tile of world.terrainTiles) {
        expect(tile.levels[0].mesh.visible).toBe(false);
        expect(tile.levels[2].mesh.visible).toBe(true);
      }

      // 近地机位：相机所在 tile 使用 LOD0，远处 tile 使用 LOD2。
      const ground = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 6000);
      ground.position.set(-768, 20, -768);
      ground.lookAt(-768, 0, -900);
      updateTerrainLod(world, ground);
      const nearTile = world.terrainTiles.find((t) => t.id === '-2_-2')!;
      const farTile = world.terrainTiles.find((t) => t.id === '1_1')!;
      expect(nearTile.levels[0].mesh.visible).toBe(true);
      expect(nearTile.levels[2].mesh.visible).toBe(false);
      expect(farTile.levels[2].mesh.visible).toBe(true);
      expect(farTile.levels[0].mesh.visible).toBe(false);
    } finally {
      disposeBuiltWorld(world);
    }
  });

  it('computes frustum-culled stats within budget', () => {
    const pkg = loadDefaultWorldPackage();
    const world = buildWorld(pkg);
    try {
      const totalMeshes = world.renderables.length;
      expect(totalMeshes).toBeLessThan(RENDER_BUDGET.maxDrawCalls);
      expect(world.totals.triangles).toBeLessThan(RENDER_BUDGET.maxTriangles);

      const overview = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 1400);
      overview.position.set(0, 190, 320);
      overview.lookAt(0, 0, 0);
      const overviewStats = computeFrameStats(world, overview, { calls: 12, triangles: 3456 });
      expect(overviewStats.drawCalls).toBeGreaterThan(0);
      expect(overviewStats.triangles).toBeGreaterThan(0);
      expect(overviewStats.budget.withinBudget).toBe(true);
      expect(overviewStats.gpu).toEqual({ calls: 12, triangles: 3456 });
      expect(overviewStats.meshes.instanced).toBeGreaterThanOrEqual(0);
      expect(overviewStats.instances.total).toBe(7);
      expect(overviewStats.chunks.total).toBe(16);

      // 近距朝外看：视锥剔除掉大量 chunk / mesh
      const narrow = new THREE.PerspectiveCamera(45, 1, 0.1, 70);
      narrow.position.set(0, 4, -30);
      narrow.lookAt(0, 0, -200);
      const narrowStats = computeFrameStats(world, narrow);
      expect(narrowStats.chunks.visible).toBeGreaterThan(0);
      expect(narrowStats.chunks.visible).toBeLessThan(16);
      expect(narrowStats.drawCalls).toBeLessThan(overviewStats.drawCalls);
      expect(narrowStats.meshes.visible).toBeLessThan(totalMeshes);
      // 镜头朝南时，位于 chunk 0_0 / -1_0 的柱子与楼梯实例被视锥剔除
      expect(narrowStats.instances.visible).toBe(0);

      // 据点 B 机位应看到 4 根柱子的 InstancedMesh（按实例位置而非原点做视锥判断）
      const cpB = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1400);
      cpB.position.set(80, 18, 20);
      cpB.lookAt(74, 1, 76);
      const cpBStats = computeFrameStats(world, cpB);
      expect(cpBStats.meshes.instanced).toBe(1);
      expect(cpBStats.instances.visible).toBe(4);
    } finally {
      disposeBuiltWorld(world);
    }
  });
});
