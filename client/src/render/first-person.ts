import * as THREE from 'three';
import { mergeBoxGeometries } from './material-batching';
import type { BakedModel } from '../models/types';
import type { ModelCatalog } from '../models/catalog';
import { getDefaultModelCatalog } from '../models/default-catalog';
import { resolveCatalogModel, weaponModelKey } from '../models/mappings';
import { WORLD_LIGHTING } from './lighting';
import { createFirstPersonHands, type FirstPersonHands } from './first-person-hands';
import {
  loadRifleHandsSource,
  prepareRifleHands,
  type PreparedRifleHands,
  type RifleHandsSource,
} from './first-person-gltf';
import { createHiDetailRifleRig, type PreparedV3Rifle, type V3RiflePose } from './first-person-rifle-v3';
import { createMuzzleFlashTexture } from './first-person-textures';
import {
  WeaponAnimator,
  createDefaultWeaponAnimationConfig,
  type WeaponAnimationConfig,
  type WeaponAnimationConfigPatch,
  type WeaponAnimationDebug,
  type WeaponAnimationPose,
} from './weapon-animation';
import {
  FIRST_PERSON_EYE_HEIGHT,
  FIRST_PERSON_HORIZONTAL_FOV_DEG,
  FIRST_PERSON_PITCH_LIMIT,
  horizontalFovForVertical,
  verticalFovForHorizontal,
} from './camera-feel';

export {
  FIRST_PERSON_EYE_HEIGHT,
  FIRST_PERSON_HORIZONTAL_FOV_DEG,
  FIRST_PERSON_PITCH_LIMIT,
  horizontalFovForVertical,
  verticalFovForHorizontal,
};

export interface LocalPlayerPose {
  pos: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
  aiming?: boolean;
  sprinting?: boolean;
  /** Optional eye height override (vehicles use a lower seated eye height). */
  eyeHeight?: number;
  /** Optional camera roll (radians) for vehicle flight views. */
  roll?: number;
  /** Optional grounded/vertical speed for landing camera dip. */
  grounded?: boolean;
  verticalSpeed?: number;
  /** Optional riding/grappling simulation state (server authoritative). */
  riding?: boolean;
  grappling?: boolean;
}

export interface FirstPersonCameraPose {
  position: [number, number, number];
  yaw: number;
  pitch: number;
}

/** 计算第一人称相机位姿：脚底位置 + 眼高，俯仰限制 ±89°。 */
export function computeFirstPersonCameraPose(
  state: LocalPlayerPose,
  eyeHeight: number = FIRST_PERSON_EYE_HEIGHT,
): FirstPersonCameraPose {
  const pitch = Math.max(
    -FIRST_PERSON_PITCH_LIMIT,
    Math.min(FIRST_PERSON_PITCH_LIMIT, state.pitch),
  );
  const resolvedEye = state.eyeHeight ?? eyeHeight;
  return {
    position: [state.pos.x, state.pos.y + resolvedEye, state.pos.z],
    yaw: state.yaw,
    pitch,
  };
}

export function applyFirstPersonPose(
  camera: THREE.PerspectiveCamera,
  state: LocalPlayerPose,
  eyeHeight: number = FIRST_PERSON_EYE_HEIGHT,
): FirstPersonCameraPose {
  const pose = computeFirstPersonCameraPose(state, eyeHeight);
  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(pose.pitch, pose.yaw, state.roll ?? 0, 'YXZ');
  camera.updateMatrixWorld();
  return pose;
}

/** 兜底程序化占位枪模（仅当武器 JSON 模型缺失/加载失败时使用）。 */
export function buildFallbackWeaponGeometry(): THREE.BufferGeometry {
  return mergeBoxGeometries([
    { min: [-0.06, -0.04, -0.28], max: [0.06, 0.07, 0.12] },
    { min: [-0.028, -0.015, -0.62], max: [0.028, 0.025, -0.28] },
    { min: [-0.045, -0.19, 0.02], max: [0.045, -0.04, 0.1] },
    { min: [-0.04, -0.22, -0.12], max: [0.04, -0.04, -0.02] },
  ]);
}

