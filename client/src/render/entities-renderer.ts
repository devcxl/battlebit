import * as THREE from 'three';
import { mergeBoxGeometries } from './material-batching';
import type { RenderEntity } from './interpolation';
import type { BakedModel } from '../models/types';
import type { ModelCatalog } from '../models/catalog';
import { getDefaultModelCatalog } from '../models/default-catalog';
import {
  CHARACTER_CLASS_IDS,
  VEHICLE_TYPE_IDS,
  classIdForEntity,
  resolveCatalogModel,
  vehicleTypeForEntity,
  weaponIdForEntity,
  type CharacterClassId,
  type VehicleTypeId,
  type WeaponId,
} from '../models/mappings';
import {
  attachInstanceAttributes,
  buildGeometryFromBaked,
  getInstanceAnimAttribute,
  getInstanceTimeAttribute,
} from '../models/runtime';
import { findAnimationIndex, instanceTimeOffset, resolveAnimationIndex } from '../models/vat-baker';
import { createVatMaterial, setVatMaterialTime } from './vat-material';

/** 占位实体 anim 字段位 7 标记载具（仅占位渲染约定）。 */
export const ENTITY_ANIM_VEHICLE = 0x80;

/** 角色状态索引（与模型动画表/实体 anim 低 7 位一致）。 */
export const CHARACTER_ANIM_IDLE = 0;
export const CHARACTER_ANIM_RUN = 1;
export const CHARACTER_ANIM_FIRE = 2;
export const CHARACTER_ANIM_HIT = 3;
export const CHARACTER_ANIM_DOWNED = 4;
export const CHARACTER_ANIM_DEATH = 5;
const ENTITY_FLAG_DEAD = 1 << 2;
const ENTITY_FLAG_DOWNED = 1 << 7;
const HIT_ANIM_SECONDS = 0.22;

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

function buildWeaponPlaceholderGeometry(): THREE.BufferGeometry {
  return mergeBoxGeometries([
    { min: [-0.06, -0.04, -0.28], max: [0.06, 0.07, 0.12] },
    { min: [-0.028, -0.015, -0.62], max: [0.028, 0.025, -0.28] },
    { min: [-0.045, -0.19, 0.02], max: [0.045, -0.04, 0.1] },
    { min: [-0.04, -0.22, -0.12], max: [0.04, -0.04, -0.02] },
  ]);
}

export interface EntitiesRendererOptions {
  characterCapacity?: number;
  vehicleCapacity?: number;
  weaponCapacity?: number;
  shadows?: boolean;
  /** 数据驱动模型索引（默认读取构建期烘焙的 shared/models manifest 产物）。 */
  catalog?: ModelCatalog;
  /** 显式指定模型（null 强制回退占位）；未提供时按 catalog 查找。 */
  characterModel?: BakedModel | null;
  vehicleModel?: BakedModel | null;
  /** 关闭第三人称武器批次（默认开启，按实体 weaponId 使用对应武器模型）。 */
  thirdPersonWeapons?: boolean;
}

export interface EntityModelInfo {
  name: string;
  fallback: boolean;
  vatHeight: number;
  animations: string[];
}

export interface EntitiesRenderStats {
  characterBatches: number;
  vehicleBatches: number;
  weaponBatches: number;
  characters: number;
  vehicles: number;
  weapons: number;
  drawCalls: number;
  triangles: number;
  capacity: { characters: number; vehicles: number; weapons: number };
  characterModel: string;
  vehicleModel: string;
  characterFallback: boolean;
  vehicleFallback: boolean;
  characterVatHeight: number;
  vehicleVatHeight: number;
}

export interface EntityModelInfoReport {
  characters: EntityModelInfo;
  vehicles: EntityModelInfo;
  characterLayers: Record<string, EntityModelInfo>;
  vehicleLayers: Record<string, EntityModelInfo>;
  weaponLayers: Record<string, EntityModelInfo>;
}

const DEFAULT_CHARACTER_CAPACITY = 512;
const DEFAULT_VEHICLE_CAPACITY = 128;

