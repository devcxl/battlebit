import * as THREE from 'three';
import { trianglesOf, updateTerrainLod, type BuiltWorld, type WorldRenderable } from './chunk-builder';
import type { QualityPreference, QualityTier } from './quality';
import { POST_PROCESS_BUDGET_MS } from './postprocess';

export interface RenderStats {
  /** 视锥内可见的渲染对象数（估算 draw calls，单个 mesh/InstancedMesh 各 1 次）。 */
  drawCalls: number;
  /** 视锥内可见三角形数（InstancedMesh 按实例数展开）。 */
  triangles: number;
  totalTriangles: number;
  chunks: { total: number; visible: number };
  meshes: {
    total: number;
    visible: number;
    terrain: number;
    static: number;
    destructible: number;
    instanced: number;
  };
  instances: { total: number; visible: number; instancedMeshes: number };
  materials: string[];
  budget: {
    maxDrawCalls: number;
    maxTriangles: number;
    withinBudget: boolean;
  };
  /** 占位角色/载具实例化渲染统计（无实体时为 0）。 */
  entities: {
    characters: number;
    vehicles: number;
    instancedMeshes: number;
    drawCalls: number;
    triangles: number;
  };
  /** 后处理耗时与预算（未启用/不可测时为 null）。 */
  postProcess: { ms: number; budgetMs: number; withinBudget: boolean } | null;
  /** 当前画质档位与动态分辨率状态。 */
  quality: {
    tier: QualityTier;
    preference: QualityPreference;
    resolutionScale: number;
    pixelRatio: number;
    degradationLevel: number;
  } | null;
  /** WebGLRenderer.info 实际帧统计（无渲染器时为 null）。 */
  gpu: { calls: number; triangles: number } | null;
  /** 破坏表现（碎块池/废墟实例）帧统计（无破坏表现时为 null）。 */
  destruction: {
    drawCalls: number;
    triangles: number;
    debrisActive: number;
    debrisCapacity: number;
    rubbleBoxes: number;
  } | null;
  /** Golden Frontline CC0 场景附加绘制统计（仅 golden 地图有值）。 */
  goldenScene?: { drawCalls: number; triangles: number };
  /** 粒子对象池帧统计（无粒子/未启用时为 null）。 */
  particles: {
    drawCalls: number;
    triangles: number;
    active: number;
    capacity: number;
    stress: boolean;
  } | null;
}

export interface RenderStatsExtras {
  entities?: {
    characters: number;
    vehicles: number;
    instancedMeshes: number;
    drawCalls: number;
    triangles: number;
  };
  postProcess?: { lastMs: number } | null;
  quality?: {
    tier: QualityTier;
    preference: QualityPreference;
    resolutionScale: number;
    pixelRatio: number;
    degradationLevel: number;
  } | null;
  destruction?: {
    drawCalls: number;
    triangles: number;
    debrisActive: number;
    debrisCapacity: number;
    rubbleBoxes: number;
  } | null;
  particles?: {
    drawCalls: number;
    triangles: number;
    active: number;
    capacity: number;
    stress: boolean;
  } | null;
  goldenScene?: { drawCalls: number; triangles: number } | null;
}

export const RENDER_BUDGET = {
  maxDrawCalls: 400,
  maxTriangles: 600_000,
  maxPostProcessMs: POST_PROCESS_BUDGET_MS,
} as const;

function transformSphere(
  renderable: THREE.Mesh | THREE.InstancedMesh,
  matrixWorld: THREE.Matrix4,
  target: THREE.Sphere,
): THREE.Sphere | null {
  // InstancedMesh 的实例分散在局部几何之外，必须使用含实例变换的 boundingSphere。
  if (renderable instanceof THREE.InstancedMesh) {
    if (!renderable.boundingSphere) renderable.computeBoundingSphere();
    if (renderable.boundingSphere) {
      target.copy(renderable.boundingSphere).applyMatrix4(matrixWorld);
      return target;
    }
  }
  const geometry = renderable.geometry;
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const sphere = geometry.boundingSphere;
  if (!sphere) return null;
  target.copy(sphere).applyMatrix4(matrixWorld);
  return target;
}

function renderableTriangles(renderable: WorldRenderable): number {
  const base = trianglesOf(renderable.geometry);
  if (renderable instanceof THREE.InstancedMesh) return base * renderable.count;
  return base;
}

/**
 * 手动视锥剔除统计：返回全部对象与相机视锥内对象的 draw call / 三角形统计。
 * 每帧调用成本很低（当前场景约数十个静态/实例对象），也用于单元测试断言。
 */