/** 从烘焙的 JSON 武器模型数据生成第一人称武器几何（数据驱动，不硬编码网格）。 */
export function buildWeaponGeometryFromBaked(baked: BakedModel): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(baked.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(baked.normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(baked.uvs, 2));
  if (baked.colors && baked.colors.length === baked.vertexCount * 4) {
    const rgb = new Float32Array(baked.vertexCount * 3);
    for (let i = 0; i < baked.vertexCount; i += 1) {
      rgb[i * 3] = baked.colors[i * 4];
      rgb[i * 3 + 1] = baked.colors[i * 4 + 1];
      rgb[i * 3 + 2] = baked.colors[i * 4 + 2];
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
  }
  geometry.setIndex(baked.indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export interface WeaponModelInfo {
  name: string;
  fallback: boolean;
  vertexCount: number;
  triangleCount: number;
}

export interface WeaponLayerAnimationInput {
  dt: number;
  speed?: number;
  sprinting?: boolean;
  lookDeltaYaw?: number;
  lookDeltaPitch?: number;
  reloading?: boolean;
  reloadDuration?: number;
  switching?: boolean;
  switchDuration?: number;
  reducedMotion?: boolean;
}

export interface WeaponLayerAnimationDebug extends WeaponAnimationDebug {
  baseFov: number;
  horizontalFov: number;
  fov: number;
  /** Independent view-model vertical FOV when the procedural rifle is active. */
  weaponFov: number | null;
  aiming: boolean;
  hipPosition: [number, number, number];
  adsPosition: [number, number, number];
  meshPosition: [number, number, number];
  meshRotation: [number, number, number];
  hands: {
    visible: boolean;
    gloves: number;
    sleeves: number;
    triangles: number;
    pistol: boolean;
  };
  muzzleVisible: boolean;
  modelName: string;
  usingFallback: boolean;
  gltf: {
    enabled: boolean;
    loaded: boolean;
    active: boolean;
    failed: boolean;
    error: string | null;
    animations: string[];
    fireClip: string | null;
    meshCount: number;
    vertexCount: number;
    triangleCount: number;
    assetKind: 'v2' | 'glb' | 'none';
  };
}

export interface WeaponLayerOptions {
  fov?: number;
  /** 未提供 fov 时按水平 FOV（默认 90°）与 aspect 推导垂直 FOV。 */
  horizontalFov?: number;
  aspect?: number;
  catalog?: ModelCatalog;
  /** 显式指定武器模型（null 强制回退程序化占位）。 */
  model?: BakedModel | null;
  /** 玩家当前武器 id（如 m4a1），按 weapon:<id> 从目录解析模型。 */
  weaponId?: string;
  animation?: WeaponAnimationConfigPatch;
  reducedMotion?: boolean;
  /** Enable lazy CC0 GLB rifle/hands asset loading (world renderer opts in). */
  enableGltf?: boolean;
  /** Test hook / custom source for the rifle GLB (defaults to bundled asset). */
  gltfSource?: () => Promise<RifleHandsSource>;
  /**
   * First-person rifle asset selection: 'v2' (default high-detail procedural
   * M4 + gloves), 'glb' (legacy CC0 GLB, or custom gltfSource). V2 falls back
   * to the legacy GLB if building fails.
   */
  rifleAssetMode?: 'v2' | 'glb';
}

/**
 * 第一人称武器独立层：独立场景 + 独立近裁剪相机（near=0.01），主场景渲染后
 * clearDepth 再渲染，避免武器被世界几何裁剪/遮挡，也不与静态世界合批。
 * 武器几何来自 JSON 模型数据（缺失时回退程序化占位），附程序化手部/手臂、
 * 材质分区顶点色、枪口闪光与可配置的程序化动画基线（bob/sway/kick/ADS/reload/switch）。
 */
export class WeaponLayer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly mesh: THREE.Mesh;
  geometry!: THREE.BufferGeometry;
  material!: THREE.MeshStandardMaterial;
  model: BakedModel | null = null;
  usingFallback = true;
  modelName = 'procedural_weapon';
  modelErrors: string[] = [];
  weaponId: string | null = null;
  /** 渲染前清深度（独立层，防止武器穿墙/被近平面裁剪）。 */
  readonly clearDepthBeforeRender = true;
  readonly animator: WeaponAnimator;
  private lastPose: WeaponAnimationPose;
  private aiming = false;
  private baseFov: number;
  private readonly catalog: ModelCatalog;
  private readonly catalogErrors: string[];
  private readonly explicitModel: BakedModel | null | undefined;
  private readonly hasInventoryWeapons: boolean;
  private readonly defaultHipPosition = new THREE.Vector3(0.235, -0.15, -0.48);
  private readonly defaultHipRotation = new THREE.Euler(0.02, 0.09, -0.02, 'XYZ');
  private readonly defaultAdsRotation = new THREE.Euler(0, 0, 0, 'XYZ');
  private readonly hipPosition = new THREE.Vector3(0.235, -0.15, -0.48);
  private readonly hipRotation = new THREE.Euler(0.02, 0.09, -0.02, 'XYZ');
  private readonly adsPosition = new THREE.Vector3(0, -0.16, -0.34);
  private readonly adsRotation = new THREE.Euler(0, 0, 0, 'XYZ');
  private hands: FirstPersonHands | null = null;
  private muzzleFlash: THREE.Mesh;
  private readonly muzzleGeometry: THREE.PlaneGeometry;
  private readonly muzzleMaterial: THREE.MeshBasicMaterial;
  private readonly muzzleTexture: THREE.Texture | null;
  private muzzleBaseX = 0;
  private muzzleBaseZ = -0.6;
  private muzzleBaseY = 0.02;
  private readonly enableGltf: boolean;
  private readonly gltfSource?: () => Promise<RifleHandsSource>;
  private readonly rifleAssetMode: 'v2' | 'glb';
  private rifleAsset: (PreparedRifleHands & { kind?: string; layout?: { weaponFov?: number }; setPose?: (pose: V3RiflePose) => void; notifyFire?: () => void }) | null = null;
  private weaponFovOverride: number | null = null;
  private rifleLoadPromise: Promise<boolean> | null = null;
  private rifleActive = false;
  private assetKind: 'v2' | 'glb' | 'none' = 'none';
  private gltfError: string | null = null;
  private readonly emptyGeometry = new THREE.BufferGeometry();
  private idleTime = 0;
  private envApplied = false;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private shellIndex = 0;
  private readonly shells: { mesh: THREE.Mesh; velocity: THREE.Vector3; spin: THREE.Vector3; life: number }[] = [];
  private disposed = false;

  constructor(options: WeaponLayerOptions = {}) {
    const aspect = options.aspect ?? 16 / 9;
    this.baseFov =
      options.fov ??
      verticalFovForHorizontal(options.horizontalFov ?? FIRST_PERSON_HORIZONTAL_FOV_DEG, aspect);
    this.camera = new THREE.PerspectiveCamera(this.baseFov, aspect, 0.01, 10);
    const catalog = options.catalog ?? getDefaultModelCatalog();
    this.catalog = catalog;
    this.catalogErrors = [...catalog.errors];
    this.modelErrors = [...catalog.errors];
    this.explicitModel = options.model;
    this.enableGltf = options.enableGltf === true;
    this.gltfSource = options.gltfSource;
    this.rifleAssetMode = options.rifleAssetMode ?? (options.gltfSource ? 'glb' : 'v2');
    this.hasInventoryWeapons = catalog.keys().some((key) => key.startsWith('weapon:'));
    const initialId = options.weaponId ?? null;
    this.weaponId = initialId;
    const baked = this.resolveWeaponModel(initialId);
    const built = this.buildResources(baked);
    this.applyResources(built, baked);

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'first-person:weapon';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.scene.add(this.mesh);

    const reducedDefault =
      Boolean(options.reducedMotion) ||
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const animationConfig = {
      ...options.animation,
      reducedMotion: options.animation?.reducedMotion ?? reducedDefault,
    };
    this.animator = new WeaponAnimator(animationConfig);
    this.lastPose = this.animator.getPose();

    this.muzzleTexture = createMuzzleFlashTexture();
    this.muzzleGeometry = new THREE.PlaneGeometry(0.17, 0.17);
    this.muzzleMaterial = new THREE.MeshBasicMaterial({
      map: this.muzzleTexture ?? undefined,
      color: this.muzzleTexture ? 0xffffff : 0xffd166,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.muzzleFlash = new THREE.Mesh(this.muzzleGeometry, this.muzzleMaterial);
    this.muzzleFlash.name = 'first-person:muzzle-flash';
    this.muzzleFlash.visible = false;
    this.muzzleFlash.frustumCulled = false;
    this.muzzleFlash.renderOrder = 12;
    // Crossed quads give the flash volume from any weapon angle.
    const sideFlash = new THREE.Mesh(this.muzzleGeometry, this.muzzleMaterial);
    sideFlash.rotation.y = Math.PI / 2;
    sideFlash.position.z = 0;
    this.muzzleFlash.add(sideFlash);
    const forwardFlash = new THREE.Mesh(this.muzzleGeometry, this.muzzleMaterial);
    forwardFlash.rotation.x = Math.PI / 2;
    forwardFlash.position.z = -0.08;
    forwardFlash.scale.setScalar(0.8);
    this.muzzleFlash.add(forwardFlash);
    this.mesh.add(this.muzzleFlash);

    // Ejected brass casings (camera-space ballistic pool).
    const shellGeometry = new THREE.CylinderGeometry(0.0038, 0.0042, 0.02, 8);
    shellGeometry.rotateZ(Math.PI / 2);
    const shellMaterial = new THREE.MeshStandardMaterial({
      color: 0xc9a14a,
      metalness: 0.9,
      roughness: 0.32,
    });
    for (let i = 0; i < 4; i += 1) {
      const mesh = new THREE.Mesh(shellGeometry, shellMaterial);
      mesh.name = `first-person:shell-${i}`;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 11;
      this.scene.add(mesh);
      this.shells.push({ mesh, velocity: new THREE.Vector3(), spin: new THREE.Vector3(), life: 0 });
    }

    this.rebuildHands();
    this.applyPose(this.lastPose);

    // 与主世界共享光照色温/环境色（方向光略降强度避免近景武器过曝），保持两面一致。
    const sunOffset = new THREE.Vector3(
      WORLD_LIGHTING.sunOffset[0],
      WORLD_LIGHTING.sunOffset[1],
      WORLD_LIGHTING.sunOffset[2],
    ).normalize();
    const key = new THREE.DirectionalLight(
      WORLD_LIGHTING.sunColor,
      WORLD_LIGHTING.sunIntensity * 1.05,
    );
    key.position.copy(sunOffset);
    key.name = 'weapon:key';
    this.scene.add(key);
    const fill = new THREE.HemisphereLight(
      WORLD_LIGHTING.hemiSky,
      WORLD_LIGHTING.hemiGround,
      WORLD_LIGHTING.hemiIntensity * 1.05,
    );
    fill.name = 'weapon:fill';
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xa8c8ff, 1.15);
    rim.position.set(-0.8, 0.4, -1.1).normalize();
    rim.name = 'weapon:rim';
    this.scene.add(rim);
    const bounce = new THREE.DirectionalLight(0xffe2bd, 0.38);
    bounce.position.set(-0.35, -0.6, 0.7).normalize();
    bounce.name = 'weapon:bounce';
    this.scene.add(bounce);
  }

  private resolveWeaponModel(weaponId: string | null): BakedModel | null {
    if (this.explicitModel !== undefined) return this.explicitModel;
    if (weaponId) {
      const preferred = weaponModelKey(weaponId);
      const direct = resolveCatalogModel(this.catalog, preferred);
      if (direct) return direct;
      if (!this.hasInventoryWeapons) {
        return resolveCatalogModel(this.catalog, 'weapon');
      }
      return null;
    }
    return resolveCatalogModel(this.catalog, 'weapon');
  }

  private buildResources(baked: BakedModel | null): {
    geometry: THREE.BufferGeometry;
    material: THREE.MeshStandardMaterial;
    error?: string;
  } {
    if (baked) {
      try {
        const geometry = buildWeaponGeometryFromBaked(baked);
        const hasPartColors = geometry.getAttribute('color') !== undefined;
        const material = new THREE.MeshStandardMaterial({
          color: hasPartColors
            ? new THREE.Color(1, 1, 1)
            : new THREE.Color(
                baked.material.baseColorFactor[0],
                baked.material.baseColorFactor[1],
                baked.material.baseColorFactor[2],
              ),
          roughness: baked.material.roughnessFactor,
          metalness: baked.material.metallicFactor,
          vertexColors: hasPartColors,
        });
        material.userData = { kind: 'model-weapon', modelName: baked.name };
        return { geometry, material };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          geometry: buildFallbackWeaponGeometry(),
          material: new THREE.MeshStandardMaterial({
            color: 0x2f343b,
            roughness: 0.55,
            metalness: 0.45,
          }),
          error: `weapon: failed to build model ${baked.name}: ${message}`,
        };
      }
    }
    const material = new THREE.MeshStandardMaterial({
      color: 0x2f343b,
      roughness: 0.55,
      metalness: 0.45,
    });
    material.userData = { kind: 'procedural-weapon' };
    return { geometry: buildFallbackWeaponGeometry(), material, error: 'weapon: model missing' };
  }

  private applyResources(
    built: { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial; error?: string },
    baked: BakedModel | null,
  ): void {
    this.modelErrors = [...this.catalogErrors];
    if (built.error) this.modelErrors.push(built.error);
    built.material.depthTest = true;
    built.material.depthWrite = true;
    this.geometry = built.geometry;
    this.material = built.material;
    if (baked && !built.error) {
      this.model = baked;
      this.usingFallback = false;
      this.modelName = baked.name;
    } else {
      this.model = null;
      this.usingFallback = true;
      this.modelName = 'procedural_weapon';
    }
    if (!this.geometry.boundingBox) this.geometry.computeBoundingBox();
    this.updateWeaponLayout();
  }

  private updateWeaponLayout(): void {
    const box = this.geometry.boundingBox;
    if (box) {
      // ADS: align weapon horizontally, place the top of the model just below
      // the view centre so the receiver/optic never covers the screen centre.
      this.adsPosition.set(0, -box.max.y - 0.008, -0.34);
      this.muzzleBaseX = 0;
      this.muzzleBaseZ = box.min.z - 0.07;
      this.muzzleBaseY = (box.max.y + box.min.y) * 0.35;
    } else {
      this.adsPosition.set(0, -0.16, -0.34);
      this.muzzleBaseX = 0;
      this.muzzleBaseZ = -0.66;
      this.muzzleBaseY = 0.02;
    }
    if (this.muzzleFlash) {
      this.muzzleFlash.position.set(this.muzzleBaseX, this.muzzleBaseY, this.muzzleBaseZ);
    }
  }

  /**
   * Lazily load the CC0 rifle/hands GLB. Never blocks match start: callers
   * schedule this after startup; on failure the procedural weapon/hands stay.
   */
  async loadRifleAsset(): Promise<boolean> {
    if (!this.enableGltf) return false;
    if (this.rifleAsset) return true;
    if (this.rifleLoadPromise) return this.rifleLoadPromise;
    const source = this.gltfSource ?? (() => loadRifleHandsSource());
    this.rifleLoadPromise = (async () => {
      if (this.rifleAssetMode === 'v2') {
        try {
          const rig = createHiDetailRifleRig();
          if (this.disposed) {
            rig.dispose();
            return false;
          }
          this.rifleAsset = rig;
          this.assetKind = 'v2';
          this.gltfError = null;
          this.syncRifleMount();
          this.applyPose(this.lastPose);
          return true;
        } catch {
          // Fall back to the legacy CC0 GLB below.
        }
      }
      try {
        const loaded = await source();
        if (this.disposed) return false;
        const prepared = prepareRifleHands(loaded);
        if (this.disposed) {
          prepared.dispose();
          return false;
        }
        this.rifleAsset = prepared;
        this.assetKind = 'glb';
        this.gltfError = null;
        this.syncRifleMount();
        this.applyPose(this.lastPose);
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.gltfError = message;
        this.modelErrors.push(`weapon: gltf load failed: ${message}`);
        this.syncRifleMount();
        return false;
      }
    })();
    return this.rifleLoadPromise;
  }

  private shouldUseRifleAsset(): boolean {
    if (!this.rifleAsset) return false;
    const id = this.weaponId ?? '';
    return !/pistol|eagle|revolver|magnum/i.test(id);
  }

  /** Mount/unmount the GLB rig over the procedural weapon/hands. */
  private syncRifleMount(): void {
    const asset = this.rifleAsset;
    const useAsset = this.shouldUseRifleAsset();
    this.rifleActive = useAsset;
    if (useAsset && asset) {
      if (!asset.root.parent && this.mesh) this.mesh.add(asset.root);
      asset.root.visible = true;
      if (this.hands) this.hands.group.visible = false;
      if (this.mesh && this.mesh.geometry !== this.emptyGeometry) {
        this.mesh.geometry = this.emptyGeometry;
      }
      const v2 = asset.kind === 'procedural-v2' ? (asset as PreparedV3Rifle) : null;
      if (v2) {
        // V2 rig carries its own hip/ADS layout: ADS puts the red-dot optic
        // axis at the exact screen centre with the receiver below it.
        const l = v2.layout;
        this.hipPosition.set(l.hipPosition[0], l.hipPosition[1], l.hipPosition[2]);
        this.hipRotation.set(l.hipRotation[0], l.hipRotation[1], l.hipRotation[2], 'XYZ');
        this.adsPosition.set(l.adsPosition[0], l.adsPosition[1], l.adsPosition[2]);
        this.adsRotation.set(l.adsRotation[0], l.adsRotation[1], l.adsRotation[2], 'XYZ');
        this.muzzleBaseX = l.muzzle[0];
        this.muzzleBaseY = l.muzzle[1];
        this.muzzleBaseZ = l.muzzle[2];
        this.weaponFovOverride = l.weaponFov ?? null;
      } else {
        this.hipPosition.copy(this.defaultHipPosition);
        this.hipRotation.copy(this.defaultHipRotation);
        this.adsRotation.copy(this.defaultAdsRotation);
        // Keep the top of the GLB below the view centre in ADS.
        const box = this.geometry.boundingBox;
        const top = Math.max(box?.max.y ?? 0, asset.bounds.max[1]);
        this.adsPosition.set(0, -top - 0.02, -0.34);
        this.muzzleBaseX = 0;
        this.muzzleBaseZ = asset.bounds.min[2] - 0.07;
        this.muzzleBaseY = (asset.bounds.max[1] + asset.bounds.min[1]) * 0.25;
        this.weaponFovOverride = null;
      }
      if (this.muzzleFlash) {
        this.muzzleFlash.position.set(this.muzzleBaseX, this.muzzleBaseY, this.muzzleBaseZ);
      }
    } else {
      if (asset) asset.root.visible = false;
      if (this.hands) this.hands.group.visible = true;
      if (this.mesh && this.mesh.geometry !== this.geometry) {
        this.mesh.geometry = this.geometry;
      }
      this.hipPosition.copy(this.defaultHipPosition);
      this.hipRotation.copy(this.defaultHipRotation);
      this.adsRotation.copy(this.defaultAdsRotation);
      this.weaponFovOverride = null;
      this.updateWeaponLayout();
    }
  }

  private rebuildHands(): void {
    if (this.hands) {
      this.mesh?.remove(this.hands.group);
      this.hands.dispose();
      this.hands = null;
    }
    const box = this.geometry.boundingBox;
    const bounds = box
      ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] }
      : { min: [-0.06, -0.2, -0.62], max: [0.06, 0.08, 0.12] };
    const hands = createFirstPersonHands(bounds);
    this.hands = hands;
    if (this.mesh) {
      this.mesh.add(hands.group);
    } else {
      // constructor: mesh not assigned yet; attach after mesh creation below.
    }
  }

  private attachHandsToMesh(): void {
    if (this.hands && !this.hands.group.parent && this.mesh) {
      this.mesh.add(this.hands.group);
    }
  }

  private effectiveCameraFov(pose: WeaponAnimationPose): number {
    return this.weaponFovOverride ?? this.baseFov * pose.fovScale;
  }

  private applyPose(pose: WeaponAnimationPose): void {
    this.lastPose = pose;
    const blend = pose.adsBlend;
    const baseX = this.hipPosition.x + (this.adsPosition.x - this.hipPosition.x) * blend;
    const baseY = this.hipPosition.y + (this.adsPosition.y - this.hipPosition.y) * blend;
    const baseZ = this.hipPosition.z + (this.adsPosition.z - this.hipPosition.z) * blend;
    const rx = this.hipRotation.x + (this.adsRotation.x - this.hipRotation.x) * blend;
    const ry = this.hipRotation.y + (this.adsRotation.y - this.hipRotation.y) * blend;
    const rz = this.hipRotation.z + (this.adsRotation.z - this.hipRotation.z) * blend;
    const config = this.animator.animationConfig;
    const motionScale = config.enabled
      ? (config.reducedMotion ? config.reducedMotionScale : 1) * (1 - 0.6 * blend)
      : 0;
    const breathX = Math.sin(this.idleTime * 1.45) * 0.0038 * motionScale;
    const breathY = Math.sin(this.idleTime * 0.9) * 0.0024 * motionScale;
    const breathZ = Math.sin(this.idleTime * 1.25) * 0.002 * motionScale;
    if (this.mesh) {
      this.mesh.position.set(
        baseX + pose.position.x,
        baseY + pose.position.y,
        baseZ + pose.position.z,
      );
      this.mesh.rotation.set(
        rx + pose.rotation.x + breathX,
        ry + pose.rotation.y + breathY,
        rz + pose.rotation.z + breathZ,
        'XYZ',
      );
    }
    if (this.rifleAsset?.setPose) {
      this.rifleAsset.setPose({
        adsBlend: blend,
        reloadProgress: pose.reloadProgress,
        reloadBlend: pose.reloadBlend,
        switchBlend: pose.switchBlend,
        sprintBlend: pose.sprintBlend,
      });
    }
    const fov = this.effectiveCameraFov(pose);
    if (Math.abs(this.camera.fov - fov) > 1e-4) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    if (this.muzzleFlash) {
      const visible = pose.muzzleFlash > 0 && this.animator.animationConfig.enabled;
      this.muzzleFlash.visible = visible;
      if (visible) {
        const flashSeconds = Math.max(
          0.01,
          this.animator.animationConfig.muzzleFlashSeconds,
        );
        const pulse = 0.72 + Math.min(1, pose.muzzleFlash / flashSeconds) * 0.38;
        this.muzzleFlash.scale.set(pulse, pulse, pulse);
        this.muzzleFlash.rotation.z = (pose.recoil.yaw + pose.bobPhase) * 3;
      }
    }
  }

  /** 开关镜目标（默认平滑过渡；immediate 用于重生/切枪硬切）。 */
  setAiming(aiming: boolean, options: { immediate?: boolean } = {}): void {
    this.aiming = aiming;
    this.animator.setAiming(aiming, options.immediate === true);
    if (options.immediate === true || !this.animator.animationConfig.enabled) {
      this.applyPose(this.animator.getPose());
    }
  }

  get aimingDownSights(): boolean {
    return this.aiming;
  }

  /** 每帧推进程序化动画（速度/鼠标增量/服务器换弹切枪状态），仅本地表现。 */
  update(dt: number, input: Omit<WeaponLayerAnimationInput, 'dt'> & { dt?: number } = {}): WeaponAnimationPose {
    const step = input.dt ?? dt;
    this.idleTime += Math.min(0.25, Math.max(0, step));
    const pose = this.animator.update({
      ...input,
      dt: step,
    });
    if (this.rifleAsset) {
      this.rifleAsset.setTimeScale(this.animator.animationConfig.enabled ? 1 : 0);
      this.rifleAsset.update(step);
    }
    this.updateShells(step);
    this.applyPose(pose);
    return pose;
  }

  updateAnimation(dt: number, input: Omit<WeaponLayerAnimationInput, 'dt'> = {}): WeaponAnimationPose {
    return this.update(dt, input);
  }

  /** 本地开火视觉后坐 kick + 枪口闪光（只在本地表现，不涉及弹道/伤害）。 */
  notifyFire(strength = 1): void {
    this.animator.triggerFire(strength);
    if (this.rifleActive && this.animator.animationConfig.enabled) {
      if (this.rifleAsset?.notifyFire) this.rifleAsset.notifyFire();
      else this.rifleAsset?.triggerFire();
      this.spawnShell();
    }
    this.applyPose(this.animator.getPose());
  }

  /** Spawn an ejected casing from the weapon's ejection port (camera space). */
  private spawnShell(): void {
    if (this.shells.length === 0) return;
    this.mesh.updateMatrixWorld(true);
    const port = new THREE.Vector3(0.03, 0.028, -0.02).applyMatrix4(this.mesh.matrixWorld);
    const shell = this.shells[this.shellIndex % this.shells.length];
    this.shellIndex += 1;
    shell.mesh.position.copy(port);
    shell.mesh.rotation.set(0.4, 0.3, Math.random() * Math.PI);
    const wobble = (this.shellIndex % 3) * 0.12;
    shell.velocity.set(0.85 + wobble, 0.95 + (this.shellIndex % 2) * 0.15, 0.22);
    shell.spin.set(9 + wobble * 8, 5, 4);
    shell.life = 0.75;
    shell.mesh.visible = true;
  }

  private updateShells(dt: number): void {
    if (this.shells.length === 0) return;
    const step = Math.min(0.1, Math.max(0, dt));
    for (const shell of this.shells) {
      if (!shell.mesh.visible) continue;
      shell.life -= step;
      if (shell.life <= 0) {
        shell.mesh.visible = false;
        continue;
      }
      shell.velocity.y -= 7.5 * step;
      shell.mesh.position.addScaledVector(shell.velocity, step);
      shell.mesh.rotation.x += shell.spin.x * step;
      shell.mesh.rotation.y += shell.spin.y * step;
      shell.mesh.rotation.z += shell.spin.z * step;
      if (shell.mesh.position.z > 0.02 || shell.mesh.position.y < -0.45) {
        shell.mesh.visible = false;
      }
    }
  }

  /** Lazily build a PMREM sky environment so PBR metal/gloves match the scene. */
  private ensureEnvironment(renderer: THREE.WebGLRenderer): void {
    if (this.envApplied) return;
    this.envApplied = true;
    try {
      if (!renderer || !(renderer as { capabilities?: unknown }).capabilities) return;
      const pmrem = new THREE.PMREMGenerator(renderer);
      const envScene = new THREE.Scene();
      const sky = new THREE.SphereGeometry(20, 16, 12);
      const colors = new Float32Array(sky.getAttribute('position').count * 3);
      const pos = sky.getAttribute('position');
      const top = new THREE.Color(0x4b7fbd);
      const horizon = new THREE.Color(0xd3e0ea);
      const ground = new THREE.Color(0x5b5343);
      const tmp = new THREE.Color();
      for (let i = 0; i < pos.count; i += 1) {
        const y = pos.getY(i) / 20;
        if (y >= 0) tmp.copy(horizon).lerp(top, Math.pow(y, 0.6));
        else tmp.copy(horizon).lerp(ground, Math.min(1, -y * 2.2));
        colors[i * 3] = tmp.r;
        colors[i * 3 + 1] = tmp.g;
        colors[i * 3 + 2] = tmp.b;
      }
      sky.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const skyMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
      envScene.add(new THREE.Mesh(sky, skyMat));
      const sunDir = new THREE.Vector3(
        WORLD_LIGHTING.sunOffset[0],
        WORLD_LIGHTING.sunOffset[1],
        WORLD_LIGHTING.sunOffset[2],
      ).normalize();
      const sunGeo = new THREE.SphereGeometry(1.6, 12, 8);
      const sunMat = new THREE.MeshBasicMaterial({ color: 0xfff4dd });
      const sun = new THREE.Mesh(sunGeo, sunMat);
      sun.position.copy(sunDir.multiplyScalar(14));
      envScene.add(sun);
      // Soft studio panels give the gunmetal / lenses / glass readable
      // highlights without blowing out the scene lighting match.
      const panelGeo = new THREE.PlaneGeometry(1, 1);
      const panels: { pos: [number, number, number]; size: [number, number]; color: [number, number, number] }[] = [
        { pos: [-7, 9, 7], size: [11, 6], color: [1.9, 1.75, 1.45] },
        { pos: [10, 4, 3], size: [6, 8], color: [0.9, 1.05, 1.3] },
        { pos: [0, -6, 5], size: [10, 5], color: [0.55, 0.48, 0.38] },
        { pos: [-2, 3, -10], size: [8, 5], color: [0.45, 0.55, 0.7] },
      ];
      const panelMaterials: THREE.MeshBasicMaterial[] = [];
      for (const panel of panels) {
        const mat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(panel.color[0], panel.color[1], panel.color[2]),
          side: THREE.DoubleSide,
        });
        panelMaterials.push(mat);
        const mesh = new THREE.Mesh(panelGeo, mat);
        mesh.position.set(panel.pos[0], panel.pos[1], panel.pos[2]);
        mesh.scale.set(panel.size[0], panel.size[1], 1);
        mesh.lookAt(0, 0, 0);
        envScene.add(mesh);
      }
      const target = pmrem.fromScene(envScene, 0.04);
      this.envTarget = target;
      this.scene.environment = target.texture;
      this.scene.environmentIntensity = 1.25;
      sky.dispose();
      skyMat.dispose();
      sunGeo.dispose();
      sunMat.dispose();
      panelGeo.dispose();
      for (const mat of panelMaterials) mat.dispose();
      pmrem.dispose();
    } catch {
      // Environment is a visual enhancement; keep directional/hemi lighting.
    }
  }

  /** 服务器权威切枪/本地切换时启动 lower/raise 曲线。 */
  notifyWeaponChanged(durationSeconds?: number): void {
    this.animator.notifyWeaponChanged(durationSeconds);
  }

  setAnimationConfig(patch: WeaponAnimationConfigPatch): void {
    this.animator.setConfig(patch);
    this.applyPose(this.animator.getPose());
  }

  getAnimationConfig(): WeaponAnimationConfig {
    return this.animator.animationConfig;
  }

  setReducedMotion(reduced: boolean): void {
    this.animator.setReducedMotion(reduced);
  }

  resetAnimation(): void {
    this.animator.reset();
    this.aiming = false;
    this.applyPose(this.animator.getPose());
  }

  /** 调试/视觉检查用：本地触发一次换弹曲线（不改变服务器状态）。 */
  debugTriggerReload(durationSeconds?: number): void {
    this.animator.debugTriggerReload(durationSeconds);
  }

  /** 切换本地玩家武器模型（weapon:<id> → 目录解析，缺失回退占位）。 */
  setWeaponId(weaponId: string): WeaponModelInfo {
    const changed = this.weaponId !== weaponId;
    this.weaponId = weaponId;
    const baked = this.resolveWeaponModel(weaponId);
    const previousGeometry = this.geometry;
    const previousMaterial = this.material;
    const built = this.buildResources(baked);
    this.applyResources(built, baked);
    this.mesh.geometry = this.geometry;
    this.mesh.material = this.material;
    this.rebuildHands();
    this.attachHandsToMesh();
    this.syncRifleMount();
    if (changed) this.animator.notifyWeaponChanged();
    this.applyPose(this.animator.getPose());
    if (previousGeometry && previousGeometry !== this.geometry) previousGeometry.dispose();
    if (previousMaterial && previousMaterial !== this.material) previousMaterial.dispose();
    return this.getModelInfo();
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setBaseFov(fov: number): void {
    this.baseFov = fov;
    this.applyPose(this.lastPose);
  }

  getModelInfo(): WeaponModelInfo {
    return {
      name: this.modelName,
      fallback: this.usingFallback,
      vertexCount: this.geometry.getAttribute('position')?.count ?? 0,
      triangleCount: this.geometry.getIndex()
        ? this.geometry.getIndex()!.count / 3
        : (this.geometry.getAttribute('position')?.count ?? 0) / 3,
    };
  }

  getAnimationDebug(): WeaponLayerAnimationDebug {
    const d = this.animator.getDebug();
    const handsInfo = this.hands?.info;
    return {
      ...d,
      baseFov: this.baseFov,
      horizontalFov: horizontalFovForVertical(this.camera.fov, this.camera.aspect),
      fov: this.camera.fov,
      weaponFov: this.weaponFovOverride,
      aiming: this.aiming,
      hipPosition: [this.hipPosition.x, this.hipPosition.y, this.hipPosition.z],
      adsPosition: [this.adsPosition.x, this.adsPosition.y, this.adsPosition.z],
      meshPosition: [this.mesh.position.x, this.mesh.position.y, this.mesh.position.z],
      meshRotation: [this.mesh.rotation.x, this.mesh.rotation.y, this.mesh.rotation.z],
      hands: {
        visible: Boolean(this.hands?.group.visible) && Boolean(this.hands?.group.parent),
        gloves: handsInfo?.gloveBoxes ?? 0,
        sleeves: handsInfo?.sleeveBoxes ?? 0,
        triangles: (handsInfo?.gloveTriangles ?? 0) + (handsInfo?.sleeveTriangles ?? 0),
        pistol: handsInfo?.pistol ?? false,
      },
      muzzleVisible: this.muzzleFlash.visible,
      modelName: this.modelName,
      usingFallback: this.usingFallback,
      gltf: {
        enabled: this.enableGltf,
        loaded: this.rifleAsset !== null,
        active: this.rifleActive,
        failed: this.gltfError !== null,
        error: this.gltfError,
        animations: this.rifleAsset?.animations ?? [],
        fireClip: this.rifleAsset?.fireClipName ?? null,
        meshCount: this.rifleAsset?.meshCount ?? 0,
        vertexCount: this.rifleAsset?.vertexCount ?? 0,
        triangleCount: this.rifleAsset?.triangleCount ?? 0,
        assetKind: this.rifleAsset ? this.assetKind : 'none',
      },
    };
  }

  /**
   * 独立层渲染：仅清理深度缓冲后渲染武器场景，保留主场景颜色。
   * 返回本帧实际执行的渲染描述，便于调试与断言。
   */
  render(
    renderer: THREE.WebGLRenderer,
    baseFov: number,
  ): { clearDepth: boolean; scene: string; near: number; fov: number } {
    if (Math.abs(this.baseFov - baseFov) > 1e-4) {
      this.baseFov = baseFov;
    }
    const fov = this.effectiveCameraFov(this.lastPose);
    if (Math.abs(this.camera.fov - fov) > 1e-4) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    if (this.rifleActive) this.ensureEnvironment(renderer);
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    if (this.clearDepthBeforeRender) renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prevAutoClear;
    return {
      clearDepth: this.clearDepthBeforeRender,
      scene: this.mesh.name,
      near: this.camera.near,
      fov: this.camera.fov,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.syncRifleMount();
    this.rifleAsset?.dispose();
    this.rifleAsset = null;
    this.geometry.dispose();
    this.material.dispose();
    this.hands?.dispose();
    this.muzzleGeometry.dispose();
    this.muzzleMaterial.dispose();
    this.muzzleTexture?.dispose();
    this.envTarget?.dispose();
    for (const shell of this.shells) {
      shell.mesh.geometry.dispose();
      (shell.mesh.material as THREE.Material).dispose();
    }
    this.emptyGeometry.dispose();
    this.scene.removeFromParent();
  }
}

/**
 * 第一人称武器层不穿墙判定：武器层独立于世界场景且渲染前清理深度，
 * 因此不会与静态世界发生深度裁剪（返回 true 表示安全）。
 */
export function isWeaponLayerIsolated(
  weaponLayer: WeaponLayer,
  worldScene: THREE.Scene,
): boolean {
  return (
    weaponLayer.scene !== worldScene &&
    weaponLayer.clearDepthBeforeRender === true &&
    weaponLayer.camera.near > 0 &&
    weaponLayer.camera.near <= 0.05 &&
    weaponLayer.material.depthTest &&
    !worldScene.children.includes(weaponLayer.mesh)
  );
}

export { createDefaultWeaponAnimationConfig };
