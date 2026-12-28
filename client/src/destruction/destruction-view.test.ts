import * as THREE from 'three';
import trainingCollision from '../../../shared/maps/training-400m/baked/collision.json';
import {
  EventKind,
  PartState,
  decodeDestructionState,
  decodeEvent,
  encodeDestructionState,
  encodeEvent,
  type DestructionState,
  type Event,
  type RubbleBoxState,
} from '../protocol';
import {
  buildWorld,
  disposeBuiltWorld,
  isPartVisualHidden,
  setPartVisualHidden,
  trianglesOf,
} from '../render/chunk-builder';
import { computeFrameStats, RENDER_BUDGET } from '../render/stats';
import { loadMapSourceOrderById, loadWorldPackageById } from '../render/map-registry';
import { loadTrainingWorldPackageForTests } from '../test/world-fixtures';


import { validateWorldPackage, type RenderPackage } from '../render/world-package';
import { DebrisPool } from './debris-pool';
import { DestructionView } from './destruction-view';
import { buildDestructionMapData } from './map-data';
import { DestructionMirror } from './mirror';
import { deriveRubbleBoxes, loadDestructionClientConfig, normalizeDestructionConfig } from './rubble-rule';

const loadDefaultWorldPackage = loadTrainingWorldPackageForTests;

function manualKeyframe(
  parts: number,
  states: number[],
  hp: number[],
  rubble: RubbleBoxState[] = [],
  tick = 1,
): DestructionState {
  return { tick, partStates: states.slice(0, parts), partHP: hp.slice(0, parts), rubble };
}

function makeHousePackage(): RenderPackage {
  const heights = Array.from({ length: 9 }, () => 0);
  return validateWorldPackage({
    formatVersion: 1,
    mapId: 'house-test',
    sourceHash: '',
    contentHash: '',
    terrain: { size: 100, resolution: 50, samplesPerSide: 3, heights },
    bounds: { min: [-50, 0, -50], max: [50, 6, 50] },
    playableSize: 100,
    chunkSize: 128,
    chunkGrid: { minX: 0, minZ: 0, countX: 1, countZ: 1 },
    chunks: [
      {
        id: '0_0',
        coord: [0, 0],
        origin: [0, 0, 0],
        size: 128,
        instances: [
          {
            id: 'house-1',
            prefabId: 'house',
            position: [10, 0, 20],
            bounds: { min: [4, 0, 15], max: [16, 5, 25] },
          },
        ],
      },
    ],
    prefabs: [
      {
        id: 'house',
        kind: 'house',
        parts: [
          {
            id: 'wall-a',
            material: 'concrete',
            localBox: { min: [-2, 0, -2], max: [2, 4, -1.5] },
            collidable: true,
            destructible: true,
            hp: 100,
            type: 'wall',
            weight: 1,
            debris: [
              { min: [-2, 0, -2], max: [0, 2, -1.5] },
              { min: [0, 0, -2], max: [2, 2, -1.5] },
            ],
            debrisShape: 'box',
          },
          {
            id: 'wall-b',
            material: 'concrete',
            localBox: { min: [-2, 0, 1.5], max: [2, 4, 2] },
            collidable: true,
            destructible: true,
            hp: 100,
            type: 'wall',
            weight: 1,
            debris: [{ min: [-2, 0, 1.5], max: [2, 2, 2] }],
            debrisShape: 'box',
          },
          {
            id: 'roof',
            material: 'wood',
            localBox: { min: [-2.5, 4, -2.5], max: [2.5, 4.5, 2.5] },
            collidable: true,
            destructible: false,
            type: 'roof',
          },
        ],
      },
    ],
    controlPoints: [],
    spawnZones: [],
    vehicleSpawns: [],
  });
}

