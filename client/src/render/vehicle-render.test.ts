import { EntitiesRenderer, ENTITY_ANIM_VEHICLE } from './entities-renderer';
import type { RenderEntity } from './interpolation';

describe('vehicle data-driven rendering (T35/T36 models)', () => {
  it('routes truck vehicle entities to the baked vehicle:truck layer', () => {
    const renderer = new EntitiesRenderer();
    try {
      const truck: RenderEntity = {
        id: 0x40000001,
        pos: { x: 10, y: 0, z: -20 },
        yaw: 1.2,
        pitch: 0,
        vel: { x: 0, y: 0, z: -5 },
        team: 1,
        health: 300,
        armor: 0,
        anim: ENTITY_ANIM_VEHICLE,
        flags: 0,
        vehicleType: 'truck',
      };
      renderer.update([truck]);
      const stats = renderer.getStats();
      expect(stats.vehicles).toBe(1);
      expect(stats.vehicleBatches).toBe(1);
      const info = renderer.getModelInfo();
      expect(info.vehicleLayers.truck.fallback).toBe(false);
      expect(info.vehicleLayers.truck.name).toContain('truck');
      const layers = renderer.getLayerInfo().filter((l) => l.kind === 'vehicle');
      const truckLayer = layers.find((l) => l.id === 'truck')!;
      expect(truckLayer.active).toBe(1);
      expect(truckLayer.fallback).toBe(false);
      // Other vehicle model layers stay empty (no drawing unrelated types).
      expect(layers.filter((l) => l.id !== 'truck').every((l) => l.active === 0)).toBe(true);
    } finally {
      renderer.dispose();
    }
  });
});
