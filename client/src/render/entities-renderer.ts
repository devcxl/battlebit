import * as THREE from 'three';
import { mergeBoxGeometries } from './material-batching';
import type { RenderEntity } from './interpolation';

/** 占位实体 anim 字段位 7 标记载具（仅占位渲染约定）。 */
export const ENTITY_ANIM_VEHICLE = 0x80;

export const TEAM_COLOR_BLUE = 0x3b82f6;
export const TEAM_COLOR_RED = 0xef4444;
export const TEAM_COLOR_NEUTRAL = 0x9ca3af;

function buildCharacterGeometry(): THREE.BufferGeometry {
  // 低多边形人形占位：躯干 + 头 + 双腿（顶点数/三角形极低，单批实例化）。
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
}

export interface EntitiesRenderStats {
  characterBatches: number;
  vehicleBatches: number;
  characters: number;
  vehicles: number;
  drawCalls: number;
  triangles: number;
  capacity: { characters: number; vehicles: number };
}

const DEFAULT_CHARACTER_CAPACITY = 512;
const DEFAULT_VEHICLE_CAPACITY = 128;

/**
 * 占位角色/载具实例化渲染：角色单 InstancedMesh、载具单 InstancedMesh。
 * 实例矩阵只含位置/朝向，团队颜色通过 instanceColor 区分。
 */
export class EntitiesRenderer {
  readonly group = new THREE.Group();
  readonly characterMesh: THREE.InstancedMesh;
  readonly vehicleMesh: THREE.InstancedMesh;
  readonly characterGeometry: THREE.BufferGeometry;
  readonly vehicleGeometry: THREE.BufferGeometry;
  readonly characterMaterial: THREE.MeshStandardMaterial;
  readonly vehicleMaterial: THREE.MeshStandardMaterial;
  readonly characterCapacity: number;
  readonly vehicleCapacity: number;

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
    this.characterGeometry = buildCharacterGeometry();
    this.vehicleGeometry = buildVehicleGeometry();
    this.characterTriangles = triangleCount(this.characterGeometry);
    this.vehicleTriangles = triangleCount(this.vehicleGeometry);
    this.characterMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.75,
      metalness: 0.05,
    });
    this.vehicleMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.6,
      metalness: 0.25,
    });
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
    this.characterMesh.userData = { kind: 'characters' };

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
    this.vehicleMesh.userData = { kind: 'vehicles' };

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

  setShadows(enabled: boolean): void {
    this.characterMesh.castShadow = enabled;
    this.vehicleMesh.castShadow = enabled;
  }

  /**
   * 用插值后的实体列表更新实例矩阵与颜色。
   * hideLocalId 用于第一人称隐藏自己的第三人称占位。
   */
  update(
    entities: RenderEntity[],
    options: { hideLocalId?: number | null; elapsedSeconds?: number } = {},
  ): void {
    const hideLocalId = options.hideLocalId ?? null;
    let charIndex = 0;
    let vehicleIndex = 0;

    for (const entity of entities) {
      if (entity.id === hideLocalId) continue;
      const isVehicle = (entity.anim & ENTITY_ANIM_VEHICLE) !== 0;
      if (isVehicle) {
        if (vehicleIndex >= this.vehicleCapacity) continue;
        this.writeInstance(
          this.vehicleMesh,
          vehicleIndex,
          entity,
          isVehicle ? 1 : 1,
        );
        vehicleIndex += 1;
      } else {
        if (charIndex >= this.characterCapacity) continue;
        this.writeInstance(this.characterMesh, charIndex, entity, 1);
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
  }

  private writeInstance(
    mesh: THREE.InstancedMesh,
    index: number,
    entity: RenderEntity,
    scaleFactor: number,
  ): void {
    this.position.set(entity.pos.x, entity.pos.y, entity.pos.z);
    // 协议 yaw=0 朝 -Z；Three.js 绕 Y 旋转 yaw 后本地 +Z 方向为 (-sin, 0, -cos)?
    // 几何正面沿 -Z 构建（长轴视觉上无强方向性），直接使用 yaw。
    this.quaternion.setFromAxisAngle(this.up, entity.yaw);
    this.scale.setScalar(scaleFactor);
    this.matrix.compose(this.position, this.quaternion, this.scale);
    mesh.setMatrixAt(index, this.matrix);
    const color =
      entity.team === 1 ? TEAM_COLOR_BLUE : entity.team === 2 ? TEAM_COLOR_RED : TEAM_COLOR_NEUTRAL;
    mesh.setColorAt(index, this.color.setHex(color));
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
    };
  }

  getRenderables(): THREE.InstancedMesh[] {
    return [this.characterMesh, this.vehicleMesh];
  }

  dispose(): void {
    this.group.removeFromParent();
    this.characterGeometry.dispose();
    this.vehicleGeometry.dispose();
    this.characterMaterial.dispose();
    this.vehicleMaterial.dispose();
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
