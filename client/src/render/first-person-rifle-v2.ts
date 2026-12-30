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

export interface V2RiflePose {
  adsBlend: number;
  reloadProgress: number;
  reloadBlend: number;
  switchBlend: number;
  sprintBlend: number;
}

export interface V2RifleLayout {
  hipPosition: [number, number, number];
  hipRotation: [number, number, number];
  adsPosition: [number, number, number];
  adsRotation: [number, number, number];
  muzzle: [number, number, number];
  opticCenter: [number, number, number];
}

export interface PreparedV2Rifle extends PreparedRifleHands {
  kind: 'procedural-v2';
  layout: V2RifleLayout;
  setPose: (pose: V2RiflePose) => void;
  notifyFire: () => void;
}

type GroupKey = 'root' | 'magazine' | 'charging' | 'bolt' | 'leftHand' | 'rightHand';

type MatKey =
  | 'metal'
  | 'polymer'
  | 'rubber'
  | 'glove'
  | 'sleeve'
  | 'glovePad'
  | 'knuckle'
  | 'steel'
  | 'lens'
  | 'dot'
  | 'dotGlow'
  | 'flashlightLens'
  | 'reticle';

type Vec3 = [number, number, number];

const UP = new THREE.Vector3(0, 1, 0);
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
  const metal = surface('first-person:v2-metal', 'metal', 0x3a3f45, 0.4, 0.82, 0.85);
  metal.envMapIntensity = 1.15;
  const polymer = surface('first-person:v2-polymer', 'polymer', 0x25272a, 0.78, 0.05, 1.35);
  const rubber = surface('first-person:v2-rubber', 'polymer', 0x17181a, 0.9, 0.02, 1.25);
  const glove = surface('first-person:v2-glove', 'glove', 0x454738, 0.9, 0.02, 1.7);
  const sleeve = surface('first-person:v2-sleeve', 'sleeve', 0x4e5940, 0.92, 0.01, 1.5);
  const glovePad = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-glove-pad',
    color: 0x1e1f1c,
    roughness: 0.72,
    metalness: 0.02,
  });
  const knuckle = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-knuckle',
    color: 0x121314,
    roughness: 0.45,
    metalness: 0.05,
  });
  const steel = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-steel',
    color: 0x8f969e,
    roughness: 0.3,
    metalness: 0.9,
    envMapIntensity: 1.2,
  });
  const lens = new THREE.MeshStandardMaterial({
    name: 'first-person:v2-lens',
    color: 0x16262c,
    roughness: 0.06,
    metalness: 0.25,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
    envMapIntensity: 2.2,
  });
  const dot = new THREE.MeshBasicMaterial({
    name: 'first-person:v2-red-dot',
    color: 0xff2414,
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
    rubber,
    glove,
    sleeve,
    glovePad,
    knuckle,
    steel,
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

  push(group: GroupKey, mat: MatKey, geometry: THREE.BufferGeometry, pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0]): void {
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
    segments: 1 | 2,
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

  cylinderBetween(group: GroupKey, mat: MatKey, p1: Vec3, p2: Vec3, r1: number, r2: number, segments = 14): void {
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

  capsuleBetween(group: GroupKey, mat: MatKey, p1: Vec3, p2: Vec3, radius: number): void {
    const a = new THREE.Vector3(...p1);
    const b = new THREE.Vector3(...p2);
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-5) return;
    const body = Math.max(0.001, len - radius * 1.1);
    const geom = new THREE.CapsuleGeometry(radius, body, 1, 7);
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

  sphere(group: GroupKey, mat: MatKey, radius: number, pos: Vec3, scale: Vec3 = [1, 1, 1], segments = 14): void {
    const geom = new THREE.SphereGeometry(radius, segments, Math.max(6, Math.floor(segments * 0.7)));
    const q = new THREE.Quaternion();
    this.pushMatrix(group, mat, geom, new THREE.Vector3(...pos), q, new THREE.Vector3(...scale));
  }

  extrudeShape(
    group: GroupKey,
    mat: MatKey,
    shape: THREE.Shape,
    depth: number,
    bevel: number,
    pos: Vec3,
    rot: Vec3 = [0, 0, 0],
    holes?: THREE.Path[],
  ): void {
    if (holes) shape.holes.push(...holes);
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: bevel > 0,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 1,
      curveSegments: 8,
      steps: 1,
    });
    this.push(group, mat, geom, pos, rot);
  }
}

