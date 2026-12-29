import defaultCollision from '../../../shared/maps/training-400m/baked/collision.json';
import { CollisionWorld, type CollisionPackage } from './collision';
import { fetchGzipJson, fetchTerrainHeights } from '../render/compact-data';

/** 旧 400m 训练图的烘焙碰撞包（与服务器消费同一份数据，参数化无硬编码尺寸）。 */
export function loadDefaultCollisionWorld(): CollisionWorld {
  return new CollisionWorld(defaultCollision as unknown as CollisionPackage);
}

export function createCollisionWorld(raw: unknown): CollisionWorld {
  return new CollisionWorld(raw as CollisionPackage);
}

/** 可识别的碰撞地图 id（旧 400m 调试图与 2km 官方图）。 */
export const COLLISION_MAP_IDS = ['training-400m', 'saltline-2km', 'golden-frontline'] as const;

function mapAssetBase(mapId: string): string {
  const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
    ? import.meta.env.BASE_URL
    : '/';
  return `${base.replace(/\/$/, '')}/maps/${mapId}`;
}

/**
 * 从构建期生成的紧凑资产加载碰撞包（collision.meta.json + terrain.bin.gz）。
 * 与服务器消费的 shared/maps/<map>/baked/collision.json 同源；高度场 1mm 量化
 * 重建，足够保持 2km 位置预测一致。
 */
async function fetchCompactCollisionWorld(mapId: string): Promise<CollisionWorld> {
  const base = mapAssetBase(mapId);
  const [rawMeta, heights] = await Promise.all([
    fetchGzipJson(`${base}/collision.meta.json`),
    fetchTerrainHeights(`${base}/terrain.bin.gz`),
  ]);
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    throw new Error(`碰撞包元数据无效: ${mapId}`);
  }
  const meta = rawMeta as Record<string, unknown>;
  const terrain = meta.terrain;
  if (!terrain || typeof terrain !== 'object' || Array.isArray(terrain)) {
    throw new Error(`碰撞包元数据缺少 terrain: ${mapId}`);
  }
  const pkg = {
    ...meta,
    terrain: { ...(terrain as Record<string, unknown>), heights },
  } as unknown as CollisionPackage;
  return new CollisionWorld(pkg);
}

const collisionLoaders: Record<string, () => Promise<CollisionWorld>> = {
  'training-400m': async () => loadDefaultCollisionWorld(),
  'saltline-2km': async () => fetchCompactCollisionWorld('saltline-2km'),
  'golden-frontline': async () => fetchCompactCollisionWorld('golden-frontline'),
};

const collisionCache = new Map<string, Promise<CollisionWorld>>();

/**
 * 按房间地图 id 加载对应的碰撞世界（与服务器同源 collision.json）。
 * saltline-2km 按需加载构建期紧凑资产，避免把 15MB 碰撞包塞进首屏 bundle；
 * 同一地图的解析结果在会话间复用（CollisionWorld 只读）。失败时清除缓存
 * 以便重试。
 */
export function loadCollisionWorldForMap(mapId: string): Promise<CollisionWorld> {
  const loader = collisionLoaders[mapId];
  if (!loader) {
    return Promise.reject(
      new Error(`未知地图碰撞: ${mapId}（可选: ${COLLISION_MAP_IDS.join(', ')}）`),
    );
  }
  let pending = collisionCache.get(mapId);
  if (!pending) {
    pending = loader().catch((err) => {
      collisionCache.delete(mapId);
      throw err;
    });
    collisionCache.set(mapId, pending);
  }
  return pending;
}

/** Test helper: clear cached collision worlds (failure/retry tests). */
export function clearCollisionWorldCacheForTests(): void {
  collisionCache.clear();
}
