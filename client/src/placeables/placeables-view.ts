import * as THREE from 'three';
import {
  PlaceableStateValue,
  type Event,
  type PlaceableStateData,
  type PlaceablesState,
  type RubbleBoxState,
} from '../protocol';
import {
  derivePlaceableRubbleBox,
  fortificationFor,
  loadPlaceablesClientConfig,
  type FortificationClientDef,
  type PlaceablesClientConfig,
} from './config';
import { PlaceablesMirror, type PlaceableMirrorSummary } from './mirror';

export interface PlaceablesViewOptions {
  scene: THREE.Object3D;
  config?: PlaceablesClientConfig;
  onRubble?: (boxes: RubbleBoxState[]) => void;
}

export interface PlaceablesDebugSummary extends PlaceableMirrorSummary {
  meshes: number;
  rubbleEmitted: number;
  entries: PlaceableStateData[];
}

interface MeshSlot {
  mesh: THREE.Mesh;
  record: PlaceableStateData;
  baseScale: THREE.Vector3;
}

/**
 * T24 placeable/fortification visual layer:
 * - simple data-driven geometry (C4, mine, Hesco/sandbag) driven by shared
 *   placeables.json dimensions;
 * - destroyed fortifications hide their mesh and hand a same-rule rubble box
 *   to the T22 destruction view (mirror/rubble renderer/collision parity);
 * - repairing forts pulse while the HUD shows repair progress.
 */
export class PlaceablesView {
  readonly config: PlaceablesClientConfig;
  readonly group: THREE.Group;
  readonly mirror: PlaceablesMirror;
  private readonly scene: THREE.Object3D;
  private readonly onRubble?: (boxes: RubbleBoxState[]) => void;
  private readonly geometry: THREE.BoxGeometry;
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly meshes = new Map<number, MeshSlot>();
  private readonly emittedRubble = new Set<number>();
  private elapsed = 0;

  constructor(options: PlaceablesViewOptions) {
    this.config = options.config ?? loadPlaceablesClientConfig();
    this.scene = options.scene;
    this.onRubble = options.onRubble;
    this.mirror = new PlaceablesMirror();
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.group = new THREE.Group();
    this.group.name = 'placeables-root';
    this.group.userData = { kind: 'placeables-root' };
    this.scene.add(this.group);
    this.syncMeshes();
  }

