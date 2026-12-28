import defaultCollision from '../../../shared/maps/training-400m/baked/collision.json';
import { CollisionWorld, type CollisionPackage } from './collision';

/** 旧 400m 训练图的烘焙碰撞包（与服务器消费同一份数据，参数化无硬编码尺寸）。 */
export function loadDefaultCollisionWorld(): CollisionWorld {
  return new CollisionWorld(defaultCollision as unknown as CollisionPackage);
}

export function createCollisionWorld(raw: unknown): CollisionWorld {
  return new CollisionWorld(raw as CollisionPackage);
}

/** 可识别的碰撞地图 id（旧 400m 调试图与 2km 官方图）。 */
export const COLLISION_MAP_IDS = ['training-400m', 'saltline-2km'] as const;

const collisionLoaders: Record<string, () => Promise<CollisionWorld>> = {
  'training-400m': async () => loadDefaultCollisionWorld(),
  'saltline-2km': async () => {
    const mod = await import('../../../shared/maps/saltline-2km/baked/collision.json?raw');
    return new CollisionWorld(JSON.parse(mod.default) as CollisionPackage);
  },
};

const collisionCache = new Map<string, Promise<CollisionWorld>>();

/**
 * 按房间地图 id 加载对应的烘焙碰撞世界（与服务器同源 collision.json）。
 * saltline-2km 按需动态加载，避免把 15MB 碰撞包塞进首屏 bundle；
 * 同一地图的解析结果在会话间复用（CollisionWorld 只读）。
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
    pending = loader();
    collisionCache.set(mapId, pending);
  }
  return pending;
}
