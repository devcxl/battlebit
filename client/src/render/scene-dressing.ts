import * as THREE from 'three';
import { WORLD_LIGHTING } from './lighting';
import { sampleHeight, type RenderPackage } from './world-package';
import { fbm2D, valueNoise2D } from './terrain-style';

/**
 * 程序化场景观感层（纯自有生成，无外部贴图/模型）：
 * - 渐变天空穹顶（太阳光晕 + 程序化云带，经色调映射/色彩空间输出与主场景一致）
 * - 远景低模山脉环（仅 2km 大图）
 * - 低模云团
 * - 据点/出生区之间的道路与中心标线（贴合地形，仅视觉不参与碰撞）
 * - 实例化草丛/岩石（非碰撞装饰，提升近地细节）
 */
export interface SceneEnvironment {
  group: THREE.Group;
  update(camera: THREE.Camera): void;
  dispose(): void;
  stats: {
    sky: boolean;
    mountains: boolean;
    clouds: number;
    outerPlain: boolean;
    roadSegments: number;
    markingDashes: number;
    grassInstances: number;
    rockInstances: number;
  };
}

interface RoadNode {
  x: number;
  z: number;
}

interface Route {
  points: RoadNode[];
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

function colorOf(hex: number): THREE.Color {
  return new THREE.Color(hex);
}

function buildRoutes(pkg: RenderPackage): Route[] {
  const cps = pkg.controlPoints.map((cp) => ({ x: cp.position[0], z: cp.position[2] }));
  const routes: Route[] = [];
  const half = pkg.terrain.size / 2 - 12;
  const clampNode = (p: RoadNode): RoadNode => ({
    x: Math.max(-half, Math.min(half, p.x)),
    z: Math.max(-half, Math.min(half, p.z)),
  });

  const addRoute = (a: RoadNode, b: RoadNode, bend: number): void => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 8) return;
    const nx = -dz / dist;
    const nz = dx / dist;
    const mid = clampNode({
      x: (a.x + b.x) / 2 + nx * bend,
      z: (a.z + b.z) / 2 + nz * bend,
    });
    const steps = Math.max(4, Math.ceil(dist / 10));
    const points: RoadNode[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const inv = 1 - t;
      // 二次贝塞尔：轻微自然弯曲，避免笔直贴图感
      const x = inv * inv * a.x + 2 * inv * t * mid.x + t * t * b.x;
      const z = inv * inv * a.z + 2 * inv * t * mid.z + t * t * b.z;
      points.push(clampNode({ x, z }));
    }
    routes.push({ points });
  };

  // 据点之间最小生成树（Prim）+ 两端出生区接入最近据点
  if (cps.length > 1) {
    const inTree = new Set<number>([0]);
    while (inTree.size < cps.length) {
      let best: { a: number; b: number; d: number } | null = null;
      for (const a of inTree) {
        for (let b = 0; b < cps.length; b += 1) {
          if (inTree.has(b)) continue;
          const d = Math.hypot(cps[a].x - cps[b].x, cps[a].z - cps[b].z);
          if (!best || d < best.d) best = { a, b, d };
        }
      }
      if (!best) break;
      inTree.add(best.b);
      addRoute(cps[best.a], cps[best.b], ((best.a + best.b) % 3 - 1) * Math.min(36, best.d * 0.06));
    }
  }
  for (const zone of pkg.spawnZones) {
    const center = clampNode({
      x: (zone.min[0] + zone.max[0]) / 2,
      z: (zone.min[2] + zone.max[2]) / 2,
    });
    if (cps.length === 0) continue;
    let nearest = 0;
    let nearestD = Infinity;
    for (let i = 0; i < cps.length; i += 1) {
      const d = Math.hypot(cps[i].x - center.x, cps[i].z - center.z);
      if (d < nearestD) {
        nearestD = d;
        nearest = i;
      }
    }
    addRoute(center, cps[nearest], (zone.team === 'blue' ? 1 : -1) * Math.min(24, nearestD * 0.04));
  }
  return routes;
}

