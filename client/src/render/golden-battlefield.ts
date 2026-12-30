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
      // A short sandbag stack against one wall corner + a few around the main door.
      const halfX = inst.prefabId.startsWith('warehouse') ? 12 : 6;
      const halfZ = inst.prefabId.startsWith('warehouse') ? 8 : 5;
      const [wx, wz] = localToWorld(inst.x, inst.z, -halfX + 1.8, halfZ + 0.6, inst.yaw);
      if (!inPrefab(wx, wz, 0.1)) addSandbagWall(wx, wz, inst.yaw, 3, 2, 0x23 + inst.id.length * 31);
    }
  }

  // -------------------------------------------------------------------------
  // 1b. Town street structure: sidewalks/curbs, street lamps, street furniture,
  //     yard walls, dumpsters, tire stacks, cone clusters and market stalls.
  //     Visually anchors the main lane as a real town street (non-colliding).
  // -------------------------------------------------------------------------
  {
    const slabTones = [rgb(0x928f85), rgb(0x88867d), rgb(0x9c988d), rgb(0x7e7f78)];
    const curbTone = rgb(0x6d6d67);
    const ironTone = rgb(0x3c4143);
    const steelTone = rgb(0x5a6266);
    const timber = [rgb(0x6f5a41), rgb(0x7c6649), rgb(0x62503a)];
    const sidewalkSpans: Array<[number, number]> = [[-78, -51], [-35, -15], [15, 35], [51, 78]];
    for (const [x0, x1] of sidewalkSpans) {
      for (const side of [-1, 1]) {
        for (let x = x0; x < x1; x += 4.5) {
          const len = Math.min(4.5, x1 - x);
          const cx = x + len / 2;
          const gy = ground(cx, side * 6.3);
          addBox(matte, cx, gy + 0.09, side * 6.3, len - 0.06, 0.18, 2.2, slabTones[(Math.round(x) + (side > 0 ? 1 : 0)) & 3], 0, 0, 0, counter);
          addBox(matte, cx, gy + 0.13, side * 5.02, len - 0.06, 0.26, 0.22, curbTone, 0, 0, 0, counter);
        }
        for (let x = x0 + 3; x < x1; x += 15) {
          const gy = ground(x, side * 5.3);
          addBox(metal, x, gy + 0.2, side * 5.3, 0.66, 0.06, 0.36, ironTone, 0, 0, 0, counter);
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
        addBox(emissive, lx, gy + 4.86, z - side * 1.05, 0.24, 0.06, 0.38, [0.82, 0.76, 0.6], 0, 0, 0, counter);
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
  }

  // -------------------------------------------------------------------------
  // 2. Procedural pines, bushes and scrub (inside flanks + outer ring)
  // -------------------------------------------------------------------------
  const trunkColor = rgb(0x4e4135);
  const pinePalette = [rgb(0x223429), rgb(0x293f2f), rgb(0x2e4632), rgb(0x1d2e23), rgb(0x314831), rgb(0x263a2c)];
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
    const layers = detail ? 5 : 4;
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

  // Replace the prefab tree-pine box canopy with a layered procedural crown at
  // every tree instance (the box canopy is skipped in chunk-builder for golden).
  for (const inst of instances) {
    if (inst.prefabId !== 'tree-pine') continue;
    const seed = 0x7ee + Math.round(inst.x * 13) * 7 + Math.round(inst.z * 17) * 3;
    const rand = mulberry32(seed >>> 0);
    const h = 6.2 + rand() * 2.6;
    addProceduralPine(inst.x, inst.z, h, seed >>> 0, true);
  }
  // Trees around lanes/building clusters/perimeter (deterministic scatter).
  {
    const rand = mulberry32(0x51a7e);
    let placed = 0;
    let attempts = 0;
    while (placed < 46 && attempts < 2000) {
      attempts += 1;
      const angle = rand() * Math.PI * 2;
      const radius = 78 + rand() * 118; // 78..196: around compounds / inner perimeter
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (Math.abs(x) > 196 || Math.abs(z) > 196) continue;
      if (inPrefab(x, z, 3.2) || inSpawn(x, z, 16)) continue;
      if (Math.hypot(x, z) < 52) continue; // keep A compound open for combat
      if (Math.abs(z) < 16 && Math.abs(x) < 120) continue; // main lane sightline
      const h = 5.5 + rand() * 5.5;
      addProceduralPine(x, z, h, Math.floor(rand() * 1e9), true);
      placed += 1;
    }
  }
  // Outer forest belt / tree lines beyond the playable 200m radius.
  {
    const rand = mulberry32(0xb0a7e);
    let placed = 0;
    let attempts = 0;
    while (placed < 155 && attempts < 2400) {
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
      addProceduralPine(x, z, h, Math.floor(rand() * 1e9), false);
      if (rand() < 0.22) addOrnamentalBush(x + (rand() - 0.5) * 6, z + (rand() - 0.5) * 6, 1.1 + rand() * 0.8, Math.floor(rand() * 1e9));
      placed += 1;
    }
  }
  // Bushes/scrub near building bases, craters and road shoulders (inside playable area).
  {
    const rand = mulberry32(0x5c2b);
    let placed = 0;
    let attempts = 0;
    while (placed < 120 && attempts < 2000) {
      attempts += 1;
      let x: number;
      let z: number;
      if (attempts % 3 !== 0) {
        // near existing building clusters / perimeter ring
        const inst = instances[Math.floor(rand() * instances.length)];
        if (!inst) break;
        const a = rand() * Math.PI * 2;
        const dist = 6 + rand() * 12;
        x = inst.x + Math.cos(a) * dist;
        z = inst.z + Math.sin(a) * dist;
      } else {
        const a = rand() * Math.PI * 2;
        const dist = 54 + rand() * 130;
        x = Math.cos(a) * dist;
        z = Math.sin(a) * dist;
      }
      if (Math.abs(x) > 190 || Math.abs(z) > 190) continue;
      if (inPrefab(x, z, 0.6) || inSpawn(x, z, 10)) continue;
      if (Math.abs(z) < 5.5 && Math.abs(x) < 90) continue; // road
      if (Math.hypot(x, z) < 13) continue; // central crossing pad
      addOrnamentalBush(x, z, 0.55 + rand() * 0.95, Math.floor(rand() * 1e9));
      placed += 1;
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
  const craterRim = [rgb(0x6b5c47), rgb(0x7b6950), rgb(0x5a4d3d)];
  const craterCore = rgb(0x473a2d);
  const addCrater = (x: number, z: number, r: number, seed: number): void => {
    const rand = mulberry32(seed);
    const slices = 10;
    const cy = ground(x, z);
    for (let i = 0; i < slices; i += 1) {
      const a0 = (i / slices) * Math.PI * 2;
      const a1 = ((i + 1) / slices) * Math.PI * 2;
      const rr = r * (0.85 + rand() * 0.2);
      const p0: [number, number, number] = [x + Math.cos(a0) * rr, ground(x + Math.cos(a0) * rr, z + Math.sin(a0) * rr) + 0.08, z + Math.sin(a0) * rr];
      const p1: [number, number, number] = [x + Math.cos(a1) * rr, ground(x + Math.cos(a1) * rr, z + Math.sin(a1) * rr) + 0.08, z + Math.sin(a1) * rr];
      const c: [number, number, number] = [x, cy + 0.1, z];
      pushTri(decal, c, p1, p0, craterCore);
      // rim wedge
      const rr2 = rr + r * 0.28;
      const q0: [number, number, number] = [x + Math.cos(a0) * rr2, ground(x + Math.cos(a0) * rr2, z + Math.sin(a0) * rr2) + 0.11, z + Math.sin(a0) * rr2];
      const q1: [number, number, number] = [x + Math.cos(a1) * rr2, ground(x + Math.cos(a1) * rr2, z + Math.sin(a1) * rr2) + 0.11, z + Math.sin(a1) * rr2];
      pushQuad(decal, p0, p1, q1, q0, craterRim[(i + seed) % craterRim.length]);
    }
    // Some dirt clods / stones thrown out around the rim.
    for (let i = 0; i < 3; i += 1) {
      const a = rand() * Math.PI * 2;
      const d = r + 0.5 + rand() * 1.2;
      const bx = x + Math.cos(a) * d;
      const bz = z + Math.sin(a) * d;
      addBox(matte, bx, ground(bx, bz) + 0.18, bz, 0.45 + rand() * 0.5, 0.3 + rand() * 0.25, 0.4 + rand() * 0.4, craterRim[i % 3], rand() * 6.28, 0.1, 0.1, counter);
    }
    stats.craters += 1;
  };
  craterSpots.forEach(([x, z, r], i) => addCrater(x, z, r, 0x1234 + i * 37));

  const rubbleColors = [rgb(0x8b877c), rgb(0x77736a), rgb(0xa39c8a), rgb(0x6a5d4c), rgb(0x8f6a52)];
  const addRubble = (cx: number, cz: number, radius: number, count: number, seed: number): void => {
    const rand = mulberry32(seed);
    for (let i = 0; i < count; i += 1) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * radius;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      const s = 0.25 + rand() * 0.65;
      addBox(
        matte,
        x,
        ground(x, z) + s * 0.25,
        z,
        s * (0.8 + rand() * 0.8),
        s * (0.5 + rand() * 0.5),
        s * (0.8 + rand() * 0.8),
        rubbleColors[Math.floor(rand() * rubbleColors.length)],
        rand() * 6.28,
        (rand() - 0.5) * 0.5,
        (rand() - 0.5) * 0.5,
        counter,
      );
    }
  };
  for (let i = 0; i < instances.length; i += 1) {
    const inst = instances[i];
    if (inst.prefabId === 'house-12x5x10' || inst.prefabId === 'warehouse-24x8x16') {
      const ox = inst.prefabId.startsWith('warehouse') ? 11.5 : 5.6;
      const oz = inst.prefabId.startsWith('warehouse') ? 7.6 : 4.7;
      for (const [lx, lz] of [[-ox, oz], [ox, -oz]] as const) {
        const [wx, wz] = localToWorld(inst.x, inst.z, lx, lz, inst.yaw);
        addRubble(wx, wz, 1.8, 3, 0x777 + i * 131 + Math.round(lx));
      }
    }
  }
  // Additional rubble near selected craters.
  for (const [x, z] of craterSpots.slice(0, 8)) addRubble(x + 1.4, z - 1.1, 1.2, 4, 0x999 + Math.round(x * 13));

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
    const addGroundPatch = (
      cx: number,
      cz: number,
      w: number,
      d: number,
      color: Rgb,
      cells = 2,
    ): void => {
      for (let iz = 0; iz < cells; iz += 1) {
        for (let ix = 0; ix < cells; ix += 1) {
          const x0 = cx - w / 2 + (w * ix) / cells;
          const x1 = cx - w / 2 + (w * (ix + 1)) / cells;
          const z0 = cz - d / 2 + (d * iz) / cells;
          const z1 = cz - d / 2 + (d * (iz + 1)) / cells;
          const p = (x: number, z: number): [number, number, number] => [x, ground(x, z) + 0.05, z];
          pushQuad(decal, p(x0, z0), p(x1, z0), p(x1, z1), p(x0, z1), color);
        }
      }
    };
    const patchTones = [rgb(0x625b4b), rgb(0x6d6554), rgb(0x585144), rgb(0x736b59)];
    let patchIdx = 0;
    for (const inst of instances) {
      if (inst.prefabId !== 'house-12x5x10' && inst.prefabId !== 'warehouse-24x8x16') continue;
      if (Math.abs(inst.x) > 140 || Math.abs(inst.z) > 140) continue;
      const halfX = inst.prefabId.startsWith('warehouse') ? 12 : 6;
      const halfZ = inst.prefabId.startsWith('warehouse') ? 8 : 5;
      const yaw = inst.yaw;
      // Yard rectangle aligned to the building (axis-aligned instances in practice).
      const cw = Math.abs(Math.cos(yaw)) * (halfX * 2 + 3.6) + Math.abs(Math.sin(yaw)) * (halfZ * 2 + 3.6);
      const cd = Math.abs(Math.sin(yaw)) * (halfX * 2 + 3.6) + Math.abs(Math.cos(yaw)) * (halfZ * 2 + 3.6);
      addGroundPatch(inst.x, inst.z, cw, cd, patchTones[patchIdx % patchTones.length], 3);
      patchIdx += 1;
    }
    // Dirt/gravel shoulders and verge pads along the spawn street.
    for (let x = -74; x <= 74; x += 13) {
      if (Math.abs(x) < 14) continue;
      for (const side of [-1, 1]) {
        const z = side * (8.9 + (Math.abs(Math.round(x)) % 3) * 1.1);
        addGroundPatch(x, z, 3.6, 2.4, patchTones[(Math.abs(Math.round(x)) + (side > 0 ? 1 : 0)) % patchTones.length], 1);
      }
    }
    // Worn concrete/asphalt plaza around the central Crossing.
    addGroundPatch(0, 0, 34, 30, rgb(0x5c5952), 4);
    addGroundPatch(0, 0, 22, 20, rgb(0x66645c), 3);
    // Packed-earth tracks from A toward B and C.
    for (const [tx, tz] of [[-95, -55], [95, 55]] as const) {
      const steps = 8;
      for (let i = 1; i < steps; i += 1) {
        const t = i / steps;
        const x = tx * t;
        const z = tz * t;
        addGroundPatch(x, z, 7.5, 7.5, patchTones[(i + (tx < 0 ? 1 : 0)) % patchTones.length], 2);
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
    let placed = 0;
    let attempts = 0;
    while (placed < 64 && attempts < 650) {
      attempts += 1;
      const angle = (placed / 64) * Math.PI * 2 + (rand() - 0.5) * 0.22;
      const radius = 228 + rand() * 190; // 228..418
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (Math.abs(x) > 450 || Math.abs(z) > 450) continue;
      // Avoid placing over outer-yard playable-ish flanks? all beyond 238 ok.
      const gy = ground(x, z);
      const yaw = angle + Math.PI / 2 + (rand() - 0.5) * 0.8;
      const w = 10 + rand() * 12;
      const d = 8 + rand() * 9;
      const h = 5.5 + rand() * 8.5;
      const wall = scaleRgb(wallPalette[Math.floor(rand() * wallPalette.length)], 0.85 + rand() * 0.3);
      const roof = roofPalette[Math.floor(rand() * roofPalette.length)];
      addBox(matte, x, gy + h / 2 - 1.2, z, w, h, d, wall, yaw, 0, 0, counter);
      // Roof: gable prism approximated by a slightly larger dark slab + ridge box.
      addBox(matte, x, gy + h - 1.15, z, w + 0.9, 0.28, d + 0.9, roof, yaw, 0, 0, counter);
      addBox(matte, x, gy + h - 0.2, z, w * 0.72, 0.9, d * 0.42, roof, yaw, 0.0, 0, counter);
      // Floor window bands on both long faces (cheap silhouette detail).
      const floors = Math.max(1, Math.round((h - 2) / 3));
      for (let f = 0; f < floors; f += 1) {
        const wy = gy + 0.8 + f * 3.0;
        const bandW = Math.max(2.5, w * (0.62 + rand() * 0.2));
        for (const side of [1, -1]) {
          const [wx, wz] = localToWorld(x, z, (rand() - 0.5) * 1.2, side * (d / 2 + 0.06), yaw);
          addBox(matte, wx, wy, wz, bandW, 1.05, 0.08, windowDark, yaw, 0, 0, counter);
        }
      }
      // Occasional ruined gap or chimney / water tank silhouette.
      if (rand() < 0.35) {
        const [cx, cz] = localToWorld(x, z, w * 0.28, 0.35, yaw);
        addBox(matte, cx, gy + h + 0.9, cz, 0.8, 2.2, 0.8, scaleRgb(wall, 0.8), yaw, 0, 0, counter);
      }
      if (rand() < 0.25) {
        const [cx, cz] = localToWorld(x, z, -w * 0.25, -d * 0.1, yaw);
        addCylinder(metal, cx, gy + h + 0.9, cz, 1.1, 2.0, 8, rgb(0x565d5f), counter, rgb(0x3f4547));
      }
      // Breaks up the outer plain: fencing / low wall line beside some buildings.
      if (rand() < 0.4) addRubble(x + (rand() - 0.5) * w, z + (rand() - 0.5) * d, 5, 5, Math.floor(rand() * 1e9));
      placed += 1;
      stats.farBuildings += 1;
    }
    // Distant industrial silos cluster.
    for (const [bx, bz, count] of [[-286, 132, 3], [274, -146, 2], [90, 312, 2], [-120, -300, 3], [310, 120, 2]] as const) {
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
