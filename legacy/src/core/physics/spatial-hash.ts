/**
 * 空间哈希（技术方案 §6.2）。
 * cell=2m，400m 地图 → 200×200 grid。
 * 用于加速射线 vs 静态盒、碰撞查询。
 */

import { type AABB, type Vec3, aabbOverlaps } from '../engine/math';

interface BoxEntry {
  id: string;
  aabb: AABB;
  destructible: boolean;
}

export class SpatialHash {
  private cellSize = 2;
  private grid = new Map<number, BoxEntry[]>();
  private boxLookup = new Map<string, BoxEntry>();

  addBox(id: string, aabb: AABB, destructible = false): void {
    const entry: BoxEntry = { id, aabb, destructible };
    this.boxLookup.set(id, entry);
    this.forEachCell(aabb, (key) => {
      if (!this.grid.has(key)) this.grid.set(key, []);
      this.grid.get(key)!.push(entry);
    });
  }

  removeBox(id: string): void {
    this.boxLookup.delete(id);
    for (const [, entries] of this.grid) {
      const idx = entries.findIndex((e) => e.id === id);
      if (idx !== -1) entries.splice(idx, 1);
    }
  }

  /** 返回与给定 AABB 可能相交的盒 id 列表（去重） */
  query(aabb: AABB): string[] {
    const seen = new Set<string>();
    const ids: string[] = [];
    this.forEachCell(aabb, (key) => {
      const entries = this.grid.get(key);
      if (!entries) return;
      for (const e of entries) {
        if (!seen.has(e.id) && aabbOverlaps(aabb, e.aabb)) {
          seen.add(e.id);
          ids.push(e.id);
        }
      }
    });
    return ids;
  }

  /** 返回沿射线方向可能命中的候选盒 id 列表（去重） */
  queryRay(origin: Vec3, dir: Vec3, maxDist: number): string[] {
    const seen = new Set<string>();
    const ids: string[] = [];

    // 扩大的 AABB 包含整段射线
    const t = maxDist;
    const ax = Math.min(origin.x, origin.x + dir.x * t);
    const bx = Math.max(origin.x, origin.x + dir.x * t);
    const ay = Math.min(origin.y, origin.y + dir.y * t);
    const by = Math.max(origin.y, origin.y + dir.y * t);
    const az = Math.min(origin.z, origin.z + dir.z * t);
    const bz = Math.max(origin.z, origin.z + dir.z * t);

    this.forEachCellMinMax(ax, ay, az, bx, by, bz, (key) => {
      const entries = this.grid.get(key);
      if (!entries) return;
      for (const e of entries) {
        if (!seen.has(e.id)) {
          seen.add(e.id);
          ids.push(e.id);
        }
      }
    });
    return ids;
  }

  /** 获取盒条目（O(1) 查找） */
  getBox(id: string): BoxEntry | undefined {
    return this.boxLookup.get(id);
  }

  get boxCount(): number {
    const seen = new Set<string>();
    for (const [, entries] of this.grid) {
      for (const e of entries) seen.add(e.id);
    }
    return seen.size;
  }

  private forEachCell(aabb: AABB, fn: (key: number) => void): void {
    this.forEachCellMinMax(aabb.min.x, aabb.min.y, aabb.min.z, aabb.max.x, aabb.max.y, aabb.max.z, fn);
  }

  private forEachCellMinMax(
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number,
    fn: (key: number) => void,
  ): void {
    const cs = this.cellSize;
    const ix0 = Math.floor((minX + 200) / cs);
    const iy0 = Math.floor((minY + 200) / cs);
    const iz0 = Math.floor((minZ + 200) / cs);
    const ix1 = Math.floor((maxX + 200) / cs);
    const iy1 = Math.floor((maxY + 200) / cs);
    const iz1 = Math.floor((maxZ + 200) / cs);

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          fn(ix * 10000 + iy * 100 + iz);
        }
      }
    }
  }
}
