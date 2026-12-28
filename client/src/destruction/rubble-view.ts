import * as THREE from 'three';
import type { RubbleBoxState } from '../protocol';

export const RUBBLE_BOX_TRIANGLES = 12;

/**
 * 废墟盒可视化：使用单个 InstancedMesh（单位盒 + 简化瓦砾材质）逐盒缩放，
 * 每个实例矩阵严格对应服务端协议废墟盒的 [min,max]（位置=盒中心，缩放=尺寸）。
 * 视觉几何与同源碰撞盒数值一致，无额外偏移。容量固定，运行时零几何分配。
 */
export class RubbleRenderer {
  readonly capacity: number;
  readonly mesh: THREE.InstancedMesh;
  readonly geometry: THREE.BoxGeometry;
  readonly material: THREE.MeshStandardMaterial;
  private boxes: RubbleBoxState[] = [];
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPosition = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpQuaternion = new THREE.Quaternion();

  constructor(capacity = 256) {
    const cap = Math.floor(capacity);
    if (!Number.isFinite(cap) || cap < 1) {
      throw new Error(`RubbleRenderer capacity must be >= 1, got ${String(capacity)}`);
    }
    this.capacity = cap;
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshStandardMaterial({
      name: 'rubble',
      color: 0x7a7266,
      roughness: 1,
      metalness: 0,
      transparent: true,
      opacity: 0.88,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.name = 'destruction:rubble';
    this.mesh.userData = { kind: 'destruction-rubble' };
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.tmpMatrix.makeScale(0, 0, 0);
    for (let i = 0; i < this.capacity; i += 1) {
      this.mesh.setMatrixAt(i, this.tmpMatrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** 用协议废墟盒全量替换（服务端关键帧/本地推导）。 */
  setBoxes(boxes: readonly RubbleBoxState[]): void {
    const count = Math.min(boxes.length, this.capacity);
    this.boxes = boxes.slice(0, count).map((b) => ({ ...b }));
    for (let i = 0; i < count; i += 1) {
      const b = boxes[i];
      const dx = b.maxX - b.minX;
      const dy = b.maxY - b.minY;
      const dz = b.maxZ - b.minZ;
      this.tmpPosition.set((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
      this.tmpScale.set(dx, dy, dz);
      this.tmpMatrix.compose(this.tmpPosition, this.tmpQuaternion, this.tmpScale);
      this.mesh.setMatrixAt(i, this.tmpMatrix);
    }
    this.mesh.count = count;
    this.mesh.visible = count > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  getBoxes(): RubbleBoxState[] {
    return this.boxes.map((b) => ({ ...b }));
  }

  /** 由实际写入的实例矩阵反推世界 AABB（测试断言视觉几何=协议数据）。 */
  getRenderedBounds(index: number): { id: string; instanceId: string; min: [number, number, number]; max: [number, number, number] } | null {
    if (index < 0 || index >= this.mesh.count) return null;
    this.mesh.getMatrixAt(index, this.tmpMatrix);
    const scale = new THREE.Vector3();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    this.tmpMatrix.decompose(position, quaternion, scale);
    const halfX = Math.abs(scale.x) / 2;
    const halfY = Math.abs(scale.y) / 2;
    const halfZ = Math.abs(scale.z) / 2;
    const meta = this.boxes[index];
    return {
      id: meta?.id ?? '',
      instanceId: meta?.instanceId ?? '',
      min: [position.x - halfX, position.y - halfY, position.z - halfZ],
      max: [position.x + halfX, position.y + halfY, position.z + halfZ],
    };
  }

  getDrawCalls(): number {
    return this.mesh.count > 0 ? 1 : 0;
  }

  getTriangles(): number {
    return this.mesh.count * RUBBLE_BOX_TRIANGLES;
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