  private materialFor(kind: string): THREE.MeshStandardMaterial {
    const cached = this.materials.get(kind);
    if (cached) return cached;
    let color = 0x6b7280;
    let emissive = 0x000000;
    let emissiveIntensity = 0;
    if (kind === this.config.c4.id) {
      color = 0x262626;
      emissive = 0xff3b30;
      emissiveIntensity = 0.55;
    } else if (kind === this.config.mine.id) {
      color = 0x4b5320;
      emissive = 0xfacc15;
      emissiveIntensity = 0.18;
    } else if (kind === 'sandbag') {
      color = 0xa08a5b;
    } else if (kind === 'large_hesco_wall') {
      color = 0x8b7355;
    }
    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.85,
      metalness: kind === this.config.c4.id || kind === this.config.mine.id ? 0.35 : 0.05,
      emissive,
      emissiveIntensity,
    });
    this.materials.set(kind, mat);
    return mat;
  }

  private fortDef(kind: string): FortificationClientDef | undefined {
    return fortificationFor(this.config, kind);
  }

  private applyMeshTransform(mesh: THREE.Mesh, rec: PlaceableStateData): void {
    if (rec.kind === this.config.c4.id) {
      const normal = new THREE.Vector3(rec.normalX, rec.normalY, rec.normalZ);
      if (normal.lengthSq() < 1e-6) normal.set(0, 1, 0);
      normal.normalize();
      mesh.position.set(rec.posX + normal.x * 0.05, rec.posY + normal.y * 0.05, rec.posZ + normal.z * 0.05);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
      mesh.scale.set(0.28, 0.12, 0.2);
      return;
    }
    if (rec.kind === this.config.mine.id) {
      mesh.position.set(rec.posX, rec.posY + 0.09, rec.posZ);
      mesh.rotation.set(0, rec.yaw, 0);
      mesh.scale.set(0.6, 0.16, 0.6);
      return;
    }
    const def = this.fortDef(rec.kind);
    if (!def) {
      mesh.position.set(rec.posX, rec.posY + 0.5, rec.posZ);
      mesh.rotation.set(0, rec.yaw, 0);
      mesh.scale.set(1, 1, 1);
      return;
    }
    mesh.position.set(rec.posX, rec.posY + def.height / 2, rec.posZ);
    mesh.rotation.set(0, rec.yaw, 0);
    mesh.scale.set(def.width, def.height, def.depth);
  }

  private emitRubbleFor(rec: PlaceableStateData): void {
    if (this.emittedRubble.has(rec.id)) return;
    const def = this.fortDef(rec.kind);
    if (!def) return;
    this.emittedRubble.add(rec.id);
    const box = derivePlaceableRubbleBox(
      rec.id,
      def,
      { x: rec.posX, y: rec.posY, z: rec.posZ },
      rec.yaw,
      this.config.rubble,
    );
    this.onRubble?.([box]);
  }

  private syncMeshes(): void {
    const entries = this.mirror.getEntries();
    const seen = new Set<number>();
    for (const rec of entries) {
      if (rec.state !== PlaceableStateValue.Active) {
        if (this.fortDef(rec.kind)) this.emitRubbleFor(rec);
        const existing = this.meshes.get(rec.id);
        if (existing) {
          this.group.remove(existing.mesh);
          this.meshes.delete(rec.id);
        }
        continue;
      }
      seen.add(rec.id);
      let slot = this.meshes.get(rec.id);
      if (!slot) {
        const mesh = new THREE.Mesh(this.geometry, this.materialFor(rec.kind));
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = `placeable:${rec.kind}:${rec.id}`;
        mesh.userData = { kind: 'placeable', placeableId: rec.id, placeableKind: rec.kind };
        this.group.add(mesh);
        slot = { mesh, record: rec, baseScale: new THREE.Vector3(1, 1, 1) };
        this.meshes.set(rec.id, slot);
      }
      slot.record = rec;
      slot.mesh.material = this.materialFor(rec.kind);
      this.applyMeshTransform(slot.mesh, rec);
      slot.baseScale.copy(slot.mesh.scale);
      if (!rec.repairing) {
        slot.mesh.scale.copy(slot.baseScale);
      }
    }
    for (const id of Array.from(this.meshes.keys())) {
      if (!seen.has(id)) {
        const slot = this.meshes.get(id);
        if (slot) this.group.remove(slot.mesh);
        this.meshes.delete(id);
      }
    }
  }

  applyKeyframe(state: PlaceablesState): boolean {
    const change = this.mirror.applyKeyframe(state);
    if (!change) return false;
    this.syncMeshes();
    return true;
  }

  applyEvent(ev: Event): boolean {
    const change = this.mirror.applyEvent(ev);
    if (!change) return false;
    if (change.kind === 'destroyed' && this.fortDef(change.record.kind)) {
      this.emitRubbleFor(change.record);
    }
    this.syncMeshes();
    return true;
  }

  reset(): void {
    this.mirror.reset();
    for (const slot of this.meshes.values()) {
      this.group.remove(slot.mesh);
    }
    this.meshes.clear();
    this.emittedRubble.clear();
    this.elapsed = 0;
  }

  update(dt: number): void {
    this.elapsed += Math.max(0, dt);
    const pulse = 1 + 0.04 * Math.sin(this.elapsed * 8);
    for (const slot of this.meshes.values()) {
      if (slot.record.repairing) {
        slot.mesh.scale.set(slot.baseScale.x, slot.baseScale.y * pulse, slot.baseScale.z);
      } else {
        slot.mesh.scale.copy(slot.baseScale);
      }
    }
  }

  getSummary(): PlaceablesDebugSummary {
    const base = this.mirror.getSummary();
    return {
      ...base,
      meshes: this.meshes.size,
      rubbleEmitted: this.emittedRubble.size,
      entries: this.mirror.getEntries(),
    };
  }

  getEntries(): PlaceableStateData[] {
    return this.mirror.getEntries();
  }

  dispose(): void {
    this.reset();
    this.scene.remove(this.group);
    this.geometry.dispose();
    for (const mat of this.materials.values()) mat.dispose();
    this.materials.clear();
  }
}