function isOnPad(pkg: RenderPackage, x: number, z: number): boolean {
  const golden = pkg.mapId === 'golden-frontline';
  for (const cp of pkg.controlPoints) {
    if (Math.hypot(x - cp.position[0], z - cp.position[2]) < cp.radius * (golden ? 0.36 : 0.92)) {
      return true;
    }
  }
  for (const zone of pkg.spawnZones) {
    const minX = Math.min(zone.min[0], zone.max[0]);
    const maxX = Math.max(zone.min[0], zone.max[0]);
    const minZ = Math.min(zone.min[2], zone.max[2]);
    const maxZ = Math.max(zone.min[2], zone.max[2]);
    if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) return true;
  }
  return false;
}

interface BufferAccumulator {
  positions: number[];
  normals: number[];
  colors: number[];
  uvs: number[];
  indices: number[];
}

function pushQuad(
  acc: BufferAccumulator,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  color: THREE.Color,
): void {
  const base = acc.positions.length / 3;
  for (const p of [p0, p1, p2, p3]) {
    acc.positions.push(p[0], p[1], p[2]);
    acc.normals.push(0, 1, 0);
    acc.colors.push(color.r, color.g, color.b);
    acc.uvs.push(p[0] / 4, p[2] / 4);
  }
  // p0/p1 为近端左右，p2/p3 为远端左右；逆时针朝上
  acc.indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
}

