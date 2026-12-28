import * as THREE from 'three';
import {
  EventKind,
  type AmmoKitStateData,
  type Event,
  type SpecialState,
} from '../protocol';

export interface SpecialActorPose {
  x: number;
  y: number;
  z: number;
  yaw?: number;
}

export interface SpecialViewUpdateContext {
  localId?: number;
  getActorPose?: (id: number) => SpecialActorPose | undefined;
}

export interface SpecialViewDebug {
  ammoKitMeshes: number;
  grappleRopes: number;
  shieldMeshes: number;
  swingEffects: number;
  shieldActive: boolean;
  grappleActive: boolean;
  lastSwingTool: string;
}

interface SwingEffect {
  line: THREE.Line;
  ttl: number;
  maxTtl: number;
}

/**
 * T25 special equipment presentation layer:
 * - data-driven ammo kit meshes driven by authoritative SpecialState;
 * - placeholder shield slabs for shield-active actors;
 * - grapple rope lines from actor to authoritative anchor;
 * - short-lived melee swing arcs from authoritative MeleeSwing events.
 */
export class SpecialView {
  readonly group: THREE.Group;
  private readonly scene: THREE.Object3D;
  private readonly boxGeometry: THREE.BoxGeometry;
  private readonly kitMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly ammoMeshes = new Map<number, THREE.Mesh>();
  private readonly shieldMaterial: THREE.MeshStandardMaterial;
  private readonly shieldGeometry: THREE.BoxGeometry;
  private readonly shieldMeshes = new Map<number, THREE.Mesh>();
  private readonly ropeMaterial: THREE.LineBasicMaterial;
  private readonly ropes = new Map<number, { line: THREE.Line; geometry: THREE.BufferGeometry }>();
  private readonly swingEffects: SwingEffect[] = [];
  private readonly shieldActors = new Set<number>();
  private state: SpecialState | null = null;
  private elapsed = 0;
  private lastSwingTool = '';

  constructor(scene: THREE.Object3D) {
    this.scene = scene;
    this.boxGeometry = new THREE.BoxGeometry(1, 1, 1);
    this.shieldGeometry = new THREE.BoxGeometry(0.85, 1.35, 0.12);
    this.shieldMaterial = new THREE.MeshStandardMaterial({
      color: 0x2f6f9f,
      transparent: true,
      opacity: 0.78,
      roughness: 0.4,
      metalness: 0.35,
    });
    this.ropeMaterial = new THREE.LineBasicMaterial({ color: 0xe2e8f0 });
    this.group = new THREE.Group();
    this.group.name = 'special-equipment-root';
    this.group.userData = { kind: 'special-root' };
    this.scene.add(this.group);
  }

  private kitMaterial(kind: string): THREE.MeshStandardMaterial {
    const cached = this.kitMaterials.get(kind);
    if (cached) return cached;
    const isHeavy = kind.includes('heavy');
    const mat = new THREE.MeshStandardMaterial({
      color: isHeavy ? 0x4b6b3c : 0x7a6b3c,
      emissive: isHeavy ? 0x1f3a1a : 0x332a10,
      emissiveIntensity: 0.25,
      roughness: 0.8,
    });
    this.kitMaterials.set(kind, mat);
    return mat;
  }

  private syncAmmoMeshes(): void {
    const kits: AmmoKitStateData[] = this.state?.ammoKits ?? [];
    const seen = new Set<number>();
    for (const kit of kits) {
      seen.add(kit.id);
      let mesh = this.ammoMeshes.get(kit.id);
      if (!mesh) {
        mesh = new THREE.Mesh(this.boxGeometry, this.kitMaterial(kit.kind));
        mesh.name = `ammo-kit:${kit.kind}:${kit.id}`;
        mesh.userData = { kind: 'ammo-kit', kitId: kit.id, kitKind: kit.kind };
        mesh.castShadow = true;
        this.group.add(mesh);
        this.ammoMeshes.set(kit.id, mesh);
      }
      mesh.material = this.kitMaterial(kit.kind);
      mesh.position.set(kit.posX, kit.posY + 0.16, kit.posZ);
      mesh.scale.set(0.55, 0.32, 0.55);
      mesh.userData.radius = kit.radius;
      mesh.userData.charges = kit.charges;
    }
    for (const [id, mesh] of Array.from(this.ammoMeshes.entries())) {
      if (!seen.has(id)) {
        this.group.remove(mesh);
        this.ammoMeshes.delete(id);
      }
    }
  }

  applyState(state: SpecialState): void {
    this.state = state;
    this.shieldActors.delete(0);
    this.syncAmmoMeshes();
  }

  applyEvent(ev: Event): void {
    switch (ev.kind) {
      case EventKind.ShieldState: {
        if (ev.param1) this.shieldActors.add(ev.actorId);
        else this.shieldActors.delete(ev.actorId);
        break;
      }
      case EventKind.GrappleFired: {
        if (ev.param1 === 0) break;
        this.setRope(ev.actorId, {
          x: ev.posX ?? 0,
          y: ev.posY ?? 0,
          z: ev.posZ ?? 0,
        });
        break;
      }
      case EventKind.GrappleReleased: {
        this.removeRope(ev.actorId);
        break;
      }
      case EventKind.MeleeSwing: {
        this.lastSwingTool = ev.text;
        this.spawnSwing(ev);
        break;
      }
      default:
        break;
    }
  }