function buildRifle(b: RigBuilder): void {
  // --- Upper / lower receiver ---
  b.roundedBox('root', 'metal', [0.044, 0.052, 0.25], 0.007, 2, [0, 0.022, 0.015]);
  b.roundedBox('root', 'metal', [0.04, 0.058, 0.2], 0.007, 2, [0, -0.032, 0.03]);
  b.roundedBox('root', 'metal', [0.043, 0.052, 0.078], 0.006, 1, [0, -0.075, -0.033]);
  // Magwell flare + front lip.
  b.roundedBox('root', 'metal', [0.046, 0.01, 0.082], 0.003, 1, [0, -0.1, -0.033]);
  // Receiver side details: pins, bolt catch, selector, mag release.
  b.roundedBox('root', 'steel', [0.006, 0.012, 0.032], 0.002, 1, [-0.023, -0.02, 0.02]);
  b.roundedBox('root', 'steel', [0.006, 0.008, 0.024], 0.002, 1, [0.023, -0.024, 0.035], [-0.3, 0, 0]);
  b.cylinder('root', 'steel', 0.006, 0.006, 0.008, 10, [0.0235, -0.03, -0.008], [0, 0, Math.PI / 2]);
  // Trigger guard + trigger.
  b.roundedBox('root', 'metal', [0.014, 0.005, 0.07], 0.002, 1, [0, -0.086, 0.038]);
  b.roundedBox('root', 'metal', [0.012, 0.026, 0.006], 0.002, 1, [0, -0.074, 0.004], [0.15, 0, 0]);
  b.roundedBox('root', 'steel', [0.007, 0.024, 0.008], 0.002, 1, [0, -0.073, 0.046], [-0.25, 0, 0]);
  // Ejection port + bolt + dust cover + deflector.
  b.box('root', 'reticle', [0.004, 0.024, 0.055], [0.0215, 0.024, -0.02]);
  b.roundedBox('root', 'metal', [0.005, 0.028, 0.06], 0.002, 1, [0.026, 0.006, -0.02], [0, 0, -1.15]);
  b.roundedBox('root', 'metal', [0.012, 0.02, 0.016], 0.004, 1, [0.025, 0.032, 0.015], [0, 0, 0.4]);
  // Forward assist.
  b.cylinder('root', 'metal', 0.0075, 0.0085, 0.04, 12, [0.026, 0.02, 0.062], [Math.PI / 2 + 0.25, 0, 0]);
  // --- Top picatinny rail (receiver + handguard) ---
  b.box('root', 'metal', [0.022, 0.008, 0.475], [0, 0.052, -0.0975]);
  for (let i = 0; i < 30; i += 1) {
    const z = -0.332 + i * 0.0158;
    b.box('root', 'metal', [0.0225, 0.0055, 0.0062], [0, 0.0578, z]);
  }
  // --- Handguard ---
  b.roundedBox('root', 'polymer', [0.052, 0.056, 0.235], 0.014, 2, [0, 0.022, -0.2175]);
  // Vent slots + side/bottom accessory rails.
  for (const side of [-1, 1]) {
    for (const z of [-0.145, -0.19, -0.235, -0.28]) {
      b.box('root', 'reticle', [0.003, 0.013, 0.032], [side * 0.0262, 0.024, z]);
      b.box('root', 'rubber', [0.002, 0.009, 0.026], [side * 0.0268, 0.024, z]);
    }
  }
  // Barrel nut, barrel, gas block, muzzle device.
  b.cylinder('root', 'metal', 0.02, 0.02, 0.03, 16, [0, 0, -0.108], [Math.PI / 2, 0, 0]);
  b.cylinder('root', 'metal', 0.0105, 0.0115, 0.14, 16, [0, 0, -0.395], [Math.PI / 2, 0, 0]);
  b.roundedBox('root', 'metal', [0.03, 0.036, 0.026], 0.004, 1, [0, 0.004, -0.32]);
  b.cylinder('root', 'metal', 0.015, 0.017, 0.06, 16, [0, 0, -0.48], [Math.PI / 2, 0, 0]);
  b.torus('root', 'steel', 0.0165, 0.0025, [0, 0, -0.51]);
  // Flash hider slots (dark cut-ins).
  for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const x = Math.sin(angle) * 0.0155;
    const y = Math.cos(angle) * 0.0155;
    b.box('root', 'reticle', [0.004, 0.026, 0.004], [x, y, -0.478], [0, 0, -angle]);
  }
  // Front sight (folded) + sling ring.
  b.roundedBox('root', 'metal', [0.018, 0.012, 0.028], 0.003, 1, [0, 0.059, -0.305]);
  b.torus('root', 'steel', 0.009, 0.0022, [-0.026, 0.002, -0.312], [0, Math.PI / 2, 0.2]);
  // Flashlight on right side.
  b.cylinder('root', 'metal', 0.0125, 0.0125, 0.075, 14, [0.039, 0.008, -0.235], [Math.PI / 2, 0, 0]);
  b.cylinder('root', 'metal', 0.0145, 0.0105, 0.022, 14, [0.039, 0.008, -0.275], [Math.PI / 2, 0, 0]);
  b.box('root', 'metal', [0.006, 0.02, 0.04], [0.032, 0.01, -0.23]);
  const lensGeom = new THREE.CircleGeometry(0.0108, 16);
  b.push('root', 'flashlightLens', lensGeom, [0.039, 0.008, -0.2865]);
  // --- Red dot optic ---
  b.roundedBox('root', 'metal', [0.034, 0.016, 0.072], 0.004, 1, [0, 0.067, -0.045]);
  b.cylinder('root', 'steel', 0.0055, 0.0055, 0.04, 8, [0, 0.064, -0.045], [0, 0, Math.PI / 2]);
  const opticZ = -0.05;
  const opticY = 0.108;
  // Hollow optic tube: outer shell + dark inner wall + end rings.
  b.cylinder('root', 'metal', 0.027, 0.027, 0.088, 20, [0, opticY, opticZ], [Math.PI / 2, 0, 0], true);
  b.cylinder('root', 'reticle', 0.0208, 0.0208, 0.086, 20, [0, opticY, opticZ], [Math.PI / 2, 0, 0], true);
  b.torus('root', 'metal', 0.0245, 0.0032, [0, opticY, opticZ - 0.045], [0, 0, 0], Math.PI * 2, 8, 18);
  b.torus('root', 'metal', 0.0245, 0.0032, [0, opticY, opticZ + 0.043], [0, 0, 0], Math.PI * 2, 8, 18);
  b.roundedBox('root', 'metal', [0.02, 0.008, 0.05], 0.003, 1, [0, opticY + 0.028, opticZ]);
  // Protective ears / hood wings around the optic.
  for (const side of [-1, 1]) {
    b.roundedBox('root', 'metal', [0.009, 0.032, 0.036], 0.004, 1, [side * 0.031, opticY + 0.018, opticZ - 0.006], [0, 0, side * -0.12]);
  }
  b.roundedBox('root', 'metal', [0.072, 0.008, 0.026], 0.003, 1, [0, opticY + 0.035, opticZ - 0.006]);
  // Lens + red dot reticle.
  const lensGeomBack = new THREE.CircleGeometry(0.0208, 24);
  b.push('root', 'lens', lensGeomBack, [0, opticY, opticZ - 0.022]);
  const lensGeomFront = new THREE.CircleGeometry(0.0208, 24);
  b.push('root', 'lens', lensGeomFront, [0, opticY, opticZ + 0.036]);
  b.sphere('root', 'dot', 0.0019, [0, opticY, opticZ - 0.024], [1, 1, 0.5], 8);
  const glowGeom = new THREE.PlaneGeometry(0.014, 0.014);
  b.push('root', 'dotGlow', glowGeom, [0, opticY, opticZ - 0.023]);
  // Rear objective cap ring accent.
  b.torus('root', 'steel', 0.0275, 0.0018, [0, opticY, opticZ - 0.046], [0, 0, 0], Math.PI * 2, 6, 14);
  // --- Pistol grip ---
  b.roundedBox('root', 'polymer', [0.036, 0.135, 0.052], 0.013, 2, [0, -0.13, 0.108], [-0.3, 0, 0]);
  for (let i = 0; i < 3; i += 1) {
    b.capsuleBetween(
      'root',
      'rubber',
      [-0.016, -0.115 - i * 0.022, 0.078 + i * 0.007],
      [0.016, -0.115 - i * 0.022, 0.078 + i * 0.007],
      0.0045,
    );
  }
  // --- Buffer tube + carbine stock ---
  b.cylinder('root', 'metal', 0.0165, 0.018, 0.19, 16, [0, 0.008, 0.225], [Math.PI / 2, 0, 0]);
  b.roundedBox('root', 'polymer', [0.046, 0.082, 0.11], 0.014, 2, [0, -0.004, 0.26]);
  b.roundedBox('root', 'polymer', [0.04, 0.02, 0.095], 0.008, 1, [0, 0.036, 0.252]);
  b.roundedBox('root', 'rubber', [0.048, 0.1, 0.016], 0.006, 1, [0, -0.004, 0.32]);
  b.roundedBox('root', 'steel', [0.03, 0.008, 0.06], 0.002, 1, [0, -0.052, 0.24], [0.15, 0, 0]);
  b.torus('root', 'steel', 0.008, 0.0022, [-0.027, 0.004, 0.29], [0, Math.PI / 2, 0.2]);
  // --- Magazine (animated group) ---
  const magShape = new THREE.Shape();
  magShape.moveTo(0.07, -0.088);
  magShape.lineTo(0.024, -0.088);
  magShape.quadraticCurveTo(0.03, -0.15, 0.054, -0.207);
  magShape.lineTo(0.098, -0.207);
  magShape.quadraticCurveTo(0.082, -0.15, 0.07, -0.088);
  b.extrudeShape('magazine', 'polymer', magShape, 0.026, 0.0022, [-0.013, 0, 0], [0, Math.PI / 2, 0]);
  b.roundedBox('magazine', 'polymer', [0.034, 0.014, 0.062], 0.004, 1, [0, -0.21, -0.062], [0.28, 0, 0]);
  b.roundedBox('magazine', 'polymer', [0.03, 0.01, 0.036], 0.003, 1, [0, -0.145, -0.04], [0.15, 0, 0]);
  for (const side of [-1, 1]) {
    b.roundedBox('magazine', 'polymer', [0.002, 0.05, 0.03], 0.001, 1, [side * 0.0145, -0.16, -0.044], [0.16, 0, 0]);
  }
  // --- Charging handle (animated group) ---
  b.box('charging', 'metal', [0.064, 0.012, 0.02], [0, 0.041, 0.147]);
  b.box('charging', 'metal', [0.02, 0.018, 0.014], [-0.028, 0.04, 0.142]);
  b.box('charging', 'metal', [0.02, 0.018, 0.014], [0.028, 0.04, 0.142]);
  // --- Bolt carrier (animated group) ---
  b.roundedBox('bolt', 'steel', [0.012, 0.022, 0.05], 0.004, 1, [0.016, 0.024, -0.02]);
}