type LayerKind = 'character' | 'vehicle' | 'weapon';

interface ModelLayer {
  kind: LayerKind;
  id: string;
  key: string;
  mesh: THREE.InstancedMesh;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  model: BakedModel | null;
  fallback: boolean;
  fallbackReason: string | null;
  triangles: number;
  capacity: number;
  active: number;
}

function buildModelGeometry(baked: BakedModel, capacity: number): THREE.BufferGeometry {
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

function triangleCount(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) return Math.floor(index.count / 3);
  const position = geometry.getAttribute('position');
  return Math.floor((position?.count ?? 0) / 3);
}

function catalogHasPrefix(catalog: ModelCatalog, prefix: string): boolean {
  try {
    return catalog.keys().some((key) => key.startsWith(prefix));
  } catch {
    return false;
  }
}

/**
 * 数据驱动 VAT 实例化角色/载具/第三人称武器渲染：
 * - 角色按兵种使用 character:<class> 模型（5 层），载具按类型使用
 *   vehicle:<type> 模型（3 层），第三人称武器按 pending weaponId 使用
 *   weapon:<id> 模型（按需创建层）；几何/材质/VAT 全部来自 JSON manifest 产物，
 *   不硬编码网格；
 * - 每层单 InstancedMesh，实例属性含位置/朝向/动画状态/时间偏移；顶点着色器
 *   按皮肤权重/索引采样 VAT；
 * - 单个模型缺失/损坏时该层回退程序化占位几何；整个目录缺失时仍保留单批
 *   占位回退，不阻塞进入对局。
 */
export class EntitiesRenderer {
  readonly group = new THREE.Group();
  readonly characterCapacity: number;
  readonly vehicleCapacity: number;
  readonly weaponCapacity: number;
  readonly modelErrors: string[];
  private readonly catalog: ModelCatalog;
  private readonly thirdPersonWeapons: boolean;
  private readonly characterLayers = new Map<string, ModelLayer>();
  private readonly vehicleLayers = new Map<string, ModelLayer>();
  private readonly weaponLayers = new Map<string, ModelLayer>();
  private readonly legacyCharacterKey: string | null = null;
  private readonly legacyVehicleKey: string | null = null;
  private readonly legacyWeaponModel: BakedModel | null = null;
  private readonly hasInventoryCharacters: boolean;
  private readonly hasInventoryVehicles: boolean;
  private readonly hasInventoryWeapons: boolean;

  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly scale = new THREE.Vector3(1, 1, 1);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly xAxis = new THREE.Vector3(1, 0, 0);
  private readonly recoilQuat = new THREE.Quaternion();
  private readonly color = new THREE.Color();
  private characterAnimOverride: number | null = null;
  private readonly lastHealth = new Map<number, number>();
  private readonly hitUntil = new Map<number, number>();
  private activeCharacters = 0;
  private activeVehicles = 0;
  private activeWeapons = 0;

