import * as THREE from 'three';
import { hexToLinearRgb } from './golden-tint';
import { sampleHeight, type RenderPackage } from './world-package';

/**
 * Procedural battlefield dressing for golden-frontline (merged meshes, zero
 * external asset bytes, works on every quality tier):
 * - craters, rubble, sandbag reinforcement, barbed wire, tank traps, utility
 *   poles + sagging wires, fuel drums, pallets, wrecked vehicles, burning
 *   hulks, antenna masts;
 * - procedural pines/bushes/scrub inside and around the playable area;
 * - outer-ring village silhouettes, silos, water tower and tree lines so the
 *   1024m terrain reads as a war-torn valley instead of an empty green plain;
 * - road surface skid marks / oil stains / cracks / crater scars.
 *
 * All geometry is purely visual and deliberately placed flush against
 * existing prefab footprints, shoulders and the outer ring so it never
 * introduces fake collision cover in player/bot lanes.
 */

type Rgb = [number, number, number];

interface Acc {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
}

export interface GoldenBattlefieldStats {
  boxes: number;
  triangles: number;
  craters: number;
  trees: number;
  poles: number;
  wrecks: number;
  farBuildings: number;
  bushes: number;
  sandbagClusters: number;
}

export interface GoldenBattlefield {
  group: THREE.Group;
  stats: GoldenBattlefieldStats;
  dispose(): void;
}

interface PrefabBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function newAcc(): Acc {
  return { positions: [], normals: [], colors: [], indices: [] };
}

function rgb(hex: number): Rgb {
  return hexToLinearRgb(hex);
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function scaleRgb(a: Rgb, f: number): Rgb {
  return [Math.min(1.8, a[0] * f), Math.min(1.8, a[1] * f), Math.min(1.8, a[2] * f)];
}

function patchJitterLocal(col: Rgb, ix: number, iz: number, seed = 0): Rgb {
  const h = (Math.imul(ix + 17, 374761393) ^ Math.imul(iz + 31, 668265263) ^ Math.imul(seed + 7, 1274126177)) >>> 0;
  const f = 0.84 + ((h >>> 8) & 0xff) / 255 * 0.34;
  return [col[0] * f, col[1] * f, col[2] * f];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _local = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

function pushTri(
  acc: Acc,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  color: Rgb,
): void {
  _v0.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  _v1.set(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
  _v2.crossVectors(_v0, _v1).normalize();
  const base = acc.positions.length / 3;
  for (const p of [p0, p1, p2]) {
    acc.positions.push(p[0], p[1], p[2]);
    acc.normals.push(_v2.x, _v2.y, _v2.z);
    acc.colors.push(color[0], color[1], color[2]);
  }
  acc.indices.push(base, base + 1, base + 2);
}

function pushQuad(
  acc: Acc,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  color: Rgb,
): void {
  pushTri(acc, p0, p1, p2, color);
  pushTri(acc, p0, p2, p3, color);
}

/** Oriented box in world space (yaw + optional pitch/roll), per-face color. */
function addBox(
  acc: Acc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  color: Rgb,
  ry = 0,
  rx = 0,
  rz = 0,
  counter?: { boxes: number },
): void {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  _pos.set(cx, cy, cz);
  _local.compose(_pos, _q, _one);
  addBoxMat(acc, _local, sx, sy, sz, color, counter);
}

function addBoxMat(
  acc: Acc,
  m: THREE.Matrix4,
  sx: number,
  sy: number,
  sz: number,
  color: Rgb,
  counter?: { boxes: number },
): void {
  const c0 = _v0.setFromMatrixColumn(m, 0).multiplyScalar(sx / 2);
  const c1 = _v1.setFromMatrixColumn(m, 1).multiplyScalar(sy / 2);
  const c2 = _v2.setFromMatrixColumn(m, 2).multiplyScalar(sz / 2);
  const ax: [number, number, number] = [c0.x, c0.y, c0.z];
  const ay: [number, number, number] = [c1.x, c1.y, c1.z];
  const az: [number, number, number] = [c2.x, c2.y, c2.z];
  const o = new THREE.Vector3().setFromMatrixPosition(m);
  const corner = (x: number, y: number, z: number): [number, number, number] => [
    o.x + ax[0] * x + ay[0] * y + az[0] * z,
    o.y + ax[1] * x + ay[1] * y + az[1] * z,
    o.z + ax[2] * x + ay[2] * y + az[2] * z,
  ];
  // Six faces (all are parallelograms; per-face flat normal via pushQuad).
  pushQuad(acc, corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1), color); // +Z
  pushQuad(acc, corner(1, -1, -1), corner(-1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1), color); // -Z
  pushQuad(acc, corner(1, -1, 1), corner(1, -1, -1), corner(1, 1, -1), corner(1, 1, 1), color); // +X
  pushQuad(acc, corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, 1), corner(-1, 1, -1), color); // -X
  pushQuad(acc, corner(-1, 1, 1), corner(1, 1, 1), corner(1, 1, -1), corner(-1, 1, -1), color); // +Y
  pushQuad(acc, corner(-1, -1, -1), corner(1, -1, -1), corner(1, -1, 1), corner(-1, -1, 1), color); // -Y
  if (counter) counter.boxes += 1;
}

/** Thin beam between two world points (poles, wires, wires braces, tank traps). */
function addBeamWorld(
  acc: Acc,
  from: [number, number, number],
  to: [number, number, number],
  width: number,
  height: number,
  color: Rgb,
  counter?: { boxes: number },
): void {
  const dir = new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const len = dir.length();
  if (len < 1e-4) return;
  dir.multiplyScalar(1 / len);
  const up = new THREE.Vector3(0, 1, 0);
  if (Math.abs(dir.dot(up)) > 0.98) up.set(1, 0, 0);
  const side = new THREE.Vector3().crossVectors(dir, up).normalize();
  const vert = new THREE.Vector3().crossVectors(side, dir).normalize();
  const m = new THREE.Matrix4().makeBasis(side, vert, dir);
  m.setPosition((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2);
  addBoxMat(acc, m, width, height, len, color, counter);
}

/** N-sided prism/cylinder (barrels, poles, silo, wheels). */
function addCylinder(
  acc: Acc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  sides: number,
  color: Rgb,
  counter?: { boxes: number },
  topColor: Rgb = color,
): void {
  const ring: Array<[number, number]> = [];
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2;
    ring.push([cx + Math.cos(a) * radius, cz + Math.sin(a) * radius]);
  }
  for (let i = 0; i < sides; i += 1) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % sides];
    pushQuad(
      acc,
      [p0[0], y0, p0[1]],
      [p0[0], y0 + height, p0[1]],
      [p1[0], y0 + height, p1[1]],
      [p1[0], y0, p1[1]],
      color,
    );
    // Top cap fan (avoid degenerate zero-area triangles only visible from above).
    pushTri(acc, [cx, y0 + height, cz], [p1[0], y0 + height, p1[1]], [p0[0], y0 + height, p0[1]], topColor);
  }
  if (counter) counter.boxes += 1;
}

/** Low-poly rounded crown blob (5-sided, flattened, darker underside). */
function addBlob(
  acc: Acc,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  color: Rgb,
  ryaw = 0,
  counter?: { boxes: number },
): void {
  const c = Math.cos(ryaw);
  const s = Math.sin(ryaw);
  const tx = (x: number, z: number): [number, number] => [cx + x * c + z * s, cz + x * s - z * c];
  const sides = 5;
  const ring: Array<[number, number]> = [];
  const topRing: Array<[number, number]> = [];
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2 + 0.35 + (i % 2) * 0.12;
    ring.push(tx(Math.cos(a) * rx, Math.sin(a) * rz));
    topRing.push(tx(Math.cos(a) * rx * 0.55, Math.sin(a) * rz * 0.55));
  }
  const top: [number, number, number] = [cx, cy + ry, cz];
  const bottom: [number, number, number] = [cx, cy - ry * 0.45, cz];
  const shade = scaleRgb(color, 0.7);
  for (let i = 0; i < sides; i += 1) {
    const j = (i + 1) % sides;
    const a0 = ring[i];
    const a1 = ring[j];
    const t0 = topRing[i];
    const t1 = topRing[j];
    pushTri(acc, [a0[0], cy, a0[1]], [a1[0], cy, a1[1]], bottom, shade);
    pushQuad(
      acc,
      [a0[0], cy, a0[1]],
      [a1[0], cy, a1[1]],
      [t1[0], cy + ry * 0.82, t1[1]],
      [t0[0], cy + ry * 0.82, t0[1]],
      color,
    );
    pushTri(acc, [t0[0], cy + ry * 0.82, t0[1]], [t1[0], cy + ry * 0.82, t1[1]], top, scaleRgb(color, 1.08));
  }
  if (counter) counter.boxes += 1;
}

// ---------------------------------------------------------------------------

function collectPrefabBoxes(pkg: RenderPackage): PrefabBox[] {
  const boxes: PrefabBox[] = [];
  const seen = new Set<string>();
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      if (seen.has(inst.id)) continue;
      seen.add(inst.id);
      const b = inst.bounds;
      if (!b) continue;
      boxes.push({ minX: b.min[0], maxX: b.max[0], minZ: b.min[2], maxZ: b.max[2] });
    }
  }
  return boxes;
}

interface InstanceView {
  id: string;
  prefabId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

function collectInstances(pkg: RenderPackage): InstanceView[] {
  const out: InstanceView[] = [];
  const seen = new Set<string>();
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      if (seen.has(inst.id)) continue;
      seen.add(inst.id);
      out.push({
        id: inst.id,
        prefabId: inst.prefabId,
        x: inst.position[0],
        y: inst.position[1],
        z: inst.position[2],
        yaw: ((inst.yawDeg ?? 0) * Math.PI) / 180,
      });
    }
  }
  return out;
}

