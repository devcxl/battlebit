import * as THREE from 'three';

export interface ParticlePoolStats {
  capacity: number;
  active: number;
  peakActive: number;
  allocated: number;
  reused: number;
  spawned: number;
  /** 构造后新增的槽位/几何/材质对象数量（应保持 0）。 */
  runtimeObjectAllocations: number;
  stress: boolean;
  lifetimeSeconds: number;
  gravity: number;
}

export interface ParticlePoolOptions {
  capacity?: number;
  lifetimeSeconds?: number;
  gravity?: number;
  mesh?: THREE.InstancedMesh;
  groundHeight?: (x: number, z: number) => number;
}

export const PARTICLE_UNIT_TRIANGLES = 12;

interface ParticleSlot {
  allocated: boolean;
  active: boolean;
  age: number;
  lifetime: number;
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  colorR: number;
  colorG: number;
  colorB: number;
}

function hashUnit(seed: number, salt: number): number {
  let h = (seed * 0x9e3779b1 + salt * 0x85ebca6b) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * 固定容量粒子对象池（单个 InstancedMesh，1 次 draw call）。
 *
 * - 构造时一次性分配槽位、单位盒几何、材质与实例缓冲；
 * - 运行时仅复用槽位并原地写入实例矩阵/颜色，不创建几何/材质/槽位对象；
 * - 纯本地表现，不参与碰撞/服务端逻辑；
 * - `setStress(true)` 持续维持满容量粒子，用于压力基准（破坏/粒子联合负载）。
 */
export class ParticlePool {
  readonly capacity: number;
  readonly lifetimeSeconds: number;
  readonly gravity: number;
  readonly mesh: THREE.InstancedMesh;
  readonly geometry: THREE.BoxGeometry;
  readonly material: THREE.MeshStandardMaterial;

  private readonly slots: ParticleSlot[];
  private readonly groundHeight?: (x: number, z: number) => number;
  private cursor = 0;
  private activeCount = 0;
  private peakActive = 0;
  private allocatedCount = 0;
  private reusedCount = 0;
  private spawnedCount = 0;
  private serialCounter = 0;
  private runtimeObjectAllocations = 0;
  private stress = false;
  private stressCount = 0;
  private stressOriginX = 0;
  private stressOriginY = 2;
  private stressOriginZ = 0;

  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPosition = new THREE.Vector3();
  private readonly tmpQuaternion = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor(options: ParticlePoolOptions = {}) {
    const capacity = Math.floor(options.capacity ?? 512);
    if (!Number.isFinite(capacity) || capacity < 1) {
      throw new Error(`ParticlePool capacity must be >= 1, got ${String(options.capacity)}`);
    }
    this.capacity = capacity;
    this.lifetimeSeconds = Math.max(0.05, options.lifetimeSeconds ?? 1.1);
    this.gravity = options.gravity ?? 3.5;
    this.groundHeight = options.groundHeight;

    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshStandardMaterial({
      name: 'particles',
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0,
      vertexColors: false,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.name = 'effects:particles';
    this.mesh.userData = { kind: 'particle-pool', poolCapacity: this.capacity };
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    for (let i = 0; i < this.capacity; i += 1) {
      this.mesh.setColorAt(i, this.tmpColor.setRGB(1, 1, 1));
      this.mesh.setMatrixAt(i, this.tmpMatrix.makeScale(0, 0, 0));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.instanceMatrix.needsUpdate = true;

    this.slots = new Array<ParticleSlot>(this.capacity);
    for (let i = 0; i < this.capacity; i += 1) {
      this.slots[i] = {
        allocated: false,
        active: false,
        age: 0,
        lifetime: this.lifetimeSeconds,
        posX: 0,
        posY: 0,
        posZ: 0,
        velX: 0,
        velY: 0,
        velZ: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        colorR: 1,
        colorG: 1,
        colorB: 1,
      };
    }
  }

  private acquireSlot(): ParticleSlot {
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

  /** 在原点附近喷射一批粒子（确定性 seed，无每帧/每粒子对象分配）。 */
  burst(
    count: number,
    origin: { x: number; y: number; z: number },
    options: {
      spread?: number;
      speed?: number;
      size?: number;
      seed?: number;
      color?: { r: number; g: number; b: number };
    } = {},
  ): number {
    const n = Math.max(0, Math.floor(count));
    const spread = options.spread ?? 1.5;
    const speed = options.speed ?? 3;
    const size = options.size ?? 0.12;
    const seedBase = options.seed ?? this.serialCounter + 1;
    const cr = options.color?.r ?? 0.72;
    const cg = options.color?.g ?? 0.68;
    const cb = options.color?.b ?? 0.6;
    let spawned = 0;
    for (let i = 0; i < n; i += 1) {
      const slot = this.acquireSlot();
      const seed = seedBase + i * 17;
      this.serialCounter += 1;
      slot.active = true;
      slot.age = 0;
      slot.lifetime = this.lifetimeSeconds * (0.7 + hashUnit(seed, 1) * 0.6);
      slot.posX = origin.x + (hashUnit(seed, 2) - 0.5) * spread;
      slot.posY = origin.y + (hashUnit(seed, 3) - 0.5) * spread * 0.5;
      slot.posZ = origin.z + (hashUnit(seed, 4) - 0.5) * spread;
      slot.velX = (hashUnit(seed, 5) - 0.5) * speed * 2;
      slot.velY = hashUnit(seed, 6) * speed + 0.5;
      slot.velZ = (hashUnit(seed, 7) - 0.5) * speed * 2;
      slot.scaleX = size * (0.6 + hashUnit(seed, 8) * 0.8);
      slot.scaleY = size * (0.6 + hashUnit(seed, 9) * 0.8);
      slot.scaleZ = size * (0.6 + hashUnit(seed, 10) * 0.8);
      slot.colorR = cr;
      slot.colorG = cg;
      slot.colorB = cb;
      spawned += 1;
    }
    if (spawned > 0) {
      this.activeCount += spawned;
      if (this.activeCount > this.capacity) this.activeCount = this.capacity;
      if (this.activeCount > this.peakActive) this.peakActive = this.activeCount;
      this.spawnedCount += spawned;
    }
    return spawned;
  }

  /** 压力基准：持续维持指定数量活跃粒子（确定性循环，不新增对象）。 */
  setStress(enabled: boolean, options: { origin?: { x: number; y: number; z: number }; count?: number } = {}): void {
    this.stress = enabled;
    const count = Math.max(1, Math.min(this.capacity, Math.floor(options.count ?? this.capacity)));
    this.stressCount = count;
    const origin = options.origin ?? { x: 0, y: 2, z: 0 };
    this.stressOriginX = origin.x;
    this.stressOriginY = origin.y;
    this.stressOriginZ = origin.z;
    if (!enabled) {
      // 关闭压力后让现有粒子自然衰减，不立即清空。
      this.stressCount = 0;
    }
  }

  get isStress(): boolean {
    return this.stress;
  }

  update(dt: number): void {
    if (dt > 0 && this.activeCount > 0) {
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
        if (this.groundHeight) {
          const ground = this.groundHeight(slot.posX, slot.posZ);
          if (slot.posY < ground) {
            slot.posY = ground;
            slot.velY = 0;
            slot.velX *= 0.55;
            slot.velZ *= 0.55;
          }
        }
      }
      let count = 0;
      for (let i = 0; i < this.capacity; i += 1) {
        if (this.slots[i].active) count += 1;
      }
      this.activeCount = count;
    }
    if (this.stress && this.activeCount < this.stressCount && dt > 0) {
      const missing = this.stressCount - this.activeCount;
      this.burst(missing, {
        x: this.stressOriginX,
        y: this.stressOriginY,
        z: this.stressOriginZ,
      }, { spread: 20, speed: 1.5, size: 0.16, seed: this.serialCounter + 1 });
    }
    if (this.activeCount === 0) {
      if (this.mesh.visible) {
        this.mesh.visible = false;
        this.mesh.count = 0;
      }
      return;
    }
    let writeIndex = 0;
    for (let i = 0; i < this.capacity; i += 1) {
      const slot = this.slots[i];
      if (!slot.active) continue;
      const fade = Math.min(1, (slot.lifetime - slot.age) / (slot.lifetime * 0.3));
      const scale = Math.max(0.0001, fade);
      this.tmpPosition.set(slot.posX, slot.posY, slot.posZ);
      this.tmpScale.set(slot.scaleX * scale, slot.scaleY * scale, slot.scaleZ * scale);
      this.tmpMatrix.compose(this.tmpPosition, this.tmpQuaternion, this.tmpScale);
      this.mesh.setMatrixAt(writeIndex, this.tmpMatrix);
      this.tmpColor.setRGB(slot.colorR, slot.colorG, slot.colorB);
      this.mesh.setColorAt(writeIndex, this.tmpColor);
      writeIndex += 1;
    }
    this.activeCount = writeIndex;
    this.mesh.count = writeIndex;
    this.mesh.visible = writeIndex > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  clear(): void {
    for (let i = 0; i < this.capacity; i += 1) {
      this.slots[i].active = false;
      this.slots[i].age = 0;
    }
    this.cursor = 0;
    this.activeCount = 0;
    this.stress = false;
    this.stressCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  getStats(): ParticlePoolStats {
    return {
      capacity: this.capacity,
      active: this.activeCount,
      peakActive: this.peakActive,
      allocated: this.allocatedCount,
      reused: this.reusedCount,
      spawned: this.spawnedCount,
      runtimeObjectAllocations: this.runtimeObjectAllocations,
      stress: this.stress,
      lifetimeSeconds: this.lifetimeSeconds,
      gravity: this.gravity,
    };
  }

  getActiveTriangleCount(): number {
    return this.activeCount * PARTICLE_UNIT_TRIANGLES;
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