function buildHands(b: RigBuilder): void {
  // ==== Right hand wrapping the pistol grip ====
  // Palm + back-of-hand armor.
  b.roundedBox('rightHand', 'glove', [0.056, 0.088, 0.078], 0.022, 2, [0.037, -0.128, 0.112], [-0.28, 0.05, 0.06]);
  b.roundedBox('rightHand', 'glovePad', [0.018, 0.056, 0.062], 0.008, 1, [0.063, -0.112, 0.104], [-0.28, 0.02, 0.06]);
  for (let i = 0; i < 4; i += 1) {
    b.box('rightHand', 'knuckle', [0.012, 0.015, 0.016], [0.069, -0.095 - i * 0.002, 0.086 + i * 0.016], [-0.25, 0.05, 0.05]);
  }
  // Fingers wrapping front/left side of grip.
  // Index finger on trigger.
  b.capsuleBetween('rightHand', 'glove', [0.046, -0.094, 0.106], [0.02, -0.079, 0.074], 0.0092);
  b.capsuleBetween('rightHand', 'glove', [0.02, -0.079, 0.074], [-0.004, -0.072, 0.056], 0.0085);
  // Middle / ring / pinky wrapping around grip.
  const fingerRows: { y: number; z: number; len: number }[] = [
    { y: -0.121, z: 0.086, len: 0.034 },
    { y: -0.146, z: 0.089, len: 0.032 },
    { y: -0.17, z: 0.094, len: 0.028 },
  ];
  for (const row of fingerRows) {
    b.capsuleBetween(
      'rightHand',
      'glove',
      [0.042, row.y, row.z + 0.024],
      [0.006, row.y, row.z - 0.004],
      0.0095,
    );
    b.capsuleBetween(
      'rightHand',
      'glove',
      [0.006, row.y, row.z - 0.004],
      [-0.022, row.y, row.z + 0.014],
      0.009,
    );
    b.capsuleBetween(
      'rightHand',
      'glove',
      [-0.022, row.y, row.z + 0.014],
      [-0.028, row.y, row.z + 0.014 + row.len * 0.55],
      0.0085,
    );
  }
  // Thumb wrapping left side.
  b.capsuleBetween('rightHand', 'glove', [0.038, -0.1, 0.145], [0.008, -0.09, 0.14], 0.0112);
  b.capsuleBetween('rightHand', 'glove', [0.008, -0.09, 0.14], [-0.02, -0.094, 0.118], 0.0102);
  // Wrist cuff + forearm sleeve.
  b.cylinderBetween('rightHand', 'glovePad', [0.049, -0.178, 0.15], [0.058, -0.2, 0.172], 0.042, 0.044, 14);
  b.torus('rightHand', 'knuckle', 0.043, 0.0065, [0.059, -0.202, 0.174], [0.72, 0.2, 0.16]);
  b.cylinderBetween('rightHand', 'sleeve', [0.06, -0.205, 0.176], [0.112, -0.34, 0.245], 0.041, 0.052, 16);
  b.torus('rightHand', 'sleeve', 0.044, 0.007, [0.084, -0.262, 0.207], [0.72, 0.2, 0.16]);

  // ==== Left hand supporting the handguard ====
  // Palm on the left/bottom side of handguard.
  b.roundedBox('leftHand', 'glove', [0.032, 0.066, 0.09], 0.014, 2, [-0.036, -0.004, -0.235], [0.02, 0, 0.12]);
  b.roundedBox('leftHand', 'glovePad', [0.014, 0.052, 0.07], 0.006, 1, [-0.054, -0.004, -0.235], [0, 0, 0.12]);
  for (let i = 0; i < 4; i += 1) {
    b.box('leftHand', 'knuckle', [0.01, 0.016, 0.016], [-0.06, 0.014, -0.196 - i * 0.026], [0, 0, 0.2]);
  }
  // Four fingers wrapping from left side, under the handguard, up the right side.
  const leftZ = [-0.192, -0.22, -0.248, -0.276];
  for (let i = 0; i < leftZ.length; i += 1) {
    const z = leftZ[i];
    const r = i === 3 ? 0.0088 : 0.0098;
    b.capsuleBetween('leftHand', 'glove', [-0.043, -0.022, z], [-0.022, -0.052, z], r);
    b.capsuleBetween('leftHand', 'glove', [-0.022, -0.052, z], [0.012, -0.054, z], r * 0.97);
    b.capsuleBetween('leftHand', 'glove', [0.012, -0.054, z], [0.031, -0.03, z], r * 0.95);
    b.capsuleBetween('leftHand', 'glove', [0.031, -0.03, z], [0.032, 0.0, z + 0.004], r * 0.9);
  }
  // Thumb along left/top of handguard.
  b.capsuleBetween('leftHand', 'glove', [-0.04, 0.026, -0.198], [-0.038, 0.039, -0.232], 0.0105);
  b.capsuleBetween('leftHand', 'glove', [-0.038, 0.039, -0.232], [-0.032, 0.036, -0.266], 0.0095);
  // Wrist cuff + forearm sleeve.
  b.cylinderBetween('leftHand', 'glovePad', [-0.046, -0.035, -0.182], [-0.056, -0.058, -0.16], 0.04, 0.042, 14);
  b.torus('leftHand', 'knuckle', 0.041, 0.0065, [-0.057, -0.06, -0.158], [-0.72, -0.22, -0.2]);
  b.cylinderBetween('leftHand', 'sleeve', [-0.058, -0.064, -0.155], [-0.128, -0.265, -0.01], 0.04, 0.052, 16);
  b.torus('leftHand', 'sleeve', 0.044, 0.007, [-0.093, -0.165, -0.082], [-0.72, -0.22, -0.2]);
}

