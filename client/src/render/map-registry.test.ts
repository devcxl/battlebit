import {
  AVAILABLE_MAPS,
  DEFAULT_MAP_ID,
  buildWorldHref,
  getMapDefinition,
  loadWorldPackageById,
  parseWorldQuery,
} from './map-registry';

describe('map registry', () => {
  it('lists the legacy 400m debug map and the 2km official map', () => {
    expect(DEFAULT_MAP_ID).toBe('saltline-2km');
    expect(AVAILABLE_MAPS.map((m) => m.id)).toEqual(['training-400m', 'saltline-2km', 'golden-frontline']);
    const legacy = getMapDefinition('training-400m')!;
    expect(legacy.official).toBe(false);
    expect(legacy.recommendedPlayers).toBe(32);
    const next = getMapDefinition('saltline-2km')!;
    expect(next.official).toBe(true);
    expect(next.recommendedPlayers).toBe(256);
    expect(next.defaultMode).toBe('conquest-256');
    const golden = getMapDefinition('golden-frontline')!;
    expect(golden.official).toBe(true);
    expect(golden.recommendedPlayers).toBe(16);
    expect(golden.defaultMode).toBe('golden');
  });

  it('parses ?map and ?debug query parameters', () => {
    expect(parseWorldQuery('')).toEqual({
      mapId: 'saltline-2km',
      debug: false,
      requestedMapId: null,
    });
    expect(parseWorldQuery('?map=training-400m&debug=1')).toEqual({
      mapId: 'training-400m',
      debug: true,
      requestedMapId: 'training-400m',
    });
    expect(parseWorldQuery('?map=unknown&debug=true')).toEqual({
      mapId: 'saltline-2km',
      debug: true,
      requestedMapId: 'unknown',
    });
    expect(buildWorldHref('saltline-2km', false)).toBe('/');
    expect(buildWorldHref('training-400m', false)).toBe('/?map=training-400m');
    expect(buildWorldHref('saltline-2km', true)).toBe('/?debug=1');
  });

  it('rejects unknown map ids with a readable error', async () => {
    await expect(loadWorldPackageById('missing-map')).rejects.toThrow(/未知地图/);
  });

  it('exposes URL loading for arbitrary map packages', async () => {
    const raw = { formatVersion: 1 };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => raw,
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { loadWorldPackageFromUrl } = await import('./map-registry');
      await expect(loadWorldPackageFromUrl('/maps/custom/render.json')).rejects.toThrow(
        /mapId/,
      );
      expect(fetchMock).toHaveBeenCalledWith('/maps/custom/render.json', {
        signal: undefined,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
