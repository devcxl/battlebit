import * as THREE from 'three';
import { MATERIAL_PALETTE } from '../render/material-batching';
import type { Box3Tuple, Vec3Tuple } from '../render/world-package';
import type { DestructionPartMeta } from './map-data';

export interface DebrisSlot {
  allocated: boolean;
  active: boolean;
  age: number;
  lifetime: number;
  serial: number;
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  rotVelX: number;
  rotVelY: number;
  rotVelZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  colorR: number;
  colorG: number;
  colorB: number;
}

export interface DebrisPoolStats {
  capacity: number;
  active: number;
  peakActive: number;
  allocated: number;
  reused: number;
  spawned: number;
  /** 构造后新增的槽位/几何/材质对象数量（应保持 0）。 */
  runtimeObjectAllocations: number;
  lifetimeSeconds: number;
  gravity: number;
}

export interface DebrisPoolOptions {
  capacity?: number;
  lifetimeSeconds?: number;
  gravity?: number;
  groundHeight?: (x: number, z: number) => number;
  mesh?: THREE.InstancedMesh;
}

export const DEBRIS_UNIT_TRIANGLES = 12;

function hashUnit(seed: number, salt: number): number {
  let h = (seed * 0x9e3779b1 + salt * 0x85ebca6b) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function transformPoint(
  position: Vec3Tuple,
  yawDeg: number,
  x: number,
  y: number,
  z: number,
): Vec3Tuple {
  if (!yawDeg) {
    return [position[0] + x, position[1] + y, position[2] + z];
  }
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [x * c - z * s + position[0], y + position[1], x * s + z * c + position[2]];
}

function materialColor(material: string): [number, number, number] {
  const entry = MATERIAL_PALETTE[material] ?? MATERIAL_PALETTE.default;
  const color = new THREE.Color(entry.color);
  return [color.r, color.g, color.b];
}

/**
 * 固定容量碎块对象池（单个 InstancedMesh，1 次 draw call）。
 *
 * - 构造时一次性分配全部槽位对象、单位盒几何与材质；
 * - 运行时仅复用槽位并原地写入实例矩阵/颜色，不创建几何/材质/槽位对象；
 * - 纯本地表现：不接受碰撞体引用，不参与任何碰撞/物理查询；
 * - 固定生命周期后自动隐藏，溢出时按环形顺序复用最旧槽位。
 */
export class DebrisPool {
  readonly capacity: number;
  readonly lifetimeSeconds: number;
  readonly gravity: number;
  readonly mesh: THREE.InstancedMesh;
  readonly geometry: THREE.BoxGeometry;
  readonly material: THREE.MeshStandardMaterial;

  private readonly slots: DebrisSlot[];
  private readonly includeColor: boolean;
  private readonly groundHeight?: (x: number, z: number) => number;
  private cursor = 0;
  private activeCount = 0;
  private peakActive = 0;
  private allocatedCount = 0;
  private reusedCount = 0;
  private spawnedCount = 0;
  private serialCounter = 0;
  private runtimeObjectAllocations = 0;

  // 复用临时对象，update 过程零分配。
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPosition = new THREE.Vector3();
  private readonly tmpQuaternion = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpColor = new THREE.Color();

  constructor(options: DebrisPoolOptions = {}) {
    const capacity = Math.floor(options.capacity ?? 256);
    if (!Number.isFinite(capacity) || capacity < 1) {
      throw new Error(`DebrisPool capacity must be >= 1, got ${String(options.capacity)}`);
    }
    this.capacity = capacity;
    this.lifetimeSeconds = Math.max(0.05, options.lifetimeSeconds ?? 1.4);
    this.gravity = options.gravity ?? 9.8;
    this.groundHeight = options.groundHeight;

    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshStandardMaterial({
      name: 'debris',
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0,
      vertexColors: false,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.name = 'destruction:debris';
    this.mesh.userData = { kind: 'destruction-debris', poolCapacity: this.capacity };
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.includeColor = true;
    // 预先创建 instanceColor 缓冲，避免首次 spawn 时分配。
    for (let i = 0; i < this.capacity; i += 1) {
      this.mesh.setColorAt(i, this.tmpColor.setRGB(1, 1, 1));
      this.mesh.setMatrixAt(i, this.tmpMatrix.makeScale(0, 0, 0));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.instanceMatrix.needsUpdate = true;

    this.slots = new Array<DebrisSlot>(this.capacity);
    for (let i = 0; i < this.capacity; i += 1) {
      this.slots[i] = {
        allocated: false,
        active: false,
        age: 0,
        lifetime: this.lifetimeSeconds,
        serial: 0,
        posX: 0,
        posY: 0,
        posZ: 0,
        velX: 0,
        velY: 0,
        velZ: 0,
        rotX: 0,
        rotY: 0,
        rotZ: 0,
        rotVelX: 0,
        rotVelY: 0,
        rotVelZ: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        colorR: 1,
        colorG: 1,
        colorB: 1,
      };
    }
  }

  private acquireSlot(): DebrisSlot {
    // 优先找未分配/未激活槽位，避免覆盖仍在飞的碎块；满池后环形复用。
    for (let i = 0; i < this.capacity; i += 1) {
      const idx = (this.cursor + i) % this.capacity;
      const slot = this.slots[idx];
      if (!slot.active) {
        this.cursor = (idx + 1) % this.capacity;
        if (!slot.allocated) {
          slot.allocated = true;
          this.allocatedCount += 1;
        } else {
          this.reusedCount += 1;
        }
        return slot;
      }
    }
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.capacity;
    this.reusedCount += 1;
    return slot;
  }

  spawnBox(
    worldBox: { min: Vec3Tuple; max: Vec3Tuple },
    material: string,
    seed: number,
    origin?: Vec3Tuple,
  ): void {
    const slot = this.acquireSlot();
    const dx = Math.abs(worldBox.max[0] - worldBox.min[0]);
    const dy = Math.abs(worldBox.max[1] - worldBox.min[1]);
    const dz = Math.abs(worldBox.max[2] - worldBox.min[2]);
    const cx = (worldBox.min[0] + worldBox.max[0]) / 2;
    const cy = (worldBox.min[1] + worldBox.max[1]) / 2;
    const cz = (worldBox.min[2] + worldBox.max[2]) / 2;
    const [r, g, b] = materialColor(material);
    this.serialCounter += 1;
    const ox = origin ? origin[0] : cx;
    const oz = origin ? origin[2] : cz;
    const outwardX = cx - ox + (hashUnit(seed, 1) - 0.5) * 1.2;
    const outwardZ = cz - oz + (hashUnit(seed, 2) - 0.5) * 1.2;
    slot.allocated = true;
    slot.active = true;
    slot.age = 0;
    slot.lifetime = this.lifetimeSeconds;
    slot.serial = this.serialCounter;
    slot.posX = cx;
    slot.posY = cy;
    slot.posZ = cz;
    slot.velX = outwardX * 1.6 + (hashUnit(seed, 3) - 0.5) * 2.2;
    slot.velY = 1.6 + hashUnit(seed, 4) * 2.6;
    slot.velZ = outwardZ * 1.6 + (hashUnit(seed, 5) - 0.5) * 2.2;
    slot.rotX = hashUnit(seed, 6) * Math.PI * 2;
    slot.rotY = hashUnit(seed, 7) * Math.PI * 2;
    slot.rotZ = hashUnit(seed, 8) * Math.PI * 2;
    slot.rotVelX = (hashUnit(seed, 9) - 0.5) * 6;
    slot.rotVelY = (hashUnit(seed, 10) - 0.5) * 6;
    slot.rotVelZ = (hashUnit(seed, 11) - 0.5) * 6;
    slot.scaleX = dx > 0 ? dx : 0.2;
    slot.scaleY = dy > 0 ? dy : 0.2;
    slot.scaleZ = dz > 0 ? dz : 0.2;
    slot.colorR = r;
    slot.colorG = g;
    slot.colorB = b;
    this.activeCount = this.countActive();
    if (this.activeCount > this.peakActive) this.peakActive = this.activeCount;
    this.spawnedCount += 1;
  }

  /**
   * 根据部件预破碎元数据生成碎块：有 debris[] 用局部盒，否则按部件 AABB
   * 均分为固定网格兜底（debrisShape 当前统一 box）。
   */
  spawnForPart(part: DestructionPartMeta, fallbackGrid = 6): number {
    const debris: Box3Tuple[] = part.debris ?? [];
    const origin: Vec3Tuple = [
      (part.min[0] + part.max[0]) / 2,
      (part.min[1] + part.max[1]) / 2,
      (part.min[2] + part.max[2]) / 2,
    ];
    let spawned = 0;
    if (debris.length > 0) {
      for (let i = 0; i < debris.length; i += 1) {
        const local = debris[i];
        const a = transformPoint(
          part.position,
          part.yawDeg,
          local.min[0],
          local.min[1],
          local.min[2],
        );
        const b = transformPoint(
          part.position,
          part.yawDeg,
          local.max[0],
          local.max[1],
          local.max[2],
        );
        const box = {
          min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])] as Vec3Tuple,
          max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])] as Vec3Tuple,
        };
        this.spawnBox(box, part.material, part.index * 31 + i, origin);
        spawned += 1;
      }
      return spawned;
    }
    // 兜底：将部件世界 AABB 切成 2×2×2（或指定数量近似）的碎块。
    const nx = 2;
    const ny = fallbackGrid >= 8 ? 2 : fallbackGrid >= 4 ? 2 : 1;
    const nz = 2;
    const sx = (part.max[0] - part.min[0]) / nx;
    const sy = (part.max[1] - part.min[1]) / ny;
    const sz = (part.max[2] - part.min[2]) / nz;
    let k = 0;
    for (let ix = 0; ix < nx; ix += 1) {
      for (let iy = 0; iy < ny; iy += 1) {
        for (let iz = 0; iz < nz; iz += 1) {
          if (k >= fallbackGrid) break;
          const min: Vec3Tuple = [
            part.min[0] + ix * sx,
            part.min[1] + iy * sy,
            part.min[2] + iz * sz,
          ];
          const max: Vec3Tuple = [min[0] + sx, min[1] + sy, min[2] + sz];
          this.spawnBox({ min, max }, part.material, part.index * 31 + k, origin);
          spawned += 1;
          k += 1;
        }
      }
    }
    return spawned;
  }

  update(dt: number): void {
    if (!(dt > 0) || this.activeCount === 0) {
      if (this.activeCount === 0 && this.mesh.visible) {
        this.mesh.visible = false;
        this.mesh.count = 0;
      }
      return;
    }
    let writeIndex = 0;
    for (let i = 0; i < this.capacity; i += 1) {
      const slot = this.slots[i];
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= slot.lifetime) {
        slot.active = false;
        continue;
      }
      slot.velY -= this.gravity * dt;
      slot.posX += slot.velX * dt;
      slot.posY += slot.velY * dt;
      slot.posZ += slot.velZ * dt;
      const halfY = slot.scaleY * 0.5;
      if (this.groundHeight) {
        const ground = this.groundHeight(slot.posX, slot.posZ) + halfY;
        if (slot.posY < ground) {
          slot.posY = ground;
          if (slot.velY < 0) slot.velY = -slot.velY * 0.25;
          slot.velX *= 0.65;
          slot.velZ *= 0.65;
        }
      }
      slot.rotX += slot.rotVelX * dt;
      slot.rotY += slot.rotVelY * dt;
      slot.rotZ += slot.rotVelZ * dt;
      const fade = Math.min(1, (slot.lifetime - slot.age) / (slot.lifetime * 0.25));
      const scale = Math.max(0.0001, fade);
      this.tmpPosition.set(slot.posX, slot.posY, slot.posZ);
      this.tmpEuler.set(slot.rotX, slot.rotY, slot.rotZ);
      this.tmpQuaternion.setFromEuler(this.tmpEuler);
      this.tmpScale.set(slot.scaleX * scale, slot.scaleY * scale, slot.scaleZ * scale);
      this.tmpMatrix.compose(this.tmpPosition, this.tmpQuaternion, this.tmpScale);
      this.mesh.setMatrixAt(writeIndex, this.tmpMatrix);
      if (this.includeColor) {
        this.tmpColor.setRGB(slot.colorR, slot.colorG, slot.colorB);
        this.mesh.setColorAt(writeIndex, this.tmpColor);
      }
      writeIndex += 1;
    }
    this.activeCount = writeIndex;
    this.mesh.count = writeIndex;
    this.mesh.visible = writeIndex > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.includeColor && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  private countActive(): number {
    let n = 0;
    for (let i = 0; i < this.capacity; i += 1) {
      if (this.slots[i].active) n += 1;
    }
    return n;
  }

  clear(): void {
    for (let i = 0; i < this.capacity; i += 1) {
      this.slots[i].active = false;
      this.slots[i].age = 0;
    }
    this.cursor = 0;
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  getStats(): DebrisPoolStats {
    return {
      capacity: this.capacity,
      active: this.activeCount,
      peakActive: this.peakActive,
      allocated: this.allocatedCount,
      reused: this.reusedCount,
      spawned: this.spawnedCount,
      runtimeObjectAllocations: this.runtimeObjectAllocations,
      lifetimeSeconds: this.lifetimeSeconds,
      gravity: this.gravity,
    };
  }

  /** 测试用：返回槽位对象引用（验证复用时不新建对象）。 */
  getSlot(index: number): DebrisSlot {
    return this.slots[index];
  }

  getActiveTriangleCount(): number {
    return this.activeCount * DEBRIS_UNIT_TRIANGLES;
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
