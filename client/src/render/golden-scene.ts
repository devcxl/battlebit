import * as THREE from 'three';
import {
  GOLDEN_PROP_TEXTURE_URLS,
  GOLDEN_SCENE_ASSETS,
  type GoldenTextureSetUrls,
} from './golden-scene-assets';
import { WORLD_LIGHTING } from './lighting';
import { buildGoldenStructures, type GoldenStructures } from './golden-structures';
import { buildGoldenBattlefield, type GoldenBattlefield } from './golden-battlefield';
import type { SceneEnvironment } from './scene-dressing';
import { sampleHeight, type RenderPackage } from './world-package';
import type { MaterialCache } from './material-batching';

export const GOLDEN_SCENE_MAP_ID = 'golden-frontline';

/**
 * V3 daylight lighting for golden-frontline: clean, bright afternoon sun
 * (warm-white key, high enough for crisp shadows), cool sky fill, soft blue-grey
 * aerial haze, and a bright procedural sky that stays consistent across every
 * quality tier (including low/software). The HDRI is used as PMREM IBL only.
 */
export const GOLDEN_LIGHTING = {
  sunColor: 0xfff4e2,
  sunIntensity: 4.15,
  sunOffset: [104, 148, 78] as [number, number, number],
  hemiSky: 0xbcd6f2,
  hemiGround: 0x6f6a5b,
  hemiIntensity: 1.08,
  fogColor: 0xc9d8e4,
  fogNear: 150,
  fogFar: 1250,
  exposure: 1.16,
  environmentIntensity: 0.42,
  backgroundIntensity: 1.0,
  backgroundRotationY: 0,
  shadowExtent: 92,
  shadowFar: 420,
  shadowBias: -0.0006,
  shadowNormalBias: 0.03,
} as const;

export type GoldenPropKind = 'barrier' | 'crate' | 'rock' | 'shrub' | 'ammo_box' | 'fort_wall';

export interface GoldenPropPlacement {
  id: string;
  kind: GoldenPropKind;
  position: [number, number, number];
  yawDeg: number;
  /** Uniform height multiplier for scatter props (rock/shrub/ammo); ignored for box-fit props. */
  scale: number;
}

export interface GoldenFlagPlacement {
  id: string;
  position: [number, number, number];
  color: number;
  yawDeg: number;
}

export interface GoldenSmokePlacement {
  position: [number, number, number];
  height: number;
}

export interface GoldenSceneLayout {
  props: GoldenPropPlacement[];
  counts: Record<GoldenPropKind, number>;
  flags: GoldenFlagPlacement[];
  smoke: GoldenSmokePlacement[];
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

function rotateLocal(x: number, z: number, yawDeg: number): [number, number] {
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [x * c + z * s, -x * s + z * c];
}

interface InstanceLike {
  id: string;
  prefabId: string;
  position: [number, number, number];
  yawDeg?: number;
}

function collectInstances(pkg: RenderPackage): InstanceLike[] {
  const byId = new Map<string, InstanceLike>();
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      if (!byId.has(inst.id)) byId.set(inst.id, inst as unknown as InstanceLike);
    }
  }
  return Array.from(byId.values());
}

/**
 * Deterministic placement of CC0 props, flags and smoke plumes on the compact
 * golden-frontline battlefield. Box-fit props (barriers/crates/fort walls) are
 * aligned to existing prefab collision boxes; terrain clutter (rocks/shrubs)
 * and flags/smoke are purely decorative and documented as non-colliding.
 */
