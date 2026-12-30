import {
  ClientDataError,
  decodeTerrainBinary,
  fetchMaybeGzip,
  readTerrainBinaryInfo,
} from './compact-data';
import { clearMapPackageCacheForTests, loadMapSourceOrderById, loadWorldPackageById } from './map-registry';

function makeTerrainBinary(samplesPerSide: number, heights: number[], scale = 1000): ArrayBuffer {
  const count = heights.length;
  const buffer = new ArrayBuffer(24 + count * 2);
  const view = new DataView(buffer);
  view.setUint8(0, 0x42);
  view.setUint8(1, 0x42);
  view.setUint8(2, 0x54);
  view.setUint8(3, 0x31);
  view.setUint32(4, 1, true);
  view.setUint32(8, 1, true);
  view.setUint32(12, scale, true);
  view.setUint32(16, samplesPerSide, true);
  view.setUint32(20, count, true);
  let offset = 24;
  for (let z = 0; z < samplesPerSide; z += 1) {
    let prev = 0;
    for (let x = 0; x < samplesPerSide; x += 1) {
      const value = Math.round(heights[z * samplesPerSide + x] * scale);
      view.setInt16(offset, value - prev, true);
      offset += 2;
      prev = value;
    }
  }
  return buffer;
}

describe('compact terrain binary format', () => {
  it('round-trips row-delta int16 heights', () => {
    const heights = [0, 1.225, 2.5, 3.75, 2.5, 1.125, -0.25, 0.5, 0];
    const buffer = makeTerrainBinary(3, heights);
    const info = readTerrainBinaryInfo(buffer);
    expect(info).toEqual({ samplesPerSide: 3, sampleCount: 9, scale: 1000 });
    const decoded = decodeTerrainBinary(buffer);
    expect(Array.from(decoded)).toEqual(Array.from(new Float32Array(heights)));
  });

  it('rejects invalid magic, dimensions and truncation', () => {
    expect(() => decodeTerrainBinary(new ArrayBuffer(4))).toThrow(ClientDataError);
    const bad = makeTerrainBinary(2, [0, 0, 0, 0]);
    new DataView(bad).setUint8(0, 0x58);
    expect(() => decodeTerrainBinary(bad)).toThrow(/magic/);
    const truncated = makeTerrainBinary(2, [0, 0, 0, 0]).slice(0, 26);
    expect(() => decodeTerrainBinary(truncated)).toThrow(/长度/);
  });

  it('gunzips fetched payloads transparently', async () => {
    const raw = makeTerrainBinary(2, [1, 2, 3, 4]);
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(raw));
        controller.close();
      },
    });
    const compressed = source.pipeThrough(
      new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    );
    const gz = new Uint8Array(await new Response(compressed).arrayBuffer());
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => String(gz.length) },
      arrayBuffer: async () => gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength),
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const progress: number[] = [];
      const decodedBuffer = await fetchMaybeGzip('/maps/test/terrain.bin.gz', {
        onProgress: (value) => progress.push(value),
      });
      expect(Array.from(decodeTerrainBinary(decodedBuffer))).toEqual([1, 2, 3, 4]);
      expect(progress.at(-1)).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('surfaces HTTP failures with the asset URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
    try {
      await expect(fetchMaybeGzip('/maps/missing/terrain.bin.gz')).rejects.toThrow(
        /HTTP 404/,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('compact map assets match baked data', () => {
  afterEach(() => clearMapPackageCacheForTests());

  it('saltline-2km decodes to the same heights (<=1mm) and preserves baked hashes', async () => {
    const pkg = await loadWorldPackageById('saltline-2km');
    expect(pkg.terrain.heights).toBeInstanceOf(Float32Array);
    expect(pkg.terrain.heights).toHaveLength(1025 * 1025);
    // Hashes preserved from shared/maps/saltline-2km/baked/render.json (server hash gate unchanged).
    expect(pkg.contentHash).toBe(
      'a75e374d23a9dfe0e53a58d12860c1cf3e53fe56e5ab4de3c83080d9f79c12be',
    );
    expect(pkg.sourceHash).toBe(
      '38b84f9631464955ee61884314ec5a2ef31067882933a68d0f8e03c6b89d0531',
    );
    // First row sample values from the baked heightfield.
    expect(pkg.terrain.heights[0]).toBeCloseTo(2.885, 4);
    expect(pkg.terrain.heights[1]).toBeCloseTo(2.873, 4);
  });

  it('golden-frontline loads compact map/source assets under the lazy pipeline', async () => {
    const fetchSpy = vi.fn(globalThis.fetch);
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const pkg = await loadWorldPackageById('golden-frontline');
      expect(pkg.mapId).toBe('golden-frontline');
      expect(pkg.terrain.size).toBe(1024);
      expect(pkg.playableSize).toBe(400);
      expect(pkg.terrain.resolution).toBe(2);
      expect(pkg.terrain.renderResolution).toBe(4);
      expect(pkg.terrain.heights).toHaveLength(513 * 513);
      expect(pkg.chunks).toHaveLength(64);
      expect(pkg.controlPoints.map((cp) => cp.id)).toEqual(['A', 'B', 'C']);
      expect(pkg.vehicleSpawns).toHaveLength(0);
      expect(pkg.contentHash).toBe(
        '38d1c9e3971ab02c71103dda629cb193050a1a0e5b5b24eb44da78ce20530334',
      );
      expect(pkg.sourceHash).toBe(
        'ab0e9f930e0e6e3be2e525e40e3bf903f6d666105b47784d3ff17730ffd7cdbc',
      );
      const order = await loadMapSourceOrderById('golden-frontline');
      expect(order?.mapId).toBe('golden-frontline');
      expect(order?.instances).toHaveLength(285);
      const urls = fetchSpy.mock.calls.map((call) => String(call[0]));
      expect(urls).toContain('/maps/golden-frontline/render.meta.json');
      expect(urls).toContain('/maps/golden-frontline/terrain.bin.gz');
      expect(urls).toContain('/maps/golden-frontline/source.order.json');
      expect(urls.some((url) => url.endsWith('/render.json'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('training-400m is loaded on demand independently of saltline', async () => {
    const fetchSpy = vi.fn(globalThis.fetch);
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const pkg = await loadWorldPackageById('training-400m');
      expect(pkg.mapId).toBe('training-400m');
      expect(pkg.terrain.heights).toHaveLength(201 * 201);
      const urls = fetchSpy.mock.calls.map((call) => String(call[0]));
      expect(urls).toContain('/maps/training-400m/render.meta.json');
      expect(urls).toContain('/maps/training-400m/terrain.bin.gz');
      expect(urls.some((url) => url.includes('saltline-2km'))).toBe(false);
      expect(urls.some((url) => url.includes('render.json'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
