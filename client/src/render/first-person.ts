import * as THREE from 'three';
import { mergeBoxGeometries } from './material-batching';
import type { BakedModel } from '../models/types';
import type { ModelCatalog } from '../models/catalog';
import { getDefaultModelCatalog } from '../models/default-catalog';
import { resolveCatalogModel, weaponModelKey } from '../models/mappings';
import { WORLD_LIGHTING } from './lighting';

export const FIRST_PERSON_EYE_HEIGHT = 1.62;
export const FIRST_PERSON_PITCH_LIMIT = (89 * Math.PI) / 180;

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

export interface WeaponLayerOptions {
  fov?: number;
  aspect?: number;
  catalog?: ModelCatalog;
  /** 显式指定武器模型（null 强制回退程序化占位）。 */
  model?: BakedModel | null;
  /** 玩家当前武器 id（如 m4a1），按 weapon:<id> 从目录解析模型。 */
  weaponId?: string;
}

/**
 * 第一人称武器独立层：独立场景 + 独立近裁剪相机（near=0.01），主场景渲染后
 * clearDepth 再渲染，避免武器被世界几何裁剪/遮挡，也不与静态世界合批。
 * 武器几何来自 JSON 模型数据（缺失时回退程序化占位）。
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
  private aiming = false;
  private baseFov: number;
  private readonly catalog: ModelCatalog;
  private readonly catalogErrors: string[];
  private readonly explicitModel: BakedModel | null | undefined;
  private readonly hasInventoryWeapons: boolean;
  private readonly basePosition = new THREE.Vector3(0.24, -0.22, -0.48);
  private readonly adsPosition = new THREE.Vector3(0.0, -0.15, -0.36);

  constructor(options: WeaponLayerOptions = {}) {
    this.baseFov = options.fov ?? 60;
    this.camera = new THREE.PerspectiveCamera(this.baseFov, options.aspect ?? 16 / 9, 0.01, 10);
    const catalog = options.catalog ?? getDefaultModelCatalog();
    this.catalog = catalog;
    this.catalogErrors = [...catalog.errors];
    this.modelErrors = [...catalog.errors];
    this.explicitModel = options.model;
    this.hasInventoryWeapons = catalog.keys().some((key) => key.startsWith('weapon:'));
    const initialId = options.weaponId ?? null;
    this.weaponId = initialId;
    const baked = this.resolveWeaponModel(initialId);
    const built = this.buildResources(baked);
    this.applyResources(built, baked);

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'first-person:weapon';
    this.mesh.position.copy(this.basePosition);
    this.mesh.rotation.set(0.02, 0.08, 0.0);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.scene.add(this.mesh);

    // 与主世界共享光照色温/环境色（方向光略降强度避免近景武器过曝），保持两面一致。
    const key = new THREE.DirectionalLight(
      WORLD_LIGHTING.sunColor,
      WORLD_LIGHTING.sunIntensity * 0.9,
    );
    key.position.set(0.4, 0.8, 0.3);
    this.scene.add(key);
    const fill = new THREE.HemisphereLight(
      WORLD_LIGHTING.hemiSky,
      WORLD_LIGHTING.hemiGround,
      WORLD_LIGHTING.hemiIntensity * 0.95,
    );
    this.scene.add(fill);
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
        const material = new THREE.MeshStandardMaterial({
          color: new THREE.Color(
            baked.material.baseColorFactor[0],
            baked.material.baseColorFactor[1],
            baked.material.baseColorFactor[2],
          ),
          roughness: baked.material.roughnessFactor,
          metalness: baked.material.metallicFactor,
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
  }

  /** 切换本地玩家武器模型（weapon:<id> → 目录解析，缺失回退占位）。 */
  setWeaponId(weaponId: string): WeaponModelInfo {
    this.weaponId = weaponId;
    const baked = this.resolveWeaponModel(weaponId);
    const previousGeometry = this.geometry;
    const previousMaterial = this.material;
    const built = this.buildResources(baked);
    this.applyResources(built, baked);
    this.mesh.geometry = this.geometry;
    this.mesh.material = this.material;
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
    this.camera.fov = this.aiming ? fov * 0.7 : fov;
    this.camera.updateProjectionMatrix();
  }

  setAiming(aiming: boolean): void {
    this.aiming = aiming;
    this.mesh.position.copy(aiming ? this.adsPosition : this.basePosition);
    this.camera.fov = aiming ? this.baseFov * 0.7 : this.baseFov;
    this.camera.updateProjectionMatrix();
  }

  get aimingDownSights(): boolean {
    return this.aiming;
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

  /**
   * 独立层渲染：仅清理深度缓冲后渲染武器场景，保留主场景颜色。
   * 返回本帧实际执行的渲染描述，便于调试与断言。
   */
  render(
    renderer: THREE.WebGLRenderer,
    baseFov: number,
  ): { clearDepth: boolean; scene: string; near: number; fov: number } {
    if (Math.abs(this.camera.fov - (this.aiming ? baseFov * 0.7 : baseFov)) > 1e-4) {
      this.camera.fov = this.aiming ? baseFov * 0.7 : baseFov;
      this.camera.updateProjectionMatrix();
    }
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
    this.geometry.dispose();
    this.material.dispose();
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