export function computeGoldenSceneLayout(pkg: RenderPackage): GoldenSceneLayout {
  const instances = collectInstances(pkg);
  const props: GoldenPropPlacement[] = [];
  const counts: Record<GoldenPropKind, number> = {
    barrier: 0,
    crate: 0,
    rock: 0,
    shrub: 0,
    ammo_box: 0,
    fort_wall: 0,
  };
  const add = (p: GoldenPropPlacement): void => {
    props.push(p);
    counts[p.kind] += 1;
  };
  const prefabBoxes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      const b = inst.bounds;
      if (!b) continue;
      if (!prefabBoxes.some((q) => q === (b as unknown as { __box?: unknown }))) {
        prefabBoxes.push({ minX: b.min[0], maxX: b.max[0], minZ: b.min[2], maxZ: b.max[2] });
      }
    }
  }

  let ammoIndex = 0;
  for (const inst of instances) {
    const yaw = inst.yawDeg ?? 0;
    const [x, y, z] = inst.position;
    if (inst.prefabId === 'barrier-4x1.2x1') {
      if (Math.abs(x) > 120 || Math.abs(z) > 110) continue;
      add({
        id: `prop:barrier:${inst.id}`,
        kind: 'barrier',
        position: [x, y, z],
        yawDeg: yaw,
        scale: 1,
      });
      continue;
    }
    if (inst.prefabId === 'crate-3x1.5x3') {
      // Detailed CC0 wooden crate on every second collision crate (triangle
      // budget); ammo box tucked at the edge of every fourth footprint.
      if (ammoIndex % 2 === 0) {
        const offA = rotateLocal(-0.45, -0.15, yaw);
        add({
          id: `prop:crate:${inst.id}:a`,
          kind: 'crate',
          position: [x + offA[0], y, z + offA[1]],
          yawDeg: yaw + 6,
          scale: 1,
        });
      }
      // Ammo box tucked at the edge of every fourth crate footprint (decorative).
      if (ammoIndex % 8 === 0) {
        const offAmmo = rotateLocal(1.12, 1.08, yaw);
        add({
          id: `prop:ammo:${inst.id}`,
          kind: 'ammo_box',
          position: [x + offAmmo[0], sampleHeight(pkg.terrain, x + offAmmo[0], z + offAmmo[1]), z + offAmmo[1]],
          yawDeg: yaw + 35 + (ammoIndex % 3) * 25,
          scale: 0.95 + (ammoIndex % 3) * 0.1,
        });
      }
      ammoIndex += 1;
      continue;
    }
    if (inst.prefabId === 'bunker-10x3.5x8' && inst.id.startsWith('a-bunker-')) {
      // Flush against the outer (east/west) face of each Crossing bunker.
      const sign = Math.sign(x) || 1;
      const wallX = sign * (Math.abs(x) + 5 + 0.56);
      add({
        id: `prop:fort:${inst.id}`,
        kind: 'fort_wall',
        position: [wallX, sampleHeight(pkg.terrain, wallX, z) + 0.02, z],
        yawDeg: 0,
        scale: 1,
      });
    }
  }

  const scatterRoads: Array<[number, number, number, number]> = [];
  for (const zone of pkg.spawnZones) {
    // spawn center -> nearest control point (matches scene-dressing routes)
    const cx = (zone.min[0] + zone.max[0]) / 2;
    const cz = (zone.min[2] + zone.max[2]) / 2;
    let nearest = pkg.controlPoints[0];
    let bestD = Infinity;
    for (const c of pkg.controlPoints) {
      const d = Math.hypot(c.position[0] - cx, c.position[2] - cz);
      if (d < bestD) {
        bestD = d;
        nearest = c;
      }
    }
    if (nearest) scatterRoads.push([cx, cz, nearest.position[0], nearest.position[2]]);
  }
  if (pkg.controlPoints.length > 1) {
    const a = pkg.controlPoints[0];
    for (let i = 1; i < pkg.controlPoints.length; i += 1) {
      scatterRoads.push([a.position[0], a.position[2], pkg.controlPoints[i].position[0], pkg.controlPoints[i].position[2]]);
    }
  }
  // Decorative rocks and shrubs: deterministic scatter away from spawns,
  // control-point cores, existing prefabs, roads and the spawn->A sightline.
  const scatter = (kind: 'rock' | 'shrub', count: number, seed: number): void => {
    const rand = mulberry32(seed);
    const half = Math.min(pkg.playableSize / 2 - 12, 188);
    let placed = 0;
    let attempts = 0;
    while (placed < count && attempts < count * 24) {
      attempts += 1;
      let x: number;
      let z: number;
      if (placed < count && attempts % 2 === 0) {
        // Bias half the clutter into the spawn->A lane flanks and around the
        // building bases so the first-person view shows living ground cover.
        x = (rand() * 2 - 1) * 66;
        const side = rand() < 0.5 ? -1 : 1;
        z = side * (7.8 + rand() * 12.2);
      } else {
        x = (rand() * 2 - 1) * half;
        z = (rand() * 2 - 1) * half;
      }
      const roll = rand();
      let blocked = false;
      for (const zone of pkg.spawnZones) {
        const minX = Math.min(zone.min[0], zone.max[0]) - 12;
        const maxX = Math.max(zone.min[0], zone.max[0]) + 12;
        const minZ = Math.min(zone.min[2], zone.max[2]) - 12;
        const maxZ = Math.max(zone.min[2], zone.max[2]) + 12;
        if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) blocked = true;
      }
      // Keep the road/shoulder lanes and the spawn->A sightline clear, but
      // allow low scrub along lane flanks and around building bases.
      if (Math.abs(z) < 7.5 && Math.abs(x) < 80) blocked = true;
      for (const [ax, az, bx, bz] of scatterRoads) {
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz;
        let t = len2 > 1e-6 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        if (Math.hypot(x - (ax + dx * t), z - (az + dz * t)) < 5.2) blocked = true;
      }
      for (const cp of pkg.controlPoints) {
        if (Math.hypot(x - cp.position[0], z - cp.position[2]) < cp.radius * 0.72) blocked = true;
      }
      for (const box of prefabBoxes) {
        if (x >= box.minX - 1.6 && x <= box.maxX + 1.6 && z >= box.minZ - 1.6 && z <= box.maxZ + 1.6) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const y = sampleHeight(pkg.terrain, x, z) - 0.02;
      const scale = kind === 'rock' ? 0.7 + roll * 0.95 : 0.85 + roll * 0.75;
      add({
        id: `prop:${kind}:${placed}`,
        kind,
        position: [x, y, z],
        yawDeg: Math.floor(roll * 360),
        scale,
      });
      placed += 1;
    }
  };
  scatter('shrub', 4, 0x9e3779b1);
  scatter('rock', 8, 0x85ebca6b);

  const flags: GoldenFlagPlacement[] = pkg.controlPoints.map((cp, index) => ({
    id: `flag:${cp.id}`,
    position: [
      cp.position[0],
      sampleHeight(pkg.terrain, cp.position[0], cp.position[2]),
      cp.position[2],
    ],
    color: cp.initialOwner === 'blue' ? 0x3f7fb8 : cp.initialOwner === 'red' ? 0xb54843 : 0xa9b0a6,
    yawDeg: index * 37 - 20,
  }));

  const smokeAnchors: Array<[number, number, number]> = [
    [-152, 54, 15],
    [152, 54, 14],
    [0, -132, 13],
    [230, -150, 21],
    [-238, 148, 19],
  ];
  const smoke: GoldenSmokePlacement[] = smokeAnchors.map(([x, z, height]) => ({
    position: [x, sampleHeight(pkg.terrain, x, z), z],
    height,
  }));

  return { props, counts, flags, smoke };
}

export interface GoldenSceneLoaders {
  loadTexture: (url: string, srgb: boolean) => Promise<THREE.Texture>;
  loadGltf: (url: string) => Promise<{ scene: THREE.Object3D }>;
  loadHdr: (url: string) => Promise<THREE.Texture>;
}

export interface GoldenPmremResult {
  texture: THREE.Texture;
  dispose: () => void;
}

export interface GoldenSceneOptions {
  renderer?: THREE.WebGLRenderer | null;
  scene?: THREE.Scene | null;
  environment?: SceneEnvironment | null;
  worldMaterials?: MaterialCache | null;
  loaders?: Partial<GoldenSceneLoaders>;
  pmremFactory?: (hdr: THREE.Texture) => GoldenPmremResult | null;
  textures?: typeof GOLDEN_SCENE_ASSETS.textures;
  modelUrls?: typeof GOLDEN_SCENE_ASSETS.models;
  hdriUrl?: string;
  /** Low/software quality tier: keep diffuse textures/sky, skip IBL/normal/roughness maps. */
  lowTier?: () => boolean;
}

export interface GoldenSceneInfo {
  active: boolean;
  assetsLoaded: boolean;
  hdri: 'pending' | 'loaded' | 'fallback' | 'skipped';
  environmentIbl: boolean;
  texturesLoaded: number;
  texturesFailed: number;
  modelsLoaded: number;
  modelsFailed: number;
  propCounts: Record<GoldenPropKind, number>;
  errors: string[];
}

const DEFAULT_LOADERS: GoldenSceneLoaders = {
  loadTexture: async (url, srgb) => {
    const texture = await new THREE.TextureLoader().loadAsync(url);
    texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    return texture;
  },
  loadGltf: async (url) => {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((requested) => {
      const base = requested.split('/').pop()?.split('?')[0] ?? '';
      return GOLDEN_PROP_TEXTURE_URLS[base] ?? requested;
    });
    return new GLTFLoader(manager).loadAsync(url);
  },
  loadHdr: async (url) => {
    const { HDRLoader } = await import('three/examples/jsm/loaders/HDRLoader.js');
    return new HDRLoader().loadAsync(url);
  },
};

interface LoadedTextureSet {
  diffuse?: THREE.Texture;
  normal?: THREE.Texture;
  arm?: THREE.Texture;
}

interface BuiltPropMesh {
  instanced: THREE.InstancedMesh[];
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
  textures: THREE.Texture[];
}

/**
 * Self-made low-contrast concrete/plaster wall tile (sRGB DataTexture, 256px).
 * Replaces the high-contrast CC0 concrete photo which read as marbled stone
 * up close; neutral gray so prefab vertex tints drive the facade colour.
 */