  constructor(options: EntitiesRendererOptions = {}) {
    this.characterCapacity = Math.max(1, options.characterCapacity ?? DEFAULT_CHARACTER_CAPACITY);
    this.vehicleCapacity = Math.max(1, options.vehicleCapacity ?? DEFAULT_VEHICLE_CAPACITY);
    this.weaponCapacity = Math.max(1, options.weaponCapacity ?? this.characterCapacity);
    const catalog = options.catalog ?? getDefaultModelCatalog();
    this.catalog = catalog;
    this.thirdPersonWeapons = options.thirdPersonWeapons ?? true;
    this.modelErrors = [...catalog.errors];

    this.hasInventoryCharacters = catalogHasPrefix(catalog, 'character:');
    this.hasInventoryVehicles = catalogHasPrefix(catalog, 'vehicle:');
    this.hasInventoryWeapons = catalogHasPrefix(catalog, 'weapon:');

    const forceLegacyCharacter = options.characterModel !== undefined;
    const forceLegacyVehicle = options.vehicleModel !== undefined;
    const useInventoryCharacters = this.hasInventoryCharacters && !forceLegacyCharacter;
    const useInventoryVehicles = this.hasInventoryVehicles && !forceLegacyVehicle;

    if (useInventoryCharacters) {
      for (const classId of CHARACTER_CLASS_IDS) {
        const model = resolveCatalogModel(catalog, `character:${classId}`);
        this.characterLayers.set(
          classId,
          this.createLayer('character', classId, `character:${classId}`, model, this.characterCapacity),
        );
      }
    } else {
      const explicit = options.characterModel;
      const model = explicit !== undefined ? explicit : resolveCatalogModel(catalog, 'character');
      const layer = this.createLayer('character', 'generic', 'character', model, this.characterCapacity);
      this.characterLayers.set('generic', layer);
      this.legacyCharacterKey = 'generic';
    }

    if (useInventoryVehicles) {
      for (const type of VEHICLE_TYPE_IDS) {
        const model = resolveCatalogModel(catalog, `vehicle:${type}`);
        this.vehicleLayers.set(
          type,
          this.createLayer('vehicle', type, `vehicle:${type}`, model, this.vehicleCapacity),
        );
      }
    } else {
      const explicit = options.vehicleModel;
      const model = explicit !== undefined ? explicit : resolveCatalogModel(catalog, 'vehicle');
      const layer = this.createLayer('vehicle', 'generic', 'vehicle', model, this.vehicleCapacity);
      this.vehicleLayers.set('generic', layer);
      this.legacyVehicleKey = 'generic';
    }

    this.legacyWeaponModel = resolveCatalogModel(catalog, 'weapon');

    for (const layer of [...this.characterLayers.values(), ...this.vehicleLayers.values()]) {
      this.group.add(layer.mesh);
    }
  }

