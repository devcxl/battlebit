import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { PreparedRifleHands } from './first-person-gltf';
import {
  createRedDotTexture,
  createWeaponTextureSets,
  disposeTextureSets,
  type SurfaceStyle,
  type SurfaceTextureSet,
} from './first-person-textures';

export interface V3RiflePose {
  adsBlend: number;
  reloadProgress: number;
  reloadBlend: number;
  switchBlend: number;
  sprintBlend: number;
}

export interface V3RifleLayout {
  hipPosition: [number, number, number];
  hipRotation: [number, number, number];
  adsPosition: [number, number, number];
  adsRotation: [number, number, number];
  muzzle: [number, number, number];
  opticCenter: [number, number, number];
  /** Independent view-model vertical FOV (degrees), decoupled from world FOV. */
  weaponFov: number;
}

export interface PreparedV3Rifle extends PreparedRifleHands {
  kind: 'procedural-v2';
  layout: V3RifleLayout;
  setPose: (pose: V3RiflePose) => void;
  notifyFire: () => void;
}

type GroupKey = 'root' | 'magazine' | 'charging' | 'bolt' | 'leftHand' | 'rightHand';

type MatKey =
  | 'metal'
  | 'polymer'
  | 'fde'
  | 'rubber'
  | 'glove'
  | 'sleeve'
  | 'leather'
  | 'glovePad'
  | 'knuckle'
  | 'steel'
  | 'lens'
  | 'dot'
  | 'dotGlow'
  | 'flashlightLens'
  | 'reticle'
  | 'cavity';

type Vec3 = [number, number, number];

const UP = new THREE.Vector3(0, 1, 0);
const FWD = new THREE.Vector3(0, 0, 1);
const ONE = new THREE.Vector3(1, 1, 1);

function smooth(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function createMaterials(
  textures: Record<SurfaceStyle, SurfaceTextureSet>,
): Record<MatKey, THREE.MeshStandardMaterial | THREE.MeshBasicMaterial> {
  const surface = (
    name: string,
    style: SurfaceStyle,
    fallbackColor: number,
    fallbackRoughness: number,
    metalness: number,
    normalScale: number,
    extra: Partial<THREE.MeshStandardMaterialParameters> = {},
  ): THREE.MeshStandardMaterial => {
    const set = textures[style];
    const hasMap = set.map !== null;
    const params: THREE.MeshStandardMaterialParameters = {
      name,
      color: hasMap ? 0xffffff : fallbackColor,
      roughness: hasMap ? 1 : fallbackRoughness,
      metalness,
      ...extra,
    };
    if (set.map) params.map = set.map;
    if (set.roughnessMap) params.roughnessMap = set.roughnessMap;
    if (set.normalMap) params.normalMap = set.normalMap;
    const mat = new THREE.MeshStandardMaterial(params);
    if (set.normalMap) mat.normalScale.set(normalScale, normalScale);
    return mat;
  };
  const metal = surface('first-person:v2-metal', 'metal', 0x3a3f45, 0.4, 0.88, 0.5);
  metal.envMapIntensity = 1.55;
  const polymer = surface('first-person:v2-polymer', 'polymer', 0x25272a, 0.76, 0.05, 0.9);
  const fde = surface('first-person:v2-fde', 'fde', 0x8c7f64, 0.66, 0.08, 0.75);
  fde.envMapIntensity = 0.7;
  const rubber = surface('first-person:v2-rubber', 'polymer', 0x17181a, 0.92, 0.02, 1.3);
  const glove = surface('first-person:v2-glove', 'glove', 0x454738, 0.9, 0.02, 1.1);
  const sleeve = surface('first-person:v2-sleeve', 'sleeve', 0x4e5940, 0.93, 0.01, 1.0);
  const leather = surface('first-person:v2-leather', 'leather', 0x2b2823, 0.62, 0.02, 1.15);
  const glovePad = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-glove-pad',
    color: 0x1b1c19,
    roughness: 0.84,
    metalness: 0.02,
  });
  const knuckle = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-knuckle',
    color: 0x111213,
    roughness: 0.46,
    metalness: 0.06,
  });
  const steel = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-steel',
    color: 0x7f8790,
    roughness: 0.28,
    metalness: 0.92,
    envMapIntensity: 1.5,
  });
  const cavity = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-cavity',
    color: 0x0a0b0c,
    roughness: 0.95,
    metalness: 0.1,
  });
  const lens = new THREE.MeshPhysicalMaterial({
    name: 'first-person:v2-lens',
    color: 0x1d3d46,
    roughness: 0.03,
    metalness: 0.25,
    transparent: true,
    opacity: 0.1,
    depthWrite: false,
    side: THREE.DoubleSide,
    envMapIntensity: 2.4,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    forceSinglePass: true,
  });
  const dot = new THREE.MeshBasicMaterial({
    name: 'first-person:v2-red-dot',
    color: 0xff2a16,
    toneMapped: false,
    depthWrite: false,
  });
  const dotGlow = new THREE.MeshBasicMaterial({
    name: 'first-person:v2-red-dot-glow',
    map: createRedDotTexture() ?? undefined,
    color: 0xff4630,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const flashlightLens = new THREE.MeshBasicMaterial({
    name: 'first-person:v2-flashlight-lens',
    color: 0xdbe8f4,
    toneMapped: false,
  });
  const reticle = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-reticle',
    color: 0x141618,
    roughness: 0.85,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });
  return {
    metal,
    polymer,
    fde,
    rubber,
    glove,
    sleeve,
    leather,
    glovePad,
    knuckle,
    steel,
    cavity,
    lens,
    dot,
    dotGlow,
    flashlightLens,
    reticle,
  };
}

