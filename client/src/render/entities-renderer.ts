import * as THREE from 'three';
import { mergeBoxGeometries } from './material-batching';
import type { RenderEntity } from './interpolation';
import type { BakedModel } from '../models/types';
import type { ModelCatalog } from '../models/catalog';
import { getDefaultModelCatalog } from '../models/default-catalog';
import {
  attachInstanceAttributes,
  buildGeometryFromBaked,
  getInstanceAnimAttribute,
  getInstanceTimeAttribute,
} from '../models/runtime';
import { instanceTimeOffset, resolveAnimationIndex } from '../models/vat-baker';
import { createVatMaterial, setVatMaterialTime } from './vat-material';

/** 占位实体 anim 字段位 7 标记载具（仅占位渲染约定）。 */
export const ENTITY_ANIM_VEHICLE = 0x80;

export const TEAM_COLOR_BLUE = 0x3b82f6;
export const TEAM_COLOR_RED = 0xef4444;
export const TEAM_COLOR_NEUTRAL = 0x9ca3af;

function buildCharacterGeometry(): THREE.BufferGeometry {
  // 兜底程序化人形占位：仅当模型缺失/加载失败时使用。
  return mergeBoxGeometries([
    { min: [-0.28, 0.35, -0.18], max: [0.28, 1.15, 0.18] },
    { min: [-0.2, 1.15, -0.18], max: [0.2, 1.55, 0.18] },
    { min: [-0.24, 0.0, -0.14], max: [-0.02, 0.35, 0.14] },
    { min: [0.02, 0.0, -0.14], max: [0.24, 0.35, 0.14] },
  ]);
}

function buildVehicleGeometry(): THREE.BufferGeometry {
  return mergeBoxGeometries([
    { min: [-1.6, 0.35, -0.85], max: [1.6, 1.25, 0.85] },
    { min: [-0.6, 1.25, -0.7], max: [0.9, 1.85, 0.7] },
    { min: [-1.5, 0.0, -0.95], max: [-0.8, 0.6, 0.95] },
    { min: [0.8, 0.0, -0.95], max: [1.5, 0.6, 0.95] },
  ]);
}

export interface EntitiesRendererOptions {
  characterCapacity?: number;
  vehicleCapacity?: number;
  shadows?: boolean;
  /** 数据驱动模型索引（默认读取构建期烘焙的 shared/models manifest 产物）。 */
  catalog?: ModelCatalog;
  /** 显式指定模型（null 强制回退占位）；未提供时按 catalog 查找。 */
  characterModel?: BakedModel | null;
  vehicleModel?: BakedModel | null;
}

export interface EntitiesRenderStats {
  characterBatches: number;
  vehicleBatches: number;
  characters: number;
  vehicles: number;
  drawCalls: number;
  triangles: number;
  capacity: { characters: number; vehicles: number };
  characterModel: string;
  vehicleModel: string;
  characterFallback: boolean;
  vehicleFallback: boolean;
  characterVatHeight: number;
  vehicleVatHeight: number;
}

export interface EntityModelInfo {
  name: string;
  fallback: boolean;
  vatHeight: number;
  animations: string[];
}

const DEFAULT_CHARACTER_CAPACITY = 512;
const DEFAULT_VEHICLE_CAPACITY = 128;

function resolveModel(
  explicit: BakedModel | null | undefined,
  catalog: ModelCatalog,
  key: string,
): BakedModel | null {
  if (explicit !== undefined) return explicit;
  try {
    return catalog.get(key);
  } catch {
    return null;
  }
}

function buildModelGeometry(
  baked: BakedModel,
  capacity: number,
): THREE.BufferGeometry {
  const geometry = buildGeometryFromBaked(baked);
  attachInstanceAttributes(geometry, capacity);
  return geometry;
}

function buildFallbackGeometry(
  factory: () => THREE.BufferGeometry,
  capacity: number,
): THREE.BufferGeometry {
  const geometry = factory();
  attachInstanceAttributes(geometry, capacity);
  return geometry;
}

function disposeMaterial(material: THREE.Material): void {
  const texture = (material as THREE.ShaderMaterial).uniforms?.uVatTexture?.value;
  if (texture instanceof THREE.Texture) texture.dispose();
  material.dispose();
}

