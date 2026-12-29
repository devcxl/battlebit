import { COLLISION_MAP_IDS, loadCollisionWorldForMap } from './default-world';
import { DEFAULT_MOVE_CONFIG, createSpawnState, stepMovement } from './movement';

describe('room map collision loading', () => {
  it('loads saltline-2km collision with 2km/1536m bounds and does not clamp 2km spawns', async () => {
    expect(COLLISION_MAP_IDS).toEqual(['training-400m', 'saltline-2km', 'golden-frontline']);
    const world = await loadCollisionWorldForMap('saltline-2km');
    expect(world.package.mapId).toBe('saltline-2km');
    expect(world.size).toBe(2048);
    expect(world.playableSize).toBe(1536);

    const spawn = createSpawnState({ x: -699.95, y: 2.45, z: -89.67 });
    const next = stepMovement(world, DEFAULT_MOVE_CONFIG, spawn, {
      moveX: 0,
      moveZ: 0,
      yaw: 0,
      pitch: 0,
      buttons: 0,
    });
    // Old training-400m collision clamped x to ±199.65, causing the ~500m mismatch.
    expect(next.pos.x).toBeCloseTo(-699.95, 1);
    expect(next.pos.z).toBeCloseTo(-89.67, 1);
    expect(next.pos.x).toBeLessThan(-600);
  });

  it('loads the compact golden-frontline collision map (1024m terrain, 400m playable)', async () => {
    const world = await loadCollisionWorldForMap('golden-frontline');
    expect(world.package.mapId).toBe('golden-frontline');
    expect(world.package.terrain.size).toBe(1024);
    expect(world.package.playableSize).toBe(400);
    expect(world.package.staticBoxes.length).toBeGreaterThan(300);
    const meta = world.package as unknown as {
      controlPoints?: Array<{ id: string; radius: number }>;
    };
    expect(meta.controlPoints?.map((cp) => cp.id)).toEqual(['A', 'B', 'C']);
  });

  it('keeps the legacy training-400m debug map available and rejects unknown ids', async () => {
    const legacy = await loadCollisionWorldForMap('training-400m');
    expect(legacy.package.mapId).toBe('training-400m');
    expect(legacy.playableSize).toBe(400);
    expect(legacy.package.staticBoxes).toHaveLength(21);
    await expect(loadCollisionWorldForMap('missing-map')).rejects.toThrow(/未知地图碰撞/);
  });
});