function buildRoads(
  pkg: RenderPackage,
  routes: Route[],
): {
  roadGeometry: THREE.BufferGeometry | null;
  markingGeometry: THREE.BufferGeometry | null;
  roadSegments: number;
  markingDashes: number;
} {
  const road: BufferAccumulator = { positions: [], normals: [], colors: [], uvs: [], indices: [] };
  const markings: BufferAccumulator = { positions: [], normals: [], colors: [], uvs: [], indices: [] };
  const asphalt = colorOf(0x3c4246);
  const shoulder = colorOf(0x6d644f);
  const markingColor = colorOf(0xd8cf9a);
  const roadHalf = 3.2;
  const shoulderHalf = 4.9;
  const golden = pkg.mapId === 'golden-frontline';
  let roadSegments = 0;
  let markingDashes = 0;

  for (const route of routes) {
    const pts = route.points;
    if (pts.length < 2) continue;
    const leftEdge: Array<{ x: number; y: number; z: number }> = [];
    const rightEdge: Array<{ x: number; y: number; z: number }> = [];
    const center: Array<{ x: number; y: number; z: number; tx: number; tz: number }> = [];
    for (let i = 0; i < pts.length; i += 1) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      const nx = -tz;
      const nz = tx;
      const c = pts[i];
      const cy = sampleHeight(pkg.terrain, c.x, c.z) + 0.16;
      center.push({ x: c.x, y: cy, z: c.z, tx, tz });
      leftEdge.push({ x: c.x + nx * (roadHalf + 1.7), y: 0, z: c.z + nz * (roadHalf + 1.7) });
      rightEdge.push({ x: c.x - nx * (roadHalf + 1.7), y: 0, z: c.z - nz * (roadHalf + 1.7) });
    }
    for (let i = 0; i < pts.length - 1; i += 1) {
      const c0 = center[i];
      const c1 = center[i + 1];
      const n0x = -c0.tz;
      const n0z = c0.tx;
      const n1x = -c1.tz;
      const n1z = c1.tx;
      const l0x = c0.x + n0x * shoulderHalf;
      const l0z = c0.z + n0z * shoulderHalf;
      const r0x = c0.x - n0x * shoulderHalf;
      const r0z = c0.z - n0z * shoulderHalf;
      const l1x = c1.x + n1x * shoulderHalf;
      const l1z = c1.z + n1z * shoulderHalf;
      const r1x = c1.x - n1x * shoulderHalf;
      const r1z = c1.z - n1z * shoulderHalf;
      const y0 = sampleHeight(pkg.terrain, c0.x, c0.z) + 0.12;
      const y1 = sampleHeight(pkg.terrain, c1.x, c1.z) + 0.12;
      // 左路肩
      pushQuad(
        road,
        [l0x, y0, l0z],
        [c0.x + n0x * roadHalf, y0 + 0.02, c0.z + n0z * roadHalf],
        [l1x, y1, l1z],
        [c1.x + n1x * roadHalf, y1 + 0.02, c1.z + n1z * roadHalf],
        shoulder,
      );
      // 沥青路面
      pushQuad(
        road,
        [c0.x + n0x * roadHalf, y0 + 0.02, c0.z + n0z * roadHalf],
        [c0.x - n0x * roadHalf, y0 + 0.02, c0.z - n0z * roadHalf],
        [c1.x + n1x * roadHalf, y1 + 0.02, c1.z + n1z * roadHalf],
        [c1.x - n1x * roadHalf, y1 + 0.02, c1.z - n1z * roadHalf],
        asphalt,
      );
      // 右路肩
      pushQuad(
        road,
        [c0.x - n0x * roadHalf, y0 + 0.02, c0.z - n0z * roadHalf],
        [r0x, y0, r0z],
        [c1.x - n1x * roadHalf, y1 + 0.02, c1.z - n1z * roadHalf],
        [r1x, y1, r1z],
        shoulder,
      );
      roadSegments += 1;
    }
    // 中心虚线：每 10m 一段 3.2m 长、0.26m 宽
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = center[i];
      const b = center[i + 1];
      if (i % 2 !== 0) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      const tx = dx / len;
      const tz = dz / len;
      const nx = -tz;
      const nz = tx;
      const dashLen = Math.min(3.2, len);
      const hw = 0.13;
      const sx = a.x + tx * 0.6;
      const sz = a.z + tx * 0.6;
      const ex = sx + tx * dashLen;
      const ez = sz + tz * dashLen;
      const sy = sampleHeight(pkg.terrain, sx, sz) + 0.24;
      const ey = sampleHeight(pkg.terrain, ex, ez) + 0.24;
      pushQuad(
        markings,
        [sx + nx * hw, sy, sz + nz * hw],
        [sx - nx * hw, sy, sz - nz * hw],
        [ex + nx * hw, ey, ez + nz * hw],
        [ex - nx * hw, ey, ez - nz * hw],
        markingColor,
      );
      markingDashes += 1;
    }
    if (golden) {
      // Worn road edge lines along both shoulders.
      const edgeColor = colorOf(0xb9b6a4);
      const edgeOffset = roadHalf - 0.22;
      const ew = 0.11;
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = center[i];
        const b = center[i + 1];
        for (const side of [-1, 1]) {
          const nax = -a.tz * side;
          const naz = a.tx * side;
          const nbx = -b.tz * side;
          const nbz = b.tx * side;
          const s0x = a.x + nax * edgeOffset;
          const s0z = a.z + naz * edgeOffset;
          const e0x = b.x + nbx * edgeOffset;
          const e0z = b.z + nbz * edgeOffset;
          const s1x = a.x + nax * (edgeOffset + ew);
          const s1z = a.z + naz * (edgeOffset + ew);
          const e1x = b.x + nbx * (edgeOffset + ew);
          const e1z = b.z + nbz * (edgeOffset + ew);
          const sy0 = sampleHeight(pkg.terrain, s0x, s0z) + 0.23;
          const sy1 = sampleHeight(pkg.terrain, e0x, e0z) + 0.23;
          const sy2 = sampleHeight(pkg.terrain, s1x, s1z) + 0.23;
          const sy3 = sampleHeight(pkg.terrain, e1x, e1z) + 0.23;
          if (side > 0) {
            pushQuad(
              markings,
              [s1x, sy2, s1z],
              [s0x, sy0, s0z],
              [e1x, sy3, e1z],
              [e0x, sy1, e0z],
              edgeColor,
            );
          } else {
            pushQuad(
              markings,
              [s0x, sy0, s0z],
              [s1x, sy2, s1z],
              [e0x, sy1, e0z],
              [e1x, sy3, e1z],
              edgeColor,
            );
          }
          markingDashes += 1;
        }
      }
    }
  }
  if (golden) {
    // Spawn exits: team-coloured zebra crossing + stop line facing the lane.
    for (const zone of pkg.spawnZones) {
      const cx = (zone.min[0] + zone.max[0]) / 2;
      const cz = (zone.min[2] + zone.max[2]) / 2;
      const sign = cx < 0 ? 1 : -1;
      const barColor = colorOf(0xd7d2bd);
      const accentColor = colorOf(zone.team === 'blue' ? 0x6ea9dc : 0xd87a70);
      const crossX = cx + sign * 4.6;
      for (let i = -2; i <= 2; i += 1) {
        const z = cz + i * 1.15;
        const y = sampleHeight(pkg.terrain, crossX, z) + 0.24;
        pushQuad(
          markings,
          [crossX - 0.9, y, z + 0.2],
          [crossX - 0.9, y, z - 0.2],
          [crossX + 0.9, y, z + 0.2],
          [crossX + 0.9, y, z - 0.2],
          i === 0 ? accentColor : barColor,
        );
        markingDashes += 1;
      }
      const stopX = cx + sign * 6.4;
      const stopY0 = sampleHeight(pkg.terrain, stopX, cz - 3.0) + 0.24;
      const stopY1 = sampleHeight(pkg.terrain, stopX, cz + 3.0) + 0.24;
      pushQuad(
        markings,
        [stopX - 0.18, stopY0, cz - 3.0],
        [stopX + 0.18, stopY0, cz - 3.0],
        [stopX - 0.18, stopY1, cz + 3.0],
        [stopX + 0.18, stopY1, cz + 3.0],
        colorOf(0xcfc496),
      );
      markingDashes += 1;
    }
    // Capture-pad ring around A (faded paint, 16 arc segments).
    const cp = pkg.controlPoints.find((c) => c.id === 'A') ?? pkg.controlPoints[0];
    if (cp) {
      const ringColor = colorOf(0xc9c2a2);
      const innerColor = colorOf(0x8e8a78);
      const radius = 9.2;
      const segs = 18;
      const width = 0.22;
      for (let i = 0; i < segs; i += 1) {
        if (i % 6 === 5) continue; // painted gaps
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const r0 = radius;
        const r1 = radius + width;
        const pts2: Array<[number, number, number]> = [];
        for (const [ang, rr] of [[a0, r0], [a1, r0], [a1, r1], [a0, r1]] as const) {
          const px = cp.position[0] + Math.cos(ang) * rr;
          const pz = cp.position[2] + Math.sin(ang) * rr;
          pts2.push([px, sampleHeight(pkg.terrain, px, pz) + 0.25, pz]);
        }
        pushQuad(markings, pts2[0], pts2[3], pts2[1], pts2[2], ringColor);
        markingDashes += 1;
      }
      // Inner dashed circle for layered capture-pad readability.
      for (let i = 0; i < 8; i += 1) {
        if (i % 2 === 1) continue;
        const a0 = (i / 8) * Math.PI * 2;
        const a1 = ((i + 0.8) / 8) * Math.PI * 2;
        const rr = 4.6;
        const p0: [number, number, number] = [
          cp.position[0] + Math.cos(a0) * rr,
          0,
          cp.position[2] + Math.sin(a0) * rr,
        ];
        const p1: [number, number, number] = [
          cp.position[0] + Math.cos(a1) * rr,
          0,
          cp.position[2] + Math.sin(a1) * rr,
        ];
        p0[1] = sampleHeight(pkg.terrain, p0[0], p0[2]) + 0.25;
        p1[1] = sampleHeight(pkg.terrain, p1[0], p1[2]) + 0.25;
        const p2: [number, number, number] = [
          cp.position[0] + Math.cos(a0) * (rr + 0.16),
          0,
          cp.position[2] + Math.sin(a0) * (rr + 0.16),
        ];
        const p3: [number, number, number] = [
          cp.position[0] + Math.cos(a1) * (rr + 0.16),
          0,
          cp.position[2] + Math.sin(a1) * (rr + 0.16),
        ];
        p2[1] = sampleHeight(pkg.terrain, p2[0], p2[2]) + 0.25;
        p3[1] = sampleHeight(pkg.terrain, p3[0], p3[2]) + 0.25;
        pushQuad(markings, p0, p2, p1, p3, innerColor);
        markingDashes += 1;
      }
    }
  }
  const toGeometry = (acc: BufferAccumulator): THREE.BufferGeometry | null => {
    if (acc.positions.length === 0) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(acc.positions, 3),
    );
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
    geometry.setIndex(acc.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  };
  return {
    roadGeometry: toGeometry(road),
    markingGeometry: toGeometry(markings),
    roadSegments,
    markingDashes,
  };
}