function mergeNonIndexed(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geometries.length === 0) return null;
  let count = 0;
  for (const geom of geometries) count += geom.getAttribute('position').count;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  let offset = 0;
  for (const geom of geometries) {
    const pos = geom.getAttribute('position');
    const norm = geom.getAttribute('normal');
    const tex = geom.getAttribute('uv');
    position.set(pos.array as Float32Array, offset * 3);
    normal.set(norm.array as Float32Array, offset * 3);
    uv.set(tex.array as Float32Array, offset * 2);
    offset += pos.count;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(position, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

interface Bucket {
  group: GroupKey;
  mat: MatKey;
  geometries: THREE.BufferGeometry[];
}

class RigBuilder {
  readonly buckets = new Map<string, Bucket>();
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly pos = new THREE.Vector3();
  private readonly scale = new THREE.Vector3(1, 1, 1);

  push(
    group: GroupKey,
    mat: MatKey,
    geometry: THREE.BufferGeometry,
    pos: Vec3 = [0, 0, 0],
    rot: Vec3 = [0, 0, 0],
  ): void {
    this.euler.set(rot[0], rot[1], rot[2], 'XYZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(pos[0], pos[1], pos[2]);
    this.applyGeometry(group, mat, geometry, this.pos, this.quat, this.scale);
  }

  pushMatrix(
    group: GroupKey,
    mat: MatKey,
    geometry: THREE.BufferGeometry,
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    scale: THREE.Vector3 = ONE,
  ): void {
    this.applyGeometry(group, mat, geometry, position, quaternion, scale);
  }

  private applyGeometry(
    group: GroupKey,
    mat: MatKey,
    geometry: THREE.BufferGeometry,
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    scale: THREE.Vector3,
  ): void {
    this.matrix.compose(position, quaternion, scale);
    const raw = geometry.index ? geometry.toNonIndexed() : geometry;
    if (raw !== geometry) geometry.dispose();
    raw.applyMatrix4(this.matrix);
    for (const name of Object.keys(raw.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'uv') {
        raw.deleteAttribute(name);
      }
    }
    if (!raw.getAttribute('normal')) raw.computeVertexNormals();
    if (!raw.getAttribute('uv')) {
      const count = raw.getAttribute('position').count;
      raw.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
    }
    const key = `${group}:${mat}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { group, mat, geometries: [] };
      this.buckets.set(key, bucket);
    }
    bucket.geometries.push(raw);
  }

  roundedBox(
    group: GroupKey,
    mat: MatKey,
    size: Vec3,
    radius: number,
    segments: 1 | 2 | 3,
    pos: Vec3,
    rot: Vec3 = [0, 0, 0],
  ): void {
    const geom = new RoundedBoxGeometry(size[0], size[1], size[2], segments, radius);
    this.push(group, mat, geom, pos, rot);
  }

  box(group: GroupKey, mat: MatKey, size: Vec3, pos: Vec3, rot: Vec3 = [0, 0, 0]): void {
    const geom = new THREE.BoxGeometry(size[0], size[1], size[2]);
    this.push(group, mat, geom, pos, rot);
  }

  cylinder(
    group: GroupKey,
    mat: MatKey,
    radiusTop: number,
    radiusBottom: number,
    height: number,
    segments: number,
    pos: Vec3,
    rot: Vec3 = [0, 0, 0],
    openEnded = false,
  ): void {
    const geom = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments, 1, openEnded);
    this.push(group, mat, geom, pos, rot);
  }

  cylinderBetween(
    group: GroupKey,
    mat: MatKey,
    p1: Vec3,
    p2: Vec3,
    r1: number,
    r2: number,
    segments = 14,
  ): void {
    const a = new THREE.Vector3(...p1);
    const b = new THREE.Vector3(...p2);
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-5) return;
    const geom = new THREE.CylinderGeometry(r2, r1, len, segments, 1);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.pushMatrix(group, mat, geom, mid, q);
  }

  capsuleBetween(
    group: GroupKey,
    mat: MatKey,
    p1: Vec3,
    p2: Vec3,
    radius: number,
    radialSegments = 7,
    capSegments = 1,
  ): void {
    const a = new THREE.Vector3(...p1);
    const b = new THREE.Vector3(...p2);
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-5) return;
    const body = Math.max(0.0005, len - radius * 0.35);
    const geom = new THREE.CapsuleGeometry(radius, body, capSegments, radialSegments);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.pushMatrix(group, mat, geom, mid, q);
  }

  torus(
    group: GroupKey,
    mat: MatKey,
    radius: number,
    tube: number,
    pos: Vec3,
    rot: Vec3 = [0, 0, 0],
    arc = Math.PI * 2,
    radialSegments = 5,
    tubularSegments = 8,
  ): void {
    const geom = new THREE.TorusGeometry(radius, tube, radialSegments, tubularSegments, arc);
    this.push(group, mat, geom, pos, rot);
  }

  /** Torus wrapped around an arbitrary capsule/limb axis segment. */
  ringBetween(
    group: GroupKey,
    mat: MatKey,
    p1: Vec3,
    p2: Vec3,
    at: number,
    radius: number,
    tube: number,
    radialSegments = 4,
    tubularSegments = 10,
  ): void {
    const a = new THREE.Vector3(...p1);
    const b = new THREE.Vector3(...p2);
    const dir = b.clone().sub(a);
    if (dir.length() < 1e-5) return;
    const geom = new THREE.TorusGeometry(radius, tube, radialSegments, tubularSegments);
    const q = new THREE.Quaternion().setFromUnitVectors(FWD, dir.normalize());
    const mid = a.clone().lerp(b, at);
    this.pushMatrix(group, mat, geom, mid, q);
  }

  sphere(
    group: GroupKey,
    mat: MatKey,
    radius: number,
    pos: Vec3,
    scale: Vec3 = [1, 1, 1],
    segments = 12,
  ): void {
    const geom = new THREE.SphereGeometry(radius, segments, Math.max(6, Math.floor(segments * 0.7)));
    const q = new THREE.Quaternion();
    this.pushMatrix(group, mat, geom, new THREE.Vector3(...pos), q, new THREE.Vector3(...scale));
  }

  /** Extrude a profile authored in (z, y) meters along X, centered on X=0. */
  extrudeZY(
    group: GroupKey,
    mat: MatKey,
    shape: THREE.Shape,
    width: number,
    bevel: number,
    pos: Vec3 = [0, 0, 0],
    rot: Vec3 = [0, 0, 0],
  ): void {
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth: width,
      bevelEnabled: bevel > 0,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 1,
      curveSegments: 10,
      steps: 1,
    });
    geom.rotateY(-Math.PI / 2);
    geom.translate(width / 2, 0, 0);
    this.push(group, mat, geom, pos, rot);
  }

  circle(
    group: GroupKey,
    mat: MatKey,
    radius: number,
    segments: number,
    pos: Vec3,
    rot: Vec3 = [0, 0, 0],
  ): void {
    const geom = new THREE.CircleGeometry(radius, segments);
    this.push(group, mat, geom, pos, rot);
  }
}

/** Compact micro red-dot optic: hood frame, coated lenses, 2 MOA red dot. */
function buildOptic(b: RigBuilder, yCenter: number, zCenter: number): void {
  // Mount base + recoil lugs / cross bolts on the rail.
  b.roundedBox('root', 'metal', [0.036, 0.011, 0.066], 0.003, 1, [0, 0.066, zCenter]);
  for (const z of [zCenter - 0.019, zCenter + 0.019]) {
    b.box('root', 'metal', [0.008, 0.018, 0.014], [-0.021, 0.066, z]);
    b.cylinder('root', 'steel', 0.003, 0.003, 0.006, 6, [-0.0265, 0.066, z], [0, Math.PI / 2, 0]);
  }
  // Lower housing / riser.
  b.roundedBox('root', 'polymer', [0.034, 0.016, 0.048], 0.004, 1, [0, 0.079, zCenter]);
  b.roundedBox('root', 'metal', [0.039, 0.006, 0.052], 0.002, 1, [0, 0.0895, zCenter]);

  // Compact rectangular hood frame around the window.
  const winHalfW = 0.0162;
  const winHalfH = 0.0165;
  const hoodDepth = 0.05;
  const frameW = 0.0055;
  const frameH = 0.006;
  for (const side of [-1, 1]) {
    b.roundedBox(
      'root',
      'metal',
      [frameW, winHalfH * 2 + frameH * 2, hoodDepth],
      0.0026,
      1,
      [side * (winHalfW + frameW / 2 - 0.0005), yCenter, zCenter],
    );
  }
  b.roundedBox(
    'root',
    'metal',
    [winHalfW * 2 + frameW * 2 + 0.002, frameH, hoodDepth],
    0.0026,
    1,
    [0, yCenter + winHalfH + frameH / 2 - 0.0005, zCenter],
  );
  b.roundedBox(
    'root',
    'metal',
    [winHalfW * 2 + frameW * 2 + 0.002, frameH, hoodDepth],
    0.0026,
    1,
    [0, yCenter - winHalfH - frameH / 2 + 0.0005, zCenter],
  );
  // Dark inner hood liner (thin strips only along the frame, never across the window).
  for (const side of [-1, 1]) {
    b.box(
      'root',
      'cavity',
      [0.0012, winHalfH * 2 - 0.002, hoodDepth - 0.006],
      [side * (winHalfW - 0.0004), yCenter, zCenter],
    );
  }
  b.box(
    'root',
    'cavity',
    [winHalfW * 2 - 0.004, 0.0012, hoodDepth - 0.006],
    [0, yCenter + winHalfH - 0.0004, zCenter],
  );
  b.box(
    'root',
    'cavity',
    [winHalfW * 2 - 0.004, 0.0012, hoodDepth - 0.006],
    [0, yCenter - winHalfH + 0.0004, zCenter],
  );

  // Coated front/rear lens panels (subtle tint + strong env glint).
  b.push(
    'root',
    'lens',
    new THREE.PlaneGeometry(winHalfW * 2 - 0.001, winHalfH * 2 - 0.001),
    [0, yCenter, zCenter + hoodDepth / 2 - 0.004],
  );
  b.push(
    'root',
    'lens',
    new THREE.PlaneGeometry(winHalfW * 2 - 0.001, winHalfH * 2 - 0.001),
    [0, yCenter, zCenter - hoodDepth / 2 + 0.004],
    [0, Math.PI, 0],
  );

  // Adjustment turrets / battery cap.
  b.cylinder('root', 'metal', 0.0062, 0.0066, 0.012, 12, [0, yCenter + winHalfH + frameH + 0.002, zCenter]);
  b.cylinder('root', 'steel', 0.004, 0.004, 0.004, 12, [0, yCenter + winHalfH + frameH + 0.009, zCenter]);
  b.cylinder('root', 'metal', 0.0048, 0.0048, 0.008, 10, [winHalfW + frameW + 0.002, yCenter, zCenter], [0, 0, Math.PI / 2]);
  b.cylinder('root', 'metal', 0.0056, 0.0056, 0.010, 12, [-(winHalfW + frameW + 0.002), yCenter - 0.004, zCenter - 0.014], [0, 0, Math.PI / 2]);

  // Emissive reticle: tiny dot + soft additive glow at the optical axis.
  b.sphere('root', 'dot', 0.0017, [0, yCenter, zCenter], [1, 1, 0.5], 8);
  b.push(
    'root',
    'dotGlow',
    new THREE.PlaneGeometry(0.0085, 0.0085),
    [0, yCenter, zCenter + hoodDepth / 2 - 0.002],
  );
}

function buildRifle(b: RigBuilder): void {
  // ===== Upper / lower receiver =====
  b.roundedBox('root', 'metal', [0.046, 0.046, 0.245], 0.008, 2, [0, 0.026, 0.012]);
  b.roundedBox('root', 'metal', [0.042, 0.05, 0.195], 0.007, 1, [0, -0.012, 0.03]);
  // Machined side panels on the visible (left) side + upper/lower seam.
  b.box('root', 'metal', [0.004, 0.024, 0.118], [-0.0245, 0.028, 0.036]);
  b.box('root', 'metal', [0.004, 0.019, 0.044], [-0.0245, 0.023, -0.07]);
  b.box('root', 'cavity', [0.0012, 0.002, 0.185], [-0.0236, 0.0035, 0.02]);
  // Magwell + flare.
  b.roundedBox('root', 'metal', [0.044, 0.062, 0.082], 0.006, 1, [0, -0.055, -0.034]);
  b.box('root', 'metal', [0.05, 0.01, 0.086], [0, -0.087, -0.034]);
  b.box('root', 'metal', [0.048, 0.008, 0.03], [0, -0.083, -0.074]);
  // Trigger guard + trigger.
  b.box('root', 'metal', [0.016, 0.005, 0.078], [0, -0.089, 0.046]);
  b.box('root', 'metal', [0.016, 0.02, 0.005], [0, -0.079, 0.084]);
  b.box('root', 'metal', [0.016, 0.032, 0.005], [0, -0.073, 0.008], [0.18, 0, 0]);
  b.box('root', 'steel', [0.006, 0.024, 0.007], [0, -0.072, 0.05], [-0.28, 0, 0]);

  // Ejection port side (+X), bolt, deflector, open dust cover, forward assist.
  b.box('root', 'reticle', [0.003, 0.026, 0.058], [0.023, 0.027, -0.026]);
  b.roundedBox('root', 'metal', [0.004, 0.032, 0.062], 0.002, 1, [0.027, -0.001, -0.026], [0, 0, -1.05]);
  b.box('root', 'metal', [0.012, 0.02, 0.016], [0.024, 0.032, 0.009], [0, 0, 0.4]);
  b.cylinder('root', 'metal', 0.0075, 0.0085, 0.04, 12, [0.025, 0.022, 0.062], [Math.PI / 2 + 0.25, 0, 0]);
  // Left-side controls: selector, mag release, bolt catch, pins.
  b.cylinder('root', 'steel', 0.0055, 0.0055, 0.008, 10, [-0.024, -0.018, 0.076], [0, 0, Math.PI / 2]);
  b.roundedBox('root', 'steel', [0.004, 0.007, 0.03], 0.0018, 1, [-0.027, -0.016, 0.087], [0.35, 0, 0]);
  b.cylinder('root', 'steel', 0.007, 0.007, 0.006, 10, [-0.024, -0.032, 0.0], [0, 0, Math.PI / 2]);
  b.roundedBox('root', 'steel', [0.005, 0.019, 0.01], 0.002, 1, [-0.024, 0.004, 0.012]);
  for (const z of [-0.062, 0.112]) {
    b.cylinder('root', 'steel', 0.004, 0.004, 0.006, 8, [-0.024, -0.028, z], [0, 0, Math.PI / 2]);
  }

  // ===== Full-length top picatinny rail =====
  b.box('root', 'metal', [0.022, 0.007, 0.475], [0, 0.0515, -0.09]);
  for (let i = 0; i < 28; i += 1) {
    const z = 0.136 - i * 0.0166;
    b.box('root', 'metal', [0.023, 0.005, 0.0076], [0, 0.0575, z]);
  }

  // ===== Free-float FDE handguard with M-LOK slots / bottom rail =====
  b.roundedBox('root', 'fde', [0.052, 0.058, 0.232], 0.013, 2, [0, 0.022, -0.222]);
  for (const side of [-1, 1]) {
    for (const z of [-0.155, -0.205, -0.255]) {
      b.box('root', 'cavity', [0.0022, 0.011, 0.04], [side * 0.0262, 0.02, z]);
    }
  }
  b.box('root', 'metal', [0.018, 0.006, 0.088], [0, -0.009, -0.238]);
  for (let i = 0; i < 5; i += 1) {
    b.box('root', 'metal', [0.019, 0.004, 0.007], [0, -0.013, -0.2 - i * 0.017]);
  }
  // Barrel nut, barrel, gas block, muzzle brake.
  b.cylinder('root', 'metal', 0.019, 0.019, 0.02, 16, [0, 0.022, -0.34], [Math.PI / 2, 0, 0]);
  b.cylinder('root', 'steel', 0.0102, 0.011, 0.155, 16, [0, 0.022, -0.422], [Math.PI / 2, 0, 0]);
  b.roundedBox('root', 'metal', [0.026, 0.032, 0.024], 0.004, 1, [0, 0.031, -0.362]);
  b.cylinder('root', 'metal', 0.0135, 0.0145, 0.055, 16, [0, 0.022, -0.492], [Math.PI / 2, 0, 0]);
  for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const x = Math.sin(angle) * 0.0132;
    const y = 0.022 + Math.cos(angle) * 0.0132;
    b.box('root', 'cavity', [0.0045, 0.026, 0.004], [x, y, -0.489], [0, 0, -angle]);
  }
  b.torus('root', 'steel', 0.0125, 0.0022, [0, 0.022, -0.5205]);
  // Sling ring + folded iron sights.
  b.torus('root', 'steel', 0.008, 0.0022, [-0.029, 0.0, -0.318], [0, Math.PI / 2, 0.2]);
  b.roundedBox('root', 'metal', [0.02, 0.014, 0.028], 0.003, 1, [0, 0.064, -0.302]);
  b.cylinder('root', 'steel', 0.004, 0.004, 0.024, 8, [0, 0.066, -0.302], [0, 0, Math.PI / 2]);
  b.box('root', 'metal', [0.024, 0.01, 0.024], [0, 0.065, 0.108]);

  // ===== Compact tactical light on right side =====
  b.cylinder('root', 'metal', 0.0125, 0.0125, 0.07, 14, [0.04, 0.016, -0.248], [Math.PI / 2, 0, 0]);
  b.cylinder('root', 'metal', 0.0145, 0.012, 0.022, 14, [0.04, 0.016, -0.288], [Math.PI / 2, 0, 0]);
  b.cylinder('root', 'steel', 0.0135, 0.0135, 0.006, 14, [0.04, 0.016, -0.276], [Math.PI / 2, 0, 0]);
  b.circle('root', 'flashlightLens', 0.0105, 16, [0.04, 0.016, -0.2995], [0, Math.PI, 0]);
  b.roundedBox('root', 'metal', [0.01, 0.018, 0.03], 0.003, 1, [0.031, 0.016, -0.24]);

  // ===== Compact micro red-dot optic =====
  buildOptic(b, 0.108, -0.074);

  // ===== Pistol grip =====
  const gripCenter: Vec3 = [0, -0.118, 0.108];
  const gripRot: Vec3 = [-0.32, 0, 0];
  b.roundedBox('root', 'rubber', [0.034, 0.128, 0.046], 0.012, 1, gripCenter, gripRot);
  b.roundedBox('root', 'polymer', [0.036, 0.02, 0.032], 0.008, 1, [0, -0.055, 0.098], [-0.18, 0, 0]);
  const gp = (dy: number, dz: number): Vec3 => [
    0,
    gripCenter[1] + dy * Math.cos(gripRot[0]) - dz * Math.sin(gripRot[0]),
    gripCenter[2] + dy * Math.sin(gripRot[0]) + dz * Math.cos(gripRot[0]),
  ];
  for (const dy of [-0.002, -0.024, -0.046]) {
    const p = gp(dy, -0.0235);
    b.capsuleBetween('root', 'rubber', [-0.017, p[1], p[2]], [0.017, p[1], p[2]], 0.004, 6, 1);
  }

  // ===== Buffer tube + adjustable carbine stock =====
  b.roundedBox('root', 'metal', [0.038, 0.052, 0.008], 0.003, 1, [0, 0.006, 0.14]);
  b.cylinder('root', 'steel', 0.020, 0.020, 0.014, 16, [0, 0.012, 0.154], [Math.PI / 2, 0, 0]);
  b.cylinder('root', 'metal', 0.0165, 0.0165, 0.175, 16, [0, 0.012, 0.215], [Math.PI / 2, 0, 0]);

  const stockShape = new THREE.Shape();
  stockShape.moveTo(0.175, 0.034);
  stockShape.lineTo(0.238, 0.047);
  stockShape.quadraticCurveTo(0.3, 0.052, 0.33, 0.048);
  stockShape.lineTo(0.338, 0.034);
  stockShape.lineTo(0.338, -0.03);
  stockShape.quadraticCurveTo(0.33, -0.05, 0.312, -0.052);
  stockShape.lineTo(0.252, -0.026);
  stockShape.quadraticCurveTo(0.22, -0.04, 0.2, -0.036);
  stockShape.lineTo(0.176, -0.006);
  stockShape.closePath();
  const stockHole = new THREE.Path();
  stockHole.moveTo(0.238, 0.01);
  stockHole.lineTo(0.292, 0.022);
  stockHole.lineTo(0.302, -0.012);
  stockHole.lineTo(0.258, -0.01);
  stockHole.closePath();
  stockShape.holes.push(stockHole);
  b.extrudeZY('root', 'fde', stockShape, 0.04, 0.003);
  b.roundedBox('root', 'polymer', [0.042, 0.019, 0.095], 0.006, 1, [0, 0.057, 0.263]);
  for (const z of [0.25, 0.286]) {
    b.box('root', 'cavity', [0.0022, 0.05, 0.014], [-0.0212, 0.004, z]);
  }
  b.roundedBox('root', 'rubber', [0.044, 0.108, 0.016], 0.005, 1, [0, 0.0, 0.342]);
  b.box('root', 'steel', [0.03, 0.008, 0.052], [0, -0.06, 0.245], [0.12, 0, 0]);
  b.torus('root', 'steel', 0.008, 0.0022, [-0.026, 0.028, 0.3], [0, Math.PI / 2, 0.2]);

  // ===== Charging handle (animated) =====
  b.box('charging', 'metal', [0.062, 0.011, 0.018], [0, 0.043, 0.148]);
  b.roundedBox('charging', 'metal', [0.018, 0.016, 0.012], 0.003, 1, [-0.027, 0.042, 0.145]);
  b.roundedBox('charging', 'metal', [0.018, 0.016, 0.012], 0.003, 1, [0.027, 0.042, 0.145]);

  // ===== Bolt carrier (animated) =====
  b.roundedBox('bolt', 'steel', [0.011, 0.022, 0.052], 0.003, 1, [0.021, 0.027, -0.026]);

  // ===== Curved 30-round magazine (animated) =====
  const magShape = new THREE.Shape();
  magShape.moveTo(-0.074, -0.086);
  magShape.lineTo(-0.01, -0.086);
  magShape.quadraticCurveTo(-0.018, -0.18, -0.046, -0.266);
  magShape.lineTo(-0.09, -0.27);
  magShape.quadraticCurveTo(-0.078, -0.185, -0.074, -0.086);
  magShape.closePath();
  b.extrudeZY('magazine', 'polymer', magShape, 0.026, 0.002);
  b.roundedBox('magazine', 'rubber', [0.034, 0.014, 0.058], 0.004, 1, [0, -0.274, -0.091], [0.22, 0, 0]);
  for (const side of [-1, 1]) {
    b.box('magazine', 'polymer', [0.002, 0.008, 0.085], [side * 0.0135, -0.168, -0.076], [0.26, 0, 0]);
    b.box('magazine', 'polymer', [0.002, 0.006, 0.065], [side * 0.0135, -0.222, -0.094], [0.32, 0, 0]);
  }
  b.roundedBox('magazine', 'fde', [0.03, 0.008, 0.06], 0.002, 1, [0, -0.095, -0.044], [0.04, 0, 0]);
}

/** Build one finger as a chain of tapered capsules with knuckle pads. */
function addFinger(
  b: RigBuilder,
  group: GroupKey,
  points: Vec3[],
  radii: number[],
  material: MatKey = 'glove',
): void {
  for (let i = 0; i < points.length - 1; i += 1) {
    b.capsuleBetween(group, material, points[i], points[i + 1], radii[Math.min(i, radii.length - 1)], 6, 1);
  }
}

function buildHands(b: RigBuilder): void {
  // ================= Right hand wrapping the pistol grip =================
  // Back of hand / palm (outer face toward lower-right camera).
  b.roundedBox('rightHand', 'glove', [0.03, 0.08, 0.062], 0.014, 2, [0.035, -0.132, 0.128], [-0.28, 0.12, 0.06]);
  b.roundedBox('rightHand', 'leather', [0.008, 0.052, 0.044], 0.003, 1, [0.052, -0.131, 0.132], [-0.28, 0.12, 0.06]);
  for (let i = 0; i < 4; i += 1) {
    b.box(
      'rightHand',
      'rubber',
      [0.008, 0.012, 0.014],
      [0.055, -0.108 - i * 0.017, 0.11 - i * 0.002],
      [-0.28, 0.1, 0.06],
    );
  }
  // Index finger on the trigger.
  addFinger(
    b,
    'rightHand',
    [
      [0.04, -0.104, 0.124],
      [0.03, -0.096, 0.098],
      [0.018, -0.086, 0.075],
      [0.005, -0.079, 0.056],
    ],
    [0.0092, 0.0088, 0.0084, 0.0076],
  );
  // Middle / ring / pinky wrapped around the front and left of the grip.
  const wrapFingers: { y: number; z: number; r: number }[] = [
    { y: -0.124, z: 0.121, r: 0.0097 },
    { y: -0.142, z: 0.124, r: 0.0093 },
    { y: -0.16, z: 0.127, r: 0.0088 },
  ];
  for (const f of wrapFingers) {
    addFinger(
      b,
      'rightHand',
      [
        [0.04, f.y, f.z],
        [0.033, f.y - 0.004, f.z - 0.028],
        [0.015, f.y - 0.008, f.z - 0.043],
        [-0.007, f.y - 0.012, f.z - 0.037],
        [-0.021, f.y - 0.015, f.z - 0.022],
        [-0.022, f.y - 0.016, f.z - 0.006],
      ],
      [f.r, f.r * 0.98, f.r * 0.95, f.r * 0.93, f.r * 0.9, f.r * 0.82],
    );
  }
  // Thumb along the left/rear of the grip.
  addFinger(
    b,
    'rightHand',
    [
      [0.03, -0.1, 0.146],
      [0.004, -0.096, 0.133],
      [-0.018, -0.094, 0.117],
      [-0.022, -0.096, 0.104],
    ],
    [0.0112, 0.0106, 0.0098, 0.0084],
  );

  // Wrist cuff, strap, forearm sleeve with fabric folds.
  b.cylinderBetween('rightHand', 'glove', [0.046, -0.164, 0.142], [0.06, -0.192, 0.166], 0.03, 0.033, 12);
  b.ringBetween('rightHand', 'rubber', [0.046, -0.164, 0.142], [0.06, -0.192, 0.166], 0.22, 0.031, 0.0038, 4, 10);
  b.ringBetween('rightHand', 'rubber', [0.046, -0.164, 0.142], [0.06, -0.192, 0.166], 0.42, 0.032, 0.0038, 4, 10);
  b.ringBetween('rightHand', 'leather', [0.046, -0.164, 0.142], [0.06, -0.192, 0.166], 0.64, 0.0335, 0.005, 4, 10);
  b.box('rightHand', 'leather', [0.012, 0.024, 0.034], [0.069, -0.183, 0.155], [0.5, -0.2, 0.2]);
  b.cylinderBetween('rightHand', 'sleeve', [0.06, -0.192, 0.166], [0.086, -0.252, 0.222], 0.033, 0.042, 12);
  b.cylinderBetween('rightHand', 'sleeve', [0.086, -0.252, 0.222], [0.132, -0.385, 0.342], 0.042, 0.056, 12);
  const rightArmA: Vec3 = [0.06, -0.192, 0.166];
  const rightArmB: Vec3 = [0.086, -0.252, 0.222];
  const rightArmC: Vec3 = [0.132, -0.385, 0.342];
  b.ringBetween('rightHand', 'sleeve', rightArmA, rightArmB, 0.3, 0.037, 0.006, 4, 10);
  b.ringBetween('rightHand', 'sleeve', rightArmA, rightArmB, 0.66, 0.0405, 0.0065, 4, 10);
  b.ringBetween('rightHand', 'sleeve', rightArmB, rightArmC, 0.4, 0.048, 0.007, 4, 10);

  // ================= Left hand supporting the handguard =================
  b.roundedBox('leftHand', 'glove', [0.028, 0.068, 0.09], 0.013, 2, [-0.043, 0.002, -0.232], [0.03, -0.05, 0.14]);
  b.roundedBox('leftHand', 'leather', [0.007, 0.046, 0.062], 0.003, 1, [-0.058, 0.002, -0.232], [0.03, -0.05, 0.14]);
  for (let i = 0; i < 4; i += 1) {
    b.box(
      'leftHand',
      'rubber',
      [0.009, 0.015, 0.015],
      [-0.057, -0.015, -0.196 - i * 0.025],
      [0.08, 0, 0.2],
    );
  }
  const leftFingerZ = [-0.196, -0.219, -0.242, -0.265];
  for (let i = 0; i < leftFingerZ.length; i += 1) {
    const z = leftFingerZ[i];
    const r = i === 3 ? 0.0082 : i === 0 ? 0.0098 : 0.0092;
    addFinger(
      b,
      'leftHand',
      [
        [-0.036, -0.008, z],
        [-0.026, -0.025, z],
        [-0.002, -0.03, z],
        [0.024, -0.025, z],
        [0.034, -0.008, z],
        [0.031, 0.01, z + 0.002],
      ],
      [r, r * 0.98, r * 0.95, r * 0.93, r * 0.9, r * 0.82],
    );
  }
  // Thumb along the top-left of the handguard.
  addFinger(
    b,
    'leftHand',
    [
      [-0.04, 0.03, -0.2],
      [-0.034, 0.046, -0.228],
      [-0.026, 0.049, -0.262],
      [-0.02, 0.046, -0.284],
    ],
    [0.0105, 0.01, 0.009, 0.0078],
  );

  // Wrist cuff, strap, forearm sleeve.
  const leftWristA: Vec3 = [-0.048, -0.02, -0.195];
  const leftWristB: Vec3 = [-0.064, -0.055, -0.168];
  b.cylinderBetween('leftHand', 'glove', leftWristA, leftWristB, 0.03, 0.033, 12);
  b.ringBetween('leftHand', 'rubber', leftWristA, leftWristB, 0.22, 0.031, 0.0038, 4, 10);
  b.ringBetween('leftHand', 'rubber', leftWristA, leftWristB, 0.42, 0.032, 0.0038, 4, 10);
  b.ringBetween('leftHand', 'leather', leftWristA, leftWristB, 0.66, 0.0335, 0.005, 4, 10);
  b.box('leftHand', 'leather', [0.012, 0.022, 0.034], [-0.072, -0.07, -0.153], [0.6, 0.2, -0.15]);
  const leftArmA: Vec3 = [-0.064, -0.055, -0.168];
  const leftArmB: Vec3 = [-0.09, -0.135, -0.08];
  const leftArmC: Vec3 = [-0.16, -0.34, 0.18];
  b.cylinderBetween('leftHand', 'sleeve', leftArmA, leftArmB, 0.033, 0.04, 12);
  b.cylinderBetween('leftHand', 'sleeve', leftArmB, leftArmC, 0.04, 0.055, 12);
  b.ringBetween('leftHand', 'sleeve', leftArmA, leftArmB, 0.28, 0.036, 0.006, 4, 10);
  b.ringBetween('leftHand', 'sleeve', leftArmA, leftArmB, 0.62, 0.0395, 0.0065, 4, 10);
  b.ringBetween('leftHand', 'sleeve', leftArmB, leftArmC, 0.24, 0.046, 0.007, 4, 10);
  b.ringBetween('leftHand', 'sleeve', leftArmB, leftArmC, 0.5, 0.05, 0.0065, 4, 10);
}

const V3_LAYOUT: V3RifleLayout = {
  // Compact right-lower hip framing (~25% of screen) with an independent
  // view-model FOV so the rifle never distorts / swallows the crosshair.
  hipPosition: [0.21, -0.148, -0.585],
  hipRotation: [0.015, 0.23, -0.05],
  // Optic axis (local 0, 0.108, -0.074) sits exactly on the screen centre.
  adsPosition: [0, -0.108, -0.226],
  adsRotation: [0, 0, 0],
  muzzle: [0, 0.022, -0.535],
  opticCenter: [0, 0.108, -0.074],
  weaponFov: 54,
};

/**
 * Build the V3 first-person carbine + tactical gloves rig: beveled multi-part
 * geometry, compact micro red-dot, layered PBR materials (gunmetal / polymer /
 * FDE / rubber / leather / fabric / camo), articulated magazine / charging
 * handle / bolt, and split-finger gloved hands with natural forearms.
 */
export function createHiDetailRifleRig(): PreparedV3Rifle {
  const textures = createWeaponTextureSets();
  const materials = createMaterials(textures);
  const builder = new RigBuilder();
  buildRifle(builder);
  buildHands(builder);

  const root = new THREE.Group();
  root.name = 'first-person:v2-rifle';
  const groups: Record<GroupKey, THREE.Group> = {
    root,
    magazine: new THREE.Group(),
    charging: new THREE.Group(),
    bolt: new THREE.Group(),
    leftHand: new THREE.Group(),
    rightHand: new THREE.Group(),
  };
  for (const key of ['magazine', 'charging', 'bolt', 'leftHand', 'rightHand'] as GroupKey[]) {
    groups[key].name = `first-person:v2-${key}`;
    root.add(groups[key]);
  }

  const disposableGeometries: THREE.BufferGeometry[] = [];
  let meshCount = 0;
  let vertexCount = 0;
  let triangleCount = 0;
  const materialNames = new Set<string>();

  for (const bucket of builder.buckets.values()) {
    const merged = mergeNonIndexed(bucket.geometries);
    for (const geom of bucket.geometries) geom.dispose();
    if (!merged) continue;
    const material = materials[bucket.mat];
    disposableGeometries.push(merged);
    materialNames.add(material.name);
    const mesh = new THREE.Mesh(merged, material);
    mesh.name = `first-person:v2:${bucket.group}:${bucket.mat}`;
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
    if (bucket.mat === 'dot' || bucket.mat === 'dotGlow' || bucket.mat === 'lens') {
      mesh.renderOrder = 12;
    }
    groups[bucket.group].add(mesh);
    meshCount += 1;
    vertexCount += merged.getAttribute('position').count;
    triangleCount += merged.getAttribute('position').count / 3;
  }

  const bounds = {
    min: [-0.09, -0.24, -0.53] as [number, number, number],
    max: [0.2, 0.15, 0.35] as [number, number, number],
  };

  let disposed = false;
  let boltKick = 0;
  let currentPose: V3RiflePose = {
    adsBlend: 0,
    reloadProgress: 0,
    reloadBlend: 0,
    switchBlend: 0,
    sprintBlend: 0,
  };

  const applyRigPose = (): void => {
    const p = currentPose.reloadProgress;
    // Reload choreography: dip -> grab mag -> drop old mag -> insert new ->
    // hand returns to handguard -> rack charging handle -> settle.
    const magDrop =
      p < 0.28 ? 0 : p < 0.42 ? smooth((p - 0.28) / 0.14) : p < 0.52 ? 1 : p < 0.66 ? 1 - smooth((p - 0.52) / 0.14) : 0;
    const grab = p < 0.08 ? 0 : p < 0.26 ? smooth((p - 0.08) / 0.18) : p < 0.66 ? 1 : p < 0.84 ? 1 - smooth((p - 0.66) / 0.18) : 0;
    const pull = p < 0.84 ? 0 : p < 0.9 ? smooth((p - 0.84) / 0.06) : p < 0.97 ? 1 - smooth((p - 0.9) / 0.07) : 0;

    const lift = Math.sin(Math.PI * Math.max(0, Math.min(1, p)));
    groups.magazine.position.set(0, -0.115 * magDrop, 0.015 * magDrop);
    groups.magazine.rotation.set(-0.26 * magDrop, 0, 0.1 * magDrop);
    groups.leftHand.position.set(0.03 * grab, -0.095 * grab - 0.045 * magDrop, 0.165 * grab + 0.012 * magDrop);
    groups.leftHand.rotation.set(-0.22 * grab, 0, -0.08 * grab);
    groups.charging.position.set(0, 0, 0.05 * pull);
    groups.bolt.position.set(0, 0, 0.038 * pull + 0.034 * boltKick);
    root.position.set(0, 0.105 * lift, 0.02 * lift);
  };
  applyRigPose();

  return {
    kind: 'procedural-v2',
    root,
    bounds,
    layout: V3_LAYOUT,
    animations: ['v3-bolt', 'v3-reload', 'v3-charge'],
    fireClipName: null,
    materials: [...materialNames],
    meshCount,
    vertexCount,
    triangleCount,
    triggerFire: () => {
      if (disposed) return false;
      boltKick = Math.min(1, boltKick + 1);
      applyRigPose();
      return true;
    },
    notifyFire: () => {
      if (disposed) return;
      boltKick = Math.min(1, boltKick + 1);
      applyRigPose();
    },
    setPose: (pose: V3RiflePose) => {
      if (disposed) return;
      currentPose = pose;
      applyRigPose();
    },
    update: (dt: number) => {
      if (disposed) return;
      const step = Math.min(0.25, Math.max(0, dt));
      if (boltKick > 0) {
        boltKick *= Math.exp(-18 * step);
        if (boltKick < 0.002) boltKick = 0;
        applyRigPose();
      }
    },
    setTimeScale: () => {
      // Procedural rig animation is driven directly by pose updates.
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      for (const geom of disposableGeometries) geom.dispose();
      for (const material of new Set<THREE.Material>(Object.values(materials))) {
        const standard = material as THREE.MeshStandardMaterial;
        standard.map?.dispose();
        standard.normalMap?.dispose();
        standard.roughnessMap?.dispose();
        standard.dispose();
      }
      disposeTextureSets(textures);
    },
  };
}
