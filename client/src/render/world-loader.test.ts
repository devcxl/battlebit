import {
  DEFAULT_WORLD_ID,
  loadDefaultWorldPackage,
  loadWorldPackage,
  verifyWorldPackageHash,
} from './world-loader';
import { sampleHeight, validateWorldPackage, WorldPackageError } from './world-package';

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
