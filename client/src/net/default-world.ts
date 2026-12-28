import defaultCollision from '../../../shared/maps/training-400m/baked/collision.json';
import { CollisionWorld, type CollisionPackage } from './collision';

/** 旧 400m 训练图的烘焙碰撞包（与服务器消费同一份数据，参数化无硬编码尺寸）。 */
export function loadDefaultCollisionWorld(): CollisionWorld {
  return new CollisionWorld(defaultCollision as unknown as CollisionPackage);
}

export function createCollisionWorld(raw: unknown): CollisionWorld {
  return new CollisionWorld(raw as CollisionPackage);
}