/**
 * Build the high-detail procedural M4-style first-person rifle + tactical
 * gloves rig (~7-9k tris, PBR textures, red-dot optic, articulated magazine /
 * charging handle / bolt for reload and fire feedback).
 */
export function createHiDetailRifleRig(): PreparedV2Rifle {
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
  const disposableMaterials = new Set<THREE.Material>();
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
    disposableMaterials.add(material);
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

  // Bounds for diagnostics/debug (weapon-local meters, muzzle toward -Z).
  const bounds = {
    min: [-0.09, -0.22, -0.52] as [number, number, number],
    max: [0.2, 0.14, 0.33] as [number, number, number],
  };

  const layout: V2RifleLayout = {
    hipPosition: [0.17, -0.095, -0.46],
    hipRotation: [0.03, 0.12, -0.055],
    adsPosition: [0, -0.108, -0.285],
    adsRotation: [0, 0, 0],
    muzzle: [0, 0.0, -0.515],
    opticCenter: [0, 0.108, -0.074],
  };

  let disposed = false;
  let boltKick = 0;
  let currentPose: V2RiflePose = {
    adsBlend: 0,
    reloadProgress: 0,
    reloadBlend: 0,
    switchBlend: 0,
    sprintBlend: 0,
  };

  const applyRigPose = (): void => {
    const p = currentPose.reloadProgress;
    const dropT =
      p < 0.1 ? 0 : p < 0.4 ? smooth((p - 0.1) / 0.3) : p < 0.52 ? 1 : p < 0.82 ? 1 - smooth((p - 0.52) / 0.3) : 0;
    const pullT = p < 0.84 ? 0 : p < 0.9 ? smooth((p - 0.84) / 0.06) : p < 0.96 ? 1 - smooth((p - 0.9) / 0.06) : 0;
    groups.magazine.position.set(-0.045 * dropT, -0.095 * dropT, 0.01 * dropT);
    groups.magazine.rotation.set(-0.5 * dropT, 0, 0.3 * dropT);
    groups.leftHand.position.set(-0.025 * dropT, -0.055 * dropT, 0.025 * dropT);
    groups.leftHand.rotation.set(-0.16 * dropT, 0, -0.06 * dropT);
    groups.charging.position.set(0, 0, 0.05 * pullT);
    groups.bolt.position.set(0, 0, 0.045 * pullT + 0.032 * boltKick);
  };
  applyRigPose();

  return {
    kind: 'procedural-v2',
    root,
    bounds,
    layout,
    animations: ['v2-bolt', 'v2-reload', 'v2-charge'],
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
    setPose: (pose: V2RiflePose) => {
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
      const allMaterials = new Set<THREE.Material>([
        ...Object.values(materials),
        ...disposableMaterials,
      ]);
      for (const material of allMaterials) {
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