function makeGoldenWallTexture(): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const hash = (x: number, y: number): number => {
    let h = Math.imul(x + 31, 374761393) + Math.imul(y + 17, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const vnoise = (x: number, y: number, period: number): number => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const w = (v: number) => ((v % period) + period) % period;
    const a = hash(w(ix), w(iy));
    const b = hash(w(ix + 1), w(iy));
    const c = hash(w(ix), w(iy + 1));
    const d = hash(w(ix + 1), w(iy + 1));
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const v = y / size;
      const blotch = vnoise(u * 6, v * 6, 6) * 0.5 + vnoise(u * 14, v * 14, 14) * 0.3 + vnoise(u * 40, v * 40, 40) * 0.2;
      const grit = hash(x, y);
      let tone = 0.87 + (blotch - 0.5) * 0.06 + (grit - 0.5) * 0.03;
      // Formwork panel seams (subtle) and rain streaks.
      if (x % 128 === 0 || x % 128 === 1) tone *= 0.9;
      if (y % 64 === 0 || y % 64 === 1) tone *= 0.93;
      const streak = vnoise(u * 24, v * 1.2, 24);
      if (streak > 0.78) tone *= 0.94 + (1 - v) * 0.02;
      // Occasional chipped/darker patch.
      const patch = vnoise(u * 4 + 9.3, v * 4 - 2.1, 4);
      if (patch > 0.84) tone *= 0.95;
      const c = Math.max(0, Math.min(255, Math.round(tone * 255)));
      const idx = (y * size + x) * 4;
      data[idx] = c;
      data[idx + 1] = Math.round(c * 0.992);
      data[idx + 2] = Math.round(c * 0.975);
      data[idx + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.name = 'golden:wall-tile';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function makeSmokeTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = (x + 0.5) / size - 0.5;
      const v = (y + 0.5) / size - 0.5;
      const r = Math.hypot(u * 1.15, v * 0.9);
      const noise =
        0.65 +
        0.35 * Math.sin(x * 0.55 + 1.3) * Math.cos(y * 0.42 - 0.7) +
        0.15 * Math.sin((x + y) * 0.31);
      const alpha = Math.max(0, 1 - r * 2.05) * Math.max(0.2, noise);
      const idx = (y * size + x) * 4;
      data[idx] = 220;
      data[idx + 1] = 224;
      data[idx + 2] = 226;
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(alpha * 225)));
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.name = 'golden:smoke';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function makeFlagTexture(fieldHex: number): THREE.DataTexture {
  const w = 64;
  const h = 36;
  const data = new Uint8Array(w * h * 4);
  const field = new THREE.Color(fieldHex);
  const fr = Math.round(Math.pow(field.r, 1 / 2.2) * 255);
  const fg = Math.round(Math.pow(field.g, 1 / 2.2) * 255);
  const fb = Math.round(Math.pow(field.b, 1 / 2.2) * 255);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let r = fr;
      let g = fg;
      let b = fb;
      // Border frame + diagonal division + white emblem band.
      const border = x < 2 || y < 2 || x >= w - 2 || y >= h - 2;
      const stripe = Math.abs(y - h * 0.34) < 1.6 || Math.abs(y - h * 0.66) < 1.6;
      const diagonal = Math.abs(x / w - y / h) < 0.08;
      const dx = x - w * 0.5;
      const dy = y - h * 0.5;
      const diamond = Math.abs(dx) / 14 + Math.abs(dy) / 14 < 1;
      const diamondInner = Math.abs(dx) / 7 + Math.abs(dy) / 7 < 1;
      let alpha = 1;
      if (border) {
        r = Math.min(255, fr + 28);
        g = Math.min(255, fg + 28);
        b = Math.min(255, fb + 28);
      } else if (stripe && !diamond) {
        r = 236;
        g = 240;
        b = 238;
      } else if (diagonal && !diamond) {
        r = Math.min(255, fr * 0.55 + 90);
        g = Math.min(255, fg * 0.55 + 90);
        b = Math.min(255, fb * 0.55 + 90);
      }
      if (diamond) {
        r = 244;
        g = 247;
        b = 245;
        if (diamondInner) {
          r = fr * 0.7;
          g = fg * 0.7;
          b = fb * 0.7;
        }
      }
      // Cloth shading folds.
      const fold = 0.9 + 0.1 * Math.sin(x * 0.45 + y * 0.15);
      r = Math.min(255, Math.round(r * fold));
      g = Math.min(255, Math.round(g * fold));
      b = Math.min(255, Math.round(b * fold));
      const idx = (y * w + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = alpha * 255;
    }
  }
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  texture.name = 'golden:flag-cloth';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Lazy CC0 scene enhancement for golden-frontline only:
 * - PBR terrain splat (grass/mud), asphalt roads and concrete walls
 * - HDRI PMREM environment + sky background with procedural-sky fallback
 * - Instanced CC0 set dressing (barrier, crates, ammo boxes, rocks, shrubs, fort wall)
 * - Control-point flags and distant smoke plumes (purely visual)
 *
 * Load failures never throw or block the match; they are recorded in `getInfo()`
 * and the existing procedural scene remains intact.
 */
export class GoldenSceneOverlay {
  readonly group = new THREE.Group();
  private readonly options: GoldenSceneOptions;
  private readonly loaders: GoldenSceneLoaders;
  private readonly layout: GoldenSceneLayout;
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private flagMesh?: THREE.Mesh;
  private flagRest?: Float32Array;
  private smokeTexture?: THREE.DataTexture;
  private hdriTexture?: THREE.Texture;
  private hdriTarget?: { dispose: () => void };
  private envTexture?: THREE.Texture;
  private skyDome?: THREE.Object3D;
  private disposed = false;
  private readonly isLowTier: () => boolean;
  private readonly structures: GoldenStructures;
  private readonly battlefield: GoldenBattlefield;
  private loading: Promise<void> | null = null;
  private elapsed = 0;
  private readonly info: GoldenSceneInfo;
  private terrainMaterial?: THREE.MeshStandardMaterial;
  private wallTexture?: THREE.DataTexture;
  private prevTerrainOnBeforeCompile?: THREE.Material['onBeforeCompile'];
  private prevExposure: number | null = null;
  private prevFog: { near: number; far: number; color: number; isFog: boolean } | null = null;
  private prevMountain: { color: number; envMapIntensity: number } | null = null;
  private prevPlain: { color: number; envMapIntensity: number; roughness: number } | null = null;
  private prevLight: {
    sunColor: number;
    sunIntensity: number;
    sunCastShadow: boolean;
    shadowLeft: number;
    shadowRight: number;
    shadowTop: number;
    shadowBottom: number;
    shadowFar: number;
    shadowBias: number;
    shadowNormalBias: number;
    hemiColor: number;
    hemiGround: number;
    hemiIntensity: number;
  } | null = null;
  private prevHemi: { color: number; ground: number; intensity: number } | null = null;
  private prevBackgroundIntensity: number | null = null;
  private prevEnvironmentIntensity: number | null = null;
  private prevBackgroundRotation: [number, number, number] | null = null;
  private prevCloudsVisible: boolean | null = null;
  private prevSkyUniforms: Record<string, unknown> | null = null;

  constructor(pkg: RenderPackage, options: GoldenSceneOptions = {}) {
    this.options = options;
    this.loaders = { ...DEFAULT_LOADERS, ...(options.loaders ?? {}) };
    this.isLowTier = options.lowTier ?? (() => false);
    this.layout = computeGoldenSceneLayout(pkg);
    this.info = {
      active: true,
      assetsLoaded: false,
      hdri: 'pending',
      environmentIbl: false,
      texturesLoaded: 0,
      texturesFailed: 0,
      modelsLoaded: 0,
      modelsFailed: 0,
      propCounts: { ...this.layout.counts },
      errors: [],
    };
    this.group.name = `golden-scene:${pkg.mapId}`;
    this.buildFlags();
    this.buildSmoke();
    // Procedural structure dressing (roofs/windows/awnings/signs/gate banners)
    // is merged into 4 draw calls and kept on every tier, including low, so
    // the battlefield never degrades into plain colored boxes.
    this.structures = buildGoldenStructures(pkg);
    this.group.add(this.structures.group);
    // Procedural battlefield density (craters/rubble/pines/wrecks/outer ring
    // silhouettes/road decals) merged into a handful of meshes, present on all
    // quality tiers including low so the battlefield never reads as empty.
    this.battlefield = buildGoldenBattlefield(pkg);
    this.group.add(this.battlefield.group);
  }

  /** Directional sun offset (relative to focus) used by the renderer's key light. */
  getSunOffset(): [number, number, number] {
    return [...GOLDEN_LIGHTING.sunOffset] as [number, number, number];
  }

  /** Steady-state asset/preload info for the loading overlay and debug API. */
  isReady(): boolean {
    return this.info.assetsLoaded;
  }

  /** Visible draw-call/triangle cost of the golden overlay (instanced props, flags, smoke). */
  getRenderStats(): { drawCalls: number; triangles: number } {
    let drawCalls = 0;
    let triangles = 0;
    const countMesh = (mesh: THREE.Mesh): void => {
      if (!mesh.visible) return;
      drawCalls += 1;
      const geometry = mesh.geometry;
      const index = geometry.getIndex();
      const pos = geometry.getAttribute('position');
      const baseTris = Math.floor((index ? index.count : pos ? pos.count : 0) / 3);
      const instanced = mesh as THREE.InstancedMesh;
      triangles += instanced.isInstancedMesh ? baseTris * instanced.count : baseTris;
    };
    const visit = (node: THREE.Object3D): void => {
      if (!node.visible) return;
      if ((node as THREE.Sprite).isSprite) {
        drawCalls += 1;
        triangles += 2;
        return;
      }
      if ((node as THREE.Mesh).isMesh) {
        countMesh(node as THREE.Mesh);
        return;
      }
      for (const child of node.children) visit(child);
    };
    visit(this.group);
    return { drawCalls, triangles };
  }

  getInfo(): GoldenSceneInfo {
    return {
      ...this.info,
      propCounts: { ...this.info.propCounts },
      errors: [...this.info.errors],
    };
  }

  /** Starts lazy loading of textures/HDRI/props. Safe to call once; idempotent. */
  load(): Promise<void> {
    if (!this.loading) {
      this.loading = this.loadInternal().catch((error: unknown) => {
        this.info.errors.push(error instanceof Error ? error.message : String(error));
      });
    }
    return this.loading;
  }

  private buildFlags(): void {
    const poleGeometry = new THREE.CylinderGeometry(0.075, 0.105, 1, 6);
    const poleMaterial = new THREE.MeshStandardMaterial({
      name: 'golden:flag-pole',
      color: 0x6d747a,
      roughness: 0.5,
      metalness: 0.45,
    });
    this.ownedGeometries.push(poleGeometry);
    this.ownedMaterials.push(poleMaterial);
    if (this.layout.flags.length === 0) return;
    const width = 2.9;
    const height = 1.6;
    const cloth = new THREE.PlaneGeometry(width, height, 8, 4);
    cloth.translate(width / 2, 0, 0);
    this.flagRest = new Float32Array(cloth.getAttribute('position').array as ArrayLike<number>);
    this.ownedGeometries.push(cloth);
    for (const flag of this.layout.flags) {
      const isCenter = flag.id === 'flag:A';
      const poleHeight = isCenter ? 16.5 : 10.5;
      const clothScale = isCenter ? 1.45 : 1.1;
      const pole = new THREE.Mesh(poleGeometry, poleMaterial);
      pole.scale.y = poleHeight;
      pole.position.set(flag.position[0], flag.position[1] + poleHeight / 2, flag.position[2]);
      pole.castShadow = true;
      pole.receiveShadow = false;
      pole.name = `flag-pole:${flag.id}`;
      this.group.add(pole);
      const finialGeo = new THREE.SphereGeometry(0.16, 8, 6);
      const finialMat = new THREE.MeshStandardMaterial({ color: 0xc9b56a, roughness: 0.4, metalness: 0.6 });
      const finial = new THREE.Mesh(finialGeo, finialMat);
      finial.position.set(flag.position[0], flag.position[1] + poleHeight + 0.1, flag.position[2]);
      this.group.add(finial);
      this.ownedGeometries.push(finialGeo);
      this.ownedMaterials.push(finialMat);
      const flagTexture = makeFlagTexture(flag.color);
      this.ownedTextures.push(flagTexture);
      const clothMaterial = new THREE.MeshStandardMaterial({
        name: 'golden:flag-cloth',
        map: flagTexture,
        color: 0xffffff,
        roughness: 0.88,
        metalness: 0,
        side: THREE.DoubleSide,
      });
      this.ownedMaterials.push(clothMaterial);
      const mesh = new THREE.Mesh(cloth, clothMaterial);
      mesh.scale.setScalar(clothScale);
      mesh.position.set(
        flag.position[0],
        flag.position[1] + poleHeight - 0.95 * clothScale,
        flag.position[2],
      );
      mesh.rotation.y = (flag.yawDeg * Math.PI) / 180;
      mesh.name = `flag-cloth:${flag.id}`;
      mesh.castShadow = true;
      this.group.add(mesh);
      if (!this.flagMesh) this.flagMesh = mesh;
    }
  }

  private buildSmoke(): void {
    if (this.layout.smoke.length === 0) return;
    const texture = makeSmokeTexture();
    this.smokeTexture = texture;
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      opacity: 0.32,
      color: 0xc8b6a4,
      fog: true,
    });
    material.name = 'golden:smoke-material';
    this.ownedMaterials.push(material);
    for (let i = 0; i < this.layout.smoke.length; i += 1) {
      const plume = this.layout.smoke[i];
      for (let puff = 0; puff < 2; puff += 1) {
        const sprite = new THREE.Sprite(material);
        const scale = puff === 0 ? 0.78 : 0.52;
        sprite.position.set(
          plume.position[0] + (puff === 0 ? 0 : plume.height * 0.22),
          plume.position[1] + plume.height * (puff === 0 ? 0.55 : 0.95),
          plume.position[2] + (puff === 0 ? 0 : plume.height * 0.1),
        );
        sprite.scale.set(plume.height * scale, plume.height * scale * 1.35, 1);
        sprite.name = `golden:smoke:${i}:${puff}`;
        sprite.renderOrder = 1;
        this.group.add(sprite);
      }
    }
  }

  private async loadInternal(): Promise<void> {
    this.applyAtmosphere();
    await Promise.all([this.loadTextures(), this.loadHdriAndProps()]);
    if (this.disposed) return;
    this.info.assetsLoaded = true;
  }

  /**
   * Golden battlefield atmosphere + lighting rig override: low warm sun with
   * long shadows, cool ambient fill, warm dusty aerial perspective and a
   * richer tone-mapped exposure. Applied on every tier (low keeps the
   * procedural sky but warms its gradient/clouds to the same sunset palette).
   */
  private applyAtmosphere(): void {
    const scene = this.options.scene;
    const renderer = this.options.renderer;
    if (renderer && this.prevExposure === null) {
      this.prevExposure = renderer.toneMappingExposure;
      renderer.toneMappingExposure = GOLDEN_LIGHTING.exposure;
    }
    const sun = scene?.getObjectByName('world:sun') as THREE.DirectionalLight | undefined;
    const hemi = scene?.getObjectByName('world:hemi') as THREE.HemisphereLight | undefined;
    if (sun && !this.prevLight) {
      this.prevLight = {
        sunColor: sun.color.getHex(),
        sunIntensity: sun.intensity,
        sunCastShadow: sun.castShadow,
        shadowLeft: sun.shadow.camera.left,
        shadowRight: sun.shadow.camera.right,
        shadowTop: sun.shadow.camera.top,
        shadowBottom: sun.shadow.camera.bottom,
        shadowFar: sun.shadow.camera.far,
        shadowBias: sun.shadow.bias,
        shadowNormalBias: sun.shadow.normalBias,
        hemiColor: hemi ? hemi.color.getHex() : 0xffffff,
        hemiGround: hemi ? hemi.groundColor.getHex() : 0x000000,
        hemiIntensity: hemi ? hemi.intensity : 1,
      };
      sun.color.setHex(GOLDEN_LIGHTING.sunColor);
      sun.intensity = GOLDEN_LIGHTING.sunIntensity;
      sun.shadow.camera.left = -GOLDEN_LIGHTING.shadowExtent;
      sun.shadow.camera.right = GOLDEN_LIGHTING.shadowExtent;
      sun.shadow.camera.top = GOLDEN_LIGHTING.shadowExtent;
      sun.shadow.camera.bottom = -GOLDEN_LIGHTING.shadowExtent;
      sun.shadow.camera.far = GOLDEN_LIGHTING.shadowFar;
      sun.shadow.bias = GOLDEN_LIGHTING.shadowBias;
      sun.shadow.normalBias = GOLDEN_LIGHTING.shadowNormalBias;
      sun.shadow.camera.updateProjectionMatrix();
    }
    if (hemi && !this.prevHemi) {
      this.prevHemi = {
        color: hemi.color.getHex(),
        ground: hemi.groundColor.getHex(),
        intensity: hemi.intensity,
      };
      hemi.color.setHex(GOLDEN_LIGHTING.hemiSky);
      hemi.groundColor.setHex(GOLDEN_LIGHTING.hemiGround);
      // Low tier has no HDRI environment IBL, so lift the hemisphere fill a
      // little to keep shadowed facades readable under the warm key light.
      hemi.intensity = this.isLowTier() ? 1.38 : GOLDEN_LIGHTING.hemiIntensity;
    }
    const fog = scene?.fog;
    if (fog instanceof THREE.Fog && !this.prevFog) {
      this.prevFog = {
        near: fog.near,
        far: fog.far,
        color: fog.color.getHex(),
        isFog: true,
      };
      fog.near = GOLDEN_LIGHTING.fogNear;
      fog.far = GOLDEN_LIGHTING.fogFar;
      fog.color.setHex(GOLDEN_LIGHTING.fogColor);
    }
    // Sky palette: warm the procedural dome (low/fallback) and rotate the HDRI
    // so its sun sits on the same side as the warm key light.
    const sky = scene?.getObjectByName('sky:dome') as THREE.Mesh | undefined;
    if (sky && sky.material instanceof THREE.ShaderMaterial && !this.prevSkyUniforms) {
      const u = sky.material.uniforms;
      this.prevSkyUniforms = {
        uZenith: (u.uZenith?.value as THREE.Color | undefined)?.getHex() ?? null,
        uHorizon: (u.uHorizon?.value as THREE.Color | undefined)?.getHex() ?? null,
        uGround: (u.uGround?.value as THREE.Color | undefined)?.getHex() ?? null,
        uSunColor: (u.uSunColor?.value as THREE.Color | undefined)?.getHex() ?? null,
        uCloudColor: (u.uCloudColor?.value as THREE.Color | undefined)?.getHex() ?? null,
        sunDir: (u.uSunDir?.value as THREE.Vector3 | undefined)?.clone() ?? null,
      };
      (u.uZenith?.value as THREE.Color | undefined)?.setHex(0x2f72c8);
      (u.uHorizon?.value as THREE.Color | undefined)?.setHex(0xbcd6ee);
      (u.uGround?.value as THREE.Color | undefined)?.setHex(0x8c8f86);
      (u.uSunColor?.value as THREE.Color | undefined)?.setHex(0xfff4de);
      (u.uCloudColor?.value as THREE.Color | undefined)?.setHex(0xf7f9fb);
      const sunDir = u.uSunDir?.value as THREE.Vector3 | undefined;
      if (sunDir) sunDir.set(...GOLDEN_LIGHTING.sunOffset).normalize();
    }
    // The procedural sky shader draws soft cloud bands; hide the chunky
    // low-poly cloud blobs on golden-frontline on every tier.
    const cloudMesh = this.options.environment?.group.getObjectByName('environment:clouds');
    if (cloudMesh && this.prevCloudsVisible === null) {
      this.prevCloudsVisible = cloudMesh.visible;
      cloudMesh.visible = false;
    }
    if (scene && this.prevBackgroundRotation === null) {
      const r = scene.backgroundRotation;
      this.prevBackgroundRotation = [r.x, r.y, r.z];
      scene.backgroundRotation.set(0, GOLDEN_LIGHTING.backgroundRotationY, 0);
    }
    // Warm dusty valley floor on the outer plain (avoids the cold teal band).
    const outerPlain = this.options.environment?.group.getObjectByName('environment:outer-plain') as
      | THREE.Mesh
      | undefined;
    if (outerPlain && outerPlain.material instanceof THREE.MeshStandardMaterial && !this.prevPlain) {
      this.prevPlain = {
        color: outerPlain.material.color.getHex(),
        envMapIntensity: outerPlain.material.envMapIntensity,
        roughness: outerPlain.material.roughness,
      };
      outerPlain.material.color.setHex(0x6b6650);
      outerPlain.material.roughness = 0.95;
      outerPlain.material.envMapIntensity = 0.18;
      outerPlain.material.needsUpdate = true;
    }
  }

  private async loadTextureSets(): Promise<Record<keyof typeof GOLDEN_SCENE_ASSETS.textures, LoadedTextureSet>> {
    const sets = this.options.textures ?? GOLDEN_SCENE_ASSETS.textures;
    const keys = Object.keys(sets) as Array<keyof typeof GOLDEN_SCENE_ASSETS.textures>;
    const result = {} as Record<keyof typeof GOLDEN_SCENE_ASSETS.textures, LoadedTextureSet>;
    for (const key of keys) {
      const urls: GoldenTextureSetUrls = sets[key];
      const loaded: LoadedTextureSet = {};
      // Low/software tier only uses diffuse maps; skip fetching/decoding
      // normal + roughness maps it would never bind, keeping loading fast.
      const roles: Array<[keyof LoadedTextureSet, string, boolean]> = this.isLowTier()
        ? [['diffuse', urls.diffuse, true]]
        : [
            ['diffuse', urls.diffuse, true],
            ['normal', urls.normal, false],
            ['arm', urls.arm, false],
          ];
      const outcomes = await Promise.allSettled(
        roles.map(async ([role, url, srgb]) => {
          const tex = await this.loaders.loadTexture(url, srgb);
          if (this.disposed) {
            tex.dispose();
            return null;
          }
          this.ownedTextures.push(tex);
          loaded[role] = tex;
          return role;
        }),
      );
      for (let i = 0; i < outcomes.length; i += 1) {
        const outcome = outcomes[i];
        if (outcome.status === 'fulfilled' && outcome.value) {
          this.info.texturesLoaded += 1;
        } else if (outcome.status === 'rejected') {
          this.info.texturesFailed += 1;
          this.info.errors.push(`texture ${key}/${roles[i][0]}: ${String(outcome.reason)}`);
        }
      }
      result[key] = loaded;
    }
    return result;
  }

  private async loadTextures(): Promise<void> {
    const sets = await this.loadTextureSets();
    if (this.disposed) return;
    const maxAniso = this.options.renderer?.capabilities?.getMaxAnisotropy?.() ?? 1;
    const anisotropy = this.isLowTier() ? 1 : Math.max(1, Math.min(4, maxAniso));
    this.ownedTextures.forEach((tex) => {
      tex.anisotropy = anisotropy;
      tex.needsUpdate = true;
    });
    this.applyTerrainMaterial(sets.grass, sets.mud);
    this.applyRoadMaterial(sets.asphalt);
    this.applyConcreteMaterial(sets.concrete);
    const metal = this.options.worldMaterials?.get('metal');
    if (metal) {
      metal.color.setRGB(0.96, 0.92, 0.86);
      metal.metalness = 0.1;
      metal.roughness = 0.74;
      metal.envMapIntensity = 0.16;
      metal.needsUpdate = true;
    }
  }

  private applyTerrainMaterial(grass: LoadedTextureSet, mud: LoadedTextureSet): void {
    const cache = this.options.worldMaterials;
    const material = cache?.get('terrain');
    if (!material || !grass.diffuse) return;
    this.terrainMaterial = material;
    this.prevTerrainOnBeforeCompile = material.onBeforeCompile;
    // Geometry keeps the legacy palette vertex colors for graceful fallback;
    // once the CC0 PBR texture is applied the texture/splat drives color.
    if (grass.diffuse) {
      material.vertexColors = false;
      material.color.setHex(0xffffff);
      material.roughness = 1;
      material.metalness = 0;
      grass.diffuse.repeat.set(3, 3);
      material.map = grass.diffuse;
    }
    if (grass.normal && !this.isLowTier()) {
      grass.normal.repeat.set(3, 3);
      material.normalMap = grass.normal;
      material.normalScale.set(0.85, 0.85);
    }
    if (grass.arm && !this.isLowTier()) {
      grass.arm.repeat.set(3, 3);
      material.roughnessMap = grass.arm;
    }
    if (mud.diffuse) {
      const mudMap = mud.diffuse;
      mudMap.repeat.set(1, 1);
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uMudMap = { value: mudMap };
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nattribute float aSurf;\nvarying float vSurf;\nvarying vec2 vGoldenXZ;',
          )
          .replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvSurf = aSurf;\nvGoldenXZ = ( modelMatrix * vec4( position, 1.0 ) ).xz;',
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            '#include <common>\nuniform sampler2D uMudMap;\nvarying float vSurf;\nvarying vec2 vGoldenXZ;',
          )
          .replace(
            '#include <map_fragment>',
            [
              'vec4 goldenGrass = texture2D( map, vMapUv );',
              'vec4 goldenMud = texture2D( uMudMap, vMapUv );',
              'goldenGrass.rgb *= vec3( 0.58, 0.62, 0.45 );',
              'goldenMud.rgb *= vec3( 0.62, 0.58, 0.5 );',
              // Large-scale battlefield patchwork (olive/dry/earth patches) + fine variation.
              'float gMacro = sin( vGoldenXZ.x * 0.085 + sin( vGoldenXZ.y * 0.06 ) * 1.7 ) * 0.5 + 0.5;',
              'float gPatch = smoothstep( 0.42, 0.85, gMacro );',
              'goldenGrass.rgb = mix( goldenGrass.rgb * vec3( 0.86, 0.9, 0.82 ), goldenGrass.rgb * vec3( 1.04, 1.0, 0.88 ), gPatch );',
              'float gWear = smoothstep( 0.45, 0.95, vSurf ) * ( 0.75 + 0.25 * sin( vGoldenXZ.x * 0.31 + vGoldenXZ.y * 0.27 ) );',
              'float goldenSurfMix = clamp( smoothstep( 0.2, 0.85, vSurf ) * 0.62 + gWear * 0.16, 0.0, 1.0 );',
              'vec4 sampledDiffuseColor = mix( goldenGrass, goldenMud, goldenSurfMix );',
              'diffuseColor *= sampledDiffuseColor;',
            ].join('\n'),
          );
      };
      material.customProgramCacheKey = () => 'golden-terrain-splat';
    }
    material.needsUpdate = true;
  }

  private applyRoadMaterial(asphalt: LoadedTextureSet): void {
    const roads = this.options.environment?.group.getObjectByName('environment:roads') as
      | THREE.Mesh
      | undefined;
    if (!roads) return;
    const material = roads.material as THREE.MeshStandardMaterial;
    if (!material || !asphalt.diffuse) return;
    material.vertexColors = false;
    material.color.setRGB(0.6, 0.61, 0.63);
    material.roughness = 0.94;
    material.metalness = 0;
    material.map = asphalt.diffuse;
    if (asphalt.normal && !this.isLowTier()) {
      material.normalMap = asphalt.normal;
      material.normalScale.set(0.7, 0.7);
    }
    if (asphalt.arm && !this.isLowTier()) material.roughnessMap = asphalt.arm;
    material.needsUpdate = true;
  }

  private applyConcreteMaterial(concrete: LoadedTextureSet): void {
    const material = this.options.worldMaterials?.get('concrete');
    if (!material) return;
    material.color.setRGB(0.94, 0.91, 0.86);
    material.roughness = 1;
    material.metalness = 0;
    // Self-made neutral plaster/concrete tile keeps facades clean at close range.
    const wallTex = this.wallTexture ?? makeGoldenWallTexture();
    if (!this.wallTexture) {
      this.wallTexture = wallTex;
      this.ownedTextures.push(wallTex);
    }
    material.map = wallTex;
    if (concrete.normal && !this.isLowTier()) {
      material.normalMap = concrete.normal;
      material.normalScale.set(0.28, 0.28);
    }
    if (concrete.arm && !this.isLowTier()) material.roughnessMap = concrete.arm;
    material.needsUpdate = true;
  }

  private async loadHdriAndProps(): Promise<void> {
    await Promise.all([this.loadHdri(), this.loadProps()]);
  }

  private async loadHdri(): Promise<void> {
    if (this.disposed) return;
    if (!this.options.scene) {
      this.info.hdri = 'skipped';
      return;
    }
    try {
      if (this.isLowTier() && !this.options.pmremFactory) {
        // Low/software tier keeps the #150 procedural sky dome (no PMREM/equirect
        // sampling) so SwiftShader frame pacing stays near the legacy baseline.
        this.info.hdri = 'skipped';
        this.info.environmentIbl = false;
        return;
      }
      const hdr = await this.loaders.loadHdr(this.options.hdriUrl ?? GOLDEN_SCENE_ASSETS.hdri);
      if (this.disposed) {
        hdr.dispose();
        return;
      }
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      hdr.needsUpdate = true;
      this.hdriTexture = hdr;
      const scene = this.options.scene;
      let pmrem: GoldenPmremResult | null = null;
      if (this.options.pmremFactory) {
        pmrem = this.options.pmremFactory(hdr);
      } else if (this.options.renderer) {
        const generator = new THREE.PMREMGenerator(this.options.renderer);
        generator.compileEquirectangularShader();
        const target = generator.fromEquirectangular(hdr);
        generator.dispose();
        pmrem = {
          texture: target.texture,
          dispose: () => target.dispose(),
        };
      }
      if (!pmrem) {
        this.info.hdri = 'fallback';
        return;
      }
      this.hdriTarget = pmrem;
      this.envTexture = pmrem.texture;
      scene.environment = pmrem.texture;
      if (this.prevEnvironmentIntensity === null) this.prevEnvironmentIntensity = scene.environmentIntensity;
      scene.environmentIntensity = GOLDEN_LIGHTING.environmentIntensity;
      // V3: the procedural daylight sky dome + cloud layer stays visible on
      // every tier so high/medium/low share one bright, readable sky palette;
      // the HDRI drives PMREM reflections only.
      if (this.prevBackgroundIntensity === null) this.prevBackgroundIntensity = scene.backgroundIntensity;
      scene.backgroundIntensity = GOLDEN_LIGHTING.backgroundIntensity;
      this.skyDome =
        this.options.environment?.group.getObjectByName('sky:dome') ??
        scene.getObjectByName('sky:dome');
      if (this.skyDome) this.skyDome.visible = true;
      // Keep the far mountain ring readable as blue-grey ridges instead of
      // clipping to white under the HDRI IBL + sun.
      const mountains = this.options.environment?.group.getObjectByName('environment:mountains') as
        | THREE.Mesh
        | undefined;
      if (mountains && mountains.material instanceof THREE.MeshStandardMaterial) {
        this.prevMountain = {
          color: mountains.material.color.getHex(),
          envMapIntensity: mountains.material.envMapIntensity,
        };
        // Warm-blue backlit ridges sitting in the sunset haze.
        mountains.material.color.setRGB(0.46, 0.5, 0.56);
        mountains.material.envMapIntensity = 0.08;
        mountains.material.needsUpdate = true;
      }
      this.info.hdri = 'loaded';
      this.info.environmentIbl = true;
    } catch (error) {
      this.info.hdri = 'fallback';
      this.info.errors.push(`hdri: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async loadProps(): Promise<void> {
    const modelUrls = this.options.modelUrls ?? GOLDEN_SCENE_ASSETS.models;
    const kinds: GoldenPropKind[] = ['barrier', 'crate', 'fort_wall', 'ammo_box', 'rock', 'shrub'];
    await Promise.all(
      kinds.map(async (kind) => {
        const placements = this.layout.props.filter((p) => p.kind === kind);
        if (placements.length === 0) return;
        if (
          this.isLowTier() &&
          (kind === 'rock' || kind === 'shrub' || kind === 'ammo_box')
        ) {
          // Low/software tier skips scatter clutter to keep triangle counts near
          // the legacy baseline; key cover props (barriers/crates/fort) remain.
          this.info.propCounts[kind] = 0;
          return;
        }
        try {
          const gltf = await this.loaders.loadGltf(modelUrls[kind]);
          if (this.disposed) {
            disposeObjectTree(gltf.scene);
            return;
          }
          const built = this.buildInstancedProp(kind, gltf.scene, placements);
          if (built) {
            this.info.modelsLoaded += 1;
          }
        } catch (error) {
          this.info.modelsFailed += 1;
          this.info.errors.push(`model ${kind}: ${error instanceof Error ? `${error.message} ${error.stack?.split('\n').slice(0, 4).join(' | ') ?? ''}` : String(error)}`);
        }
      }),
    );
  }

  private buildInstancedProp(
    kind: GoldenPropKind,
    scene: THREE.Object3D,
    placements: GoldenPropPlacement[],
  ): BuiltPropMesh | null {
    const meshes: THREE.Mesh[] = [];
    scene.updateMatrixWorld(true);
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry && !Array.isArray(mesh.material)) {
        meshes.push(mesh);
      }
    });
    if (meshes.length === 0) {
      disposeObjectTree(scene);
      return null;
    }
    const box = new THREE.Box3();
    for (const mesh of meshes) {
      mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
    }
    const size = box.getSize(new THREE.Vector3());
    if (size.x <= 1e-5 || size.y <= 1e-5 || size.z <= 1e-5) {
      disposeObjectTree(scene);
      return null;
    }
    const baseScale = new THREE.Vector3(1, 1, 1);
    if (kind === 'barrier') {
      baseScale.set(4 / size.x, 1.2 / size.y, 1.0 / size.z);
    } else if (kind === 'crate') {
      baseScale.set(1.45 / size.x, 1.0 / size.y, 1.35 / size.z);
    } else if (kind === 'fort_wall') {
      const lenScale = 6.5 / size.z;
      baseScale.set(lenScale, 3.4 / size.y, lenScale);
    } else if (kind === 'ammo_box') {
      baseScale.setScalar(0.42 / size.y);
    } else {
      baseScale.setScalar(1 / size.y);
    }
    const instancedList: THREE.InstancedMesh[] = [];
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textures: THREE.Texture[] = [];
    const seenTextures = new WeakSet<THREE.Texture>();
    for (const mesh of meshes) {
      const material = mesh.material as THREE.Material;
      if (kind === 'fort_wall' && (material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
        // Swap the high-contrast CC0 concrete photo for the clean self-made wall tile.
        const std = material as THREE.MeshStandardMaterial;
        const wallTex = this.wallTexture ?? makeGoldenWallTexture();
        if (!this.wallTexture) {
          this.wallTexture = wallTex;
          this.ownedTextures.push(wallTex);
        }
        std.map = wallTex;
        std.normalMap = null;
        std.color.setRGB(0.72, 0.69, 0.62);
        std.roughness = 0.95;
        std.metalness = 0;
        std.needsUpdate = true;
      }
      const im = new THREE.InstancedMesh(mesh.geometry, material, placements.length);
      im.name = `golden:${kind}:${mesh.name || 'mesh'}`;
      im.castShadow = kind === 'barrier' || kind === 'crate' || kind === 'fort_wall';
      im.receiveShadow = true;
      im.frustumCulled = false;
      const matrix = new THREE.Matrix4();
      const quat = new THREE.Quaternion();
      const pos = new THREE.Vector3();
      const scl = new THREE.Vector3();
      for (let i = 0; i < placements.length; i += 1) {
        const p = placements[i];
        quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (p.yawDeg * Math.PI) / 180);
        pos.set(p.position[0], p.position[1], p.position[2]);
        const uniform = kind === 'rock' || kind === 'shrub' || kind === 'ammo_box' ? p.scale : 1;
        scl.set(baseScale.x * uniform, baseScale.y * uniform, baseScale.z * uniform);
        matrix.compose(pos, quat, scl);
        im.setMatrixAt(i, matrix);
      }
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingBox();
      im.computeBoundingSphere();
      instancedList.push(im);
      geometries.push(mesh.geometry);
      materials.push(material);
      collectMaterialTextures(material, textures, seenTextures);
    }
    // The source scene wrapper is no longer needed after extracting meshes.
    scene.removeFromParent();
    this.ownedGeometries.push(...geometries);
    this.ownedMaterials.push(...materials);
    this.ownedTextures.push(...textures);
    for (const im of instancedList) this.group.add(im);
    return { instanced: instancedList, geometries, materials, textures };
  }

  update(dt: number): void {
    this.elapsed += dt;
    if (!this.flagRest || !this.flagMesh) return;
    const geometry = this.flagMesh.geometry;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const rest = this.flagRest;
    for (let i = 0; i < position.count; i += 1) {
      const x = rest[i * 3];
      const y = rest[i * 3 + 1];
      const z = rest[i * 3 + 2];
      const pinch = Math.max(0, x / 2.9);
      const wave =
        Math.sin(x * 2.8 + this.elapsed * 4.2 + y * 0.8) * 0.16 * pinch +
        Math.sin(x * 5.6 - this.elapsed * 6.1) * 0.05 * pinch;
      position.setXYZ(i, x, y + Math.sin(x * 2.0 + this.elapsed * 3.1) * 0.03 * pinch, z + wave);
    }
    position.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    for (const material of this.ownedMaterials) material.dispose();
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const texture of this.ownedTextures) texture.dispose();
    this.smokeTexture?.dispose();
    this.hdriTexture?.dispose();
    this.hdriTarget?.dispose();
    const scene = this.options.scene;
    if (scene) {
      if (this.envTexture && scene.environment === this.envTexture) {
        scene.environment = null;
      }
      if (this.hdriTexture && scene.background === this.hdriTexture) {
        scene.background = new THREE.Color(WORLD_LIGHTING.skyHorizon);
      }
      if (this.prevEnvironmentIntensity !== null) scene.environmentIntensity = this.prevEnvironmentIntensity;
      if (this.prevBackgroundIntensity !== null) scene.backgroundIntensity = this.prevBackgroundIntensity;
      if (this.prevBackgroundRotation) {
        scene.backgroundRotation.set(
          this.prevBackgroundRotation[0],
          this.prevBackgroundRotation[1],
          this.prevBackgroundRotation[2],
        );
      }
      if (this.prevLight) {
        const sun = scene.getObjectByName('world:sun') as THREE.DirectionalLight | undefined;
        if (sun) {
          sun.color.setHex(this.prevLight.sunColor);
          sun.intensity = this.prevLight.sunIntensity;
          sun.castShadow = this.prevLight.sunCastShadow;
          sun.shadow.camera.left = this.prevLight.shadowLeft;
          sun.shadow.camera.right = this.prevLight.shadowRight;
          sun.shadow.camera.top = this.prevLight.shadowTop;
          sun.shadow.camera.bottom = this.prevLight.shadowBottom;
          sun.shadow.camera.far = this.prevLight.shadowFar;
          sun.shadow.bias = this.prevLight.shadowBias;
          sun.shadow.normalBias = this.prevLight.shadowNormalBias;
          sun.shadow.camera.updateProjectionMatrix();
        }
      }
      if (this.prevHemi) {
        const hemi = scene.getObjectByName('world:hemi') as THREE.HemisphereLight | undefined;
        if (hemi) {
          hemi.color.setHex(this.prevHemi.color);
          hemi.groundColor.setHex(this.prevHemi.ground);
          hemi.intensity = this.prevHemi.intensity;
        }
      }
      if (scene.fog instanceof THREE.Fog && this.prevFog) {
        scene.fog.near = this.prevFog.near;
        scene.fog.far = this.prevFog.far;
        scene.fog.color.setHex(this.prevFog.color);
      } else if (scene.fog instanceof THREE.Fog) {
        scene.fog.color.setHex(WORLD_LIGHTING.fogColor);
      }
      if (this.prevSkyUniforms) {
        const sky = scene.getObjectByName('sky:dome') as THREE.Mesh | undefined;
        if (sky && sky.material instanceof THREE.ShaderMaterial) {
          const u = sky.material.uniforms;
          for (const key of ['uZenith', 'uHorizon', 'uGround', 'uSunColor', 'uCloudColor'] as const) {
            const hex = this.prevSkyUniforms[key];
            if (typeof hex === 'number') (u[key]?.value as THREE.Color | undefined)?.setHex(hex);
          }
          const prevDir = this.prevSkyUniforms.sunDir as THREE.Vector3 | null;
          if (prevDir) (u.uSunDir?.value as THREE.Vector3 | undefined)?.copy(prevDir);
        }
      }
      if (this.prevCloudsVisible !== null) {
        const cloudMesh = this.options.environment?.group.getObjectByName('environment:clouds');
        if (cloudMesh) cloudMesh.visible = this.prevCloudsVisible;
      }
    }
    if (this.options.renderer && this.prevExposure !== null) {
      this.options.renderer.toneMappingExposure = this.prevExposure;
    }
    const mountains = this.options.environment?.group.getObjectByName('environment:mountains') as
      | THREE.Mesh
      | undefined;
    if (mountains && mountains.material instanceof THREE.MeshStandardMaterial && this.prevMountain) {
      mountains.material.color.setHex(this.prevMountain.color);
      mountains.material.envMapIntensity = this.prevMountain.envMapIntensity;
    }
    const outerPlain = this.options.environment?.group.getObjectByName('environment:outer-plain') as
      | THREE.Mesh
      | undefined;
    if (outerPlain && outerPlain.material instanceof THREE.MeshStandardMaterial && this.prevPlain) {
      outerPlain.material.color.setHex(this.prevPlain.color);
      outerPlain.material.envMapIntensity = this.prevPlain.envMapIntensity;
      outerPlain.material.roughness = this.prevPlain.roughness;
      outerPlain.material.needsUpdate = true;
    }
    if (this.skyDome) this.skyDome.visible = true;
    if (this.terrainMaterial) {
      if (this.prevTerrainOnBeforeCompile) {
        this.terrainMaterial.onBeforeCompile = this.prevTerrainOnBeforeCompile;
      }
      const withKey = this.terrainMaterial as unknown as { customProgramCacheKey?: () => string };
      delete withKey.customProgramCacheKey;
    }
    this.structures.dispose();
    this.battlefield.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}

function collectMaterialTextures(
  material: THREE.Material,
  sink: THREE.Texture[],
  seen: WeakSet<THREE.Texture>,
): void {
  const std = material as THREE.MeshStandardMaterial;
  for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap'] as const) {
    const tex = std[key];
    if (tex && !seen.has(tex)) {
      seen.add(tex);
      sink.push(tex);
    }
  }
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (!mat) continue;
        const std = mat as THREE.MeshStandardMaterial;
        for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap'] as const) {
          std[key]?.dispose();
        }
        mat.dispose();
      }
    }
  });
}
