import * as THREE from 'three';
import { ENTITY_ANIM_VEHICLE, EntitiesRenderer } from './entities-renderer';
import type { RenderEntity } from './interpolation';

function entity(id: number, x: number, team: number, anim = 0): RenderEntity {
  return {
    id,
    pos: { x, y: 0, z: -id },
    yaw: 0.5,
    pitch: 0,
    vel: { x: 0, y: 0, z: 0 },
    team,
    health: 100,
    armor: 0,
    anim,
    flags: 1,
  };
}

describe('instanced placeholder entities renderer', () => {
  it('renders 256 placeholder characters in a single InstancedMesh batch', () => {
    const renderer = new EntitiesRenderer();
    try {
      const entities = Array.from({ length: 256 }, (_, i) =>
        entity(i + 1, i * 0.5, i % 2 === 0 ? 1 : 2),
      );
      renderer.update(entities);
      expect(renderer.characterMesh.count).toBe(256);
      expect(renderer.characterMesh.visible).toBe(true);
      expect(renderer.vehicleMesh.visible).toBe(false);
      expect(renderer.getRenderables()).toHaveLength(2);
      const stats = renderer.getStats();
      expect(stats.characterBatches).toBe(1);
      expect(stats.drawCalls).toBe(1);
      expect(stats.characters).toBe(256);
      expect(stats.vehicles).toBe(0);
      expect(stats.triangles).toBeGreaterThan(0);
      // 256 * 48 tris = 12,288 tris << 600k budget.
      expect(stats.triangles).toBeLessThan(100_000);
      expect(renderer.characterMesh.frustumCulled).toBe(false);

      // instance matrices/colors written.
      const matrix = new THREE.Matrix4();
      renderer.characterMesh.getMatrixAt(10, matrix);
      const pos = new THREE.Vector3().setFromMatrixPosition(matrix);
      expect(pos.x).toBeCloseTo(5);
      expect(pos.z).toBeCloseTo(-11);
      const color = new THREE.Color();
      renderer.characterMesh.getColorAt(0, color);
      expect(color.getHex()).toBe(0x3b82f6);
      renderer.characterMesh.getColorAt(1, color);
      expect(color.getHex()).toBe(0xef4444);
    } finally {
      renderer.dispose();
    }
  });

  it('renders vehicles in a separate instanced batch via anim marker', () => {
    const renderer = new EntitiesRenderer();
    try {
      const entities = [
        entity(1, 0, 1),
        entity(2, 5, 2, ENTITY_ANIM_VEHICLE),
        entity(3, 10, 1),
        entity(4, 15, 2, ENTITY_ANIM_VEHICLE),
      ];
      renderer.update(entities);
      expect(renderer.characterMesh.count).toBe(2);
      expect(renderer.vehicleMesh.count).toBe(2);
      expect(renderer.getStats().drawCalls).toBe(2);
      expect(renderer.getStats().characters).toBe(2);
      expect(renderer.getStats().vehicles).toBe(2);
      expect(renderer.vehicleMesh.visible).toBe(true);
    } finally {
      renderer.dispose();
    }
  });

  it('hides local player in first person, respects capacity and empty updates', () => {
    const renderer = new EntitiesRenderer({ characterCapacity: 4, vehicleCapacity: 1 });
    try {
      const entities = Array.from({ length: 8 }, (_, i) => entity(i + 1, i, 1));
      renderer.update(entities, { hideLocalId: 2 });
      // capacity 4; id 2 skipped, next ids fill slots 1,3,4,5.
      expect(renderer.characterMesh.count).toBe(4);
      const matrix = new THREE.Matrix4();
      renderer.characterMesh.getMatrixAt(0, matrix);
      expect(new THREE.Vector3().setFromMatrixPosition(matrix).x).toBeCloseTo(0);
      renderer.characterMesh.getMatrixAt(1, matrix);
      expect(new THREE.Vector3().setFromMatrixPosition(matrix).x).toBeCloseTo(2);

      renderer.update([]);
      expect(renderer.characterMesh.count).toBe(0);
      expect(renderer.characterMesh.visible).toBe(false);
      expect(renderer.vehicleMesh.count).toBe(0);
      expect(renderer.vehicleMesh.visible).toBe(false);
      expect(renderer.getStats().drawCalls).toBe(0);
    } finally {
      renderer.dispose();
    }
  });

  it('toggles shadows and disposes geometry/materials', () => {
    const renderer = new EntitiesRenderer();
    renderer.setShadows(false);
    expect(renderer.characterMesh.castShadow).toBe(false);
    expect(renderer.vehicleMesh.castShadow).toBe(false);
    renderer.setShadows(true);
    expect(renderer.characterMesh.castShadow).toBe(true);
    expect(renderer.characterGeometry.getAttribute('position').count).toBeGreaterThan(0);
    renderer.dispose();
  });
});
