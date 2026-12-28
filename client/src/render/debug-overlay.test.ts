import {
  ALL_DEBUG_LAYERS,
  DEBUG_LAYER_IDS,
  DebugOverlay,
  buildHeightfieldWireframe,
  collectCollisionBoxes,
  parseDebugQuery,
} from './debug-overlay';
import { loadWorldPackageById } from './map-registry';
import { loadTrainingWorldPackageForTests } from '../test/world-fixtures';

const loadDefaultWorldPackage = loadTrainingWorldPackageForTests;

describe('debug overlay data mapping', () => {
  it('reconstructs all static collision boxes for legacy 400m map', () => {
    const pkg = loadDefaultWorldPackage();
    const boxes = collectCollisionBoxes(pkg);
    expect(boxes).toHaveLength(21);
    expect(boxes.filter((b) => b.destructible)).toHaveLength(5);
    const crate = boxes.find((b) => b.id === 'crate-1/body');
    expect(crate).toMatchObject({
      min: [-61.5, 0, -41.5],
      max: [-58.5, 1.5, -38.5],
      destructible: true,
      material: 'wood',
    });
  });

  it('builds debug layers and maps counts for both maps', async () => {
    const legacyPkg = loadDefaultWorldPackage();
    const legacy = new DebugOverlay(legacyPkg);
    try {
      let state = legacy.getState();
      expect(state.enabled).toBe(false);
      expect(state.layers).toEqual(ALL_DEBUG_LAYERS);
      expect(state.counts).toEqual({
        collisionBoxes: 21,
        destructibleBoxes: 5,
        heightfieldSegments: buildHeightfieldWireframe(legacyPkg).segments,
        controlPoints: 3,
        spawnZones: 2,
        spawnPoints: 8,
        vehicleSpawns: 6,
      });
      expect(legacy.root.visible).toBe(false);
      expect(legacy.getLayerGroup('collision').children).toHaveLength(21);
      expect(legacy.getLayerGroup('controlPoints').children.length).toBeGreaterThan(0);
      expect(legacy.getLayerGroup('heightfield').children).toHaveLength(1);
      expect(legacy.getLayerGroup('spawnZones').children.length).toBeGreaterThan(0);
      expect(legacy.getLayerGroup('vehicleSpawns').children).toHaveLength(6);

      legacy.setEnabled(true);
      expect(legacy.root.visible).toBe(true);
      legacy.setLayer('heightfield', false);
      expect(legacy.getLayerGroup('heightfield').visible).toBe(false);
      expect(legacy.getState().layers.heightfield).toBe(false);
      expect(legacy.toggleLayer('collision')).toBe(false);
      expect(legacy.getLayerGroup('collision').visible).toBe(false);
      legacy.toggle();
      expect(legacy.isEnabled()).toBe(false);
    } finally {
      legacy.dispose();
    }

    const newPkg = await loadWorldPackageById('saltline-2km');
    const next = new DebugOverlay(newPkg);
    try {
      const state = next.getState();
      expect(state.counts.collisionBoxes).toBeGreaterThan(200);
      expect(state.counts.destructibleBoxes).toBeGreaterThan(0);
      expect(state.counts.controlPoints).toBe(5);
      expect(state.counts.spawnZones).toBe(2);
      expect(state.counts.spawnPoints).toBe(16);
      expect(state.counts.vehicleSpawns).toBe(8);
      expect(state.counts.heightfieldSegments).toBeGreaterThan(1000);
      expect(next.getLayerGroup('vehicleSpawns').children).toHaveLength(8);
      const cpA = next.getLayerGroup('controlPoints').getObjectByName('control-point:A');
      expect(cpA?.userData).toMatchObject({
        kind: 'debug-control-point',
        id: 'A',
        initialOwner: 'blue',
        radius: 70,
      });
      const vehicle = next.getLayerGroup('vehicleSpawns').getObjectByName('vehicle-spawn:red-heli-1');
      expect(vehicle?.userData).toMatchObject({
        kind: 'debug-vehicle-spawn',
        team: 'red',
        vehicle: 'helicopter',
        cooldownSeconds: 240,
      });
      next.setLayers({ collision: false, vehicleSpawns: true });
      expect(next.getLayerGroup('collision').visible).toBe(false);
      expect(next.getLayerGroup('spawnZones').visible).toBe(true);
    } finally {
      next.dispose();
    }
  });

  it('parses debug URL query and layer filters', () => {
    expect(parseDebugQuery('')).toEqual({ enabled: false, layers: ALL_DEBUG_LAYERS });
    expect(parseDebugQuery('?debug=1')).toEqual({ enabled: true, layers: ALL_DEBUG_LAYERS });
    expect(parseDebugQuery('?debug=true&layers=collision,controlPoints')).toEqual({
      enabled: true,
      layers: {
        collision: true,
        heightfield: false,
        controlPoints: true,
        spawnZones: false,
        vehicleSpawns: false,
      },
    });
    expect(parseDebugQuery('?debug=1&layers=all').layers).toEqual(ALL_DEBUG_LAYERS);
    expect(DEBUG_LAYER_IDS).toEqual([
      'collision',
      'heightfield',
      'controlPoints',
      'spawnZones',
      'vehicleSpawns',
    ]);
  });
});
