/**
 * TypeScript port of server/internal/mapcollision: parameterized heightfield,
 * static boxes and axis-separated swept AABB movement with <= maxStep step-up.
 * Nothing here assumes a 400m map; all geometry comes from the collision package.
 */

export type Vec3 = { x: number; y: number; z: number };
type Tuple3 = [number, number, number];

export interface CollisionBox {
  id: string;
  min: Tuple3;
  max: Tuple3;
  destructible?: boolean;
  hp?: number;
  material?: string;
}

export interface CollisionPackage {
  formatVersion: number;
  mapId?: string;
  terrain: {
    size: number;
    resolution: number;
    samplesPerSide: number;
    heights: number[] | Float32Array;
  };
  playableSize?: number;
  staticBoxes: CollisionBox[];
}

export interface MoveResult {
  position: Vec3;
  hitX: boolean;
  hitY: boolean;
  hitZ: boolean;
  steppedUp: boolean;
}

const EPS = 1e-9;

function overlapStrict(aMin: Tuple3, aMax: Tuple3, bMin: Tuple3, bMax: Tuple3): boolean {
  for (let i = 0; i < 3; i++) {
    if (aMax[i] <= bMin[i] + EPS || aMin[i] >= bMax[i] - EPS) return false;
  }
  return true;
}

