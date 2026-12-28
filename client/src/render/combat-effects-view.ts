import * as THREE from 'three';
import type { CombatEffects, Vec3 } from '../combat/effects';

export interface CombatEffectsViewDebug {
  decalMeshes: number;
  tracerMeshes: number;
  visibleDecals: number;
  visibleTracers: number;
  muzzleVisible: boolean;
  recoilPitch: number;
  recoilYaw: number;
}

/**
 * Independent Three.js presentation layer for client combat visual echo.
 * It renders authoritative/server-event driven tracers, impacts/decals and
 * muzzle flashes with fixed-size object pools. It does not simulate bullets.
 * T12 first-person weapon/camera layers can read getRecoilOffset() and attach
 * `group` to their scene without modifying room rendering batching.
 */
export class CombatEffectsView {
  readonly group: THREE.Group;
  private readonly effects: CombatEffects;
  private readonly decalMeshes: THREE.Mesh[] = [];
  private readonly tracerMeshes: THREE.Line[] = [];
  private readonly tracerMaterials: THREE.LineBasicMaterial[] = [];
  private readonly decalGeometry: THREE.PlaneGeometry;
  private readonly decalMaterial: THREE.MeshBasicMaterial;
  private readonly muzzle: THREE.Mesh;
  private readonly muzzleGeometry: THREE.SphereGeometry;
  private readonly muzzleMaterial: THREE.MeshBasicMaterial;
  private readonly tracerGeometry: THREE.BufferGeometry[] = [];

  constructor(effects: CombatEffects) {
    this.effects = effects;
    this.group = new THREE.Group();
    this.group.name = 'combat-effects';

    this.decalGeometry = new THREE.PlaneGeometry(0.18, 0.18);
    this.decalMaterial = new THREE.MeshBasicMaterial({
      color: 0x141414,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    for (let i = 0; i < effects.decals.capacity; i++) {
      const mesh = new THREE.Mesh(this.decalGeometry, this.decalMaterial);
      mesh.visible = false;
      mesh.name = `decal-${i}`;
      this.decalMeshes.push(mesh);
      this.group.add(mesh);
    }

    for (let i = 0; i < effects.maxTracers; i++) {
      const geometry = new THREE.BufferGeometry();
      const positions = new Float32Array(6);
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const material = new THREE.LineBasicMaterial({
        color: 0xffe08a,
        transparent: true,
        opacity: 0.85,
      });
      const line = new THREE.Line(geometry, material);
      line.visible = false;
      line.frustumCulled = false;
      line.name = `tracer-${i}`;
      this.tracerGeometry.push(geometry);
      this.tracerMaterials.push(material);
      this.tracerMeshes.push(line);
      this.group.add(line);
    }

    this.muzzleGeometry = new THREE.SphereGeometry(0.07, 8, 6);
    this.muzzleMaterial = new THREE.MeshBasicMaterial({ color: 0xffd166 });
    this.muzzle = new THREE.Mesh(this.muzzleGeometry, this.muzzleMaterial);
    this.muzzle.visible = false;
    this.muzzle.name = 'muzzle-flash';
    this.group.add(this.muzzle);
  }

  /** Advance timers and mirror CombatEffects state into pooled Three objects. */
  update(dt: number): void {
    this.effects.update(dt);
    this.syncFromState();
  }

  /** Mirror current effects state without advancing time. */
  syncFromState(): void {
    const state = this.effects.getState();
    const decals = this.effects.decals.getSlots();
    for (let i = 0; i < this.decalMeshes.length; i++) {
      const mesh = this.decalMeshes[i];
      const slot = decals[i];
      if (!slot || !slot.active || state.decalActive === 0) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      mesh.position.set(slot.x, slot.y, slot.z);
      // Slight offset along the view to avoid z-fighting with flat surfaces.
      mesh.position.y += 0.005;
    }

    for (let i = 0; i < this.tracerMeshes.length; i++) {
      const line = this.tracerMeshes[i];
      const tracer = state.tracers[i];
      if (!tracer) {
        line.visible = false;
        continue;
      }
      const posAttr = this.tracerGeometry[i].getAttribute('position') as THREE.BufferAttribute;
      const o = tracer.origin;
      const d = tracer.direction;
      const end: Vec3 = {
        x: o.x + d.x * tracer.length,
        y: o.y + d.y * tracer.length,
        z: o.z + d.z * tracer.length,
      };
      posAttr.setXYZ(0, o.x, o.y, o.z);
      posAttr.setXYZ(1, end.x, end.y, end.z);
      posAttr.needsUpdate = true;
      line.visible = true;
      this.tracerMaterials[i].opacity = Math.max(0, Math.min(1, tracer.ttl / Math.max(tracer.maxTtl, 1e-6))) * 0.85;
    }

    const muzzlePos = this.effects.lastMuzzlePosition;
    if (state.muzzleFlash > 0 && muzzlePos) {
      this.muzzle.visible = true;
      this.muzzle.position.set(muzzlePos.x, muzzlePos.y, muzzlePos.z);
    } else {
      this.muzzle.visible = false;
    }
  }

  getRecoilOffset(): { pitch: number; yaw: number } {
    const state = this.effects.getState();
    return { pitch: state.recoilPitch, yaw: state.recoilYaw };
  }

  getDebug(): CombatEffectsViewDebug {
    const state = this.effects.getState();
    let visibleDecals = 0;
    for (const mesh of this.decalMeshes) if (mesh.visible) visibleDecals += 1;
    let visibleTracers = 0;
    for (const line of this.tracerMeshes) if (line.visible) visibleTracers += 1;
    return {
      decalMeshes: this.decalMeshes.length,
      tracerMeshes: this.tracerMeshes.length,
      visibleDecals,
      visibleTracers,
      muzzleVisible: this.muzzle.visible,
      recoilPitch: state.recoilPitch,
      recoilYaw: state.recoilYaw,
    };
  }

  dispose(): void {
    this.decalGeometry.dispose();
    this.decalMaterial.dispose();
    this.muzzleGeometry.dispose();
    this.muzzleMaterial.dispose();
    for (const g of this.tracerGeometry) g.dispose();
    for (const m of this.tracerMaterials) m.dispose();
    this.group.clear();
  }
}