/**
 * 数据驱动 VAT 实例化角色/载具渲染：
 * - 几何/材质/VAT 全部来自构建期烘焙的 JSON manifest 产物（不硬编码网格）；
 * - 角色单 InstancedMesh、载具单 InstancedMesh；实例属性含位置/朝向（instanceMatrix）、
 *   动画状态 aAnimState 与时间偏移 aTimeOffset；顶点着色器按皮肤权重/索引采样 VAT；
 * - 模型缺失/加载失败自动回退 T12 程序化占位几何，不影响进入对局。
 */
export class EntitiesRenderer {
  readonly group = new THREE.Group();
  readonly characterMesh: THREE.InstancedMesh;
  readonly vehicleMesh: THREE.InstancedMesh;
  readonly characterGeometry: THREE.BufferGeometry;
  readonly vehicleGeometry: THREE.BufferGeometry;
  readonly characterMaterial: THREE.Material;
  readonly vehicleMaterial: THREE.Material;
  readonly characterCapacity: number;
  readonly vehicleCapacity: number;
  readonly characterModel: BakedModel | null;
  readonly vehicleModel: BakedModel | null;
  readonly characterFallback: boolean;
  readonly vehicleFallback: boolean;
  readonly modelErrors: string[];

  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3(1, 1, 1);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly color = new THREE.Color();
  private activeCharacters = 0;
  private activeVehicles = 0;
  private readonly characterTriangles: number;
  private readonly vehicleTriangles: number;

  constructor(options: EntitiesRendererOptions = {}) {
    this.characterCapacity = Math.max(1, options.characterCapacity ?? DEFAULT_CHARACTER_CAPACITY);
    this.vehicleCapacity = Math.max(1, options.vehicleCapacity ?? DEFAULT_VEHICLE_CAPACITY);
    const catalog = options.catalog ?? getDefaultModelCatalog();
    this.modelErrors = [...catalog.errors];

    const characterModel = resolveModel(options.characterModel, catalog, 'character');
    const vehicleModel = resolveModel(options.vehicleModel, catalog, 'vehicle');
    this.characterModel = characterModel;
    this.vehicleModel = vehicleModel;

    const character = this.createModelResources(
      characterModel,
      'character',
      buildCharacterGeometry,
      this.characterCapacity,
    );
    this.characterGeometry = character.geometry;
    this.characterMaterial = character.material;
    this.characterFallback = character.fallback;
    if (character.error) this.modelErrors.push(`character: ${character.error}`);

    const vehicle = this.createModelResources(
      vehicleModel,
      'vehicle',
      buildVehicleGeometry,
      this.vehicleCapacity,
    );
    this.vehicleGeometry = vehicle.geometry;
    this.vehicleMaterial = vehicle.material;
    this.vehicleFallback = vehicle.fallback;
    if (vehicle.error) this.modelErrors.push(`vehicle: ${vehicle.error}`);

    this.characterTriangles = triangleCount(this.characterGeometry);
    this.vehicleTriangles = triangleCount(this.vehicleGeometry);

    this.characterMesh = new THREE.InstancedMesh(
      this.characterGeometry,
      this.characterMaterial,
      this.characterCapacity,
    );
    this.characterMesh.name = 'entities:characters';
    this.characterMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.characterMesh.frustumCulled = false;
    this.characterMesh.castShadow = options.shadows ?? true;
    this.characterMesh.receiveShadow = true;
    this.characterMesh.count = 0;
    this.characterMesh.visible = false;
    this.characterMesh.userData = {
      kind: 'characters',
      model: this.characterModel?.name ?? 'procedural_fallback',
      fallback: this.characterFallback,
    };

    this.vehicleMesh = new THREE.InstancedMesh(
      this.vehicleGeometry,
      this.vehicleMaterial,
      this.vehicleCapacity,
    );
    this.vehicleMesh.name = 'entities:vehicles';
    this.vehicleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.vehicleMesh.frustumCulled = false;
    this.vehicleMesh.castShadow = options.shadows ?? true;
    this.vehicleMesh.receiveShadow = true;
    this.vehicleMesh.count = 0;
    this.vehicleMesh.visible = false;
    this.vehicleMesh.userData = {
      kind: 'vehicles',
      model: this.vehicleModel?.name ?? 'procedural_fallback',
      fallback: this.vehicleFallback,
    };

    // 初始化 instanceColor，避免首次渲染时分配/未定义。
    for (let i = 0; i < this.characterCapacity; i += 1) {
      this.characterMesh.setColorAt(i, this.color.setHex(TEAM_COLOR_NEUTRAL));
    }
    for (let i = 0; i < this.vehicleCapacity; i += 1) {
      this.vehicleMesh.setColorAt(i, this.color.setHex(TEAM_COLOR_NEUTRAL));
    }
    if (this.characterMesh.instanceColor) this.characterMesh.instanceColor.needsUpdate = true;
    if (this.vehicleMesh.instanceColor) this.vehicleMesh.instanceColor.needsUpdate = true;

    this.group.add(this.characterMesh);
    this.group.add(this.vehicleMesh);
  }