function buildMountainRing(pkg: RenderPackage): THREE.BufferGeometry | null {
  const size = pkg.terrain.size;
  if (size < 1000) return null;
  const segments = 128;
  // 环带放在方形地形角点（半径 size*0.707）之外，避免穿过地形边缘
  const inner = size * 0.74;
  const ridge = size * 0.8;
  const outer = size * 0.94;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const baseColor = colorOf(0x5f727b);
  const peakColor = colorOf(0x93a8b4);
  const footColor = colorOf(0x63746b);
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const noise = fbm2D(ca * 2.3 + 4.1, sa * 2.3 - 1.7, 3);
    const sharp = valueNoise2D(ca * 5.5, sa * 5.5);
    const peak = 55 + noise * 170 + sharp * 70;
    // inner foot
    positions.push(ca * inner, -12, sa * inner);
    colors.push(footColor.r, footColor.g, footColor.b);
    // ridge (two points offset for low-poly ridge width)
    positions.push(ca * ridge, peak, sa * ridge);
    colors.push(peakColor.r, peakColor.g, peakColor.b);
    // outer foot
    positions.push(ca * outer, -4, sa * outer);
    colors.push(baseColor.r, baseColor.g, baseColor.b);
  }
  const row = 3;
  for (let i = 0; i < segments; i += 1) {
    const a = i * row;
    const b = (i + 1) * row;
    // 逆时针朝上/朝内，保证法线指向天空而非地下
    // inner skirt（面向地图内部）
    indices.push(a, b, a + 1, b, b + 1, a + 1);
    // outer slope
    indices.push(a + 1, b + 1, a + 2, b + 1, b + 2, a + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function buildClouds(pkg: RenderPackage, seed: number): {
  geometry: THREE.BufferGeometry | null;
  clusters: number;
} {
  const rand = mulberry32(seed);
  const base = new THREE.IcosahedronGeometry(1, 0);
  const basePos = base.getAttribute('position');
  const baseIndex = base.getIndex();
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const size = pkg.terrain.size;
  const clusters = size >= 1000 ? 16 : 8;
  let vertexOffset = 0;
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  for (let c = 0; c < clusters; c += 1) {
    const angle = (c / clusters) * Math.PI * 2 + rand() * 0.4;
    const radius = size * (0.18 + rand() * 0.5);
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;
    const cy = size * 0.09 + rand() * size * 0.07;
    const puffs = 3 + Math.floor(rand() * 3);
    for (let p = 0; p < puffs; p += 1) {
      const sx = 28 + rand() * 52;
      const sy = 9 + rand() * 10;
      const sz = 24 + rand() * 44;
      const ox = (rand() - 0.5) * 70;
      const oz = (rand() - 0.5) * 40;
      const oy = (rand() - 0.5) * 8;
      quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * Math.PI);
      matrix.compose(
        new THREE.Vector3(cx + ox, cy + oy, cz + oz),
        quat,
        new THREE.Vector3(sx, sy, sz),
      );
      const v = new THREE.Vector3();
      for (let i = 0; i < basePos.count; i += 1) {
        v.set(basePos.getX(i), basePos.getY(i), basePos.getZ(i)).applyMatrix4(matrix);
        positions.push(v.x, v.y, v.z);
        normals.push(0, 1, 0);
      }
      if (baseIndex) {
        for (let i = 0; i < baseIndex.count; i += 1) {
          indices.push(baseIndex.getX(i) + vertexOffset);
        }
      }
      vertexOffset += basePos.count;
    }
  }
  base.dispose();
  if (positions.length === 0) return { geometry: null, clusters: 0 };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, clusters };
}

