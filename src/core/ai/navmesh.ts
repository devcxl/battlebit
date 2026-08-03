/**
 * NavMesh 导航网格（技术方案 §7.3、ADR-3）。
 * 1m 网格体素化 + BFS flood fill + A* + 路径抽稀/视线捷径。
 */

import { type Vec3, type AABB, vec3 } from '../engine/math';

const CELL_SIZE = 1;
const MAP_SIZE = 400;

export class NavMesh {
  private gridSize: number;
  private walkable: Uint8Array;   // 0=walkable, 1=blocked
  private reachable: Uint8Array;  // 0=unreachable, 1=reachable

  constructor() {
    this.gridSize = Math.ceil(MAP_SIZE / CELL_SIZE) + 1;
    const len = this.gridSize * this.gridSize;
    this.walkable = new Uint8Array(len);
    this.reachable = new Uint8Array(len);
  }

  /** 从盒体列表构建 walkable 位图 */
  build(boxes: { aabb: AABB }[]): void {
    for (let i = 0; i < this.walkable.length; i++) this.walkable[i] = 0;

    for (let z = 0; z < this.gridSize; z++) {
      for (let x = 0; x < this.gridSize; x++) {
        const cx = this.toWorldX(x);
        const cz = this.toWorldZ(z);

        // 检查该 cell 区域是否与任何盒体重叠
        let blocked = false;
        const halfCell = CELL_SIZE / 2;
        for (const box of boxes) {
          if (box.aabb.min.x - halfCell <= cx && cx <= box.aabb.max.x + halfCell &&
              box.aabb.min.z - halfCell <= cz && cz <= box.aabb.max.z + halfCell &&
              box.aabb.min.y <= 1 && box.aabb.max.y >= 1) {
            blocked = true;
            break;
          }
        }
        if (blocked) this.walkable[this.idx(x, z)] = 1;
      }
    }
  }