  private createModelResources(
    baked: BakedModel | null,
    kind: 'character' | 'vehicle',
    fallbackFactory: () => THREE.BufferGeometry,
    capacity: number,
  ): { geometry: THREE.BufferGeometry; material: THREE.Material; fallback: boolean; error?: string } {
    if (baked) {
      try {
        return {
          geometry: buildModelGeometry(baked, capacity),
          material: createVatMaterial(baked),
          fallback: false,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          geometry: buildFallbackGeometry(fallbackFactory, capacity),
          material: this.createFallbackMaterial(kind),
          fallback: true,
          error: `failed to build model ${baked.name}: ${message}`,
        };
      }
    }
    return {
      geometry: buildFallbackGeometry(fallbackFactory, capacity),
      material: this.createFallbackMaterial(kind),
      fallback: true,
      error: 'model missing',
    };
  }

  private createFallbackMaterial(kind: 'character' | 'vehicle'): THREE.MeshStandardMaterial {
    return kind === 'character'
      ? new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.05 })
      : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.25 });
  }

  setShadows(enabled: boolean): void {
    this.characterMesh.castShadow = enabled;
    this.vehicleMesh.castShadow = enabled;
  }

  /**
   * 用插值后的实体列表更新实例矩阵、颜色与 VAT 动画属性。
   * hideLocalId 用于第一人称隐藏自己的第三人称占位。
   */
  update(
    entities: RenderEntity[],
    options: { hideLocalId?: number | null; elapsedSeconds?: number } = {},
  ): void {
    const hideLocalId = options.hideLocalId ?? null;
    const elapsedSeconds = options.elapsedSeconds ?? 0;
    let charIndex = 0;
    let vehicleIndex = 0;

    for (const entity of entities) {
      if (entity.id === hideLocalId) continue;
      const isVehicle = (entity.anim & ENTITY_ANIM_VEHICLE) !== 0;
      if (isVehicle) {
        if (vehicleIndex >= this.vehicleCapacity) continue;
        this.writeInstance(this.vehicleMesh, vehicleIndex, entity, this.vehicleModel);
        vehicleIndex += 1;
      } else {
        if (charIndex >= this.characterCapacity) continue;
        this.writeInstance(this.characterMesh, charIndex, entity, this.characterModel);
        charIndex += 1;
      }
    }

    this.activeCharacters = charIndex;
    this.activeVehicles = vehicleIndex;
    this.characterMesh.count = charIndex;
    this.characterMesh.visible = charIndex > 0;
    this.characterMesh.instanceMatrix.needsUpdate = true;
    if (this.characterMesh.instanceColor) this.characterMesh.instanceColor.needsUpdate = true;
    this.vehicleMesh.count = vehicleIndex;
    this.vehicleMesh.visible = vehicleIndex > 0;
    this.vehicleMesh.instanceMatrix.needsUpdate = true;
    if (this.vehicleMesh.instanceColor) this.vehicleMesh.instanceColor.needsUpdate = true;

    const charAnimAttr = getInstanceAnimAttribute(this.characterGeometry);
    if (charAnimAttr) charAnimAttr.needsUpdate = true;
    const charTimeAttr = getInstanceTimeAttribute(this.characterGeometry);
    if (charTimeAttr) charTimeAttr.needsUpdate = true;
    const vehicleAnimAttr = getInstanceAnimAttribute(this.vehicleGeometry);
    if (vehicleAnimAttr) vehicleAnimAttr.needsUpdate = true;
    const vehicleTimeAttr = getInstanceTimeAttribute(this.vehicleGeometry);
    if (vehicleTimeAttr) vehicleTimeAttr.needsUpdate = true;

    setVatMaterialTime(this.characterMaterial, elapsedSeconds);
    setVatMaterialTime(this.vehicleMaterial, elapsedSeconds);
  }

  private writeInstance(
    mesh: THREE.InstancedMesh,
    index: number,
    entity: RenderEntity,
    model: BakedModel | null,
  ): void {
    this.position.set(entity.pos.x, entity.pos.y, entity.pos.z);
    // 协议 yaw=0 朝 -Z；几何正面沿 -Z 构建，直接使用 yaw。
    this.quaternion.setFromAxisAngle(this.up, entity.yaw);
    this.scale.setScalar(1);
    this.matrix.compose(this.position, this.quaternion, this.scale);
    mesh.setMatrixAt(index, this.matrix);
    const color =
      entity.team === 1 ? TEAM_COLOR_BLUE : entity.team === 2 ? TEAM_COLOR_RED : TEAM_COLOR_NEUTRAL;
    mesh.setColorAt(index, this.color.setHex(color));

    const animAttr = getInstanceAnimAttribute(mesh.geometry);
    const timeAttr = getInstanceTimeAttribute(mesh.geometry);
    if (animAttr) {
      const speed = Math.hypot(entity.vel.x, entity.vel.z);
      const animIndex = model ? resolveAnimationIndex(model, { anim: entity.anim, speed }) : 0;
      animAttr.setX(index, animIndex);
    }
    if (timeAttr) {
      timeAttr.setX(index, model ? instanceTimeOffset(entity.id) : 0);
    }
  }

  getModelInfo(): { characters: EntityModelInfo; vehicles: EntityModelInfo } {
    const describe = (model: BakedModel | null, fallback: boolean): EntityModelInfo => ({
      name: model?.name ?? 'procedural_fallback',
      fallback,
      vatHeight: model?.vat.height ?? 0,
      animations: model?.animations.map((animation) => animation.name) ?? [],
    });
    return {
      characters: describe(this.characterModel, this.characterFallback),
      vehicles: describe(this.vehicleModel, this.vehicleFallback),
    };
  }

  getStats(): EntitiesRenderStats {
    return {
      characterBatches: 1,
      vehicleBatches: 1,
      characters: this.activeCharacters,
      vehicles: this.activeVehicles,
      drawCalls:
        (this.activeCharacters > 0 ? 1 : 0) + (this.activeVehicles > 0 ? 1 : 0),
      triangles:
        this.activeCharacters * this.characterTriangles +
        this.activeVehicles * this.vehicleTriangles,
      capacity: {
        characters: this.characterCapacity,
        vehicles: this.vehicleCapacity,
      },
      characterModel: this.characterModel?.name ?? 'procedural_fallback',
      vehicleModel: this.vehicleModel?.name ?? 'procedural_fallback',
      characterFallback: this.characterFallback,
      vehicleFallback: this.vehicleFallback,
      characterVatHeight: this.characterModel?.vat.height ?? 0,
      vehicleVatHeight: this.vehicleModel?.vat.height ?? 0,
    };
  }

  getRenderables(): THREE.InstancedMesh[] {
    return [this.characterMesh, this.vehicleMesh];
  }

  dispose(): void {
    this.group.removeFromParent();
    this.characterGeometry.dispose();
    this.vehicleGeometry.dispose();
    disposeMaterial(this.characterMaterial);
    disposeMaterial(this.vehicleMaterial);
    this.characterMesh.dispose();
    this.vehicleMesh.dispose();
  }
}

function triangleCount(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) return Math.floor(index.count / 3);
  const position = geometry.getAttribute('position');
  return Math.floor((position?.count ?? 0) / 3);
}