function buildGrassGeometry(): THREE.BufferGeometry {
  // 3 片交叉三角草叶，低模轮廓明显、共 3 三角形
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * Math.PI;
    const dx = Math.cos(a) * 0.28;
    const dz = Math.sin(a) * 0.28;
    const base = positions.length / 3;
    positions.push(-dx, 0, -dz, dx, 0, dz, 0, 0.72, 0);
    normals.push(0, 0.7, 0.7, 0, 0.7, 0.7, 0, 1, 0);
    indices.push(base, base + 1, base + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

function buildRocksGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(0.55, 0);
  geometry.computeBoundingSphere();
  return geometry;
}

function distanceToRoutes(routes: Route[], x: number, z: number): number {
  let best = Infinity;
  for (const route of routes) {
    const pts = route.points;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 1e-6 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = a.x + dx * t;
      const pz = a.z + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d < best) best = d;
    }
  }
  return best;
}

function scatterInstances(
  pkg: RenderPackage,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  count: number,
  seed: number,
  options: {
    palette: number[];
    heightRange: [number, number];
    widthRange: [number, number];
    yOffset?: number;
    avoidPads: boolean;
    avoidRoutes?: Route[];
  },
): THREE.InstancedMesh | null {
  const half = Math.min(pkg.playableSize / 2, pkg.terrain.size / 2 - 8);
  if (half <= 0) return null;
  const rand = mulberry32(seed);
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const color = new THREE.Color();
  const colors = options.palette.map((hex) => new THREE.Color(hex));
  let placed = 0;
  let attempts = 0;
  while (placed < count && attempts < count * 6) {
    attempts += 1;
    const x = (rand() * 2 - 1) * half;
    const z = (rand() * 2 - 1) * half;
    if (options.avoidPads && isOnPad(pkg, x, z)) continue;
    if (options.avoidRoutes && distanceToRoutes(options.avoidRoutes, x, z) < 4.6) continue;
    const y = sampleHeight(pkg.terrain, x, z) + (options.yOffset ?? 0);
    const [minH, maxH] = options.heightRange;
    const [minW, maxW] = options.widthRange;
    const h = minH + rand() * (maxH - minH);
    const w = minW + rand() * (maxW - minW);
    quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * Math.PI * 2);
    pos.set(x, y, z);
    scale.set(w, h, w);
    matrix.compose(pos, quat, scale);
    mesh.setMatrixAt(placed, matrix);
    color.copy(colors[Math.floor(rand() * colors.length) % colors.length]);
    mesh.setColorAt(placed, color);
    placed += 1;
  }
  mesh.count = placed;
  if (placed === 0) {
    mesh.dispose();
    return null;
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.name = 'dressing:' + (geometry.name || 'instances');
  return mesh;
}

