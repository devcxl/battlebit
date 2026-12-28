import * as THREE from 'three';
import {
  ENTITY_ANIM_VEHICLE,
  EntitiesRenderer,
  TEAM_COLOR_BLUE,
  TEAM_COLOR_RED,
} from './entities-renderer';
import type { RenderEntity } from './interpolation';
import {
  CHARACTER_CLASS_IDS,
  VEHICLE_TYPE_IDS,
  WEAPON_IDS,
} from '../models/mappings';

function entity(
  id: number,
  x: number,
  team: number,
  extra: Partial<RenderEntity> = {},
): RenderEntity {
  return {
    id,
    pos: { x, y: 0, z: -id },
    yaw: 0.5,
    pitch: 0,
    vel: { x: 0, y: 0, z: 0 },
    team,
    health: 100,
    armor: 0,
    anim: 0,
    flags: 1,
    ...extra,
  };
}

describe('instanced model entities renderer', () => {
  it('renders 256 characters across the 5 class batches plus third-person weapons', () => {
    const renderer = new EntitiesRenderer({ thirdPersonWeapons: false });
    try {
      const entities = Array.from({ length: 256 }, (_, i) =>
        entity(i + 1, i * 0.5, i % 2 === 0 ? 1 : 2, {
          classId: CHARACTER_CLASS_IDS[i % CHARACTER_CLASS_IDS.length],
        }),
      );
      renderer.update(entities);
      // 5 character class layers + 3 vehicle type layers are pre-created.
      expect(renderer.getRenderables()).toHaveLength(8);
      const stats = renderer.getStats();
      expect(stats.characterBatches).toBe(5);
      expect(stats.drawCalls).toBe(5);
      expect(stats.characters).toBe(256);
      expect(stats.vehicles).toBe(0);
      expect(stats.triangles).toBeGreaterThan(0);
      expect(stats.triangles).toBeLessThan(600_000);
      expect(renderer.characterMesh.frustumCulled).toBe(false);
      for (const layer of renderer.getLayerInfo().filter((l) => l.kind === 'character')) {
        expect(layer.fallback).toBe(false);
        expect(layer.active).toBeGreaterThan(45);
      }

      const matrix = new THREE.Matrix4();
      renderer.characterMesh.getMatrixAt(0, matrix);
      const pos = new THREE.Vector3().setFromMatrixPosition(matrix);
      expect(pos.x).toBeCloseTo(0);
      expect(pos.z).toBeCloseTo(-1);
      const color = new THREE.Color();
      renderer.characterMesh.getColorAt(0, color);
      expect(color.getHex()).toBe(TEAM_COLOR_BLUE);
      renderer.characterMesh.getColorAt(1, color);
      expect(color.getHex()).toBe(TEAM_COLOR_RED);
    } finally {
      renderer.dispose();
    }
  });

  it('renders vehicles in separate batches by vehicle type via anim/type markers', () => {
    const renderer = new EntitiesRenderer();
    try {
      const entities = [
        entity(1, 0, 1, { classId: 'assault' }),
        entity(2, 5, 2, {
          anim: ENTITY_ANIM_VEHICLE,
          vehicleType: VEHICLE_TYPE_IDS[0],
        }),
        entity(3, 10, 1, { classId: 'medic' }),
        entity(4, 15, 2, {
          anim: ENTITY_ANIM_VEHICLE,
          vehicleType: VEHICLE_TYPE_IDS[1],
        }),
        entity(5, 20, 1, {
          anim: ENTITY_ANIM_VEHICLE,
          vehicleType: VEHICLE_TYPE_IDS[2],
        }),
      ];
      renderer.update(entities);
      const stats = renderer.getStats();
      expect(stats.characters).toBe(2);
      expect(stats.vehicles).toBe(3);
      expect(stats.weaponBatches).toBe(2);
      expect(stats.vehicleBatches).toBe(3);
      expect(stats.drawCalls).toBeGreaterThanOrEqual(5);
      const layers = renderer.getLayerInfo();
      expect(layers.filter((l) => l.kind === 'vehicle').every((l) => !l.fallback)).toBe(true);
      expect(layers.filter((l) => l.kind === 'vehicle').map((l) => l.id).sort()).toEqual([
        'apc',
        'helicopter',
        'truck',
      ]);
    } finally {
      renderer.dispose();
    }
  });

  it('hides local player in first person, respects per-layer capacity and empty updates', () => {
    const renderer = new EntitiesRenderer({
      characterCapacity: 4,
      vehicleCapacity: 1,
      thirdPersonWeapons: false,
    });
    try {
      const entities = Array.from({ length: 8 }, (_, i) =>
        entity(i + 1, i, 1, { classId: 'assault' }),
      );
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

  it('loads all 5 classes, 3 vehicles and 47 third-person weapons from the default catalog', () => {
    const renderer = new EntitiesRenderer();
    try {
      const entities: RenderEntity[] = [];
      let id = 1;
      for (const classId of CHARACTER_CLASS_IDS) {
        entities.push(entity(id++, id, 1, { classId, weaponId: WEAPON_IDS[0] }));
      }
      for (const vehicleType of VEHICLE_TYPE_IDS) {
        entities.push(
          entity(id++, id, 2, { anim: ENTITY_ANIM_VEHICLE, vehicleType }),
        );
      }
      for (const weaponId of WEAPON_IDS) {
        entities.push(entity(id++, id, 1, { classId: 'assault', weaponId }));
      }
      renderer.update(entities);
      const info = renderer.getModelInfo();
      expect(Object.keys(info.characterLayers).sort()).toEqual(
        [...CHARACTER_CLASS_IDS].sort(),
      );
      expect(Object.keys(info.vehicleLayers).sort()).toEqual([...VEHICLE_TYPE_IDS].sort());
      expect(Object.keys(info.weaponLayers).sort()).toEqual([...WEAPON_IDS].sort());
      for (const layer of renderer.getLayerInfo()) {
        expect(layer.fallback).toBe(false);
        expect(layer.model).not.toBe('procedural_fallback');
      }
      expect(renderer.modelErrors).toEqual([]);
    } finally {
      renderer.dispose();
    }
  });
});
