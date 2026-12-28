import type {
  Box3Tuple,
  ChunkInstance,
  PrefabDef,
  PrefabPartDef,
  RenderPackage,
  Vec3Tuple,
} from '../render/world-package';

export interface SourceInstanceOrder {
  id: string;
  prefab: string;
}

export interface MapSourceOrder {
  mapId: string;
  instances: SourceInstanceOrder[];
}

export interface DestructionInstanceMeta {
  id: string;
  prefabId: string;
  position: Vec3Tuple;
  yawDeg: number;
  /** 所有可碰撞部件的初始世界 AABB（与服务端 destruction 实例包围盒一致）。 */
  min: Vec3Tuple;
  max: Vec3Tuple;
  partIndices: number[];
}

export interface DestructionPartMeta {
  /** 服务端稳定部件索引（碰撞包 staticBoxes 顺序，也是破坏位图索引）。 */
  index: number;
  id: string;
  instanceId: string;
  prefabId: string;
  partId: string;
  material: string;
  min: Vec3Tuple;
  max: Vec3Tuple;
  localBox: Box3Tuple;
  position: Vec3Tuple;
  yawDeg: number;
  destructible: boolean;
  hp: number;
  critical: boolean;
  weight: number;
  damageMultiplier: number;
  debrisShape: string;
  /** 预破碎碎块局部盒（相对实例原点 / yaw）。 */
  debris: Box3Tuple[];
}

export interface DestructionMapData {
  parts: DestructionPartMeta[];
  partById: Map<string, DestructionPartMeta>;
  instances: Map<string, DestructionInstanceMeta>;
  /** 服务端索引是否来自 source 实例顺序（true 时与 DestructionState 位图完全对齐）。 */
  indexAligned: boolean;
}

function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

/** 与 server/internal/mapbake.worldBox 一致：Y 轴旋转 + 局部盒展开 + 1e-6 舍入。 */
export function worldBox(
  position: Vec3Tuple,
  yawDeg: number,
  local: Box3Tuple,
): { min: Vec3Tuple; max: Vec3Tuple } {
  if (!yawDeg) {
    return {
      min: [
        round6(position[0] + local.min[0]),
        round6(position[1] + local.min[1]),
        round6(position[2] + local.min[2]),
      ],
      max: [
        round6(position[0] + local.max[0]),
        round6(position[1] + local.max[1]),
        round6(position[2] + local.max[2]),
      ],
    };
  }
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const min: Vec3Tuple = [Infinity, Infinity, Infinity];
  const max: Vec3Tuple = [-Infinity, -Infinity, -Infinity];
  for (const x of [local.min[0], local.max[0]]) {
    for (const y of [local.min[1], local.max[1]]) {
      for (const z of [local.min[2], local.max[2]]) {
        const wx = round6(x * c - z * s + position[0]);
        const wy = round6(y + position[1]);
        const wz = round6(x * s + z * c + position[2]);
        if (wx < min[0]) min[0] = wx;
        if (wy < min[1]) min[1] = wy;
        if (wz < min[2]) min[2] = wz;
        if (wx > max[0]) max[0] = wx;
        if (wy > max[1]) max[1] = wy;
        if (wz > max[2]) max[2] = wz;
      }
    }
  }
  return { min, max };
}

function collectRenderInstances(pkg: RenderPackage): Map<string, ChunkInstance> {
  const byId = new Map<string, ChunkInstance>();
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      if (!byId.has(inst.id)) byId.set(inst.id, inst);
    }
  }
  return byId;
}

/**
 * 无 source 顺序时的兜底实例顺序（chunk 遍历去重）。
 * 仅用于调试/测试包；正式地图由 App 传入 source.json 的实例顺序以保证位图一致。
 */
function fallbackSourceOrder(pkg: RenderPackage): SourceInstanceOrder[] {
  const seen = new Set<string>();
  const order: SourceInstanceOrder[] = [];
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      if (seen.has(inst.id)) continue;
      seen.add(inst.id);
      order.push({ id: inst.id, prefab: inst.prefabId });
    }
  }
  return order;
}

/**
 * 从渲染包 + 源实例顺序构建破坏部件索引表。
 * 服务端 collision.staticBoxes 顺序 = source.instances 顺序 × prefab.parts 顺序
 * （仅 collidable 部件），这里按同一规则生成稳定索引。
 */
