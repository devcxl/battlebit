import * as THREE from 'three';
import { trianglesOf, type BuiltWorld, type WorldRenderable } from './chunk-builder';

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
  /** WebGLRenderer.info 实际帧统计（无渲染器时为 null）。 */
  gpu: { calls: number; triangles: number } | null;
}

export const RENDER_BUDGET = {
  maxDrawCalls: 400,
  maxTriangles: 600_000,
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
): RenderStats {
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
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
  let totalTerrain = 0;
  let totalStatic = 0;
  let totalDestructible = 0;
  let totalInstanced = 0;

  for (const chunk of world.chunks) {
    let chunkVisible = false;
    for (const renderable of chunk.renderables) {
      const kind = renderable.userData.kind as string | undefined;
      if (kind === 'terrain') totalTerrain += 1;
      else if (kind === 'static') totalStatic += 1;
      else if (kind === 'destructible') totalDestructible += 1;
      else if (kind === 'instanced') totalInstanced += 1;

      renderable.updateMatrixWorld(true);
      const out = transformSphere(renderable, renderable.matrixWorld, sphere);
      if (!out || !frustum.intersectsSphere(out)) continue;

      visibleRenderables += 1;
      chunkVisible = true;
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
    if (chunkVisible) visibleChunks += 1;
  }

  const materials = Array.from(world.materialCache.keys()).sort();
  const totalMeshes = world.renderables.length;
  const withinBudget =
    visibleRenderables < RENDER_BUDGET.maxDrawCalls &&
    visibleTriangles < RENDER_BUDGET.maxTriangles;

  return {
    drawCalls: visibleRenderables,
    triangles: visibleTriangles,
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
    gpu,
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
    gpu: null,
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