describe('destruction map index and mirror merging', () => {
  it('aligns part indices with server collision staticBoxes order', async () => {
    const pkg = loadDefaultWorldPackage();
    const sourceOrder = await loadMapSourceOrderById('training-400m');
    const mapData = buildDestructionMapData(pkg, sourceOrder);
    const serverIds = (trainingCollision as { staticBoxes: Array<{ id: string }> }).staticBoxes.map(
      (b) => b.id,
    );
    expect(mapData.indexAligned).toBe(true);
    expect(mapData.parts.map((p) => p.id)).toEqual(serverIds);
    expect(mapData.parts).toHaveLength(21);
    expect(mapData.partById.get('center-cover-1/body')?.debris).toHaveLength(8);
    expect(mapData.partById.get('crate-1/body')?.hp).toBe(150);
  });

  it('decodes keyframes and merges incremental events idempotently', () => {
    const mapData = buildDestructionMapData(makeHousePackage(), [
      { id: 'house-1', prefab: 'house' },
    ]);
    const config = loadDestructionClientConfig();
    const mirror = new DestructionMirror(mapData, config);
    expect(mapData.parts.map((p) => p.id)).toEqual([
      'house-1/wall-a',
      'house-1/wall-b',
      'house-1/roof',
    ]);

    // Keyframe roundtrip through wire encoding.
    const initial = manualKeyframe(3, [0, 0, 0], [100, 100, 0], [], 1);
    const decoded = decodeDestructionState(encodeDestructionState(initial));
    expect(decoded).toEqual(initial);
    expect(mirror.applyKeyframe(decoded)?.kind).toBe('keyframe');
    expect(mirror.summary()).toMatchObject({
      partCount: 3,
      intact: 3,
      damaged: 0,
      destroyed: 0,
      rubbleParts: 0,
    });

    // Event decode + apply.
    const damagedEv: Event = {
      kind: EventKind.PartDamaged,
      tick: 10,
      actorId: 7,
      targetId: 0,
      text: 'house-1/wall-a',
      param1: 0,
      param2: 60,
      value: 40,
    };
    const decodedEv = decodeEvent(encodeEvent(damagedEv));
    expect(decodedEv.kind).toBe(EventKind.PartDamaged);
    expect(decodedEv.param2).toBe(60);
    const changes = mirror.applyEvent(decodedEv);
    expect(changes).toHaveLength(1);
    expect(mirror.getState(0)).toBe(PartState.Damaged);
    expect(mirror.getHP(0)).toBe(60);
    // Duplicate / older damage is idempotent (no healing or duplicate change).
    expect(mirror.applyEvent({ ...damagedEv, tick: 11, param2: 70 })).toEqual([]);
    expect(mirror.applyEvent({ ...damagedEv, tick: 9, param2: 30 })).toEqual([]);
    expect(mirror.getHP(0)).toBe(60);

    // Destroy, then duplicate destroy is ignored.
    const destroyEv: Event = {
      kind: EventKind.PartDestroyed,
      tick: 12,
      actorId: 7,
      targetId: 0,
      text: 'house-1/wall-b',
      param1: 1,
      param2: 0,
      value: 100,
    };
    expect(mirror.applyEvent(destroyEv)).toHaveLength(1);
    expect(mirror.getState(1)).toBe(PartState.Destroyed);
    expect(mirror.getHP(1)).toBe(0);
    expect(mirror.applyEvent(destroyEv)).toEqual([]);

    // Collapse event: remaining non-destroyed parts -> rubble, rubble boxes derived.
    const collapseEv: Event = {
      kind: EventKind.StructureCollapsed,
      tick: 13,
      actorId: 7,
      targetId: 0,
      text: 'house-1',
      param1: 2,
      param2: 1,
      value: 0.5,
    };
    const collapseChanges = mirror.applyEvent(collapseEv);
    expect(collapseChanges).toHaveLength(1);
    expect(mirror.getState(0)).toBe(PartState.Rubble);
    expect(mirror.getState(1)).toBe(PartState.Destroyed);
    expect(mirror.getState(2)).toBe(PartState.Rubble);
    expect(mirror.isCollapsed('house-1')).toBe(true);
    expect(mirror.getRubbleBoxes()).toHaveLength(1);
    expect(mirror.applyEvent(collapseEv)).toEqual([]);

    // Late keyframe older than applied keyframe tick is ignored.
    expect(mirror.applyKeyframe({ ...initial, tick: 0 })).toBeNull();
  });
});