  /** BFS flood fill 从出生点标记可达区 */
  floodFill(spawnPoints: Vec3[]): void {
    this.reachable.fill(0);
    const queue: [number, number][] = [];

    for (const sp of spawnPoints) {
      const sx = this.toGridX(sp.x);
      const sz = this.toGridZ(sp.z);
      if (this.walkable[this.idx(sx, sz)] === 0) {
        this.reachable[this.idx(sx, sz)] = 1;
        queue.push([sx, sz]);
      }
    }

    let head = 0;
    while (head < queue.length) {
      const [cx, cz] = queue[head++];
      for (const [dx, dz] of NEIGHBORS) {
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 0 || nx >= this.gridSize || nz < 0 || nz >= this.gridSize) continue;
        const i = this.idx(nx, nz);
        if (this.walkable[i] === 0 && this.reachable[i] === 0) {
          this.reachable[i] = 1;
          queue.push([nx, nz]);
        }
      }
    }
  }

  /** 设置某格 walkable 状态（T8 破坏掩体后调用） */
  setCellWalkable(worldX: number, worldZ: number, blocked: boolean): void {
    const gx = this.toGridX(worldX);
    const gz = this.toGridZ(worldZ);
    if (gx < 0 || gx >= this.gridSize || gz < 0 || gz >= this.gridSize) return;
    this.walkable[this.idx(gx, gz)] = blocked ? 1 : 0;
  }

  /** 清除一个已破坏盒体覆盖的全部网格，并重新计算出生点可达区。 */
  clearBlockedBox(box: AABB, spawnPoints: Vec3[]): void {
    const minX = this.toGridX(box.min.x - CELL_SIZE / 2);
    const maxX = this.toGridX(box.max.x + CELL_SIZE / 2);
    const minZ = this.toGridZ(box.min.z - CELL_SIZE / 2);
    const maxZ = this.toGridZ(box.max.z + CELL_SIZE / 2);
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        if (x < 0 || x >= this.gridSize || z < 0 || z >= this.gridSize) continue;
        this.walkable[this.idx(x, z)] = 0;
      }
    }
    this.floodFill(spawnPoints);
  }

  /** 网格是否可通行 */
  isCellWalkable(gx: number, gz: number): boolean {
    if (gx < 0 || gx >= this.gridSize || gz < 0 || gz >= this.gridSize) return false;
    const i = this.idx(gx, gz);
    return this.walkable[i] === 0 && this.reachable[i] === 1;
  }

  /** A* 寻路，返回世界坐标折点序列 */
  findPath(fromWorld: Vec3, toWorld: Vec3): Vec3[] {
    const sx = this.toGridX(fromWorld.x);
    const sz = this.toGridZ(fromWorld.z);
    const ex = this.toGridX(toWorld.x);
    const ez = this.toGridZ(toWorld.z);

    if (!this.isCellWalkable(sx, sz) || !this.isCellWalkable(ex, ez)) return [];

    if (sx === ex && sz === ez) return [vec3(fromWorld.x, 0, fromWorld.z)];

    // A*
    const gScore = new Float32Array(this.walkable.length).fill(Infinity);
    const fScore = new Float32Array(this.walkable.length).fill(Infinity);
    const cameFrom = new Int32Array(this.walkable.length).fill(-1);
    // openSet: simple array-based priority queue (small enough for 160k cells)
    const gs = this.gridSize;

    const sIdx = this.idx(sx, sz);
    const eIdx = this.idx(ex, ez);
    gScore[sIdx] = 0;
    fScore[sIdx] = octileDist(sx, sz, ex, ez);

    // Track visited state to avoid duplicates in open set
    const inOpen = new Uint8Array(this.walkable.length);
    
    const open: number[] = [sIdx];
    inOpen[sIdx] = 1;

    while (open.length > 0) {
      // 取 fScore 最小的节点
      let bestI = 0;
      let bestF = fScore[open[0]];
      for (let i = 1; i < open.length; i++) {
        if (fScore[open[i]] < bestF) { bestF = fScore[open[i]]; bestI = i; }
      }
      const current = open[bestI];
      open[bestI] = open[open.length - 1];
      open.pop();
      inOpen[current] = 0;

      if (current === eIdx) {
        return this.reconstructPath(cameFrom, current);
      }

      const cx = current % gs;
      const cz = Math.floor(current / gs);

      for (let ni = 0; ni < 8; ni++) {
        const nx = cx + NEIGHBORS[ni][0];
        const nz = cz + NEIGHBORS[ni][1];
        if (nx < 0 || nx >= gs || nz < 0 || nz >= gs) continue;
        const nIdx = this.idx(nx, nz);
        if (!this.isCellWalkable(nx, nz)) continue;

        // 对角穿越缝隙防护
        if (ni >= 4) {
          const dx = NEIGHBORS[ni][0];
          const dz = NEIGHBORS[ni][1];
          if (!this.isCellWalkable(cx + dx, cz) || !this.isCellWalkable(cx, cz + dz)) continue;
        }

        const cost = ni < 4 ? 1 : 1.414;
        const tentative = gScore[current] + cost;

        if (tentative < gScore[nIdx]) {
          gScore[nIdx] = tentative;
          fScore[nIdx] = tentative + octileDist(nx, nz, ex, ez);
          cameFrom[nIdx] = current;
          if (!inOpen[nIdx]) {
            open.push(nIdx);
            inOpen[nIdx] = 1;
          }
        }
      }
    }

    return []; // 不可达
  }

  /** 路径抽稀：移除共线点 + 视线捷径 */
  smoothPath(raw: Vec3[]): Vec3[] {
    if (raw.length <= 2) return raw;

    // 视线捷径：从最后一个点往前检查哪个点可以直接走到
    const result: Vec3[] = [raw[0]];
    let current = 0;

    while (current < raw.length - 1) {
      let furthest = current + 1;
      for (let j = raw.length - 1; j > current; j--) {
        if (this.hasLineOfSight(raw[current], raw[j])) {
          furthest = j;
          break;
        }
      }
      result.push(raw[furthest]);
      current = furthest;
    }

    return result;
  }

  private hasLineOfSight(a: Vec3, b: Vec3): boolean {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.5) return true; // 相邻格直接通过

    const steps = Math.ceil(dist / 0.5);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = a.x + dx * t;
      const z = a.z + dz * t;
      const gx = this.toGridX(x);
      const gz = this.toGridZ(z);
      if (this.walkable[this.idx(gx, gz)] === 1) return false;
    }
    return true;
  }

  private reconstructPath(cameFrom: Int32Array, endIdx: number): Vec3[] {
    const path: Vec3[] = [];
    let curr = endIdx;
    while (curr !== -1) {
      const cx = curr % this.gridSize;
      const cz = Math.floor(curr / this.gridSize);
      path.unshift(vec3(this.toWorldX(cx), 0, this.toWorldZ(cz)));
      curr = cameFrom[curr];
    }
    return path;
  }

  private toGridX(wx: number): number {
    return Math.floor((wx + MAP_SIZE / 2) / CELL_SIZE);
  }
  private toGridZ(wz: number): number {
    return Math.floor((wz + MAP_SIZE / 2) / CELL_SIZE);
  }
  private toWorldX(gx: number): number {
    return gx * CELL_SIZE - MAP_SIZE / 2 + CELL_SIZE / 2;
  }
  private toWorldZ(gz: number): number {
    return gz * CELL_SIZE - MAP_SIZE / 2 + CELL_SIZE / 2;
  }
  private idx(x: number, z: number): number {
    return z * this.gridSize + x;
  }
}

/** 8 邻域：上下左右 + 四个对角 */
const NEIGHBORS: [number, number][] = [
  [0, -1], [0, 1], [-1, 0], [1, 0],  // 正交
  [-1, -1], [-1, 1], [1, -1], [1, 1], // 对角
];

/** Octile 启发式距离（允许对角移动的网格上的准确启发值） */
function octileDist(x1: number, z1: number, x2: number, z2: number): number {
  const dx = Math.abs(x1 - x2);
  const dz = Math.abs(z1 - z2);
  return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
}