  private setRope(actorId: number, anchor: { x: number; y: number; z: number }): void {
    let entry = this.ropes.get(actorId);
    if (!entry) {
      const geometry = new THREE.BufferGeometry();
      const positions = new Float32Array(6);
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const line = new THREE.Line(geometry, this.ropeMaterial);
      line.name = `grapple-rope:${actorId}`;
      line.frustumCulled = false;
      this.group.add(line);
      entry = { line, geometry };
      this.ropes.set(actorId, entry);
    }
    entry.line.userData.anchor = anchor;
  }

  private removeRope(actorId: number): void {
    const entry = this.ropes.get(actorId);
    if (!entry) return;
    this.group.remove(entry.line);
    entry.geometry.dispose();
    this.ropes.delete(actorId);
  }

  private spawnSwing(ev: Event): void {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(6);
    const end = { x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 };
    const dir = { x: ev.dirX ?? 0, y: ev.dirY ?? 0, z: ev.dirZ ?? -1 };
    const len = ev.value > 0 ? ev.value : 1.5;
    const start = {
      x: end.x - dir.x * Math.min(len, 1.2),
      y: end.y - dir.y * Math.min(len, 1.2) + 0.15,
      z: end.z - dir.z * Math.min(len, 1.2),
    };
    positions[0] = start.x;
    positions[1] = start.y;
    positions[2] = start.z;
    positions[3] = end.x;
    positions[4] = end.y;
    positions[5] = end.z;
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color: ev.param1 === 0 ? 0x9ca3af : 0xffd166 });
    const line = new THREE.Line(geometry, material);
    line.name = `melee-swing:${ev.actorId}`;
    line.frustumCulled = false;
    this.group.add(line);
    this.swingEffects.push({ line, ttl: 0.25, maxTtl: 0.25 });
  }

  private syncShields(ctx: SpecialViewUpdateContext): void {
    const actors = new Set<number>(this.shieldActors);
    if (this.state?.shieldActive && ctx.localId) {
      actors.add(ctx.localId);
    }
    const seen = new Set<number>();
    for (const actorId of actors) {
      const pose = ctx.getActorPose?.(actorId);
      if (!pose) continue;
      seen.add(actorId);
      let mesh = this.shieldMeshes.get(actorId);
      if (!mesh) {
        mesh = new THREE.Mesh(this.shieldGeometry, this.shieldMaterial);
        mesh.name = `riot-shield:${actorId}`;
        mesh.userData = { kind: 'riot-shield', actorId };
        this.group.add(mesh);
        this.shieldMeshes.set(actorId, mesh);
      }
      const yaw = pose.yaw ?? 0;
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      mesh.position.set(pose.x + fx * 0.55, pose.y + 1.15, pose.z + fz * 0.55);
      mesh.rotation.set(0, yaw, 0);
    }
    for (const [id, mesh] of Array.from(this.shieldMeshes.entries())) {
      if (!seen.has(id)) {
        this.group.remove(mesh);
        this.shieldMeshes.delete(id);
      }
    }
  }

  update(dt: number, ctx: SpecialViewUpdateContext = {}): void {
    const step = Math.max(0, dt);
    this.elapsed += step;
    const pulse = 1 + 0.05 * Math.sin(this.elapsed * 6);
    for (const mesh of this.ammoMeshes.values()) {
      mesh.rotation.y += step * 0.8;
      mesh.scale.y = 0.32 * pulse;
    }
    this.syncShields(ctx);
    for (const [actorId, entry] of this.ropes.entries()) {
      const actor = ctx.getActorPose?.(actorId);
      const anchor = entry.line.userData.anchor as { x: number; y: number; z: number } | undefined;
      if (!actor || !anchor) {
        entry.line.visible = false;
        continue;
      }
      const attr = entry.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(0, actor.x, actor.y + 1.2, actor.z);
      attr.setXYZ(1, anchor.x, anchor.y, anchor.z);
      attr.needsUpdate = true;
      entry.line.visible = true;
    }
    for (let i = this.swingEffects.length - 1; i >= 0; i -= 1) {
      const fx = this.swingEffects[i];
      fx.ttl -= step;
      if (fx.ttl <= 0) {
        this.group.remove(fx.line);
        fx.line.geometry.dispose();
        const mat = fx.line.material as THREE.Material;
        mat.dispose();
        this.swingEffects.splice(i, 1);
      }
    }
  }

  getSummary(): SpecialViewDebug {
    return {
      ammoKitMeshes: this.ammoMeshes.size,
      grappleRopes: this.ropes.size,
      shieldMeshes: this.shieldMeshes.size,
      swingEffects: this.swingEffects.length,
      shieldActive: Boolean(this.state?.shieldActive),
      grappleActive: Boolean(this.state?.grappleActive) || this.ropes.size > 0,
      lastSwingTool: this.lastSwingTool,
    };
  }

  reset(): void {
    this.state = null;
    for (const mesh of this.ammoMeshes.values()) this.group.remove(mesh);
    this.ammoMeshes.clear();
    for (const mesh of this.shieldMeshes.values()) this.group.remove(mesh);
    this.shieldMeshes.clear();
    for (const id of Array.from(this.ropes.keys())) this.removeRope(id);
    while (this.swingEffects.length > 0) {
      const fx = this.swingEffects.pop()!;
      this.group.remove(fx.line);
      fx.line.geometry.dispose();
      (fx.line.material as THREE.Material).dispose();
    }
    this.shieldActors.clear();
    this.lastSwingTool = '';
    this.elapsed = 0;
  }

  dispose(): void {
    this.reset();
    this.scene.remove(this.group);
    this.boxGeometry.dispose();
    this.shieldGeometry.dispose();
    this.shieldMaterial.dispose();
    this.ropeMaterial.dispose();
    for (const mat of this.kitMaterials.values()) mat.dispose();
    this.kitMaterials.clear();
  }
}