function buildSky(pkg: RenderPackage): THREE.Mesh {
  const size = pkg.terrain.size;
  const radius = Math.max(1000, size * 2.05);
  const geometry = new THREE.SphereGeometry(radius, 32, 16);
  const sunDir = new THREE.Vector3(...WORLD_LIGHTING.sunOffset).normalize();
  const material = new THREE.ShaderMaterial({
    name: 'sky-dome',
    uniforms: {
      uZenith: { value: new THREE.Color(WORLD_LIGHTING.skyZenith) },
      uHorizon: { value: new THREE.Color(WORLD_LIGHTING.skyHorizon) },
      uGround: { value: new THREE.Color(WORLD_LIGHTING.skyGround) },
      uSunColor: { value: new THREE.Color(WORLD_LIGHTING.sunDisc) },
      uSunDir: { value: sunDir },
      uCloudColor: { value: new THREE.Color(WORLD_LIGHTING.cloudColor) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform vec3 uCloudColor;
      varying vec3 vDir;
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      float fbm2(vec2 p) {
        float s = 0.0;
        float a = 0.5;
        for (int i = 0; i < 3; i++) {
          s += noise2(p) * a;
          p = p * 2.03 + vec2(11.3, 7.7);
          a *= 0.5;
        }
        return s / 0.875;
      }
      void main() {
        vec3 dir = normalize(vDir);
        float h = clamp(dir.y, -1.0, 1.0);
        vec3 sky = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55));
        sky = mix(sky, uGround, smoothstep(0.0, -0.28, h));
        float sun = max(dot(dir, normalize(uSunDir)), 0.0);
        sky += uSunColor * (pow(sun, 512.0) * 4.0 + pow(sun, 8.0) * 0.22);
        if (h > 0.015) {
          vec2 cuv = dir.xz / (dir.y + 0.18) * 0.6;
          float cloud = smoothstep(0.54, 0.8, fbm2(cuv + vec2(1.7, -0.4)));
          sky = mix(sky, uCloudColor, cloud * smoothstep(0.015, 0.16, h) * 0.55);
        }
        gl_FragColor = vec4(sky, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'sky:dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  return mesh;
}

export function buildSceneEnvironment(pkg: RenderPackage): SceneEnvironment {
  const group = new THREE.Group();
  group.name = `environment:${pkg.mapId}`;
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const stats: SceneEnvironment['stats'] = {
    sky: false,
    mountains: false,
    clouds: 0,
    outerPlain: false,
    roadSegments: 0,
    markingDashes: 0,
    grassInstances: 0,
    rockInstances: 0,
  };

  const track = <T extends THREE.BufferGeometry>(geo: T): T => {
    geometries.push(geo);
    return geo;
  };
  const trackMat = <T extends THREE.Material>(mat: T): T => {
    materials.push(mat);
    return mat;
  };

  // 天空穹顶
  const sky = buildSky(pkg);
  group.add(sky);
  track(sky.geometry);
  trackMat(sky.material as THREE.Material);
  stats.sky = true;

  // 远景地形外围平原（填补方形地形与环形山脉之间的空隙）
  if (pkg.terrain.size >= 1000) {
    const plainGeometry = track(new THREE.CircleGeometry(pkg.terrain.size * 1.3, 48));
    plainGeometry.rotateX(-Math.PI / 2);
    plainGeometry.translate(0, pkg.bounds.min[1] - 2, 0);
    plainGeometry.computeBoundingSphere();
    const plainMaterial = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5f7d8a,
        roughness: 0.38,
        metalness: 0.05,
      }),
    );
    const plain = new THREE.Mesh(plainGeometry, plainMaterial);
    plain.name = 'environment:outer-plain';
    plain.receiveShadow = false;
    plain.castShadow = false;
    group.add(plain);
    stats.outerPlain = true;
  }

  // 远景山脉（仅 2km 大图）
  const mountainGeometry = buildMountainRing(pkg);
  if (mountainGeometry) {
    track(mountainGeometry);
    const mountainMaterial = trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 1,
        metalness: 0,
        flatShading: true,
      }),
    );
    const mountains = new THREE.Mesh(mountainGeometry, mountainMaterial);
    mountains.name = 'environment:mountains';
    mountains.receiveShadow = false;
    mountains.castShadow = false;
    group.add(mountains);
    stats.mountains = true;
  }

  // 低模云团
  const seedBase = Array.from(pkg.mapId).reduce((s, ch) => s + ch.charCodeAt(0), 17);
  const clouds = buildClouds(pkg, seedBase);
  if (clouds.geometry) {
    track(clouds.geometry);
    const cloudMaterial = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 1,
        metalness: 0,
        flatShading: true,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
        fog: false,
      }),
    );
    const cloudMesh = new THREE.Mesh(clouds.geometry, cloudMaterial);
    cloudMesh.name = 'environment:clouds';
    cloudMesh.renderOrder = 2;
    cloudMesh.castShadow = false;
    cloudMesh.receiveShadow = false;
    group.add(cloudMesh);
    stats.clouds = clouds.clusters;
  }

  // 道路与标线
  const routes = buildRoutes(pkg);
  const roads = buildRoads(pkg, routes);
  if (roads.roadGeometry) {
    track(roads.roadGeometry);
    const roadMaterial = trackMat(
      new THREE.MeshStandardMaterial({
        name: 'environment:road-material',
        vertexColors: true,
        roughness: 0.92,
        metalness: 0,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    const roadMesh = new THREE.Mesh(roads.roadGeometry, roadMaterial);
    roadMesh.name = 'environment:roads';
    roadMesh.receiveShadow = true;
    roadMesh.castShadow = false;
    group.add(roadMesh);
    stats.roadSegments = roads.roadSegments;
  }
  if (roads.markingGeometry) {
    track(roads.markingGeometry);
    const markingMaterial = trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.7,
        metalness: 0,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      }),
    );
    const markingMesh = new THREE.Mesh(roads.markingGeometry, markingMaterial);
    markingMesh.name = 'environment:road-markings';
    markingMesh.receiveShadow = false;
    markingMesh.castShadow = false;
    group.add(markingMesh);
    stats.markingDashes = roads.markingDashes;
  }

  // 实例化草丛与岩石（非碰撞装饰）
  const large = pkg.terrain.size >= 1000;
  const grassGeometry = track(buildGrassGeometry());
  const grassMaterial = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
  );
  const golden = pkg.mapId === 'golden-frontline';
  const grass = scatterInstances(
    pkg,
    grassGeometry,
    grassMaterial,
    golden ? 1200 : large ? 720 : 200,
    seedBase * 31 + 7,
    {
      palette: golden
        ? [0x3f4d2a, 0x485630, 0x50562f, 0x364325, 0x555233, 0x44502c]
        : [0x5c7a3e, 0x6f8a45, 0x7f924c, 0x4d6937],
      heightRange: golden ? [0.16, 0.36] : [0.6, 1.35],
      widthRange: golden ? [0.5, 0.9] : [0.8, 1.5],
      avoidPads: true,
      avoidRoutes: golden ? routes : undefined,
    },
  );
  if (grass) {
    grass.name = 'environment:grass';
    group.add(grass);
    stats.grassInstances = grass.count;
  } else {
    grassGeometry.dispose();
  }

  const rockGeometry = track(buildRocksGeometry());
  const rockMaterial = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0,
      flatShading: true,
    }),
  );
  const rocks = scatterInstances(
    pkg,
    rockGeometry,
    rockMaterial,
    golden ? 140 : large ? 240 : 70,
    seedBase * 17 + 3,
    {
      palette: golden
        ? [0x5f5a4e, 0x6b6456, 0x554f44, 0x736a58]
        : [0x7d807a, 0x8c8e84, 0x6d706b, 0x96968a],
      heightRange: golden ? [0.2, 0.55] : [0.5, 1.6],
      widthRange: golden ? [0.35, 0.85] : [0.5, 1.8],
      yOffset: golden ? 0.04 : 0.1,
      avoidPads: true,
      avoidRoutes: pkg.mapId === 'golden-frontline' ? routes : undefined,
    },
  );
  if (rocks) {
    rocks.name = 'environment:rocks';
    group.add(rocks);
    stats.rockInstances = rocks.count;
  } else {
    rockGeometry.dispose();
  }

  return {
    group,
    stats,
    update(camera: THREE.Camera): void {
      // 天空穹顶中心始终跟随相机，保证地平线与观察方向一致。
      sky.position.copy(camera.position);
    },
    dispose(): void {
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      group.removeFromParent();
    },
  };
}