export function buildDestructionMapData(
  pkg: RenderPackage,
  sourceOrder?: MapSourceOrder | SourceInstanceOrder[] | null,
): DestructionMapData {
  const prefabById = new Map<string, PrefabDef>();
  for (const prefab of pkg.prefabs) prefabById.set(prefab.id, prefab);
  const renderInstances = collectRenderInstances(pkg);

  let order: SourceInstanceOrder[];
  let indexAligned = false;
  if (Array.isArray(sourceOrder)) {
    order = sourceOrder;
    indexAligned = true;
  } else if (sourceOrder && Array.isArray(sourceOrder.instances)) {
    order = sourceOrder.instances;
    indexAligned = true;
  } else {
    order = fallbackSourceOrder(pkg);
  }

  const parts: DestructionPartMeta[] = [];
  const partById = new Map<string, DestructionPartMeta>();
  const instances = new Map<string, DestructionInstanceMeta>();

  for (const sourceInst of order) {
    const inst = renderInstances.get(sourceInst.id);
    const prefab = prefabById.get(sourceInst.prefab);
    if (!inst || !prefab) continue;
    const yawDeg = inst.yawDeg ?? 0;
    let instanceMeta = instances.get(inst.id);
    if (!instanceMeta) {
      instanceMeta = {
        id: inst.id,
        prefabId: prefab.id,
        position: inst.position,
        yawDeg,
        min: [Infinity, Infinity, Infinity],
        max: [-Infinity, -Infinity, -Infinity],
        partIndices: [],
      };
      instances.set(inst.id, instanceMeta);
    }
    for (const part of prefab.parts) {
      if (part.collidable === false) continue;
      const wb = worldBox(inst.position, yawDeg, part.localBox);
      const index = parts.length;
      const meta: DestructionPartMeta = {
        index,
        id: `${inst.id}/${part.id}`,
        instanceId: inst.id,
        prefabId: prefab.id,
        partId: part.id,
        material: part.material,
        min: wb.min,
        max: wb.max,
        localBox: part.localBox,
        position: inst.position,
        yawDeg,
        destructible: part.destructible,
        hp: part.hp ?? 0,
        critical: part.critical === true,
        weight: part.weight ?? 1,
        damageMultiplier: part.damageMultiplier ?? 1,
        debrisShape: part.debrisShape ?? (part.debris && part.debris.length > 0 ? 'box' : ''),
        debris: part.debris ?? [],
      };
      parts.push(meta);
      partById.set(meta.id, meta);
      instanceMeta.partIndices.push(index);
      for (let k = 0; k < 3; k += 1) {
        if (wb.min[k] < instanceMeta.min[k]) instanceMeta.min[k] = wb.min[k];
        if (wb.max[k] > instanceMeta.max[k]) instanceMeta.max[k] = wb.max[k];
      }
    }
  }

  // 无 source 顺序兜底时，补充渲染包中存在但顺序列表未覆盖的实例。
  if (!indexAligned) {
    for (const [id, inst] of renderInstances) {
      if (instances.has(id)) continue;
      const prefab = prefabById.get(inst.prefabId);
      if (!prefab) continue;
      const yawDeg = inst.yawDeg ?? 0;
      const instanceMeta: DestructionInstanceMeta = {
        id,
        prefabId: prefab.id,
        position: inst.position,
        yawDeg,
        min: [Infinity, Infinity, Infinity],
        max: [-Infinity, -Infinity, -Infinity],
        partIndices: [],
      };
      instances.set(id, instanceMeta);
      for (const part of prefab.parts) {
        if (part.collidable === false) continue;
        const wb = worldBox(inst.position, yawDeg, part.localBox);
        const meta: DestructionPartMeta = {
          index: parts.length,
          id: `${id}/${part.id}`,
          instanceId: id,
          prefabId: prefab.id,
          partId: part.id,
          material: part.material,
          min: wb.min,
          max: wb.max,
          localBox: part.localBox,
          position: inst.position,
          yawDeg,
          destructible: part.destructible,
          hp: part.hp ?? 0,
          critical: part.critical === true,
          weight: part.weight ?? 1,
          damageMultiplier: part.damageMultiplier ?? 1,
          debrisShape: part.debrisShape ?? (part.debris && part.debris.length > 0 ? 'box' : ''),
          debris: part.debris ?? [],
        };
        parts.push(meta);
        partById.set(meta.id, meta);
        instanceMeta.partIndices.push(meta.index);
        for (let k = 0; k < 3; k += 1) {
          if (wb.min[k] < instanceMeta.min[k]) instanceMeta.min[k] = wb.min[k];
          if (wb.max[k] > instanceMeta.max[k]) instanceMeta.max[k] = wb.max[k];
        }
      }
    }
  }

  for (const inst of instances.values()) {
    if (!Number.isFinite(inst.min[0]) || !Number.isFinite(inst.max[0])) {
      inst.min = [0, 0, 0];
      inst.max = [0, 0, 0];
    }
  }

  return { parts, partById, instances, indexAligned };
}

/** 取渲染包内最深损坏元数据对应的预制件部件定义。 */
export function findPrefabPart(
  pkg: RenderPackage,
  prefabId: string,
  partId: string,
): PrefabPartDef | undefined {
  const prefab = pkg.prefabs.find((p) => p.id === prefabId);
  return prefab?.parts.find((p) => p.id === partId);
}