describe('destruction visual view', () => {
  it('hides destroyed part geometry and reuses pooled debris without collisions', () => {
    const pkg = loadDefaultWorldPackage();
    const world = buildWorld(pkg);
    const scene = new THREE.Scene();
    const config = loadDestructionClientConfig();
    let view: DestructionView | null = null;
    try {
      // training-400m source instance order (matches server collision staticBoxes).
      const ordered = [
        { id: 'center-cover-1', prefab: 'center-cover-8x2x4' },
        { id: 'center-cover-2', prefab: 'center-cover-4x2x8' },
        { id: 'north-wall', prefab: 'wall-40x4x2' },
        { id: 'north-building', prefab: 'building-16x5x15' },
        { id: 'south-wall', prefab: 'wall-40x4x2' },
        { id: 'south-building', prefab: 'building-16x5x15' },
        { id: 'east-wall', prefab: 'wall-2x4x40' },
        { id: 'east-platform', prefab: 'platform-10x2x20' },
        { id: 'west-wall', prefab: 'wall-2x4x40' },
        { id: 'west-platform', prefab: 'platform-10x2x20' },
        { id: 'crate-1', prefab: 'crate-3x1.5x3' },
        { id: 'crate-2', prefab: 'crate-3x1.5x3' },
        { id: 'crate-3', prefab: 'crate-3x1.5x3' },
        { id: 'crate-4', prefab: 'crate-3x1.5x3' },
        { id: 'stairs-1-step1', prefab: 'stairs-step-4x0.5x4' },
        { id: 'stairs-1-step2', prefab: 'stairs-step-4x0.5x4' },
        { id: 'stairs-1-step3', prefab: 'stairs-step-4x0.5x4' },
        { id: 'pillar-a-1', prefab: 'pillar-2x3x2' },
        { id: 'pillar-a-2', prefab: 'pillar-2x3x2' },
        { id: 'pillar-a-3', prefab: 'pillar-2x3x2' },
        { id: 'pillar-a-4', prefab: 'pillar-2x3x2' },
      ];
      view = new DestructionView({
        pkg,
        world,
        scene,
        sourceOrder: ordered,
        config,
        debrisCapacity: 8,
      });
      expect(view.mapData.parts).toHaveLength(21);

      // Initial keyframe all intact.
      const initialStates = view.mapData.parts.map(() => 0);
      const initialHP = view.mapData.parts.map((p) => p.hp);
      expect(
        view.applyKeyframe(manualKeyframe(21, initialStates, initialHP, [], 1)),
      ).toBe(true);
      expect(view.getPartStatus('center-cover-1/body')?.hidden).toBe(false);

      // Hide a destructible part directly via chunk-builder helper.
      const coverMeshHandle = world.partVisuals.get('center-cover-1/body');
      expect(coverMeshHandle).toBeDefined();
      const beforeTris = trianglesOf(coverMeshHandle!.record.mesh.geometry);
      expect(setPartVisualHidden(world, 'center-cover-1/body', true)).toBe(true);
      expect(isPartVisualHidden(world, 'center-cover-1/body')).toBe(true);
      expect(trianglesOf(coverMeshHandle!.record.mesh.geometry)).toBeLessThan(beforeTris);
      expect(setPartVisualHidden(world, 'center-cover-1/body', false)).toBe(true);
      expect(trianglesOf(coverMeshHandle!.record.mesh.geometry)).toBe(beforeTris);

      // Damage event updates HP/state without hiding geometry.
      expect(view.debugDamagePart('center-cover-1/body', 300, 100)).toBe(true);
      const damaged = view.getPartStatus('center-cover-1/body');
      expect(damaged).toMatchObject({ state: PartState.Damaged, hp: 300, hidden: false });
      expect(view.getRubbleBoxes()).toHaveLength(0);
      // Duplicate damage is idempotent.
      expect(view.debugDamagePart('center-cover-1/body', 300, 100)).toBe(false);
      expect(view.debugDamagePart('center-cover-1/body', 200, 100)).toBe(true);

      // Destroy event hides part and spawns its 8 prefab debris pieces.
      expect(view.debugDestroyPart('center-cover-1/body')).toBe(true);
      const destroyed = view.getPartStatus('center-cover-1/body');
      expect(destroyed).toMatchObject({ state: PartState.Destroyed, hp: 0, hidden: true, visualHidden: true });
      const debrisAfterFirst = view.getSummary().debris;
      expect(debrisAfterFirst.active).toBe(8);
      expect(debrisAfterFirst.allocated).toBe(8);
      expect(debrisAfterFirst.capacity).toBe(8);
      // Duplicate destroy does not spawn more debris.
      expect(view.debugDestroyPart('center-cover-1/body')).toBe(false);
      expect(view.getSummary().debris.spawned).toBe(8);

      // Destroy second part -> debris slots are reused from the pool.
      expect(view.debugDestroyPart('crate-1/body')).toBe(true);
      const debrisAfterSecond = view.getSummary().debris;
      expect(debrisAfterSecond.spawned).toBe(16);
      expect(debrisAfterSecond.reused).toBeGreaterThan(0);
      expect(debrisAfterSecond.allocated).toBeLessThanOrEqual(8);
      expect(debrisAfterSecond.active).toBeLessThanOrEqual(debrisAfterSecond.capacity);

      // Update animation: objects/geometry never reallocated; expires after fixed lifetime.
      const geometryRef = view.debrisPool.geometry;
      const materialRef = view.debrisPool.material;
      const slotRef = view.debrisPool.getSlot(0);
      for (let i = 0; i < 120; i += 1) view.update(1 / 60);
      expect(view.debrisPool.geometry).toBe(geometryRef);
      expect(view.debrisPool.material).toBe(materialRef);
      expect(view.debrisPool.getSlot(0)).toBe(slotRef);
      expect(view.getSummary().debris.runtimeObjectAllocations).toBe(0);
      for (let i = 0; i < 60; i += 1) view.update(1 / 60);
      expect(view.getSummary().debris.active).toBe(0);
      expect(view.debrisPool.mesh.visible).toBe(false);

      // Re-use after expiry still allocates no new slot objects and uses existing slots.
      expect(view.debugDestroyPart('crate-2/body')).toBe(true);
      expect(view.debrisPool.getSlot(0)).toBe(slotRef);
      expect(view.getSummary().debris.reused).toBeGreaterThan(0);
      expect(world.partVisuals.has('crate-2/body')).toBe(true);
    } finally {
      view?.dispose();
      disposeBuiltWorld(world);
    }
  });

  it('collapses remaining parts into rubble visual matching server rubble boxes', async () => {
    const salt = await loadWorldPackageById('saltline-2km');
    const sourceOrder = await loadMapSourceOrderById('saltline-2km');
    const config = loadDestructionClientConfig();
    const mapData = buildDestructionMapData(salt, sourceOrder);
    expect(mapData.indexAligned).toBe(true);
    expect(mapData.parts).toHaveLength(261);

    // Server-generated rubble boxes for cp-a-house (critical wall-west destroyed).
    // Produced by server/internal/destruction with shared/data/destruction.json.
    const serverRubble: RubbleBoxState[] = [
      {
        id: 'rubble/cp-a-house/0',
        instanceId: 'cp-a-house',
        minX: -554.39999999999998,
        minY: 1.5640000000000001,
        minZ: -389.39999999999998,
        maxX: -548,
        maxY: 3.1640000000000001,
        maxZ: -378.60000000000002,
      },
      {
        id: 'rubble/cp-a-house/1',
        instanceId: 'cp-a-house',
        minX: -548,
        minY: 1.5640000000000001,
        minZ: -389.39999999999998,
        maxX: -541.60000000000002,
        maxY: 3.1640000000000001,
        maxZ: -378.60000000000002,
      },
    ];
    const derived = deriveRubbleBoxes(mapData.instances.get('cp-a-house')!, config);
    expect(derived).toHaveLength(serverRubble.length);
    for (let i = 0; i < serverRubble.length; i += 1) {
      expect(derived[i].id).toBe(serverRubble[i].id);
      expect(derived[i].instanceId).toBe(serverRubble[i].instanceId);
      for (const key of ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'] as const) {
        expect(derived[i][key]).toBeCloseTo(serverRubble[i][key], 9);
      }
    }

    // Visual check with synthetic house world + real server saltline house data via mirror.
    const housePkg = makeHousePackage();
    const world = buildWorld(housePkg);
    const scene = new THREE.Scene();
    let view: DestructionView | null = null;
    try {
      view = new DestructionView({
        pkg: housePkg,
        world,
        scene,
        sourceOrder: [{ id: 'house-1', prefab: 'house' }],
        config,
      });
      const parts = view.mapData.parts;
      const initialHP = parts.map((p) => p.hp);
      expect(
        view.applyKeyframe(manualKeyframe(3, [0, 0, 0], initialHP, [], 1)),
      ).toBe(true);
      // Destroy wall-b then collapse instance: wall-a + roof become rubble, roof hidden.
      expect(view.debugDestroyPart('house-1/wall-b')).toBe(true);
      expect(view.getPartStatus('house-1/wall-b')?.visualHidden).toBe(true);
      expect(view.debugCollapseInstance('house-1', 2, 0.4)).toBe(true);
      expect(view.getPartStatus('house-1/wall-a')?.state).toBe(PartState.Rubble);
      expect(view.getPartStatus('house-1/wall-b')?.state).toBe(PartState.Destroyed);
      expect(view.getPartStatus('house-1/roof')?.state).toBe(PartState.Rubble);
      expect(view.getPartStatus('house-1/roof')?.visualHidden).toBe(true);
      expect(view.getPartStatus('house-1/wall-a')?.visualHidden).toBe(true);
      const localRubble = view.getRubbleBoxes();
      expect(localRubble).toHaveLength(1);
      expect(localRubble[0]).toMatchObject({
        id: 'rubble/house-1/0',
        instanceId: 'house-1',
      });
      // Rendered rubble matrix bounds exactly equal derived/protocol box values.
      const rendered = view.rubbleRenderer.getRenderedBounds(0);
      expect(rendered).not.toBeNull();
      expect(rendered!.id).toBe(localRubble[0].id);
      expect(rendered!.min[0]).toBeCloseTo(localRubble[0].minX, 3);
      expect(rendered!.min[1]).toBeCloseTo(localRubble[0].minY, 3);
      expect(rendered!.min[2]).toBeCloseTo(localRubble[0].minZ, 3);
      expect(rendered!.max[0]).toBeCloseTo(localRubble[0].maxX, 3);
      expect(rendered!.max[1]).toBeCloseTo(localRubble[0].maxY, 3);
      expect(rendered!.max[2]).toBeCloseTo(localRubble[0].maxZ, 3);

      // New join / keyframe recovery: server authoritative keyframe resets local visuals.
      const serverState = manualKeyframe(
        3,
        [PartState.Rubble, PartState.Destroyed, PartState.Rubble],
        [0, 0, 0],
        serverRubble,
        50,
      );
      const expectedKeyframe = decodeDestructionState(encodeDestructionState(serverState));
      expect(view.applyKeyframe(expectedKeyframe)).toBe(true);
      expect(view.getSummary().debris.active).toBe(0);
      const recovered = view.getRubbleBoxes();
      expect(recovered).toEqual(serverState.rubble);
      for (let i = 0; i < serverRubble.length; i += 1) {
        const bounds = view.rubbleRenderer.getRenderedBounds(i);
        expect(bounds).not.toBeNull();
        expect(bounds!.min[0]).toBeCloseTo(serverRubble[i].minX, 3);
        expect(bounds!.min[1]).toBeCloseTo(serverRubble[i].minY, 3);
        expect(bounds!.min[2]).toBeCloseTo(serverRubble[i].minZ, 3);
        expect(bounds!.max[0]).toBeCloseTo(serverRubble[i].maxX, 3);
        expect(bounds!.max[1]).toBeCloseTo(serverRubble[i].maxY, 3);
        expect(bounds!.max[2]).toBeCloseTo(serverRubble[i].maxZ, 3);
      }
      // Late/duplicate events after keyframe are ignored (idempotent).
      expect(
        view.applyEvent({
          kind: EventKind.PartDestroyed,
          tick: 49,
          actorId: 1,
          targetId: 0,
          text: 'house-1/wall-a',
          param1: 0,
          param2: 0,
          value: 100,
        }),
      ).toBe(false);
      // Reset returns to pristine state.
      view.reset();
      expect(view.getSummary().rubbleBoxes).toBe(0);
      expect(view.getSummary().debris.active).toBe(0);
      for (const p of parts) {
        expect(view.getPartStatus(p.id)).toMatchObject({ state: PartState.Intact, hidden: false });
      }
    } finally {
      view?.dispose();
      disposeBuiltWorld(world);
    }
  });

  it('rubble boxes match an authoritative keyframe exactly and debris stays out of collision', () => {
    const pkg = makeHousePackage();
    const world = buildWorld(pkg);
    const scene = new THREE.Scene();
    const view = new DestructionView({
      pkg,
      world,
      scene,
      sourceOrder: [{ id: 'house-1', prefab: 'house' }],
    });
    try {
      const protocolBoxes: RubbleBoxState[] = [
        {
          id: 'rubble/house-1/0',
          instanceId: 'house-1',
          minX: 8,
          minY: 0,
          minZ: 18,
          maxX: 12,
          maxY: 1.5,
          maxZ: 22,
        },
      ];
      const state = manualKeyframe(3, [3, 3, 3], [0, 0, 0], protocolBoxes, 7);
      expect(view.applyKeyframe(state)).toBe(true);
      const rendered = view.rubbleRenderer.getRenderedBounds(0)!;
      expect(rendered.min[0]).toBeCloseTo(8, 5);
      expect(rendered.min[1]).toBeCloseTo(0, 5);
      expect(rendered.min[2]).toBeCloseTo(18, 5);
      expect(rendered.max[0]).toBeCloseTo(12, 5);
      expect(rendered.max[1]).toBeCloseTo(1.5, 5);
      expect(rendered.max[2]).toBeCloseTo(22, 5);
      // Debris pool has no collision world reference and exposes no collision operations.
      expect(view.debrisPool).not.toHaveProperty('world');
      expect(view.rubbleRenderer.getBoxes()).toEqual(protocolBoxes);
    } finally {
      view.dispose();
      disposeBuiltWorld(world);
    }
  });

  it('caps debris pool at capacity and reuses slots under overflow', () => {
    const pool = new DebrisPool({ capacity: 8, lifetimeSeconds: 1 });
    try {
      const box = { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] };
      for (let i = 0; i < 20; i += 1) pool.spawnBox(box, 'concrete', i);
      const stats = pool.getStats();
      expect(stats.capacity).toBe(8);
      expect(stats.active).toBeLessThanOrEqual(8);
      expect(stats.peakActive).toBeLessThanOrEqual(8);
      expect(stats.spawned).toBe(20);
      expect(stats.allocated).toBeLessThanOrEqual(8);
      expect(stats.reused).toBeGreaterThanOrEqual(12);
      expect(pool.mesh.count).toBeLessThanOrEqual(8);
      const geom = pool.geometry;
      const mat = pool.material;
      for (let i = 0; i < 240; i += 1) pool.update(1 / 60);
      expect(pool.getStats().active).toBe(0);
      expect(pool.mesh.visible).toBe(false);
      expect(pool.geometry).toBe(geom);
      expect(pool.material).toBe(mat);
      expect(pool.getStats().runtimeObjectAllocations).toBe(0);
    } finally {
      pool.dispose();
    }
  });

  it('stays within render budget with debris and rubble active', () => {
    const pkg = loadDefaultWorldPackage();
    const world = buildWorld(pkg);
    const scene = new THREE.Scene();
    const view = new DestructionView({
      pkg,
      world,
      scene,
      sourceOrder: [
        { id: 'center-cover-1', prefab: 'center-cover-8x2x4' },
      ],
    });
    try {
      expect(view.debugDestroyPart('center-cover-1/body')).toBe(true);
      view.update(0.016);
      const render = view.getRenderStats();
      expect(render.drawCalls).toBeLessThanOrEqual(2);
      expect(render.debrisActive).toBe(8);
      const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 1400);
      camera.position.set(0, 190, 320);
      camera.lookAt(0, 0, 0);
      const stats = computeFrameStats(world, camera, null, {
        destruction: {
          drawCalls: render.drawCalls,
          triangles: render.triangles,
          debrisActive: render.debrisActive,
          debrisCapacity: render.debrisCapacity,
          rubbleBoxes: render.rubbleBoxes,
        },
      });
      expect(stats.drawCalls).toBeLessThan(RENDER_BUDGET.maxDrawCalls);
      expect(stats.triangles).toBeLessThan(RENDER_BUDGET.maxTriangles);
      expect(stats.budget.withinBudget).toBe(true);
      expect(stats.destruction?.debrisActive).toBe(8);
    } finally {
      view.dispose();
      disposeBuiltWorld(world);
    }
  });

  it('supports config normalization and fallback debris for parts without debris metadata', () => {
    const cfg = normalizeDestructionConfig({});
    expect(cfg.rubble).toEqual({
      heightFraction: 0.3,
      minHeight: 0.6,
      maxHeight: 1.6,
      maxFootprintExtent: 12,
    });
    const pool = new DebrisPool({ capacity: 16 });
    try {
      const mapData = buildDestructionMapData(makeHousePackage(), [
        { id: 'house-1', prefab: 'house' },
      ]);
      const roof = mapData.partById.get('house-1/roof')!;
      const spawned = pool.spawnForPart(roof, 6);
      expect(spawned).toBe(6);
      expect(pool.getStats().active).toBe(6);
    } finally {
      pool.dispose();
    }
  });
});