  private createLayer(
    kind: LayerKind,
    id: string,
    key: string,
    baked: BakedModel | null,
    capacity: number,
  ): ModelLayer {
    const fallbackFactory =
      kind === 'character'
        ? buildCharacterGeometry
        : kind === 'vehicle'
          ? buildVehicleGeometry
          : buildWeaponPlaceholderGeometry;
    let geometry: THREE.BufferGeometry;
    let material: THREE.Material;
    let fallback = false;
    let fallbackReason: string | null = null;
    if (baked) {
      try {
        geometry = buildModelGeometry(baked, capacity);
        material = createVatMaterial(baked);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fallback = true;
        fallbackReason = `failed to build model ${baked.name}: ${message}`;
        geometry = buildFallbackGeometry(fallbackFactory, capacity);
        material = this.createFallbackMaterial(kind);
      }
    } else {
      fallback = true;
      fallbackReason = `${kind} model missing`;
      geometry = buildFallbackGeometry(fallbackFactory, capacity);
      material = this.createFallbackMaterial(kind);
    }
    if (fallbackReason) this.modelErrors.push(`${key}: ${fallbackReason}`);

    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.name = `entities:${kind}:${id}`;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.count = 0;
    mesh.visible = false;
    mesh.userData = {
      kind: `${kind}s`,
      modelId: id,
      model: baked?.name ?? 'procedural_fallback',
      fallback,
    };
    for (let i = 0; i < capacity; i += 1) {
      mesh.setColorAt(i, this.color.setHex(TEAM_COLOR_NEUTRAL));
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    return {
      kind,
      id,
      key,
      mesh,
      geometry,
      material,
      model: baked,
      fallback,
      fallbackReason,
      triangles: triangleCount(geometry),
      capacity,
      active: 0,
    };
  }

  private createFallbackMaterial(kind: LayerKind): THREE.MeshStandardMaterial {
    if (kind === 'character') {
      return new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.05 });
    }
    if (kind === 'vehicle') {
      return new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.25 });
    }
    return new THREE.MeshStandardMaterial({ color: 0x2f343b, roughness: 0.55, metalness: 0.45 });
  }

  private weaponLayerFor(weaponId: WeaponId): ModelLayer {
    if (!this.hasInventoryWeapons) {
      const existing = this.weaponLayers.get('generic');
      if (existing) return existing;
      const layer = this.createLayer(
        'weapon',
        'generic',
        'weapon',
        this.legacyWeaponModel,
        this.weaponCapacity,
      );
      this.weaponLayers.set('generic', layer);
      this.group.add(layer.mesh);
      return layer;
    }
    const existing = this.weaponLayers.get(weaponId);
    if (existing) return existing;
    const model = resolveCatalogModel(this.catalog, `weapon:${weaponId}`);
    const layer = this.createLayer(
      'weapon',
      weaponId,
      `weapon:${weaponId}`,
      model,
      this.weaponCapacity,
    );
    this.weaponLayers.set(weaponId, layer);
    this.group.add(layer.mesh);
    return layer;
  }

  private characterLayerFor(classId: CharacterClassId): ModelLayer {
    if (this.legacyCharacterKey) {
      return this.characterLayers.get(this.legacyCharacterKey) as ModelLayer;
    }
    return (
      this.characterLayers.get(classId) ??
      (this.characterLayers.values().next().value as ModelLayer)
    );
  }

  private vehicleLayerFor(vehicleType: VehicleTypeId): ModelLayer {
    if (this.legacyVehicleKey) {
      return this.vehicleLayers.get(this.legacyVehicleKey) as ModelLayer;
    }
    return (
      this.vehicleLayers.get(vehicleType) ??
      (this.vehicleLayers.values().next().value as ModelLayer)
    );
  }

  /** Debug/acceptance hook: force a character animation index for all remote entities (null restores state-driven mapping). */
  setCharacterAnimOverride(index: number | null): void {
    this.characterAnimOverride = index === null ? null : Math.max(0, Math.floor(index));
  }

  /** Primary character layer (assault/first class or legacy generic). */
  get characterMesh(): THREE.InstancedMesh {
    return (this.characterLayers.values().next().value as ModelLayer).mesh;
  }

  get vehicleMesh(): THREE.InstancedMesh {
    return (this.vehicleLayers.values().next().value as ModelLayer).mesh;
  }

  get characterGeometry(): THREE.BufferGeometry {
    return (this.characterLayers.values().next().value as ModelLayer).geometry;
  }

  get vehicleGeometry(): THREE.BufferGeometry {
    return (this.vehicleLayers.values().next().value as ModelLayer).geometry;
  }

  get characterMaterial(): THREE.Material {
    return (this.characterLayers.values().next().value as ModelLayer).material;
  }

  get vehicleMaterial(): THREE.Material {
    return (this.vehicleLayers.values().next().value as ModelLayer).material;
  }

  get characterModel(): BakedModel | null {
    return (this.characterLayers.values().next().value as ModelLayer).model;
  }

  get vehicleModel(): BakedModel | null {
    return (this.vehicleLayers.values().next().value as ModelLayer).model;
  }

  get characterFallback(): boolean {
    return (this.characterLayers.values().next().value as ModelLayer).fallback;
  }

  get vehicleFallback(): boolean {
    return (this.vehicleLayers.values().next().value as ModelLayer).fallback;
  }

  setShadows(enabled: boolean): void {
    for (const layer of this.allLayers()) layer.mesh.castShadow = enabled;
  }

  private allLayers(): ModelLayer[] {
    return [
      ...this.characterLayers.values(),
      ...this.vehicleLayers.values(),
      ...this.weaponLayers.values(),
    ];
  }

  private resetLayers(): void {
    for (const layer of this.allLayers()) {
      layer.active = 0;
      layer.mesh.count = 0;
      layer.mesh.visible = false;
    }
  }

  /**
   * 用插值后的实体列表更新实例矩阵、颜色与 VAT 动画属性。
   * hideLocalId 用于第一人称隐藏自己的第三人称角色与武器。
   */
  update(
    entities: RenderEntity[],
    options: { hideLocalId?: number | null; elapsedSeconds?: number } = {},
  ): void {
    const hideLocalId = options.hideLocalId ?? null;
    const elapsedSeconds = options.elapsedSeconds ?? 0;
    this.resetLayers();
    const touched = new Set<ModelLayer>();

    for (const entity of entities) {
      if (entity.id === hideLocalId) continue;
      const isVehicle = (entity.anim & ENTITY_ANIM_VEHICLE) !== 0;
      if (isVehicle) {
        const layer = this.vehicleLayerFor(vehicleTypeForEntity(entity));
        if (layer.active >= layer.capacity) continue;
        this.writeInstance(layer, layer.active, entity, entity.pos, entity.yaw, layer.model);
        layer.active += 1;
        touched.add(layer);
      } else {
        const previousHealth = this.lastHealth.get(entity.id);
        if (previousHealth !== undefined && entity.health < previousHealth && elapsedSeconds > 0) {
          this.hitUntil.set(entity.id, elapsedSeconds + HIT_ANIM_SECONDS);
        }
        this.lastHealth.set(entity.id, entity.health);
        const layer = this.characterLayerFor(classIdForEntity(entity));
        if (layer.active >= layer.capacity) continue;
        this.writeInstance(
          layer,
          layer.active,
          entity,
          entity.pos,
          entity.yaw,
          layer.model,
          { elapsedSeconds },
        );
        layer.active += 1;
        touched.add(layer);
        const charAnim = this.resolvedCharacterAnim(layer.model, entity, elapsedSeconds);
        const incapacitated = this.isIncapacitated(entity);
        const weaponHidden =
          incapacitated ||
          charAnim === CHARACTER_ANIM_DOWNED ||
          charAnim === CHARACTER_ANIM_DEATH;
        if (this.thirdPersonWeapons && !weaponHidden) {
          const weaponLayer = this.weaponLayerFor(weaponIdForEntity(entity));
          if (weaponLayer.active < weaponLayer.capacity) {
            const forwardX = -Math.sin(entity.yaw);
            const forwardZ = -Math.cos(entity.yaw);
            const rightX = Math.cos(entity.yaw);
            const rightZ = -Math.sin(entity.yaw);
            const firing = charAnim === CHARACTER_ANIM_FIRE;
            const recoilBack = firing ? 0.035 : 0;
            // Held-rifle anchor aligns with the character's trigger/support
            // hands (built into the tactical model); recoil kicks back + up.
            const weaponPos = {
              x: entity.pos.x + rightX * 0.2 + forwardX * (0.1 - recoilBack),
              y: entity.pos.y + 1.2 + (firing ? 0.012 : 0),
              z: entity.pos.z + rightZ * 0.2 + forwardZ * (0.1 - recoilBack),
            };
            this.writeInstance(
              weaponLayer,
              weaponLayer.active,
              entity,
              weaponPos,
              entity.yaw,
              weaponLayer.model,
              { weaponRecoil: firing },
            );
            weaponLayer.active += 1;
            touched.add(weaponLayer);
          }
        }
      }
    }
    if (this.lastHealth.size > 4096) this.lastHealth.clear();
    if (this.hitUntil.size > 4096) this.hitUntil.clear();

    let characters = 0;
    let vehicles = 0;
    let weapons = 0;
    for (const layer of touched) {
      const visible = layer.active > 0;
      layer.mesh.count = layer.active;
      layer.mesh.visible = visible;
      layer.mesh.instanceMatrix.needsUpdate = true;
      if (layer.mesh.instanceColor) layer.mesh.instanceColor.needsUpdate = true;
      const animAttr = getInstanceAnimAttribute(layer.geometry);
      if (animAttr) animAttr.needsUpdate = true;
      const timeAttr = getInstanceTimeAttribute(layer.geometry);
      if (timeAttr) timeAttr.needsUpdate = true;
      setVatMaterialTime(layer.material, elapsedSeconds);
      if (layer.kind === 'character') characters += layer.active;
      else if (layer.kind === 'vehicle') vehicles += layer.active;
      else weapons += layer.active;
    }
    this.activeCharacters = characters;
    this.activeVehicles = vehicles;
    this.activeWeapons = weapons;
  }

  private isIncapacitated(entity: RenderEntity): boolean {
    return (
      (entity.flags & (ENTITY_FLAG_DEAD | ENTITY_FLAG_DOWNED)) !== 0 ||
      entity.health <= 0
    );
  }

  private resolvedCharacterAnim(
    model: BakedModel | null,
    entity: RenderEntity,
    elapsedSeconds: number,
  ): number {
    if (!model || model.type !== 'character') {
      return model ? resolveAnimationIndex(model, { anim: entity.anim, speed: 0 }) : 0;
    }
    const count = model.animations.length;
    if (count <= 0) return 0;
    if (this.characterAnimOverride !== null) {
      return Math.min(this.characterAnimOverride, count - 1);
    }
    const byName = (name: string, fallback: number): number => {
      const idx = findAnimationIndex(model, name);
      return idx >= 0 ? idx : Math.min(fallback, count - 1);
    };
    if ((entity.flags & ENTITY_FLAG_DOWNED) !== 0) return byName('downed', CHARACTER_ANIM_DOWNED);
    if ((entity.flags & ENTITY_FLAG_DEAD) !== 0 || entity.health <= 0) {
      return byName('death', count - 1);
    }
    const bits = entity.anim & 0x7f;
    if (bits > 0) return resolveAnimationIndex(model, { anim: entity.anim, speed: 0 });
    const hitUntil = this.hitUntil.get(entity.id);
    if (hitUntil !== undefined && elapsedSeconds < hitUntil) {
      return byName('hit', CHARACTER_ANIM_HIT);
    }
    const speed = Math.hypot(entity.vel.x, entity.vel.z);
    if (speed > 0.1) return byName('run', CHARACTER_ANIM_RUN);
    return byName('idle', CHARACTER_ANIM_IDLE);
  }

  private writeInstance(
    layer: ModelLayer,
    index: number,
    entity: RenderEntity,
    position: { x: number; y: number; z: number },
    yaw: number,
    model: BakedModel | null,
    options: { elapsedSeconds?: number; weaponRecoil?: boolean } = {},
  ): void {
    this.position.set(position.x, position.y, position.z);
    // 协议 yaw=0 朝 -Z；几何正面沿 -Z 构建，直接使用 yaw。载具额外应用
    // 飞行姿态（pitch 为低头正角，roll 为倾斜角）。
    if (layer.kind === 'vehicle') {
      this.euler.set(-(entity.pitch ?? 0), yaw, entity.roll ?? 0, 'YXZ');
      this.quaternion.setFromEuler(this.euler);
    } else {
      this.quaternion.setFromAxisAngle(this.up, yaw);
      if (options.weaponRecoil) {
        this.recoilQuat.setFromAxisAngle(this.xAxis, 0.07);
        this.quaternion.multiply(this.recoilQuat);
      }
    }
    this.scale.setScalar(1);
    this.matrix.compose(this.position, this.quaternion, this.scale);
    layer.mesh.setMatrixAt(index, this.matrix);
    const color =
      entity.team === 1 ? TEAM_COLOR_BLUE : entity.team === 2 ? TEAM_COLOR_RED : TEAM_COLOR_NEUTRAL;
    layer.mesh.setColorAt(index, this.color.setHex(color));

    const animAttr = getInstanceAnimAttribute(layer.mesh.geometry);
    const timeAttr = getInstanceTimeAttribute(layer.mesh.geometry);
    if (animAttr) {
      const speed = Math.hypot(entity.vel.x, entity.vel.z);
      const animIndex =
        layer.kind === 'character'
          ? this.resolvedCharacterAnim(model, entity, options.elapsedSeconds ?? 0)
          : model
            ? resolveAnimationIndex(model, { anim: entity.anim, speed })
            : 0;
      animAttr.setX(index, animIndex);
    }
    if (timeAttr) {
      timeAttr.setX(index, model ? instanceTimeOffset(entity.id) : 0);
    }
  }

  getModelInfo(): EntityModelInfoReport {
    const describe = (layer: ModelLayer): EntityModelInfo => ({
      name: layer.model?.name ?? 'procedural_fallback',
      fallback: layer.fallback,
      vatHeight: layer.model?.vat.height ?? 0,
      animations: layer.model?.animations.map((animation) => animation.name) ?? [],
    });
    const primaryCharacter = this.characterLayers.values().next().value as ModelLayer;
    const primaryVehicle = this.vehicleLayers.values().next().value as ModelLayer;
    const characterLayers: Record<string, EntityModelInfo> = {};
    for (const [id, layer] of this.characterLayers) characterLayers[id] = describe(layer);
    const vehicleLayers: Record<string, EntityModelInfo> = {};
    for (const [id, layer] of this.vehicleLayers) vehicleLayers[id] = describe(layer);
    const weaponLayers: Record<string, EntityModelInfo> = {};
    for (const [id, layer] of this.weaponLayers) weaponLayers[id] = describe(layer);
    return {
      characters: describe(primaryCharacter),
      vehicles: describe(primaryVehicle),
      characterLayers,
      vehicleLayers,
      weaponLayers,
    };
  }

  getStats(): EntitiesRenderStats {
    const activeCharacterLayers = [...this.characterLayers.values()].filter((l) => l.active > 0);
    const activeVehicleLayers = [...this.vehicleLayers.values()].filter((l) => l.active > 0);
    const activeWeaponLayers = [...this.weaponLayers.values()].filter((l) => l.active > 0);
    const characterTriangles = activeCharacterLayers.reduce((sum, l) => sum + l.active * l.triangles, 0);
    const vehicleTriangles = activeVehicleLayers.reduce((sum, l) => sum + l.active * l.triangles, 0);
    const weaponTriangles = activeWeaponLayers.reduce((sum, l) => sum + l.active * l.triangles, 0);
    const primaryCharacter = this.characterLayers.values().next().value as ModelLayer;
    const primaryVehicle = this.vehicleLayers.values().next().value as ModelLayer;
    return {
      characterBatches: activeCharacterLayers.length,
      vehicleBatches: activeVehicleLayers.length,
      weaponBatches: activeWeaponLayers.length,
      characters: this.activeCharacters,
      vehicles: this.activeVehicles,
      weapons: this.activeWeapons,
      drawCalls:
        activeCharacterLayers.length + activeVehicleLayers.length + activeWeaponLayers.length,
      triangles: characterTriangles + vehicleTriangles + weaponTriangles,
      capacity: {
        characters: this.characterCapacity * this.characterLayers.size,
        vehicles: this.vehicleCapacity * this.vehicleLayers.size,
        weapons: this.weaponCapacity * Math.max(1, this.weaponLayers.size),
      },
      characterModel: primaryCharacter.model?.name ?? 'procedural_fallback',
      vehicleModel: primaryVehicle.model?.name ?? 'procedural_fallback',
      characterFallback: primaryCharacter.fallback,
      vehicleFallback: primaryVehicle.fallback,
      characterVatHeight: primaryCharacter.model?.vat.height ?? 0,
      vehicleVatHeight: primaryVehicle.model?.vat.height ?? 0,
    };
  }

  /** 所有实例化层（角色/载具/已创建的第三人称武器）。 */
  getRenderables(): THREE.InstancedMesh[] {
    return this.allLayers().map((layer) => layer.mesh);
  }

  /** 当前已创建图层（调试/测试）。 */
  getLayerInfo(): Array<{
    kind: LayerKind;
    id: string;
    key: string;
    model: string;
    fallback: boolean;
    triangles: number;
    active: number;
  }> {
    return this.allLayers().map((layer) => ({
      kind: layer.kind,
      id: layer.id,
      key: layer.key,
      model: layer.model?.name ?? 'procedural_fallback',
      fallback: layer.fallback,
      triangles: layer.triangles,
      active: layer.active,
    }));
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const layer of this.allLayers()) {
      layer.geometry.dispose();
      disposeMaterial(layer.material);
      layer.mesh.dispose();
    }
    this.characterLayers.clear();
    this.vehicleLayers.clear();
    this.weaponLayers.clear();
  }
}