function buildBuffers(accs: Record<string, Acc>): { group: THREE.Group; disposables: Array<THREE.BufferGeometry | THREE.Material> } {
  const group = new THREE.Group();
  group.name = 'golden:battlefield';
  const disposables: Array<THREE.BufferGeometry | THREE.Material> = [];
  const build = (name: string, acc: Acc, material: THREE.Material, castShadow: boolean, receiveShadow: boolean): void => {
    if (acc.indices.length === 0) {
      material.dispose();
      return;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
    geometry.setIndex(acc.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `golden:battlefield:${name}`;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    disposables.push(geometry, material);
  };
  build(
    'matte',
    accs.matte,
    new THREE.MeshStandardMaterial({
      name: 'golden:battlefield-matte',
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
    }),
    true,
    true,
  );
  build(
    'metal',
    accs.metal,
    new THREE.MeshStandardMaterial({
      name: 'golden:battlefield-metal',
      vertexColors: true,
      roughness: 0.52,
      metalness: 0.42,
    }),
    true,
    true,
  );
  build(
    'foliage',
    accs.foliage,
    new THREE.MeshStandardMaterial({
      name: 'golden:battlefield-foliage',
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
    true,
    true,
  );
  build(
    'decal',
    accs.decal,
    new THREE.MeshStandardMaterial({
      name: 'golden:battlefield-decal',
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -7,
      polygonOffsetUnits: -7,
    }),
    false,
    true,
  );
  build(
    'emissive',
    accs.emissive,
    new THREE.MeshBasicMaterial({
      name: 'golden:battlefield-emissive',
      vertexColors: true,
      toneMapped: true,
      fog: true,
    }),
    false,
    false,
  );
  return { group, disposables };
}

/** Build merged procedural battlefield dressing for golden-frontline. */
export function buildGoldenBattlefield(pkg: RenderPackage): GoldenBattlefield {
  const accs: Record<string, Acc> = {
    matte: newAcc(),
    metal: newAcc(),
    foliage: newAcc(),
    decal: newAcc(),
    emissive: newAcc(),
  };
  const { matte, metal, foliage, decal, emissive } = accs;
  const counter = { boxes: 0 };
  const stats: GoldenBattlefieldStats = {
    boxes: 0,
    triangles: 0,
    craters: 0,
    trees: 0,
    poles: 0,
    wrecks: 0,
    farBuildings: 0,
    bushes: 0,
    sandbagClusters: 0,
  };
  const ground = (x: number, z: number): number => sampleHeight(pkg.terrain, x, z);
  const instances = collectInstances(pkg);
  const prefabBoxes = collectPrefabBoxes(pkg);
  const inPrefab = (x: number, z: number, margin = 1.5): boolean =>
    prefabBoxes.some((b) => x >= b.minX - margin && x <= b.maxX + margin && z >= b.minZ - margin && z <= b.maxZ + margin);
  const inSpawn = (x: number, z: number, margin = 8): boolean =>
    pkg.spawnZones.some((zone) => {
      const minX = Math.min(zone.min[0], zone.max[0]) - margin;
      const maxX = Math.max(zone.min[0], zone.max[0]) + margin;
      const minZ = Math.min(zone.min[2], zone.max[2]) - margin;
      const maxZ = Math.max(zone.min[2], zone.max[2]) + margin;
      return x >= minX && x <= maxX && z >= minZ && z <= maxZ;
    });
  // -------------------------------------------------------------------------
  // 1. Sandbag reinforcement flush against existing bunker/house corners
  // -------------------------------------------------------------------------
  const sandColors = [rgb(0xb8a57c), rgb(0xa79670), rgb(0xc4b28a), rgb(0x9b8c68), rgb(0x8f8a6c)];
  const localToWorld = (x: number, z: number, lx: number, lz: number, yaw: number): [number, number] => [
    x + lx * Math.cos(yaw) + lz * Math.sin(yaw),
    z - lx * Math.sin(yaw) + lz * Math.cos(yaw),
  ];
  const addSandbagWall = (
    cx: number,
    cz: number,
    yaw: number,
    bags: number,
    rows: number,
    seed: number,
  ): void => {
    const rand = mulberry32(seed);
    let y0 = ground(cx, cz);
    const bagW = 0.62;
    const bagH = 0.24;
    const bagD = 0.36;
    for (let r = 0; r < rows; r += 1) {
      const offset = r % 2 === 0 ? 0 : bagW * 0.5;
      for (let i = 0; i < bags - (r % 2); i += 1) {
        const lx = (i - (bags - 1) / 2) * bagW + offset;
        const jitter = (rand() - 0.5) * 0.1;
        const [wx, wz] = localToWorld(cx, cz, lx, jitter, yaw);
        const gy = Math.max(y0, ground(wx, wz));
        addBox(
          matte,
          wx,
          gy + bagH * 0.5 + r * bagH * 0.92,
          wz,
          bagW * 0.96,
          bagH,
          bagD * (0.9 + rand() * 0.2),
          sandColors[Math.floor(rand() * sandColors.length)],
          yaw + (rand() - 0.5) * 0.18,
          (rand() - 0.5) * 0.08,
          (rand() - 0.5) * 0.06,
          counter,
        );
      }
    }
    stats.sandbagClusters += 1;
  };

  for (const inst of instances) {
    if (inst.prefabId === 'bunker-10x3.5x8') {
      // Sandbag emplacements hugging the bunker long faces (outside the door side).
      const zLocal = 4.85;
      const [wx, wz] = localToWorld(inst.x, inst.z, -2.3, zLocal, inst.yaw);
      addSandbagWall(wx, wz, inst.yaw, 5, 2, 0x51 + (inst.id.length * 97));
      const [wx2, wz2] = localToWorld(inst.x, inst.z, 2.3, -zLocal, inst.yaw);
      addSandbagWall(wx2, wz2, inst.yaw + Math.PI, 4, 2, 0x91 + (inst.id.length * 53));
    } else if (inst.prefabId === 'barrier-4x1.2x1') {
      // Low sandbag tails at both ends of the concrete barrier (same footprint).
      for (const side of [-1, 1]) {
        const [wx, wz] = localToWorld(inst.x, inst.z, side * 2.05, 0, inst.yaw);
        const gy = ground(wx, wz);
        addBox(matte, wx, gy + 0.28, wz, 0.55, 0.3, 0.95, sandColors[(Math.abs(Math.round(inst.x + inst.z)) + side) % sandColors.length], inst.yaw, 0, 0, counter);
        addBox(matte, wx, gy + 0.55, wz, 0.5, 0.26, 0.85, sandColors[(Math.abs(Math.round(inst.x * 3 + inst.z)) + side + 1) % sandColors.length], inst.yaw, 0, 0, counter);
      }
    } else if (inst.prefabId === 'house-12x5x10' || inst.prefabId === 'warehouse-24x8x16') {
      // A short sandbag stack against selected walls in the core combat zone
      // (every third house) so the dense town isn't buried in redundant bags.
      const idx = Math.round(Math.abs(inst.x) + Math.abs(inst.z) * 3);
      if (inst.prefabId === 'house-12x5x10' && (idx % 4) !== 0) continue;
      const halfX = inst.prefabId.startsWith('warehouse') ? 12 : 6;
      const halfZ = inst.prefabId.startsWith('warehouse') ? 8 : 5;
      const [wx, wz] = localToWorld(inst.x, inst.z, -halfX + 1.8, halfZ + 0.6, inst.yaw);
      if (!inPrefab(wx, wz, 0.1) && Math.abs(wx) <= 86 && Math.abs(wz) <= 72) addSandbagWall(wx, wz, inst.yaw, 3, 2, 0x23 + inst.id.length * 31);
    }
  }

  // -------------------------------------------------------------------------
  // 1b. Town street structure: sidewalks/curbs, street lamps, street furniture,
  //     yard walls, dumpsters, tire stacks, cone clusters and market stalls.
  //     Visually anchors the main lane as a real town street (non-colliding).
  // -------------------------------------------------------------------------
  {
    const slabTones = [rgb(0x6e6a60), rgb(0x646158), rgb(0x787366), rgb(0x5e5c54)];
    const curbTone = rgb(0x5c5c57);
    const ironTone = rgb(0x3c4143);
    const steelTone = rgb(0x5a6266);
    const timber = [rgb(0x6f5a41), rgb(0x7c6649), rgb(0x62503a)];
    // Sidewalk + curb as terrain-following overlay quads (flush, no floating
    // concrete slabs on the rolling ground) split into 2m concrete tiles.
    for (const side of [-1, 1]) {
      for (let x = -86; x < 86; x += 2) {
        const z0 = side * 5.3;
        const z1 = side * 7.4;
        const q = (px: number, pz: number): [number, number, number] => [px, ground(px, pz) + 0.165, pz];
        const tileTone = patchJitterLocal(slabTones[(Math.round(x) + (side > 0 ? 1 : 0)) & 3], Math.round(x), side);
        pushQuad(decal, q(x, z0), q(x + 2, z0), q(x + 2, z1), q(x, z1), tileTone);
        // curb strip + occasional drain grate flush with the pavement.
        const c0 = side * 5.2;
        const c1 = side * 5.42;
        pushQuad(decal, q(x, c0), q(x + 2, c0), q(x + 2, c1), q(x, c1), curbTone);
        if ((Math.round(x) + 86) % 16 === 6) {
          const g0 = side * 6.0;
          const g1 = side * 6.38;
          pushQuad(decal, q(x + 0.5, g0), q(x + 1.5, g0), q(x + 1.5, g1), q(x + 0.5, g1), ironTone);
        }
      }
    }
    // Street lamps along both sidewalks (muted metal, warm-grey lens).
    for (const lx of [-74, -60, -34, -20, 20, 34, 60, 74]) {
      for (const side of [-1, 1]) {
        const z = side * 7.55;
        if (inPrefab(lx, z, 0.5)) continue;
        const gy = ground(lx, z);
        addCylinder(metal, lx, gy, z, 0.09, 5.1, 6, steelTone, counter, steelTone);
        addBox(metal, lx, gy + 5.05, z - side * 0.55, 0.08, 0.08, 1.15, steelTone, 0, 0, 0, counter);
        addBox(matte, lx, gy + 4.95, z - side * 1.05, 0.34, 0.16, 0.52, rgb(0x33383a), 0, 0, 0, counter);
        addBox(emissive, lx, gy + 4.86, z - side * 1.05, 0.24, 0.06, 0.38, [0.42, 0.38, 0.28], 0, 0, 0, counter);
        addBox(matte, lx, gy + 0.16, z, 0.34, 0.32, 0.34, rgb(0x8a8a80), 0, 0, 0, counter);
      }
    }
    // Bus stop shelter on the south verge near blue spawn.
    {
      const bx = -58.5;
      const bz = 8.9;
      const gy = ground(bx, bz);
      for (const dx of [-1.9, 1.9]) {
        addBox(matte, bx + dx, gy + 1.25, bz, 0.12, 2.5, 0.12, steelTone, 0, 0, 0, counter);
        addBox(matte, bx + dx, gy + 1.25, bz + 1.15, 0.1, 2.5, 0.1, steelTone, 0, 0, 0, counter);
      }
      addBox(metal, bx, gy + 2.56, bz + 0.45, 4.5, 0.12, 2.1, rgb(0x4f575b), 0, 0, 0, counter);
      addBox(matte, bx, gy + 1.55, bz + 1.2, 4.1, 1.9, 0.08, rgb(0x7f8790), 0, 0, 0, counter);
      addBox(matte, bx, gy + 0.52, bz + 0.7, 3.4, 0.12, 0.52, timber[0], 0, 0, 0, counter);
      for (const dx of [-1.4, 1.4]) addBox(matte, bx + dx, gy + 0.25, bz + 0.7, 0.12, 0.5, 0.42, steelTone, 0, 0, 0, counter);
      addBox(matte, bx + 2.4, gy + 1.7, bz - 0.6, 0.1, 2.6, 0.1, steelTone, 0, 0, 0, counter);
      addBox(matte, bx + 2.4, gy + 2.75, bz - 0.6, 0.72, 0.72, 0.08, rgb(0x2f4d63), 0, 0, 0, counter);
    }
    // Road/route signs, power boxes and hydrants at key corners.
    const addRoadSign = (x: number, z: number, kind: number): void => {
      const gy = ground(x, z);
      addBox(metal, x, gy + 1.45, z, 0.08, 2.9, 0.08, steelTone, 0, 0, 0, counter);
      if (kind === 0) {
        addBox(matte, x, gy + 2.75, z + 0.06, 0.72, 0.72, 0.06, rgb(0x3f4b55), 0, 0.785, 0, counter);
        addBox(matte, x, gy + 2.75, z + 0.1, 0.5, 0.5, 0.04, rgb(0xb5a66a), 0, 0.785, 0, counter);
      } else {
        addBox(matte, x, gy + 2.72, z + 0.06, 1.15, 0.34, 0.06, rgb(0x344a3c), 0, 0, 0, counter);
        addBox(matte, x + 0.25, gy + 2.08, z + 0.06, 0.5, 0.62, 0.06, rgb(0x3f4b55), 0, 0, 0, counter);
      }
    };
    addRoadSign(-36.5, 7.9, 0);
    addRoadSign(-36.5, -7.9, 1);
    addRoadSign(36.5, 7.9, 1);
    addRoadSign(36.5, -7.9, 0);
    addRoadSign(-51.8, -7.9, 1);
    addRoadSign(51.8, 7.9, 1);
    for (const [px, pz] of [[-55.5, 8.0], [55.5, -8.0], [-16.5, -7.8], [16.5, 7.8]] as const) {
      const gy = ground(px, pz);
      addBox(metal, px, gy + 0.72, pz, 0.85, 1.2, 0.45, rgb(0x6e7578), 0, 0, 0, counter);
      addBox(matte, px, gy + 0.95, pz, 0.62, 0.7, 0.05, rgb(0x3f4648), 0, 0, 0, counter);
    }
    // Traffic cones + barrels around the crossing approach.
    const coneSpots: Array<[number, number]> = [
      [-12, 5.6], [-10.5, 5.9], [-9, 6.2], [9, -6.2], [10.5, -5.9], [12, -5.6],
      [13.5, 5.8], [15, 6.0], [-13.5, -5.8], [-15, -6.0], [25, 8.0], [-25, -8.0],
    ];
    for (const [x, z] of coneSpots) {
      const gy = ground(x, z);
      addBox(matte, x, gy + 0.04, z, 0.36, 0.08, 0.36, rgb(0x4c4b45), 0, 0, 0, counter);
      addBox(matte, x, gy + 0.3, z, 0.22, 0.46, 0.22, rgb(0x9a5b34), 0, 0, 0, counter);
      addBox(matte, x, gy + 0.42, z, 0.24, 0.1, 0.24, rgb(0xd2cdbd), 0, 0, 0, counter);
    }
    // Yard perimeter walls / timber fences flanking the town street.
    const wallTones = [rgb(0x9a9588), rgb(0x8d897d), rgb(0xa39d8e)];
    for (const side of [-1, 1]) {
      for (const [x0, x1] of [[-80, -54], [54, 80]] as const) {
        for (let x = x0; x < x1; x += 3.4) {
          const cx = x + 1.7;
          const z = side * 30.5;
          if (inPrefab(cx, z, 1.2)) continue;
          const gy = ground(cx, z);
          if ((Math.round((x + 80) / 3.4) % 3) === 2) {
            // timber gate panel with posts
            addBox(matte, cx, gy + 0.85, z, 3.3, 1.5, 0.12, timber[Math.abs(Math.round(cx)) % 3], 0, 0, 0, counter);
            for (const dx of [-1.6, 1.6]) addBox(matte, cx + dx, gy + 0.95, z, 0.16, 1.9, 0.16, timber[1], 0, 0, 0, counter);
          } else {
            addBox(matte, cx, gy + 0.58, z, 3.36, 1.12, 0.26, wallTones[Math.abs(Math.round(cx)) % 3], 0, 0, 0, counter);
          }
        }
      }
    }
    // Dumpsters, tire stacks, crate piles and market stalls beside buildings.
    const addDumpster = (cx: number, cz: number, yaw: number): void => {
      const gy = ground(cx, cz);
      addBox(metal, cx, gy + 0.6, cz, 2.0, 1.05, 1.15, rgb(0x4f6a55), yaw, 0, 0, counter);
      addBox(metal, cx, gy + 1.14, cz, 2.08, 0.1, 1.22, rgb(0x3c4a40), yaw, 0, 0, counter);
      addBox(matte, cx, gy + 0.98, cz, 1.6, 0.08, 0.9, rgb(0x2f3a33), yaw, 0, 0, counter);
      for (const sx of [-0.8, 0.8]) addBox(matte, cx + sx * Math.cos(yaw), gy + 0.12, cz - sx * Math.sin(yaw), 0.22, 0.12, 0.26, ironTone, yaw, 0, 0, counter);
    };
    const addTireStack = (cx: number, cz: number, count: number): void => {
      const gy = ground(cx, cz);
      for (let i = 0; i < count; i += 1) {
        addCylinder(metal, cx + (i % 2) * 0.06, gy + i * 0.24, cz, 0.42, 0.24, 8, rgb(0x232525), counter, rgb(0x2c2e2e));
      }
    };
    let townIdx = 0;
    for (const inst of instances) {
      if (inst.prefabId !== 'house-12x5x10' && inst.prefabId !== 'warehouse-24x8x16') continue;
      if (Math.abs(inst.x) > 130 || Math.abs(inst.z) > 100) continue;
      const halfX = inst.prefabId.startsWith('warehouse') ? 12 : 6;
      const halfZ = inst.prefabId.startsWith('warehouse') ? 8 : 5;
      const [dx, dz] = localToWorld(inst.x, inst.z, halfX - 1.2, halfZ + 1.35, inst.yaw);
      if (!inPrefab(dx, dz, 0.25) && !inSpawn(dx, dz, 3)) addDumpster(dx, dz, inst.yaw);
      const [tx, tz] = localToWorld(inst.x, inst.z, -halfX - 0.9, halfZ - 1.4, inst.yaw);
      if (!inPrefab(tx, tz, 0.1) && !inSpawn(tx, tz, 3)) addTireStack(tx, tz, 2 + (townIdx % 2));
      // stacked scrap timber/planks leaning on the wall
      const [px, pz] = localToWorld(inst.x, inst.z, halfX + 0.55, -halfZ + 1.7, inst.yaw);
      if (!inPrefab(px, pz, 0.2) && !inSpawn(px, pz, 3)) {
        addBox(matte, px, ground(px, pz) + 0.32, pz, 0.5, 0.42, 1.7, timber[townIdx % 3], inst.yaw, 0, 0, counter);
        addBox(matte, px + 0.12, ground(px, pz) + 0.62, pz, 0.36, 0.3, 1.4, timber[(townIdx + 1) % 3], inst.yaw + 0.15, 0, 0, counter);
      }
      townIdx += 1;
    }
    // Small canvas market stalls / covered stands along the approach.
    for (const [mx, mz, myaw] of [[-19.5, 9.6, 0.1], [19.5, -9.6, -0.1], [-63, -10.5, 0.25]] as const) {
      const gy = ground(mx, mz);
      for (const dx of [-1.25, 1.25]) {
        for (const dz of [-1.0, 1.0]) {
          addBox(matte, mx + dx, gy + 1.05, mz + dz, 0.1, 2.1, 0.1, timber[0], myaw, 0, 0, counter);
        }
      }
      addBox(matte, mx, gy + 2.16, mz, 2.9, 0.1, 2.35, myaw % 0.2 > 0.05 ? rgb(0x5f6a52) : rgb(0x7a5f43), myaw, 0.08, 0, counter);
      addBox(matte, mx, gy + 0.86, mz, 2.25, 0.14, 1.25, timber[2], myaw, 0, 0, counter);
      addBox(matte, mx, gy + 0.45, mz, 2.05, 0.78, 1.05, timber[1], myaw, 0, 0, counter);
      addBox(matte, mx + 0.4, gy + 1.05, mz - 0.1, 0.5, 0.34, 0.45, rgb(0x7c7350), myaw, 0, 0, counter);
    }
    // Extra market stalls around the A plaza and street corners (muted canvas).
    for (const [mx, mz, myaw, tone] of [
      [-37, -9.6, 0.15, 0], [37, 9.6, -0.1, 1], [-27, 9.8, 0.05, 2],
      [27, -9.8, -0.12, 0], [58.5, -9.4, 0.2, 1], [-58.5, 9.4, -0.2, 2],
    ] as const) {
      if (inPrefab(mx, mz, 1.0)) continue;
      const gy = ground(mx, mz);
      const awn = [rgb(0x5f6a52), rgb(0x7a5f43), rgb(0x554b44)][tone];
      for (const dx of [-1.25, 1.25]) for (const dz of [-1.0, 1.0]) addBox(matte, mx + dx, gy + 1.05, mz + dz, 0.1, 2.1, 0.1, timber[0], myaw, 0, 0, counter);
      addBox(matte, mx, gy + 2.16, mz, 2.9, 0.1, 2.35, awn, myaw, 0.08, 0, counter);
      addBox(matte, mx, gy + 0.86, mz, 2.25, 0.14, 1.25, timber[2], myaw, 0, 0, counter);
      addBox(matte, mx, gy + 0.45, mz, 2.05, 0.78, 1.05, timber[1], myaw, 0, 0, counter);
      addBox(matte, mx, gy + 1.12, mz, 0.55, 0.34, 0.45, rgb(0x8a7c52), myaw, 0, 0, counter);
    }
    // Red fire hydrants, mailboxes and warm lamp/notice accents along the street.
    const addHydrant = (x: number, z: number): void => {
      if (inPrefab(x, z, 0.4)) return;
      const gy = ground(x, z);
      addCylinder(matte, x, gy, z, 0.13, 0.58, 6, rgb(0x8f3328), counter, rgb(0x8f3328));
      addBox(matte, x, gy + 0.62, z, 0.3, 0.12, 0.3, rgb(0x9a3b2e), 0, 0, 0, counter);
      addBox(matte, x, gy + 0.42, z + 0.16, 0.1, 0.16, 0.14, rgb(0xa84535), 0, 0, 0, counter);
    };
    for (const [hx, hz] of [[-49.5, 7.9], [-22, -7.9], [22, 7.9], [49.5, -7.9], [-66, -7.9], [66, 7.9]] as const) addHydrant(hx, hz);
    const addMailbox = (x: number, z: number, tone = 0): void => {
      if (inPrefab(x, z, 0.4)) return;
      const gy = ground(x, z);
      addBox(matte, x, gy + 0.55, z, 0.1, 1.1, 0.1, rgb(0x4b4f50), 0, 0, 0, counter);
      addBox(matte, x, gy + 1.15, z, 0.52, 0.42, 0.38, tone === 0 ? rgb(0x88352b) : rgb(0x3d5566), 0, 0, 0, counter);
      addBox(matte, x, gy + 1.3, z + 0.2, 0.34, 0.06, 0.04, rgb(0x24282a), 0, 0, 0, counter);
    };
    for (const [mx, mz, tone] of [[-47.5, 12.2, 0], [-30, -12.4, 1], [30, 12.4, 0], [47.5, -12.2, 1], [17, 12.5, 0], [-17, -12.5, 1]] as const) addMailbox(mx, mz, tone);
    // Traffic signals at the A crossing corners (dark housings + emissive lenses).
    for (const [sx, sz] of [[-13.5, 8.4], [13.5, -8.4], [-13.5, -8.4], [13.5, 8.4]] as const) {
      const gy = ground(sx, sz);
      addCylinder(metal, sx, gy, sz, 0.09, 4.4, 6, steelTone, counter, steelTone);
      addBox(matte, sx, gy + 4.05, sz - Math.sign(sz) * 0.35, 0.38, 0.96, 0.22, rgb(0x2d3234), 0, 0, 0, counter);
      const lens: Rgb = Math.abs(sx + sz * 2) % 3 < 1 ? [0.95, 0.28, 0.16] : [0.3, 0.85, 0.45];
      addBox(emissive, sx, gy + 4.3, sz - Math.sign(sz) * 0.48, 0.18, 0.18, 0.04, lens, 0, 0, 0, counter);
      addBox(emissive, sx, gy + 3.88, sz - Math.sign(sz) * 0.48, 0.18, 0.18, 0.04, [0.55, 0.5, 0.32], 0, 0, 0, counter);
    }
    // Billboards near the town edges / perimeter (weathered panels, not white).
    const addBillboard = (x: number, z: number, yaw: number, tone: number): void => {
      const gy = ground(x, z);
      for (const dx of [-2.2, 2.2]) {
        addBox(matte, x + dx * Math.cos(yaw), gy + 2.1, z - dx * Math.sin(yaw), 0.2, 4.2, 0.2, rgb(0x4b4a44), yaw, 0, 0, counter);
        addBox(matte, x + dx * Math.cos(yaw), gy + 0.2, z - dx * Math.sin(yaw), 0.55, 0.38, 0.55, rgb(0x6d6a60), yaw, 0, 0, counter);
      }
      // diagonal braces bolted to the back
      addBeamWorld(matte, [x - 2.2 * Math.cos(yaw), gy + 0.4, z + 2.2 * Math.sin(yaw)], [x + 2.2 * Math.cos(yaw), gy + 3.2, z - 2.2 * Math.sin(yaw)], 0.12, 0.12, rgb(0x4b4a44), counter);
      const board = [rgb(0x454f45), rgb(0x5c4034), rgb(0x3c4852), rgb(0x59523c)][tone % 4];
      addBox(matte, x, gy + 4.15, z, 5.2, 2.2, 0.14, board, yaw, 0, 0, counter);
      // painted panel stripes / pictogram on both faces (no blank billboard back)
      for (const side of [-1, 1]) {
        const fz = side * 0.09;
        const nx = -Math.sin(yaw) * fz;
        const nz = Math.cos(yaw) * fz;
        addBox(matte, x + nx, gy + 4.72, z + nz, 4.5, 0.42, 0.06, rgb(0x22282a), yaw, 0, 0, counter);
        addBox(matte, x + nx, gy + 3.98, z + nz, 3.1, 0.34, 0.06, rgb(0x8f8774), yaw, 0, 0, counter);
        addBox(matte, x + nx, gy + 3.48, z + nz, 2.0, 0.24, 0.06, [rgb(0x8a4a34), rgb(0x9a7a44), rgb(0x4c6b56), rgb(0x8a3f3f)][tone % 4], yaw, 0, 0, counter);
      }
    };
    addBillboard(-22, 12.6, 0, 0);
    addBillboard(22, -12.6, Math.PI, 1);
    addBillboard(70, 8.5, -0.1, 2);
    addBillboard(-70, -8.5, Math.PI + 0.1, 3);
    // Stacked container clusters in the depots/warehouse yards (visual second
    // storey sitting on existing collidable container footprints).
    for (const inst of instances) {
      if (inst.prefabId !== 'container-6x2.6x2.5') continue;
      if ((Math.round(Math.abs(inst.x) + Math.abs(inst.z)) % 4) !== 0) continue;
      const gy = ground(inst.x, inst.z);
      const tone = [rgb(0x51463c), rgb(0x4e4c55), rgb(0x5c4a3e), rgb(0x424f48)][Math.round(Math.abs(inst.x)) % 4];
      addBox(metal, inst.x, gy + 3.92, inst.z, 5.8, 2.5, 2.3, tone, inst.yaw, 0, 0, counter);
      for (const sx of [-2.8, 2.8]) addBox(metal, inst.x + sx * Math.cos(inst.yaw), gy + 3.92, inst.z - sx * Math.sin(inst.yaw), 0.14, 2.5, 2.34, scaleRgb(tone, 1.12), inst.yaw, 0, 0, counter);
    }
    // Parking bays with faded lines + concrete wheel stops near A and B/C yards.
    // Pavement is terrain-following decal quads (no large flat box floating on slopes).
    for (const [px, pz, pyaw] of [[-30, 6.5, 0], [30, -6.5, 0], [-62, 10.5, 0], [62, 10.5, 0]] as const) {
      for (let ix = 0; ix < 5; ix += 1) {
        for (let iz = 0; iz < 2; iz += 1) {
          const x0 = px - 11 + ix * 4.4;
          const x1 = x0 + 4.4;
          const z0 = pz - 2.3 + iz * 2.3;
          const z1 = z0 + 2.3;
          const q = (x: number, z: number): [number, number, number] => [x, ground(x, z) + 0.055, z];
          pushQuad(decal, q(x0, z0), q(x1, z0), q(x1, z1), q(x0, z1), patchJitterLocal(rgb(0x44484a), ix, iz, Math.round(px)));
        }
      }
      for (let i = 0; i < 5; i += 1) {
        const [lx, lz] = localToWorld(px, pz, -8 + i * 4.2, -0.4, pyaw);
        const gy = ground(lx, lz);
        addBox(matte, lx, gy + 0.05, lz, 0.12, 0.03, 4.0, rgb(0x8e8a7a), pyaw, 0, 0, counter);
        addBox(matte, lx, gy + 0.13, lz + 1.65, 1.7, 0.15, 0.22, rgb(0x77736a), pyaw, 0, 0, counter);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Procedural pines, bushes and scrub (inside flanks + outer ring)
  // -------------------------------------------------------------------------
  const trunkColor = rgb(0x4e4135);
  const pinePalette = [rgb(0x1c2d22), rgb(0x223528), rgb(0x263c2a), rgb(0x18271c), rgb(0x293f2c), rgb(0x1f3225)];
  const broadleafPalette = [rgb(0x2f3f28), rgb(0x39472c), rgb(0x33432a), rgb(0x2b3a24), rgb(0x404c2e)];
  const addProceduralPine = (
    x: number,
    z: number,
    height: number,
    seed: number,
    detail: boolean,
  ): void => {
    const rand = mulberry32(seed);
    const gy = ground(x, z);
    const trunkH = height * 0.32;
    addBox(matte, x, gy + trunkH / 2, z, 0.32, trunkH, 0.32, scaleRgb(trunkColor, 0.85 + rand() * 0.3), rand() * 6.28, 0, 0, counter);
    const layers = detail ? 4 : 3;
    const baseColor = pinePalette[Math.floor(rand() * pinePalette.length)];
    for (let l = 0; l < layers; l += 1) {
      const t = l / layers;
      const y0 = gy + trunkH * 0.65 + t * height * 0.72;
      const radius = height * (0.26 - t * 0.17) * (0.86 + rand() * 0.28);
      const layerH = height * (0.42 - t * 0.08);
      const sides = detail ? 6 : 5;
      const ring: Array<[number, number]> = [];
      for (let i = 0; i < sides; i += 1) {
        const a = (i / sides) * Math.PI * 2;
        ring.push([x + Math.cos(a) * radius, z + Math.sin(a) * radius]);
      }
      const apex: [number, number, number] = [x, y0 + layerH, z];
      const col = scaleRgb(baseColor, 0.88 + t * 0.22);
      for (let i = 0; i < sides; i += 1) {
        const p0 = ring[i];
        const p1 = ring[(i + 1) % sides];
        pushTri(foliage, [p1[0], y0, p1[1]], [p0[0], y0, p0[1]], apex, col);
      }
    }
    stats.trees += 1;
  };
  const bushPalette = [rgb(0x1e2d24), rgb(0x243629), rgb(0x1a2820), rgb(0x283a2a), rgb(0x2d3f2c)];
  const addOrnamentalBush = (x: number, z: number, r: number, seed: number): void => {
    const rand = mulberry32(seed);
    const gy = ground(x, z);
    const col = scaleRgb(bushPalette[Math.floor(rand() * bushPalette.length)], 0.85 + rand() * 0.25);
    addBlob(foliage, x, gy + r * 0.45, z, r, r * 0.75, r * 0.9, col, rand() * 6.28, counter);
    if (rand() > 0.45) {
      addBlob(foliage, x + (rand() - 0.5) * r, gy + r * 0.3, z + (rand() - 0.5) * r, r * 0.65, r * 0.5, r * 0.6, scaleRgb(col, 0.88), rand() * 6.28, counter);
    }
    stats.bushes += 1;
  };
  const addBroadleaf = (x: number, z: number, height: number, seed: number): void => {
    const rand = mulberry32(seed);
    const gy = ground(x, z);
    const trunkH = height * 0.42;
    addBox(matte, x, gy + trunkH / 2, z, 0.36, trunkH, 0.36, scaleRgb(trunkColor, 0.85 + rand() * 0.25), rand() * 6.28, 0, 0, counter);
    const base = broadleafPalette[Math.floor(rand() * broadleafPalette.length)];
    const crownY = gy + trunkH + height * 0.25;
    addBlob(foliage, x, crownY, z, height * 0.32, height * 0.26, height * 0.3, base, rand() * 6.28, counter);
    for (let i = 0; i < 2; i += 1) {
      const a = (i / 2) * Math.PI * 2 + rand();
      const d = height * 0.17;
      addBlob(foliage, x + Math.cos(a) * d, crownY + (rand() - 0.4) * height * 0.16, z + Math.sin(a) * d, height * 0.22, height * 0.18, height * 0.21, scaleRgb(base, 0.88 + rand() * 0.28), rand() * 6.28, counter);
    }
    stats.trees += 1;
  };

  // Replace the prefab tree-pine box canopy with a layered procedural crown at
  // every tree instance (the box canopy is skipped in chunk-builder for golden).
  for (const inst of instances) {
    if (inst.prefabId !== 'tree-pine') continue;
    const seed = 0x7ee + Math.round(inst.x * 13) * 7 + Math.round(inst.z * 17) * 3;
    const rand = mulberry32(seed >>> 0);
    const h = 6.2 + rand() * 2.6;
    addProceduralPine(inst.x, inst.z, h, seed >>> 0, true);
  }
  // Trees around lanes/building clusters/perimeter (deterministic groves:
  // mixed dark pines + broadleaf crowns instead of single cones on the lawn).
  {
    const rand = mulberry32(0x51a7e);
    let placed = 0;
    let attempts = 0;
    while (placed < 66 && attempts < 2600) {
      attempts += 1;
      const angle = rand() * Math.PI * 2;
      const radius = 82 + rand() * 114; // 82..196: around compounds / inner perimeter
      const x0 = Math.cos(angle) * radius;
      const z0 = Math.sin(angle) * radius;
      for (let g = 0; g < 3; g += 1) {
        const x = x0 + (rand() - 0.5) * 10;
        const z = z0 + (rand() - 0.5) * 10;
        if (Math.abs(x) > 196 || Math.abs(z) > 196) continue;
        if (inPrefab(x, z, 3.2) || inSpawn(x, z, 16)) continue;
        if (Math.hypot(x, z) < 52) continue;
        if (Math.abs(z) < 16 && Math.abs(x) < 120) continue;
        if (rand() < 0.55) {
          addBroadleaf(x, z, 4.6 + rand() * 3.6, Math.floor(rand() * 1e9));
        } else {
          addProceduralPine(x, z, 5.5 + rand() * 5.5, Math.floor(rand() * 1e9), true);
        }
        placed += 1;
      }
    }
  }
  // Outer forest belt / tree lines beyond the playable 200m radius.
  {
    const rand = mulberry32(0xb0a7e);
    let placed = 0;
    let attempts = 0;
    while (placed < 90 && attempts < 2000) {
      attempts += 1;
      const angle = rand() * Math.PI * 2;
      const radius = 205 + rand() * 245; // 205..450
      // Cluster trees into bands to read as forest edges rather than noise.
      const band = Math.sin(angle * 5.0 + 0.7) + Math.sin(angle * 11.0 - 0.3);
      if (band < -0.25 && rand() < 0.72) continue;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (Math.abs(x) > 480 || Math.abs(z) > 480) continue;
      const h = 6.5 + rand() * 8;
      if (rand() < 0.28) addBroadleaf(x, z, 5.5 + rand() * 5, Math.floor(rand() * 1e9));
      else addProceduralPine(x, z, h, Math.floor(rand() * 1e9), false);
      if (rand() < 0.22) addOrnamentalBush(x + (rand() - 0.5) * 6, z + (rand() - 0.5) * 6, 1.1 + rand() * 0.8, Math.floor(rand() * 1e9));
      placed += 1;
    }
  }
  // Clustered bushes/scrub near building bases, courtyards and road shoulders.
  {
    const rand = mulberry32(0x5c2b);
    let placed = 0;
    let attempts = 0;
    while (placed < 100 && attempts < 2000) {
      attempts += 1;
      let cx: number;
      let cz: number;
      if (attempts % 4 !== 0) {
        const inst = instances[Math.floor(rand() * instances.length)];
        if (!inst) break;
        const a = rand() * Math.PI * 2;
        const dist = 6.5 + rand() * 12;
        cx = inst.x + Math.cos(a) * dist;
        cz = inst.z + Math.sin(a) * dist;
      } else {
        const a = rand() * Math.PI * 2;
        const dist = 70 + rand() * 118;
        cx = Math.cos(a) * dist;
        cz = Math.sin(a) * dist;
      }
      const n = 2 + Math.floor(rand() * 3);
      for (let bi = 0; bi < n && placed < 100; bi += 1) {
        const x = cx + (rand() - 0.5) * 2.8;
        const z = cz + (rand() - 0.5) * 2.8;
        if (Math.abs(x) > 194 || Math.abs(z) > 194) continue;
        if (inPrefab(x, z, 0.6) || inSpawn(x, z, 10)) continue;
        if (Math.abs(z) < 5.5 && Math.abs(x) < 90) continue;
        if (Math.hypot(x, z) < 13) continue;
        addOrnamentalBush(x, z, 0.45 + rand() * 0.8, Math.floor(rand() * 1e9));
        placed += 1;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Craters, rubble, tank traps, barbed wire, barrels & pallets
  // -------------------------------------------------------------------------
  const craterSpots: Array<[number, number, number]> = [
    [-31, 15, 2.4], [-24, 5, 1.8], [-36, -11, 2.0], [-16, -7, 2.2], [-9, 13, 1.7],
    [10, -12, 2.1], [18, 9, 1.8], [26, -6, 2.3], [33, 14, 1.6], [40, -15, 2.0],
    [-46, -17, 1.9], [48, 16, 1.7], [-12, 25, 2.2], [16, -27, 2.0], [-58, 6, 1.9],
    [58, -7, 1.8], [72, 28, 2.2], [-76, -30, 2.1], [88, -44, 2.0], [-96, 42, 2.3],
  ];
  const craterRim = [rgb(0x5a4e3c), rgb(0x655741), rgb(0x4f4435)];
  const craterCore = rgb(0x2f2820);
  const addCrater = (x: number, z: number, r: number, seed: number): void => {
    const rand = mulberry32(seed);
    const slices = 12;
    const cy = ground(x, z);
    // Ragged per-slice radii so the scar doesn't read as a perfect brown disc.
    const radii: number[] = [];
    for (let i = 0; i < slices; i += 1) radii.push(r * (0.78 + rand() * 0.34));
    const ringPoint = (a: number, rad: number, lift: number): [number, number, number] => {
      const px = x + Math.cos(a) * rad;
      const pz = z + Math.sin(a) * rad;
      return [px, ground(px, pz) + lift, pz];
    };
    for (let i = 0; i < slices; i += 1) {
      const a0 = (i / slices) * Math.PI * 2;
      const a1 = ((i + 1) / slices) * Math.PI * 2;
      const r0 = radii[i];
      const r1 = radii[(i + 1) % slices];
      const c: [number, number, number] = [x, cy + 0.17, z];
      // recessed dark core -> mid earth -> churned outer rim (narrow, irregular)
      const m0 = ringPoint(a0, r0 * 0.45, 0.165);
      const m1 = ringPoint(a1, r1 * 0.45, 0.165);
      const o0 = ringPoint(a0, r0 * 0.82, 0.17);
      const o1 = ringPoint(a1, r1 * 0.82, 0.17);
      const q0 = ringPoint(a0, r0 * 1.04, 0.175);
      const q1 = ringPoint(a1, r1 * 1.04, 0.175);
      const coreTone = mixRgb(craterCore, rgb(0x3a3127), rand() * 0.5);
      pushTri(decal, c, m1, m0, coreTone);
      pushQuad(decal, m0, m1, o1, o0, mixRgb(coreTone, craterRim[i % 3], 0.55));
      pushQuad(decal, o0, o1, q1, q0, craterRim[(i + seed) % 3]);
    }
    // Broken bricks / clods thrown out around the rim (small, varied).
    for (let i = 0; i < 4; i += 1) {
      const a = rand() * Math.PI * 2;
      const d = r + 0.35 + rand() * 1.0;
      const bx = x + Math.cos(a) * d;
      const bz = z + Math.sin(a) * d;
      const sz = 0.18 + rand() * 0.28;
      addBox(matte, bx, ground(bx, bz) + sz * 0.35, bz, sz * (1 + rand()), sz * 0.7, sz, rand() < 0.3 ? rgb(0x7a4e3c) : craterRim[i % 3], rand() * 6.28, 0.1, 0.1, counter);
    }
    stats.craters += 1;
  };
  craterSpots.forEach(([x, z, r], i) => addCrater(x, z, r, 0x1234 + i * 37));

  const rubbleColors = [rgb(0x7d796f), rgb(0x6b675e), rgb(0x8f897a), rgb(0x5f5445), rgb(0x8a5b45), rgb(0x9a9382)];
  const addRubble = (cx: number, cz: number, radius: number, count: number, seed: number): void => {
    const rand = mulberry32(seed);
    for (let i = 0; i < count; i += 1) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * radius;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      const s = 0.14 + rand() * 0.36;
      const isBrick = rand() < 0.35;
      addBox(
        matte,
        x,
        ground(x, z) + s * 0.32,
        z,
        isBrick ? s * 2.1 : s * (0.9 + rand() * 0.9),
        s * (0.55 + rand() * 0.5),
        isBrick ? s * 1.0 : s * (0.8 + rand() * 0.8),
        isBrick ? rgb(0x864f3c) : rubbleColors[Math.floor(rand() * rubbleColors.length)],
        rand() * 6.28,
        (rand() - 0.5) * 0.6,
        (rand() - 0.5) * 0.4,
        counter,
      );
    }
    // Occasional exposed rebar/plank splinter in the pile.
    const bars = rand() < 0.35 ? 1 : 0;
    for (let i = 0; i < bars; i += 1) {
      const a = rand() * Math.PI * 2;
      const d = rand() * radius * 0.7;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      const y = ground(x, z) + 0.06;
      addBeamWorld(matte, [x - 0.5, y, z - 0.2], [x + 0.5, y + 0.16, z + 0.25], 0.06, 0.05, rgb(0x4d4438), counter);
    }
  };
  for (let i = 0; i < instances.length; i += 1) {
    const inst = instances[i];
    if (inst.prefabId === 'house-12x5x10' || inst.prefabId === 'warehouse-24x8x16') {
      if (Math.abs(inst.x) > 132 || Math.abs(inst.z) > 108) continue;
      const ox = inst.prefabId.startsWith('warehouse') ? 11.5 : 5.6;
      const oz = inst.prefabId.startsWith('warehouse') ? 7.6 : 4.7;
      for (const [lx, lz] of [[-ox, oz], [ox, -oz]] as const) {
        if (inst.prefabId === 'house-12x5x10' && ((i + Math.round(inst.x)) % 3) !== 0) continue;
        const [wx, wz] = localToWorld(inst.x, inst.z, lx, lz, inst.yaw);
        if (Math.abs(wx) > 96 || Math.abs(wz) > 86) continue;
        addRubble(wx, wz, 1.3, 3, 0x777 + i * 131 + Math.round(lx));
      }
    }
  }
  // Additional rubble near selected craters.
  for (const [x, z] of craterSpots.slice(0, 8)) addRubble(x + 1.4, z - 1.1, 1.0, 5, 0x999 + Math.round(x * 13));

  // Tank traps (hedgehogs) along the spawn-side shoulders & outer checkpoints.
  const trapPositions: Array<[number, number]> = [
    [-53, 12.5], [-36, -13], [-28, 15.5], [-15, -16], [16, 16.5], [29, -15.5], [38, 13], [55, -13],
    [-128, 30], [128, -30], [-150, -60], [150, 40], [-190, 95], [190, -95],
  ];
  for (const [x, z] of trapPositions) {
    const gy = ground(x, z);
    addBeamWorld(metal, [x - 0.9, gy, z - 0.7], [x + 0.9, gy + 1.25, z + 0.7], 0.14, 0.14, rgb(0x3f4547), counter);
    addBeamWorld(metal, [x + 0.9, gy, z - 0.7], [x - 0.9, gy + 1.25, z + 0.7], 0.14, 0.14, rgb(0x4b4a44), counter);
    addBeamWorld(metal, [x, gy + 0.05, z - 0.9], [x, gy + 1.05, z + 0.9], 0.13, 0.13, rgb(0x3a3f40), counter);
  }

  // Barbed wire fences along the lane shoulders / compound edges (thin, knee-high).
  const wirePosts: Array<[number, number]> = [
    [-54, 19], [-46, 20], [-38, 21],
    [-54, -19], [-46, -20], [-38, -21],
    [38, 21], [46, 20], [54, 19],
    [38, -21], [46, -20], [54, -19],
    [-118, 24], [-118, 32], [118, -24], [118, -32],
  ];
  for (let i = 0; i < wirePosts.length; i += 1) {
    const [x, z] = wirePosts[i];
    const gy = ground(x, z);
    addBox(metal, x, gy + 0.65, z, 0.09, 1.3, 0.09, rgb(0x4a4c4a), 0, 0, 0, counter);
    const next = wirePosts[i + 1];
    if (!next) continue;
    if (Math.hypot(next[0] - x, next[1] - z) > 12) continue;
    const ny = ground(next[0], next[1]);
    for (const h of [0.35, 0.7, 1.02]) {
      addBeamWorld(metal, [x, gy + h, z], [next[0], ny + h, next[1]], 0.025, 0.025, rgb(0x5d5f5c), counter);
    }
  }

  // Fuel drum clusters & pallets / supply crates near warehouses and containers.
  const barrelPalette = [rgb(0x8a4a34), rgb(0x3e5a63), rgb(0x5d6644), rgb(0x777d7e), rgb(0x934f2e)];
  const addBarrels = (cx: number, cz: number, count: number, seed: number): void => {
    const rand = mulberry32(seed);
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2 + rand() * 0.5;
      const d = i === 0 ? 0 : 0.62 + rand() * 0.25;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      const gy = ground(x, z);
      const col = barrelPalette[Math.floor(rand() * barrelPalette.length)];
      addCylinder(metal, x, gy, z, 0.32, 0.92, 8, col, counter, scaleRgb(col, 1.15));
      addCylinder(metal, x, gy + 0.3, z, 0.335, 0.05, 8, rgb(0x333638), counter, rgb(0x333638));
    }
  };
  const addPalletStack = (cx: number, cz: number, yaw: number, layers: number, seed: number): void => {
    const rand = mulberry32(seed);
    const gy = ground(cx, cz);
    for (let l = 0; l < layers; l += 1) {
      const col = scaleRgb(rgb(0xa8875a), 0.85 + rand() * 0.25);
      addBox(matte, cx, gy + 0.12 + l * 0.16, cz, 1.25, 0.12, 1.0, col, yaw + (rand() - 0.5) * 0.12, 0, 0, counter);
      addBox(matte, cx, gy + 0.27 + l * 0.16, cz, 1.05, 0.16, 0.85, scaleRgb(col, 0.92), yaw + (rand() - 0.5) * 0.16, 0, 0, counter);
    }
  };
  let yardIdx = 0;
  for (const inst of instances) {
    if (inst.prefabId === 'warehouse-24x8x16') {
      const [bx, bz] = localToWorld(inst.x, inst.z, 13.4, 5.2, inst.yaw);
      if (!inPrefab(bx, bz, 0.4)) {
        addBarrels(bx, bz, 4, 0xabc + yardIdx * 17);
        addPalletStack(bx + 1.4, bz - 1.2, inst.yaw + 0.2, 2, 0xdef + yardIdx * 31);
      }
      yardIdx += 1;
    } else if (inst.prefabId === 'container-6x2.6x2.5') {
      const [bx, bz] = localToWorld(inst.x, inst.z, 0, 2.1, inst.yaw);
      if (!inPrefab(bx, bz, 0.3) && !inSpawn(bx, bz, 5)) addBarrels(bx, bz, 2, 0x120 + yardIdx * 13);
      yardIdx += 1;
    }
  }

  // -------------------------------------------------------------------------
  // 4. Utility poles + sagging wires + street lamps along the main road
  // -------------------------------------------------------------------------
  const polePositions: Array<{ x: number; z: number; side: number }> = [];
  for (let x = -66; x <= 66; x += 16.5) {
    for (const side of [-1, 1]) {
      if ((Math.round((x + 66) / 16.5) + (side > 0 ? 1 : 0)) % 2 === 0) continue;
      const z = side * 9.8;
      if (inPrefab(x, z, 0.8)) continue;
      polePositions.push({ x, z, side });
    }
  }
  // Outer road/yard poles near B/C and flanks.
  for (const [x, z] of [[-110, -68], [-84, -44], [110, 68], [84, 44], [150, 48], [-150, -48], [0, -86], [0, 86]] as const) {
    polePositions.push({ x, z, side: 1 });
  }
  const poleTopBySide: Record<string, Array<[number, number, number]>> = { '-1': [], '1': [], outer: [] };
  const poleColor = rgb(0x5c5147);
  const wireColor = rgb(0x26282a);
  for (let i = 0; i < polePositions.length; i += 1) {
    const p = polePositions[i];
    const gy = ground(p.x, p.z);
    const h = 7.4 + (i % 3) * 0.35;
    addBox(matte, p.x, gy + h / 2, p.z, 0.26, h, 0.26, scaleRgb(poleColor, 0.9 + (i % 4) * 0.05), 0, 0.015 * ((i % 3) - 1), 0, counter);
    addBox(matte, p.x, gy + h - 0.55, p.z, 0.14, 0.14, 1.9, rgb(0x4c4339), 0, 0, 0, counter);
    addBox(matte, p.x, gy + h - 1.05, p.z, 0.1, 0.1, 1.3, rgb(0x4c4339), 0, 0, 0, counter);
    for (const dz of [-0.8, -0.35, 0.35, 0.8]) {
      addBox(matte, p.x, gy + h - 0.42, p.z + dz, 0.09, 0.2, 0.09, rgb(0xb7b0a0), 0, 0, 0, counter);
    }
    // Street lamp arm on every other pole (warm bulb as emissive).
    if (i % 2 === 0) {
      const armDir = p.z >= 0 ? -1 : 1;
      addBox(matte, p.x, gy + h - 1.6, p.z + armDir * 0.55, 0.1, 0.1, 1.1, rgb(0x3d4042), 0, 0, 0, counter);
      addBox(emissive, p.x, gy + h - 1.72, p.z + armDir * 1.05, 0.26, 0.16, 0.36, [1.0, 0.72, 0.38], 0, 0, 0, counter);
    }
    const bucket = p.side < 0 ? '-1' : p.side > 0 ? '1' : 'outer';
    poleTopBySide[bucket].push([p.x, gy + h - 0.2, p.z]);
    stats.poles += 1;
  }
  // Wires: connect consecutive poles per side with 3 sagging segments each.
  for (const bucket of Object.values(poleTopBySide)) {
    for (let i = 0; i < bucket.length - 1; i += 1) {
      const a = bucket[i];
      const b = bucket[i + 1];
      const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (span > 34) continue;
      for (const dz of [-0.8, 0.35, 0.8]) {
        let prev: [number, number, number] = [a[0], a[1], a[2] + dz];
        for (let s = 1; s <= 3; s += 1) {
          const t = s / 3;
          const sag = Math.sin(t * Math.PI) * Math.min(1.4, span * 0.05);
          const next: [number, number, number] = [
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t - sag,
            a[2] + (b[2] - a[2]) * t + dz,
          ];
          addBeamWorld(metal, prev, next, 0.035, 0.035, wireColor, counter);
          prev = next;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 5. Wrecked vehicles / burning hulks + antenna masts + water tower
  // -------------------------------------------------------------------------
  const wreckColors = [rgb(0x6a6f58), rgb(0x7a5a42), rgb(0x4f5c62), rgb(0x8a6f4b), rgb(0x5b4636)];
  const addWreck = (cx: number, cz: number, yaw: number, seed: number, burning: boolean): void => {
    const rand = mulberry32(seed);
    const gy = ground(cx, cz);
    const base = wreckColors[Math.floor(rand() * wreckColors.length)];
    const rust = rgb(0x7a452d);
    const tilt = (rand() - 0.5) * 0.12;
    const s = 0.9 + rand() * 0.25;
    const local = (lx: number, ly: number, lz: number): [number, number, number] => {
      const wx = cx + (lx * Math.cos(yaw) + lz * Math.sin(yaw)) * s;
      const wz = cz + (-lx * Math.sin(yaw) + lz * Math.cos(yaw)) * s;
      return [wx, gy + ly * s + 0.08, wz];
    };
    const part = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, color: Rgb): void => {
      const [wx, wy, wz] = local(lx, ly, lz);
      addBox(matte, wx, wy, wz, sx * s, sy * s, sz * s, color, yaw, tilt, (rand() - 0.5) * 0.05, counter);
    };
    // Chassis / body / cabin / hood / cargo bed.
    part(0, 0.72, 0, 4.2, 0.62, 1.86, scaleRgb(base, 0.82));
    part(-0.35, 1.25, 0, 1.85, 0.72, 1.72, base);
    part(0.15, 1.22, 0, 1.4, 0.56, 1.56, rgb(0x1b2226)); // cabin glass band
    part(1.45, 0.98, 0, 1.25, 0.42, 1.74, scaleRgb(base, 0.94));
    part(-1.45, 1.02, 0, 1.3, 0.5, 1.72, rgb(0x4a4034)); // rear bed/tarp
    // Rust patches / missing panels.
    part(0.9, 0.78, 0.95, 1.2, 0.34, 0.05, rust);
    part(-1.1, 0.66, -0.95, 1.0, 0.4, 0.05, rust);
    part(-0.3, 1.64, 0.3, 1.0, 0.05, 0.8, rgb(0x3a3835)); // dented roof
    // Wheels (one missing on some wrecks).
    for (const [lx, lz] of [[1.35, 0.95], [1.35, -0.95], [-1.35, 0.95], [-1.35, -0.95]] as const) {
      if (burning && lx < 0 && lz < 0) continue;
      const [wx, wy, wz] = local(lx, 0.36, lz);
      addCylinder(metal, wx, gy + 0.06, wz, 0.4 * s, 0.28 * s, 8, rgb(0x242424), counter, rgb(0x2e2e2e));
      void wy;
    }
    if (burning) {
      // Charred hood + flame cluster + smoke anchor handled by overlay sprite.
      part(1.3, 1.15, 0, 1.3, 0.4, 1.5, rgb(0x1f1d1c));
      for (let i = 0; i < 4; i += 1) {
        const [fx, fy, fz] = local(0.8 + (i - 1.5) * 0.35, 1.45 + rand() * 0.5, (rand() - 0.5) * 0.7);
        addBox(emissive, fx, fy, fz, 0.34 + rand() * 0.22, 0.55 + rand() * 0.55, 0.34 + rand() * 0.22, i % 2 === 0 ? [1.0, 0.55, 0.16] : [1.0, 0.82, 0.38], yaw + rand(), 0.12, 0.1, counter);
      }
    }
    stats.wrecks += 1;
  };
  // Wrecks at burning smoke sites + roadside yard dressing (off main lanes).
  addWreck(-152, 54, 0.5, 0x301, true);
  addWreck(152, 54, 2.3, 0x302, true);
  addWreck(0, -132, 1.2, 0x303, true);
  addWreck(112, -36, 0.2, 0x304, false);
  addWreck(-118, 40, 2.8, 0x305, false);
  addWreck(58, 94, 1.8, 0x306, false);
  addWreck(-64, -98, 0.9, 0x307, false);
  addWreck(66, 26, 2.1, 0x30a, false);
  addWreck(-66, -26, 0.4, 0x30b, false);
  addWreck(-26, 44, 1.6, 0x30c, false);
  addWreck(30, -42, 0.9, 0x30d, false);
  addWreck(230, -150, 0.4, 0x308, true);
  addWreck(-238, 148, 2.1, 0x309, true);
  // Parked/abandoned box trucks + trailers (recognisable cab, cargo box,
  // windscreen, wheels) in the warehouse yards / town edge parking lots.
  const addTruck = (cx: number, cz: number, yaw: number, seed: number, cargoTone: number): void => {
    const rand = mulberry32(seed);
    const gy = ground(cx, cz);
    const cabColors = [rgb(0x5b6350), rgb(0x6e4c38), rgb(0x46545a), rgb(0x7a6542), rgb(0x4a4d52)];
    const cab = cabColors[seed % cabColors.length];
    const cargo = [rgb(0x6f695c), rgb(0x5c564b), rgb(0x684c3d), rgb(0x535b5a), rgb(0x7a6f55)][cargoTone % 5];
    const L = (lx: number, ly: number, lz: number): [number, number, number] => [
      cx + lx * Math.cos(yaw) + lz * Math.sin(yaw),
      gy + ly,
      cz - lx * Math.sin(yaw) + lz * Math.cos(yaw),
    ];
    const part = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, color: Rgb, ryAdd = 0): void => {
      const [wx, wy, wz] = L(lx, ly, lz);
      addBox(matte, wx, wy, wz, sx, sy, sz, color, yaw + ryAdd, 0, 0, counter);
    };
    // chassis + wheels
    part(0, 0.62, 0, 6.6, 0.42, 2.2, rgb(0x2f3233));
    for (const [wx, wz] of [[2.1, 1.06], [2.1, -1.06], [-1.85, 1.06], [-1.85, -1.06], [-2.55, 1.06], [-2.55, -1.06]] as const) {
      const [px, , pz] = L(wx, 0, wz);
      addCylinder(metal, px, gy + 0.02, pz, 0.46, 0.34, 8, rgb(0x1f2122), counter, rgb(0x282a2a));
    }
    // cab (front +x)
    part(2.35, 1.55, 0, 1.9, 1.65, 2.12, cab);
    part(2.42, 1.46, 0, 1.72, 0.62, 2.18, rgb(0x1c2429));
    part(3.31, 1.12, 0, 0.14, 0.44, 2.0, rgb(0x23272a));
    part(2.35, 2.48, 0, 1.6, 0.12, 1.96, scaleRgb(cab, 0.86));
    // cargo box / trailer
    part(-0.85, 2.05, 0, 4.4, 2.55, 2.34, cargo);
    for (const sx of [-3.05, 1.35]) part(sx, 2.05, 0, 0.12, 2.55, 2.38, scaleRgb(cargo, 0.86));
    part(-0.85, 3.34, 0, 4.2, 0.12, 2.2, scaleRgb(cargo, 0.72));
    part(-2.0, 2.05, 0, 2.4, 0.7, 0.06, scaleRgb(cargo, 1.14));
    // rust / damage
    part(0.2, 1.25, 1.18, 1.6, 0.5, 0.05, rgb(0x7a452d));
    part(2.1, 1.05, -1.08, 1.2, 0.6, 0.05, rgb(0x6f3f2b));
    void rand;
  };
  addTruck(-67, -49.5, 0.4, 0x401, 0);
  addTruck(67, 49.5, Math.PI + 0.3, 0x402, 1);
  addTruck(-108, 40, 1.7, 0x403, 2);
  addTruck(108, -40, -1.4, 0x404, 3);
  addTruck(64, 22, 0.7, 0x407, 0);
  addTruck(-60, 32, 2.3, 0x408, 2);

  // Antenna/radio masts at outer ring with beacon lights.
  const addMast = (x: number, z: number, height: number, seed: number): void => {
    const gy = ground(x, z);
    const col = rgb(0x555b5e);
    const baseR = 1.1;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addBeamWorld(metal, [x + sx * baseR, gy, z + sz * baseR], [x + sx * 0.22, gy + height, z + sz * 0.22], 0.09, 0.09, col, counter);
      }
    }
    const levels = Math.floor(height / 3.2);
    for (let l = 1; l <= levels; l += 1) {
      const t = l / levels;
      const r = baseR * (1 - t * 0.8);
      const y = gy + height * t;
      const corners: Array<[number, number]> = [[-r, -r], [r, -r], [r, r], [-r, r]];
      for (let c = 0; c < 4; c += 1) {
        const a = corners[c];
        const b = corners[(c + 1) % 4];
        addBeamWorld(metal, [x + a[0], y, z + a[1]], [x + b[0], y, z + b[1]], 0.06, 0.06, col, counter);
        if (c % 2 === 0) addBeamWorld(metal, [x + a[0], y, z + a[1]], [x + b[0], y - height / levels, z + b[1]], 0.045, 0.045, scaleRgb(col, 0.85), counter);
      }
    }
    addBox(emissive, x, gy + height + 0.25, z, 0.3, 0.3, 0.3, [1.0, 0.2, 0.14], 0, 0, 0, counter);
    void seed;
  };
  addMast(-214, -168, 24, 1);
  addMast(226, 152, 21, 2);
  addMast(-86, 230, 19, 3);
  // Water tower silhouette in outer west/north background.
  {
    const x = -246;
    const z = -68;
    const gy = ground(x, z);
    for (const [sx, sz] of [[-2.4, -2.4], [2.4, -2.4], [2.4, 2.4], [-2.4, 2.4]] as const) {
      addBeamWorld(matte, [x + sx, gy, z + sz], [x + sx * 0.55, gy + 13.5, z + sz * 0.55], 0.28, 0.28, rgb(0x6a6358), counter);
    }
    addCylinder(matte, x, gy + 13.2, z, 3.4, 4.4, 10, rgb(0x7d7466), counter, rgb(0x5b5348));
    addCylinder(matte, x, gy + 17.4, z, 3.6, 0.6, 10, rgb(0x4d463d), counter, rgb(0x4d463d));
  }

  // -------------------------------------------------------------------------
  // 6. Road surface decals: tire skids, oil stains, cracks, wear
  // -------------------------------------------------------------------------
  {
    const rand = mulberry32(0xdecaf);
    // Ground patches: gravel/dirt yards around town buildings, a worn concrete
    // plaza around the Crossing and packed-earth tracks to B/C break up the
    // flat grass into readable lots, alleys and town blocks.
    const patchJitter = (col: Rgb, ix: number, iz: number, seed = 0): Rgb => {
      const h = (Math.imul(ix + 17, 374761393) ^ Math.imul(iz + 31, 668265263) ^ Math.imul(seed + 7, 1274126177)) >>> 0;
      const f = 0.84 + ((h >>> 8) & 0xff) / 255 * 0.34;
      return [col[0] * f, col[1] * f, col[2] * f];
    };
    const addGroundPatch = (
      cx: number,
      cz: number,
      w: number,
      d: number,
      color: Rgb,
      cells = 2,
      jitter = true,
    ): void => {
      // Subdivide big patches so the quad follows the rolling terrain instead
      // of clipping into slopes (keeps yards/alleys/fields visible from above).
      const nx = Math.min(36, Math.max(cells, Math.ceil(w / 5.5)));
      const nz = Math.min(24, Math.max(cells, Math.ceil(d / 5.5)));
      for (let iz = 0; iz < nz; iz += 1) {
        for (let ix = 0; ix < nx; ix += 1) {
          const x0 = cx - w / 2 + (w * ix) / nx;
          const x1 = cx - w / 2 + (w * (ix + 1)) / nx;
          const z0 = cz - d / 2 + (d * iz) / nz;
          const z1 = cz - d / 2 + (d * (iz + 1)) / nz;
          const p = (x: number, z: number): [number, number, number] => [x, ground(x, z) + 0.06, z];
          const col = jitter ? patchJitter(color, Math.round(cx + x0), Math.round(cz + z0), cells) : color;
          pushQuad(decal, p(x0, z0), p(x1, z0), p(x1, z1), p(x0, z1), col);
        }
      }
    };
    const patchTones = [rgb(0x777061), rgb(0x857c69), rgb(0x696255), rgb(0x8b816d), rgb(0x7b7566)];
    let patchIdx = 0;
    for (const inst of instances) {
      if (inst.prefabId !== 'house-12x5x10' && inst.prefabId !== 'warehouse-24x8x16') continue;
      if (Math.abs(inst.x) > 146 || Math.abs(inst.z) > 146) continue;
      const halfX = inst.prefabId.startsWith('warehouse') ? 12 : 6;
      const halfZ = inst.prefabId.startsWith('warehouse') ? 8 : 5;
      const yaw = inst.yaw;
      const cw = Math.abs(Math.cos(yaw)) * (halfX * 2 + 3.6) + Math.abs(Math.sin(yaw)) * (halfZ * 2 + 3.6);
      const cd = Math.abs(Math.sin(yaw)) * (halfX * 2 + 3.6) + Math.abs(Math.cos(yaw)) * (halfZ * 2 + 3.6);
      addGroundPatch(inst.x, inst.z, cw, cd, patchTones[patchIdx % patchTones.length], 2);
      patchIdx += 1;
    }
    // Frontage paving between the main road and the first row of townhouses
    // (broken tiles of concrete/dirt so the street has no wide lawn gap).
    for (const side of [-1, 1]) {
      for (let x = -86; x < 86; x += 6) {
        if (Math.abs(x) < 13) continue;
        const tone = patchTones[(Math.abs(Math.round(x)) + (side > 0 ? 2 : 0)) % patchTones.length];
        addGroundPatch(x + 3, side * 10.2, 5.9, 5.8, tone, 1);
      }
      // Alley strips between the town block rows.
      for (const rowZ of [33.5, 46.5, 59.5, 72.5, 85.5]) {
        addGroundPatch(0, side * rowZ, 176, 4.6, patchTones[(Math.round(rowZ) + (side > 0 ? 1 : 0)) % patchTones.length], 5);
      }
      // Side-lane pavement in front of the east/west block columns.
      for (const colX of [86.5, 99.5, 112.5]) {
        for (let z = -82; z < 82; z += 8) {
          if (Math.abs(z) < 14) continue;
          addGroundPatch(side * colX, z + 4, 5.5, 7.8, patchTones[(Math.abs(Math.round(z)) + Math.round(colX)) % patchTones.length], 1);
        }
      }
    }
    // Worn concrete/asphalt plaza around the central Crossing.
    addGroundPatch(0, 0, 34, 30, rgb(0x55534d), 3);
    addGroundPatch(0, 0, 22, 20, rgb(0x62605a), 3);
    addGroundPatch(0, 0, 12, 12, rgb(0x6a665b), 2);
    // Packed-earth tracks from A toward B and C.
    for (const [tx, tz] of [[-95, -55], [95, 55]] as const) {
      const steps = 10;
      for (let i = 1; i < steps; i += 1) {
        const t = i / steps;
        const x = tx * t;
        const z = tz * t;
        addGroundPatch(x, z, 8.5, 8.5, patchTones[(i + (tx < 0 ? 1 : 0)) % patchTones.length], 2);
      }
    }
    // Outer farmland patchwork: striped crop/plough fields break up the outer
    // grass plain into readable countryside around the town silhouette.
    const fieldTones: Rgb[] = [
      rgb(0x5c6040), rgb(0x6c643d), rgb(0x5b5038), rgb(0x4e5a3c), rgb(0x6f6342), rgb(0x4b5540),
    ];
    const fields: Array<[number, number, number, number, number]> = [
      [-138, 112, 46, 34, 0], [138, -112, 46, 34, 1], [-136, -132, 44, 36, 2],
      [136, 132, 44, 36, 3], [0, 156, 58, 32, 4], [0, -156, 58, 32, 5],
      [-168, 4, 34, 58, 3], [168, -4, 34, 58, 0], [-152, 156, 40, 34, 1],
      [152, -156, 40, 34, 2], [-110, -156, 40, 30, 4], [110, 156, 40, 30, 5],
    ];
    for (let fi = 0; fi < fields.length; fi += 1) {
      const [fx, fz, fw, fd, tone] = fields[fi];
      const base = fieldTones[tone % fieldTones.length];
      const stripe = mixRgb(base, rgb(0x746b49), 0.38);
      // two lanes of striped cells alternating crop/fallow + dirt headland
      addGroundPatch(fx, fz, fw, fd, base, 6);
      addGroundPatch(fx, fz, fw - 4, fd - 5, stripe, 1, false);
      const rows = Math.floor(fd / 4);
      for (let r = 0; r < rows; r += 1) {
        if (r % 2 === 1) continue;
        const z0 = fz - fd / 2 + 2.5 + r * 4;
        const p = (x: number, z: number): [number, number, number] => [x, ground(x, z) + 0.062, z];
        const col = scaleRgb(base, 1.2);
        pushQuad(decal, p(fx - fw / 2 + 2.5, z0), p(fx + fw / 2 - 2.5, z0), p(fx + fw / 2 - 2.5, z0 + 1.7), p(fx - fw / 2 + 2.5, z0 + 1.7), col);
      }
    }
    // Unpaved/dirt shoulder blend patches along main road.
    for (let i = 0; i < 26; i += 1) {
      const x = -64 + rand() * 128;
      const side = rand() < 0.5 ? -1 : 1;
      const z = side * (3.2 + rand() * 1.8);
      const gy = ground(x, z) + 0.05;
      const w = 2.2 + rand() * 3.4;
      const d = 0.8 + rand() * 1.2;
      const col = mixRgb(rgb(0x5a503f), rgb(0x7a6d55), rand());
      pushQuad(
        decal,
        [x - w, gy, z - d * 0.4],
        [x + w, gy, z - d * 0.5],
        [x + w, gy, z + d * 0.5],
        [x - w, gy, z + d * 0.4],
        col,
      );
    }
    // Tire skid pairs + occasional single swerve.
    for (let i = 0; i < 18; i += 1) {
      const x0 = -60 + rand() * 120;
      const len = 5 + rand() * 14;
      const zBase = (rand() * 2 - 1) * 2.0;
      const curve = (rand() - 0.5) * 1.4;
      for (const lane of [-0.55, 0.55]) {
        const segs = Math.max(2, Math.round(len / 2.2));
        for (let s = 0; s < segs; s += 1) {
          const t0 = s / segs;
          const t1 = (s + 1) / segs;
          const xa = x0 + len * t0;
          const xb = x0 + len * t1;
          const za = zBase + lane + Math.sin(t0 * Math.PI) * curve;
          const zb = zBase + lane + Math.sin(t1 * Math.PI) * curve;
          const ya = ground(xa, za) + 0.07;
          const yb = ground(xb, zb) + 0.07;
          const halfW = 0.17;
          const col = scaleRgb(rgb(0x1b1a19), 0.8 + rand() * 0.4);
          pushQuad(
            decal,
            [xa, ya, za - halfW],
            [xb, yb, zb - halfW],
            [xb, yb, zb + halfW],
            [xa, ya, za + halfW],
            col,
          );
        }
      }
    }
    // Oil / stain blotches + cracks around Crossing pad.
    for (let i = 0; i < 28; i += 1) {
      const a = rand() * Math.PI * 2;
      const d = rand() * 20;
      const cx = Math.cos(a) * d;
      const cz = Math.sin(a) * d;
      const r = 0.4 + rand() * 1.2;
      const sides = 7;
      const col = mixRgb(rgb(0x33302b), rgb(0x474138), rand());
      for (let s = 0; s < sides; s += 1) {
        const a0 = (s / sides) * Math.PI * 2;
        const a1 = ((s + 1) / sides) * Math.PI * 2;
        const r0 = r * (0.7 + rand() * 0.4);
        const p0: [number, number, number] = [cx + Math.cos(a0) * r0, ground(cx + Math.cos(a0) * r0, cz + Math.sin(a0) * r0) + 0.065, cz + Math.sin(a0) * r0];
        const p1: [number, number, number] = [cx + Math.cos(a1) * r0, ground(cx + Math.cos(a1) * r0, cz + Math.sin(a1) * r0) + 0.065, cz + Math.sin(a1) * r0];
        pushTri(decal, [cx, ground(cx, cz) + 0.07, cz], p1, p0, col);
      }
    }
    // Thin crack lines radiating near A.
    for (let i = 0; i < 14; i += 1) {
      let a = rand() * Math.PI * 2;
      let x = (rand() * 2 - 1) * 24;
      let z = (rand() * 2 - 1) * 9;
      for (let s = 0; s < 6; s += 1) {
        const nx = x + Math.cos(a) * (0.9 + rand() * 0.7);
        const nz = z + Math.sin(a) * (0.9 + rand() * 0.7);
        const y = ground(x, z) + 0.075;
        const ny = ground(nx, nz) + 0.075;
        const w = 0.045;
        pushQuad(
          decal,
          [x, y, z - w],
          [nx, ny, nz - w],
          [nx, ny, nz + w],
          [x, y, z + w],
          rgb(0x191918),
        );
        x = nx;
        z = nz;
        a += (rand() - 0.5) * 0.9;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 7. Outer-ring village / industrial silhouettes (beyond the 200m playable)
  // -------------------------------------------------------------------------
  {
    const rand = mulberry32(0xfa4b);
    const wallPalette = [rgb(0x958d7c), rgb(0x827b6b), rgb(0x777872), rgb(0x84695a), rgb(0x69716c), rgb(0x9a9382), rgb(0x655e53), rgb(0x7a7366)];
    const roofPalette = [rgb(0x5c4034), rgb(0x474e4f), rgb(0x514037), rgb(0x3c4447), rgb(0x584d40), rgb(0x434645)];
    const windowDark = rgb(0x21282c);
    // Outer town satellites: clustered blocks (2-3 x 2 buildings each) around
    // the valley ring so the horizon reads as connected districts rather than
    // isolated boxes on grass; alternating roofs and window bands.
    const clusters = 12;
    for (let ci = 0; ci < clusters; ci += 1) {
      const angle = (ci / clusters) * Math.PI * 2 + 0.12 + (rand() - 0.5) * 0.08;
      const radius = 222 + (ci % 4) * 46 + rand() * 16; // 222..376
      const cx = Math.cos(angle) * radius;
      const cz = Math.sin(angle) * radius;
      const cols = ci % 2 === 0 ? 3 : 2;
      const rows = 2;
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const u = (c - (cols - 1) / 2) * 14.5 + (rand() - 0.5) * 1.2;
          const v = (r - (rows - 1) / 2) * 13.5 + (rand() - 0.5) * 1.2;
          const x = cx + Math.cos(angle) * v - Math.sin(angle) * u;
          const z = cz + Math.sin(angle) * v + Math.cos(angle) * u;
          if (Math.abs(x) > 470 || Math.abs(z) > 470) continue;
          if (Math.hypot(x, z) < 212) continue;
          const gy = ground(x, z);
          const yaw = -(angle + Math.PI / 2) + (rand() - 0.5) * 0.12;
          const w = 11 + rand() * 4;
          const d = 8 + rand() * 3;
          const h = 5.5 + rand() * 8.5;
          const wall = scaleRgb(wallPalette[Math.floor(rand() * wallPalette.length)], 0.86 + rand() * 0.26);
          const roof = roofPalette[Math.floor(rand() * roofPalette.length)];
          addBox(matte, x, gy + h / 2 - 1.2, z, w, h, d, wall, yaw, 0, 0, counter);
          // Gabled roof prism approximated by two sloped dark boxes + ridge.
          addBox(matte, x, gy + h - 1.15, z, w + 0.9, 0.26, d + 0.9, roof, yaw, 0, 0, counter);
          addBox(matte, x, gy + h - 0.2, z, w * 0.72, 0.9, d * 0.42, roof, yaw, 0, 0, counter);
          addBox(matte, x, gy + h - 1.9, z, w + 0.3, 0.16, d + 0.3, scaleRgb(wall, 0.7), yaw, 0, 0, counter);
          const floors = Math.max(1, Math.round((h - 2) / 3));
          for (let f = 0; f < floors; f += 1) {
            const wy = gy + 0.8 + f * 3.0;
            const bandW = Math.max(2.2, w * (0.55 + rand() * 0.22));
            // Two window bands per building face at 2m+ only (cheap silhouette).
            for (const side of [1, -1]) {
              const [wx, wz] = localToWorld(x, z, (rand() - 0.5) * 0.8, side * (d / 2 + 0.06), yaw);
              addBox(matte, wx, wy, wz, bandW, 0.95, 0.08, windowDark, yaw, 0, 0, counter);
            }
          }
          if (rand() < 0.35) {
            const [chx, chz] = localToWorld(x, z, w * 0.28, 0.35, yaw);
            addBox(matte, chx, gy + h + 0.9, chz, 0.8, 2.2, 0.8, scaleRgb(wall, 0.78), yaw, 0, 0, counter);
          }
          if (rand() < 0.22) {
            const [twx, twz] = localToWorld(x, z, -w * 0.25, -d * 0.1, yaw);
            addCylinder(metal, twx, gy + h + 0.9, twz, 1.1, 2.0, 8, rgb(0x4f5557), counter, rgb(0x3b4143));
          }
          stats.farBuildings += 1;
        }
      }
      // Occasional small industry compound: storage tanks at the cluster edge.
      if (ci % 3 === 1) {
        const tr = radius + 24;
        const tx0 = Math.cos(angle) * tr - Math.sin(angle) * 18;
        const tz0 = Math.sin(angle) * tr + Math.cos(angle) * 18;
        for (let ti = 0; ti < 3; ti += 1) {
          const tx = tx0 + Math.cos(angle) * ti * 8;
          const tz = tz0 + Math.sin(angle) * ti * 8;
          if (Math.abs(tx) > 470 || Math.abs(tz) > 470) continue;
          const gy = ground(tx, tz);
          addCylinder(matte, tx, gy - 0.8, tz, 3.0, 7.5 + (ti % 2) * 2, 10, rgb(0x7d7b70), counter, rgb(0x4e4c45));
          addCylinder(metal, tx, gy + 7.8 + (ti % 2) * 2, tz, 3.15, 0.8, 10, rgb(0x4d5152), counter, rgb(0x383c3d));
        }
      }
    }
    // Distant industrial silos cluster.
    for (const [bx, bz, count] of [[-286, 132, 3], [274, -146, 2], [90, 312, 2], [-120, -300, 3], [310, 120, 2], [-336, -40, 2], [40, -340, 2], [-60, 344, 2]] as const) {
      for (let i = 0; i < count; i += 1) {
        const x = bx + (i - count / 2) * 6.5;
        const z = bz + (i % 2) * 2;
        const gy = ground(x, z);
        addCylinder(matte, x, gy - 1, z, 3.0, 13 + i, 10, rgb(0x8a877c), counter, rgb(0x5e5b52));
        addCylinder(metal, x, gy + 12 + i, z, 3.2, 1.1, 10, rgb(0x575b5b), counter, rgb(0x3f4344));
      }
      stats.farBuildings += 1;
    }
  }

  const { group, disposables } = buildBuffers(accs);
  stats.boxes = counter.boxes;
  stats.triangles = Object.values(accs).reduce((sum, acc) => sum + acc.indices.length / 3, 0);
  return {
    group,
    stats,
    dispose(): void {
      for (const item of disposables) item.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}
