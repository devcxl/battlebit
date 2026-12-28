import {
  DEFAULT_WORLD_ID,
  loadWorldPackage,
  verifyWorldPackageHash,
} from './world-loader';
import { loadWorldPackageById } from './map-registry';
import { sampleHeight, validateWorldPackage, WorldPackageError } from './world-package';
import { loadTrainingWorldPackageForTests } from '../test/world-fixtures';

const loadDefaultWorldPackage = loadTrainingWorldPackageForTests;

describe('world loader & validation', () => {
  it('loads the baked training-400m render package', () => {
    const pkg = loadDefaultWorldPackage();
    expect(pkg.mapId).toBe(DEFAULT_WORLD_ID);
    expect(pkg.formatVersion).toBe(1);
    expect(pkg.terrain.size).toBe(400);
    expect(pkg.terrain.samplesPerSide).toBe(201);
    expect(pkg.terrain.heights).toHaveLength(201 * 201);
    expect(pkg.chunkSize).toBe(128);
    expect(pkg.chunkGrid).toEqual({ minX: -2, minZ: -2, countX: 4, countZ: 4 });
    expect(pkg.chunks).toHaveLength(16);
    expect(pkg.prefabs).toHaveLength(9);
    expect(pkg.controlPoints.map((cp) => cp.id)).toEqual(['A', 'B', 'C']);
    expect(pkg.spawnZones.map((zone) => zone.team)).toEqual(['blue', 'red']);
    expect(pkg.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects malformed packages with field paths', () => {
    const pkg = loadDefaultWorldPackage();
    expect(() => loadWorldPackage(null)).toThrow(WorldPackageError);
    expect(() => loadWorldPackage({ ...pkg, formatVersion: 2 })).toThrow(/formatVersion/);
    expect(() =>
      loadWorldPackage({
        ...pkg,
        terrain: { ...pkg.terrain, heights: pkg.terrain.heights.slice(0, 10) },
      }),
    ).toThrow(/terrain\.heights/);
    expect(() =>
      validateWorldPackage({ ...pkg, chunks: pkg.chunks.slice(0, 3) }),
    ).toThrow(/chunks 数量/);
    const badChunk = {
      ...pkg.chunks[0],
      instances: [
        {
          id: 'bad',
          prefabId: 'missing-prefab',
          position: [0, 0, 0],
          bounds: { min: [-1, 0, -1], max: [1, 1, 1] },
        },
      ],
    };
    expect(() =>
      validateWorldPackage({ ...pkg, chunks: [badChunk, ...pkg.chunks.slice(1)] }),
    ).toThrow(/prefabId 未在 prefabs 中定义/);
  });

  it('loads and validates the saltline-2km baked render package', async () => {
    const pkg = await loadWorldPackageById('saltline-2km');
    expect(pkg.mapId).toBe('saltline-2km');
    expect(pkg.formatVersion).toBe(1);
    expect(pkg.terrain.size).toBe(2048);
    expect(pkg.playableSize).toBe(1536);
    expect(pkg.terrain.resolution).toBe(2);
    expect(pkg.terrain.samplesPerSide).toBe(1025);
    expect(pkg.terrain.heights).toHaveLength(1025 * 1025);
    expect(pkg.terrain.renderResolution).toBe(4);
    expect(pkg.chunkSize).toBe(128);
    expect(pkg.chunkGrid).toEqual({ minX: -8, minZ: -8, countX: 16, countZ: 16 });
    expect(pkg.chunks).toHaveLength(256);
    expect(pkg.prefabs.map((p) => p.id)).toEqual(
      expect.arrayContaining(['tree-pine', 'warehouse-24x8x16', 'house-12x5x10', 'bunker-10x3.5x8']),
    );
    expect(pkg.controlPoints).toHaveLength(5);
    const owners = Object.fromEntries(pkg.controlPoints.map((cp) => [cp.id, cp.initialOwner]));
    expect(owners).toEqual({ A: 'blue', B: 'neutral', C: 'neutral', D: 'neutral', E: 'red' });
    expect(pkg.controlPoints.every((cp) => cp.name.length > 0 && cp.radius > 0)).toBe(true);
    expect(pkg.spawnZones.map((zone) => zone.team)).toEqual(['blue', 'red']);
    expect(pkg.spawnZones.every((zone) => zone.points.length >= 4)).toBe(true);
    expect(pkg.vehicleSpawns).toHaveLength(8);
    const vehicles = new Set(pkg.vehicleSpawns.map((v) => v.vehicle));
    expect(vehicles).toEqual(new Set(['apc', 'truck', 'helicopter']));
    expect(pkg.vehicleSpawns.every((v) => (v.cooldownSeconds ?? 0) > 0)).toBe(true);
    expect(pkg.contentHash).toMatch(/^[0-9a-f]{64}$/);
    // Hills terrain should not be flat.
    expect(Math.max(...pkg.terrain.heights.slice(0, 5000)) - Math.min(...pkg.terrain.heights.slice(0, 5000))).toBeGreaterThan(0.1);
  });

  it('rejects invalid optional metadata fields', () => {
    const pkg = loadDefaultWorldPackage();
    expect(() =>
      validateWorldPackage({
        ...pkg,
        terrain: { ...pkg.terrain, renderResolution: 3 },
      }),
    ).toThrow(/renderResolution/);
    expect(() =>
      validateWorldPackage({
        ...pkg,
        controlPoints: [{ ...pkg.controlPoints[0], initialOwner: 'purple' }],
      }),
    ).toThrow(/initialOwner/);
  });

  it('samples flat terrain height', () => {
    const pkg = loadDefaultWorldPackage();
    expect(sampleHeight(pkg.terrain, 0, 0)).toBe(0);
    expect(sampleHeight(pkg.terrain, 150, -150)).toBe(0);
  });

  it('verifies contentHash when WebCrypto is available', async () => {
    const pkg = loadDefaultWorldPackage();
    const result = await verifyWorldPackageHash(pkg);
    if (result) {
      expect(result.expected).toBe(pkg.contentHash);
      expect(result.valid).toBe(true);
    } else {
      expect(result).toBeNull();
    }
  });
});