export function computeFrameStats(
  world: BuiltWorld,
  camera: THREE.PerspectiveCamera,
  gpu: { calls: number; triangles: number } | null = null,
  extras: RenderStatsExtras = {},
): RenderStats {
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  updateTerrainLod(world, camera);
  const projScreen = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
  const frustum = new THREE.Frustum().setFromProjectionMatrix(projScreen);
  const sphere = new THREE.Sphere();

  let visibleRenderables = 0;
  let visibleTriangles = 0;
  let visibleTerrain = 0;
  let visibleStatic = 0;
  let visibleDestructible = 0;
  let visibleInstanced = 0;
  let visibleInstances = 0;
  let visibleInstancedMeshes = 0;
  let visibleChunks = 0;

  for (const renderable of world.renderables) {
    const kind = renderable.userData.kind as string | undefined;
    if (!renderable.visible) continue;

    renderable.updateMatrixWorld(true);
    const out = transformSphere(renderable, renderable.matrixWorld, sphere);
    if (!out || !frustum.intersectsSphere(out)) continue;

    visibleRenderables += 1;
    visibleTriangles += renderableTriangles(renderable);
    if (kind === 'terrain') visibleTerrain += 1;
    else if (kind === 'static') visibleStatic += 1;
    else if (kind === 'destructible') visibleDestructible += 1;
    else if (kind === 'instanced') {
      visibleInstanced += 1;
      visibleInstancedMeshes += 1;
      if (renderable instanceof THREE.InstancedMesh) visibleInstances += renderable.count;
    }
  }

  // chunk 可见性按逻辑 chunk 包围盒（2km 地形按 tile 合并渲染，仍按 256 chunk 统计）。
  const minY = world.package.bounds.min[1];
  const maxY = world.package.bounds.max[1];
  const chunkBox = new THREE.Box3();
  for (const chunk of world.chunks) {
    chunkBox.min.set(chunk.origin[0], minY, chunk.origin[2]);
    chunkBox.max.set(
      chunk.origin[0] + world.package.chunkSize,
      maxY,
      chunk.origin[2] + world.package.chunkSize,
    );
    if (frustum.intersectsBox(chunkBox)) visibleChunks += 1;
  }

  const materials = Array.from(world.materialCache.keys()).sort();
  const totalMeshes = world.renderables.length;
  const entitiesStats = extras.entities ?? {
    characters: 0,
    vehicles: 0,
    instancedMeshes: 0,
    drawCalls: 0,
    triangles: 0,
  };
  const postProcess =
    extras.postProcess && Number.isFinite(extras.postProcess.lastMs)
      ? {
          ms: extras.postProcess.lastMs,
          budgetMs: POST_PROCESS_BUDGET_MS,
          withinBudget: extras.postProcess.lastMs <= POST_PROCESS_BUDGET_MS,
        }
      : null;
  const destructionStats = extras.destruction ?? null;
  const particleStats = extras.particles ?? null;
  const goldenStats = extras.goldenScene ?? null;
  const totalDrawCalls =
    visibleRenderables +
    entitiesStats.drawCalls +
    (destructionStats?.drawCalls ?? 0) +
    (particleStats?.drawCalls ?? 0) +
    (goldenStats?.drawCalls ?? 0);
  const totalVisibleTriangles =
    visibleTriangles +
    entitiesStats.triangles +
    (destructionStats?.triangles ?? 0) +
    (particleStats?.triangles ?? 0) +
    (goldenStats?.triangles ?? 0);
  const withinBudget =
    totalDrawCalls < RENDER_BUDGET.maxDrawCalls &&
    totalVisibleTriangles < RENDER_BUDGET.maxTriangles &&
    (postProcess === null || postProcess.withinBudget);

  return {
    drawCalls: totalDrawCalls,
    triangles: totalVisibleTriangles,
    totalTriangles: world.totals.triangles,
    chunks: { total: world.chunks.length, visible: visibleChunks },
    meshes: {
      total: totalMeshes,
      visible: visibleRenderables,
      terrain: visibleTerrain,
      static: visibleStatic,
      destructible: visibleDestructible,
      instanced: visibleInstanced,
    },
    instances: {
      total: world.renderables.reduce(
        (sum, r) => sum + (r instanceof THREE.InstancedMesh ? r.count : 0),
        0,
      ),
      visible: visibleInstances,
      instancedMeshes: visibleInstancedMeshes,
    },
    materials,
    budget: {
      maxDrawCalls: RENDER_BUDGET.maxDrawCalls,
      maxTriangles: RENDER_BUDGET.maxTriangles,
      withinBudget,
    },
    entities: entitiesStats,
    postProcess,
    quality: extras.quality ?? null,
    gpu,
    destruction: destructionStats,
    particles: particleStats,
    ...(goldenStats ? { goldenScene: goldenStats } : {}),
  };
}

export function emptyRenderStats(): RenderStats {
  return {
    drawCalls: 0,
    triangles: 0,
    totalTriangles: 0,
    chunks: { total: 0, visible: 0 },
    meshes: {
      total: 0,
      visible: 0,
      terrain: 0,
      static: 0,
      destructible: 0,
      instanced: 0,
    },
    instances: { total: 0, visible: 0, instancedMeshes: 0 },
    materials: [],
    budget: {
      maxDrawCalls: RENDER_BUDGET.maxDrawCalls,
      maxTriangles: RENDER_BUDGET.maxTriangles,
      withinBudget: true,
    },
    entities: {
      characters: 0,
      vehicles: 0,
      instancedMeshes: 0,
      drawCalls: 0,
      triangles: 0,
    },
    postProcess: null,
    quality: null,
    gpu: null,
    destruction: null,
    particles: null,
  };
}

/** 调试用：统计每 chunk 静态/可破坏/实例网格数量（供测试与调试面板）。 */
export function summarizeChunks(world: BuiltWorld): Record<
  string,
  { terrain: number; static: number; destructible: number; instanced: number; triangles: number }
> {
  const result: Record<
    string,
    { terrain: number; static: number; destructible: number; instanced: number; triangles: number }
  > = {};
  for (const chunk of world.chunks) {
    result[chunk.id] = {
      terrain: chunk.terrainMesh ? 1 : 0,
      static: chunk.staticMeshes.length,
      destructible: chunk.destructibleMeshes.length,
      instanced: chunk.instancedMeshes.length,
      triangles: chunk.triangleCount,
    };
  }
  return result;
}

/** 供渲染器使用的视角预设描述。 */
export interface CameraPreset {
  id: string;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
  fov?: number;
}