describe('new join keyframe recovery and incremental consistency', () => {
  it('restores identical part/rubble state for a newly joined client via full keyframe', () => {
    const pkg = makeHousePackage();
    const worldA = buildWorld(pkg);
    const worldB = buildWorld(pkg);
    const viewA = new DestructionView({
      pkg,
      world: worldA,
      scene: new THREE.Scene(),
      sourceOrder: [{ id: 'house-1', prefab: 'house' }],
    });
    const viewB = new DestructionView({
      pkg,
      world: worldB,
      scene: new THREE.Scene(),
      sourceOrder: [{ id: 'house-1', prefab: 'house' }],
    });
    try {
      const parts = viewA.mapData.parts;
      const hp = parts.map((p) => p.hp);
      viewA.applyKeyframe(manualKeyframe(3, [0, 0, 0], hp, [], 1));
      // Damaged wall-a, destroyed wall-b, collapse -> roof rubble.
      viewA.debugDamagePart('house-1/wall-a', 40, 60);
      viewA.debugDestroyPart('house-1/wall-b');
      viewA.debugCollapseInstance('house-1', 2, 0.4);
      viewA.update(0.016);
      expect(viewA.getSummary().debris.active).toBeGreaterThan(0);

      const states = parts.map((p) => viewA.getPartStatus(p.id)!.state);
      const hps = parts.map((p) => viewA.getPartStatus(p.id)!.hp);
      const rubble = viewA.getRubbleBoxes();
      const fullKeyframe: DestructionState = {
        tick: 20,
        partStates: states,
        partHP: hps,
        rubble,
      };
      // Newly joined client receives only the reliable full keyframe.
      expect(viewB.applyKeyframe(decodeDestructionState(encodeDestructionState(fullKeyframe)))).toBe(true);
      for (const p of parts) {
        const a = viewA.getPartStatus(p.id)!;
        const b = viewB.getPartStatus(p.id)!;
        expect(b.state).toBe(a.state);
        expect(b.hp).toBe(a.hp);
        expect(b.hidden).toBe(a.hidden);
        expect(b.visualHidden).toBe(a.visualHidden);
      }
      expect(viewB.getRubbleBoxes()).toEqual(viewA.getRubbleBoxes());
      expect(viewB.rubbleRenderer.getBoxes()).toEqual(viewA.rubbleRenderer.getBoxes());
      // New join starts with no transient debris animation.
      expect(viewB.getSummary().debris.active).toBe(0);
      // Duplicate keyframe same tick is idempotent.
      expect(
        viewB.applyKeyframe(decodeDestructionState(encodeDestructionState(fullKeyframe))),
      ).toBe(true);
      expect(viewB.getRubbleBoxes()).toEqual(viewA.getRubbleBoxes());
    } finally {
      viewA.dispose();
      viewB.dispose();
      disposeBuiltWorld(worldA);
      disposeBuiltWorld(worldB);
    }
  });
});
