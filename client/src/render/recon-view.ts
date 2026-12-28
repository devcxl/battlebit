import * as THREE from 'three';
import { EventKind, type Event, type ReconState } from '../protocol';

export interface ReconViewDebug {
  drones: number;
  scanRings: number;
  explosionEffects: number;
  droneActive: boolean;
  droneId: number;
}

interface ExplosionEffect {
  mesh: THREE.Mesh;
  ttl: number;
  maxTtl: number;
}

/**
 * T26 Recon presentation layer: programmatic Air Drone placeholder meshes,
 * authoritative scan radius ring and short-lived detonation flashes. All
 * positions come from server ReconState/events; no client prediction.
 */
export class ReconView {
  readonly group: THREE.Group;
  private readonly scene: THREE.Object3D;
  private readonly droneGeometry: THREE.BoxGeometry;
  private readonly droneMaterial: THREE.MeshStandardMaterial;
  private readonly ringGeometry: THREE.RingGeometry;
  private readonly ringMaterial: THREE.MeshBasicMaterial;
  private readonly explosionGeometry: THREE.SphereGeometry;
  private readonly explosionMaterial: THREE.MeshBasicMaterial;
  private readonly droneMeshes = new Map<number, THREE.Mesh>();
  private readonly rings = new Map<number, THREE.Mesh>();
  private readonly explosions: ExplosionEffect[] = [];
  private state: ReconState | null = null;
  private elapsed = 0;
  private droneActive = false;
  private droneId = 0;

  constructor(scene: THREE.Object3D) {
    this.scene = scene;
    this.droneGeometry = new THREE.BoxGeometry(0.6, 0.18, 0.6);
    this.droneMaterial = new THREE.MeshStandardMaterial({
      color: 0x4b5563,
      emissive: 0x22c55e,
      emissiveIntensity: 0.45,
      metalness: 0.4,
      roughness: 0.5,
    });
    this.ringGeometry = new THREE.RingGeometry(0.96, 1.0, 48);
    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.explosionGeometry = new THREE.SphereGeometry(1, 12, 10);
    this.explosionMaterial = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.group = new THREE.Group();
    this.group.name = 'recon-drone-root';
    this.group.userData = { kind: 'recon-root' };
    this.scene.add(this.group);
  }

  applyState(state: ReconState): void {
    this.state = state;
    this.droneActive = state.droneActive;
    this.droneId = state.droneId;
  }

  applyEvent(event: Event): void {
    if (event.kind !== EventKind.DroneDetonated) return;
    const mesh = new THREE.Mesh(this.explosionGeometry, this.explosionMaterial.clone());
    mesh.position.set(event.posX ?? 0, event.posY ?? 0, event.posZ ?? 0);
    mesh.scale.setScalar(0.4);
    this.group.add(mesh);
    this.explosions.push({ mesh, ttl: 0.6, maxTtl: 0.6 });
    if (this.explosions.length > 8) {
      const old = this.explosions.shift();
      if (old) {
        this.group.remove(old.mesh);
        (old.mesh.material as THREE.Material).dispose();
      }
    }
  }

  update(dt: number): void {
    this.elapsed += dt;
    const drones = this.state?.drones ?? [];
    const seen = new Set<number>();
    for (const d of drones) {
      seen.add(d.id);
      let mesh = this.droneMeshes.get(d.id);
      if (!mesh) {
        mesh = new THREE.Mesh(this.droneGeometry, this.droneMaterial);
        mesh.name = `air-drone:${d.id}`;
        mesh.userData = { kind: 'air-drone', droneId: d.id, ownerId: d.ownerId };
        this.group.add(mesh);
        this.droneMeshes.set(d.id, mesh);
      }
      mesh.position.set(d.posX, d.posY, d.posZ);
      mesh.rotation.y = d.yaw;
      mesh.position.y += Math.sin(this.elapsed * 4 + d.id) * 0.06;

      let ring = this.rings.get(d.id);
      if (!ring) {
        ring = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
        ring.rotation.x = -Math.PI / 2;
        ring.name = `air-drone-scan:${d.id}`;
        ring.userData = { kind: 'air-drone-scan', droneId: d.id };
        this.group.add(ring);
        this.rings.set(d.id, ring);
      }
      ring.position.set(d.posX, 0.08, d.posZ);
      const radius = Math.max(1, this.state?.droneScanRadius ?? 22);
      ring.scale.setScalar(radius);
    }
    for (const [id, mesh] of Array.from(this.droneMeshes.entries())) {
      if (!seen.has(id)) {
        this.group.remove(mesh);
        this.droneMeshes.delete(id);
      }
    }
    for (const [id, ring] of Array.from(this.rings.entries())) {
      if (!seen.has(id)) {
        this.group.remove(ring);
        this.rings.delete(id);
      }
    }
    for (let i = this.explosions.length - 1; i >= 0; i -= 1) {
      const e = this.explosions[i];
      e.ttl -= dt;
      const t = Math.max(0, 1 - e.ttl / e.maxTtl);
      e.mesh.scale.setScalar(0.4 + t * 5.5);
      (e.mesh.material as THREE.MeshBasicMaterial).opacity = 0.65 * (1 - t);
      if (e.ttl <= 0) {
        this.group.remove(e.mesh);
        (e.mesh.material as THREE.Material).dispose();
        this.explosions.splice(i, 1);
      }
    }
  }

  reset(): void {
    this.state = null;
    this.droneActive = false;
    this.droneId = 0;
    for (const mesh of this.droneMeshes.values()) this.group.remove(mesh);
    this.droneMeshes.clear();
    for (const ring of this.rings.values()) this.group.remove(ring);
    this.rings.clear();
    for (const e of this.explosions) {
      this.group.remove(e.mesh);
      (e.mesh.material as THREE.Material).dispose();
    }
    this.explosions.length = 0;
  }

  getSummary(): ReconViewDebug {
    return {
      drones: this.droneMeshes.size,
      scanRings: this.rings.size,
      explosionEffects: this.explosions.length,
      droneActive: this.droneActive,
      droneId: this.droneId,
    };
  }

  dispose(): void {
    this.reset();
    this.scene.remove(this.group);
    this.droneGeometry.dispose();
    this.droneMaterial.dispose();
    this.ringGeometry.dispose();
    this.ringMaterial.dispose();
    this.explosionGeometry.dispose();
    this.explosionMaterial.dispose();
    (this.group as unknown as { clear?: () => void }).clear?.();
  }
}