function boxesOverlapInclusive(box: CollisionBox, min: Tuple3, max: Tuple3): boolean {
  for (let i = 0; i < 3; i++) {
    if (box.min[i] > max[i] || box.max[i] < min[i]) return false;
  }
  return true;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class CollisionWorld {
  readonly package: CollisionPackage;
  readonly size: number;
  readonly resolution: number;
  readonly samples: number;
  readonly playableSize: number;
  private readonly heights: number[] | Float32Array;
  private readonly boxes: CollisionBox[];

  constructor(pkg: CollisionPackage) {
    if (!pkg || pkg.formatVersion !== 1) {
      throw new Error('unsupported collision package formatVersion');
    }
    const { size, resolution, samplesPerSide, heights } = pkg.terrain;
    if (!(size > 0) || !(resolution > 0) || !(samplesPerSide >= 2)) {
      throw new Error('invalid collision terrain dimensions');
    }
    if (heights.length !== samplesPerSide * samplesPerSide) {
      throw new Error('collision heights length mismatch');
    }
    this.package = pkg;
    this.size = size;
    this.resolution = resolution;
    this.samples = samplesPerSide;
    this.heights = heights;
    this.playableSize = pkg.playableSize && pkg.playableSize > 0 ? pkg.playableSize : size;
    this.boxes = pkg.staticBoxes ?? [];
  }

  /** Bilinear terrain height sampling, clamped to map edges (matches Go). */
  heightAt(x: number, z: number): number {
    const n = this.samples;
    const minCoord = -this.size / 2;
    let fx = (x - minCoord) / this.resolution;
    let fz = (z - minCoord) / this.resolution;
    fx = clamp(fx, 0, n - 1);
    fz = clamp(fz, 0, n - 1);
    let ix0 = Math.floor(fx);
    let iz0 = Math.floor(fz);
    if (ix0 >= n - 1) ix0 = n - 2;
    if (iz0 >= n - 1) iz0 = n - 2;
    const tx = fx - ix0;
    const tz = fz - iz0;
    const h00 = this.heights[iz0 * n + ix0];
    const h10 = this.heights[iz0 * n + ix0 + 1];
    const h01 = this.heights[(iz0 + 1) * n + ix0];
    const h11 = this.heights[(iz0 + 1) * n + ix0 + 1];
    const a = h00 + (h10 - h00) * tx;
    const b = h01 + (h11 - h01) * tx;
    return a + (b - a) * tz;
  }

  private terrainMaxFootprint(x: number, z: number, halfWidth: number): number {
    let h = this.heightAt(x, z);
    for (const dx of [-halfWidth, halfWidth]) {
      for (const dz of [-halfWidth, halfWidth]) {
        const v = this.heightAt(x + dx, z + dz);
        if (v > h) h = v;
      }
    }
    return h;
  }

  private queryBoxes(min: Tuple3, max: Tuple3): CollisionBox[] {
    const out: CollisionBox[] = [];
    for (const box of this.boxes) {
      if (boxesOverlapInclusive(box, min, max)) out.push(box);
    }
    return out;
  }

  private overlapsAt(pos: Vec3, halfWidth: number, height: number): boolean {
    const min: Tuple3 = [pos.x - halfWidth, pos.y, pos.z - halfWidth];
    const max: Tuple3 = [pos.x + halfWidth, pos.y + height, pos.z + halfWidth];
    for (const box of this.queryBoxes(min, max)) {
      if (overlapStrict(min, max, box.min, box.max)) return true;
    }
    return false;
  }

  private tryHorizontal(
    pos: Vec3,
    axis: 0 | 2,
    d: number,
    halfWidth: number,
    height: number,
    maxStep: number,
  ): { pos: Vec3; hit: boolean; stepped: boolean } {
    const candidate: Vec3 = { x: pos.x, y: pos.y, z: pos.z };
    if (axis === 0) candidate.x += d;
    else candidate.z += d;
    const baseY = pos.y;
    const ground = this.terrainMaxFootprint(candidate.x, candidate.z, halfWidth);
    let neededY = ground > baseY ? ground : baseY;
    if (neededY > baseY + maxStep + EPS) {
      return { pos, hit: true, stepped: false };
    }
    const minC: Tuple3 = [candidate.x - halfWidth, baseY, candidate.z - halfWidth];
    const maxC: Tuple3 = [candidate.x + halfWidth, baseY + height, candidate.z + halfWidth];
    for (const box of this.queryBoxes(minC, maxC)) {
      if (!overlapStrict(minC, maxC, box.min, box.max)) continue;
      if (box.max[1] > baseY + maxStep + EPS) {
        return { pos, hit: true, stepped: false };
      }
      if (box.max[1] > neededY) neededY = box.max[1];
    }
    if (neededY > baseY + maxStep + EPS) {
      return { pos, hit: true, stepped: false };
    }
    const minN: Tuple3 = [candidate.x - halfWidth, neededY, candidate.z - halfWidth];
    const maxN: Tuple3 = [candidate.x + halfWidth, neededY + height, candidate.z + halfWidth];
    for (const box of this.queryBoxes(minN, maxN)) {
      if (overlapStrict(minN, maxN, box.min, box.max)) {
        return { pos, hit: true, stepped: false };
      }
    }
    candidate.y = neededY;
    return { pos: candidate, hit: false, stepped: neededY > baseY + EPS };
  }

  private tryVertical(
    pos: Vec3,
    dy: number,
    halfWidth: number,
    height: number,
  ): { pos: Vec3; hit: boolean } {
    let candidateY = pos.y + dy;
    const ground = this.terrainMaxFootprint(pos.x, pos.z, halfWidth);
    let hit = false;
    if (candidateY < ground) {
      candidateY = ground;
      hit = true;
    }
    const footMin: Tuple3 = [
      pos.x - halfWidth,
      Math.min(candidateY, pos.y),
      pos.z - halfWidth,
    ];
    const footMax: Tuple3 = [
      pos.x + halfWidth,
      Math.max(candidateY, pos.y) + height,
      pos.z + halfWidth,
    ];
    const aMin: Tuple3 = [pos.x - halfWidth, candidateY, pos.z - halfWidth];
    const aMax: Tuple3 = [pos.x + halfWidth, candidateY + height, pos.z + halfWidth];
    const overlaps: CollisionBox[] = [];
    for (const box of this.queryBoxes(footMin, footMax)) {
      if (overlapStrict(aMin, aMax, box.min, box.max)) overlaps.push(box);
    }
    if (overlaps.length > 0) {
      if (dy < 0) {
        let bestTop = -Infinity;
        for (const box of overlaps) {
          if (box.max[1] <= pos.y + EPS && box.max[1] > bestTop) bestTop = box.max[1];
        }
        if (bestTop > -Infinity) {
          if (bestTop > candidateY) candidateY = bestTop;
          if (this.overlapsAt({ x: pos.x, y: candidateY, z: pos.z }, halfWidth, height)) {
            return { pos, hit: true };
          }
          hit = true;
        } else {
          return { pos, hit: true };
        }
      } else {
        return { pos, hit: true };
      }
    }
    if (candidateY < ground) {
      candidateY = ground;
      hit = true;
    }
    return { pos: { x: pos.x, y: candidateY, z: pos.z }, hit };
  }

  /** Axis-separated swept AABB move (X -> Z -> Y) with substepping and step-up. */
  moveBox(
    pos: Vec3,
    halfWidth: number,
    height: number,
    delta: Vec3,
    maxStep: number,
  ): MoveResult {
    const res: MoveResult = {
      position: { x: pos.x, y: pos.y, z: pos.z },
      hitX: false,
      hitY: false,
      hitZ: false,
      steppedUp: false,
    };
    if (halfWidth <= 0 || height <= 0) return res;
    if (maxStep < 0) maxStep = 0;
    const total = Math.sqrt(delta.x * delta.x + delta.y * delta.y + delta.z * delta.z);
    if (total === 0 || Number.isNaN(total) || !Number.isFinite(total)) return res;
    const safeStep = Math.max(halfWidth * 0.8, 0.05);
    const substeps = Math.max(1, Math.ceil(total / safeStep));
    const sdx = delta.x / substeps;
    const sdy = delta.y / substeps;
    const sdz = delta.z / substeps;
    for (let i = 0; i < substeps; i++) {
      if (sdx !== 0) {
        const r = this.tryHorizontal(res.position, 0, sdx, halfWidth, height, maxStep);
        res.position = r.pos;
        res.hitX = res.hitX || r.hit;
        res.steppedUp = res.steppedUp || r.stepped;
      }
      if (sdz !== 0) {
        const r = this.tryHorizontal(res.position, 2, sdz, halfWidth, height, maxStep);
        res.position = r.pos;
        res.hitZ = res.hitZ || r.hit;
        res.steppedUp = res.steppedUp || r.stepped;
      }
      if (sdy !== 0) {
        const r = this.tryVertical(res.position, sdy, halfWidth, height);
        res.position = r.pos;
        res.hitY = res.hitY || r.hit;
      }
    }
    return res;
  }
}
