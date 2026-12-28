import * as THREE from 'three';
import type { BeaconInfo, BeaconState } from '../protocol';

interface BeaconEntry {
  group: THREE.Group;
  material: THREE.MeshStandardMaterial;
  geometries: THREE.BufferGeometry[];
  health: number;
  team: number;
}

function beaconTeamColor(team: number): number {
  if (team === 1) return 0x3b82f6;
  if (team === 2) return 0xef4444;
  return 0x9ca3af;
}

function buildBeaconGroup(b: BeaconInfo): { group: THREE.Group; material: THREE.MeshStandardMaterial; geometries: THREE.BufferGeometry[] } {
  const group = new THREE.Group();
  group.name = `squad-beacon:${b.id}`;
  const material = new THREE.MeshStandardMaterial({
    color: beaconTeamColor(b.team),
    emissive: new THREE.Color(beaconTeamColor(b.team)),
    emissiveIntensity: 0.6,
    roughness: 0.55,
    metalness: 0.2,
  });
  const geometries: THREE.BufferGeometry[] = [];
  const baseGeo = new THREE.CylinderGeometry(0.45, 0.55, 0.25, 12);
  const base = new THREE.Mesh(baseGeo, material);
  base.position.y = 0.125;
  group.add(base);
  geometries.push(baseGeo);
  const poleGeo = new THREE.CylinderGeometry(0.08, 0.1, 1.3, 8);
  const pole = new THREE.Mesh(poleGeo, material);
  pole.position.y = 0.9;
  group.add(pole);
  geometries.push(poleGeo);
  const topGeo = new THREE.OctahedronGeometry(0.26, 0);
  const top = new THREE.Mesh(topGeo, material);
  top.position.y = 1.65;
  group.add(top);
  geometries.push(topGeo);
  group.userData = { beaconId: b.id, beaconTeam: b.team };
  return { group, material, geometries };
}

/**
 * Three.js 3D model layer for T28 squad spawn beacons. Reads authoritative
 * BeaconState each frame; destroyed/removed beacons disappear immediately
 * (matching the reliable BeaconDestroyed/BeaconRemoved events + state).
 */
export class BeaconView {
  readonly group = new THREE.Group();
  private readonly entries = new Map<string, BeaconEntry>();
  private created = 0;
  private removed = 0;

  constructor() {
    this.group.name = 'squad-beacons';
  }

  update(state: BeaconState | null): void {
    const seen = new Set<string>();
    for (const b of state?.beacons ?? []) {
      seen.add(b.id);
      let entry = this.entries.get(b.id);
      if (!entry) {
        const built = buildBeaconGroup(b);
        this.group.add(built.group);
        entry = { ...built, health: b.health, team: b.team };
        this.entries.set(b.id, entry);
        this.created += 1;
      }
      entry.group.position.set(b.posX, b.posY, b.posZ);
      entry.group.rotation.y = b.yaw;
      const ratio = b.maxHealth > 0 ? Math.max(0, Math.min(1, b.health / b.maxHealth)) : 0;
      entry.material.emissiveIntensity = 0.15 + ratio * 0.85;
      if (entry.team !== b.team) {
        entry.material.color.setHex(beaconTeamColor(b.team));
        entry.material.emissive.setHex(beaconTeamColor(b.team));
        entry.team = b.team;
      }
      entry.health = b.health;
    }
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (seen.has(id)) continue;
      this.group.remove(entry.group);
      for (const geo of entry.geometries) geo.dispose();
      entry.material.dispose();
      this.entries.delete(id);
      this.removed += 1;
    }
  }

  getDebug(): { active: number; ids: string[]; created: number; removed: number } {
    return {
      active: this.entries.size,
      ids: Array.from(this.entries.keys()).sort(),
      created: this.created,
      removed: this.removed,
    };
  }

  dispose(): void {
    this.update(null);
    this.group.removeFromParent();
  }
}
