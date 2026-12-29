import * as THREE from 'three';
import { AuthorityFlags, MarkerScope, MarkerType, MatchStatus, type BeaconState, type MarkerState, type MatchState } from '../protocol';
import { SnapshotInterpolator, type RenderEntity } from './interpolation';
import { computeWorldMarkers, WorldMarkersView } from './world-markers';

function entity(id: number, x: number, z: number, team: number, extra: Partial<RenderEntity> = {}): RenderEntity {
  return {
    id,
    pos: { x, y: 0, z },
    yaw: 0,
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

function match(overrides: Partial<MatchState> = {}): MatchState {
  return {
    status: MatchStatus.Running,
    blueTickets: 500,
    redTickets: 500,
    timeRemainingMs: 60000,
    elapsedMs: 0,
    durationMs: 60000,
    winner: 0,
    reason: '',
    points: [
      {
        id: 'A',
        name: 'Alpha',
        owner: 1,
        progress: 0.5,
        progressTeam: 1,
        spawnLocked: true,
        posX: 0,
        posY: 0,
        posZ: 0,
        radius: 18,
      },
    ],
    spawns: [],
    dead: false,
    respawnRemainingMs: 0,
    canRespawn: false,
    team: 1,
    tick: 10,
    ...overrides,
  };
}

describe('computeWorldMarkers', () => {
  it('hides the local entity and exposes team/health/armor nameplates', () => {
    const markers = computeWorldMarkers({
      entities: [
        entity(1, 0, 0, 1),
        entity(2, 10, 4, 1, { health: 64, armor: 25 }),
        entity(3, -8, 2, 2, { health: 30 }),
        entity(4, 4, 4, 2, { health: 0, flags: AuthorityFlags.Dead }),
      ],
      localId: 1,
      localTeam: 1,
      origin: { x: 0, y: 0, z: 0 },
    });
    const nameplates = markers.filter((m) => m.kind === 'nameplate');
    expect(nameplates.map((m) => m.id)).toEqual(['2', '3', '4']);
    const mate = nameplates[0];
    expect(mate.text).toContain('队友');
    expect(mate.subtext).toContain('蓝队');
    expect(mate.subtext).toContain('HP 64');
    expect(mate.subtext).toContain('甲 25');
    expect(mate.pos.y).toBeCloseTo(2.05);
    expect(mate.distance).toBeCloseTo(Math.hypot(10, 4));
    const enemy = nameplates[1];
    expect(enemy.text).toContain('敌人');
    expect(enemy.subtext).toContain('红队');
    expect(nameplates[2].subtext).toContain('阵亡');
  });

  it('builds control-point markers with owner/progress/spawn lock/distance and squad placeholders', () => {
    const markers = computeWorldMarkers({
      entities: [],
      match: match(),
      origin: { x: 30, y: 0, z: 40 },
      squadMarkers: [{ id: 'beacon', pos: { x: 5, y: 1, z: 5 }, text: '小队信标' }],
    });
    const cp = markers.find((m) => m.kind === 'controlPoint');
    expect(cp).toMatchObject({ id: 'A', team: 1, progress: 0.5, spawnLocked: true });
    expect(cp?.text).toContain('A');
    expect(cp?.text).toContain('Alpha');
    expect(cp?.subtext).toContain('蓝方');
    expect(cp?.subtext).toContain('50%');
    expect(cp?.subtext).toContain('重生锁定');
    expect(cp?.pos.y).toBeCloseTo(3.6);
    expect(cp?.distance).toBeCloseTo(50);
    const squad = markers.find((m) => m.kind === 'squad');
    expect(squad?.text).toBe('小队信标');
    expect(squad?.key).toBe('squad:beacon');
  });

  it('builds beacon markers with team/HP/remaining/health bar for all clients', () => {
    const beaconState: BeaconState = {
      tick: 100,
      cooldownRemainingMs: 0,
      cooldownTotalMs: 120000,
      canPlace: false,
      hasActiveBeacon: true,
      activeBeaconId: 'blue-1-1',
      beacons: [
        {
          id: 'blue-1-1',
          squadId: 'blue-1',
          team: 1,
          ownerId: 1,
          posX: 5,
          posY: 1,
          posZ: -3,
          yaw: 0,
          health: 75,
          maxHealth: 150,
          remainingMs: 0,
        },
        {
          id: 'red-1-1',
          squadId: 'red-1',
          team: 2,
          ownerId: 4,
          posX: -8,
          posY: 0,
          posZ: 2,
          yaw: 0,
          health: 150,
          maxHealth: 150,
          remainingMs: 9000,
        },
      ],
    };
    const markers = computeWorldMarkers({
      entities: [],
      origin: { x: 0, y: 0, z: 0 },
      beaconState,
    }).filter((m) => m.kind === 'beacon');
    expect(markers).toHaveLength(2);
    const blue = markers.find((m) => m.id === 'blue-1-1');
    expect(blue?.text).toBe('信标 blue-1-1');
    expect(blue?.subtext).toContain('蓝队 · HP 75/150');
    expect(blue?.health).toBeCloseTo(50);
    expect(blue?.pos.y).toBeCloseTo(3.2);
    expect(blue?.distance).toBeCloseTo(Math.hypot(5, 3));
    const red = markers.find((m) => m.id === 'red-1-1');
    expect(red?.subtext).toContain('红队 · HP 150/150');
    expect(red?.subtext).toContain('剩余 9s');
    expect(red?.health).toBeCloseTo(100);
  });

  it('follows T12 interpolated entity positions across snapshots', () => {
    const interp = new SnapshotInterpolator({ tickRate: 60, interpolationDelayMs: 0 });
    const snapshot = (tick: number, x: number) => ({
      tick,
      removed: [],
      entities: [
        { id: 1, pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, vel: { x: 0, y: 0, z: 0 }, health: 100, armor: 0, team: 1, anim: 0, flags: 1 },
        { id: 2, pos: { x, y: 0, z: 0 }, yaw: 0, pitch: 0, vel: { x: 5, y: 0, z: 0 }, health: 100, armor: 0, team: 2, anim: 0, flags: 1 },
      ],
    });
    interp.pushSnapshot(snapshot(100, 10), 1000);
    interp.pushSnapshot(snapshot(106, 40), 1100);
    const sampled = interp.sampleTick(103);
    const marker = computeWorldMarkers({ entities: sampled, localId: 1, localTeam: 1 }).find((m) => m.kind === 'nameplate');
    // 3 ticks into a 6-tick span: x = 10 + (40-10)*0.5 = 25
    expect(marker?.pos.x).toBeCloseTo(25);
    expect(marker?.id).toBe('2');
  });
});

describe('WorldMarkersView', () => {
  function fakeTexture(): THREE.Texture {
    const tex = new THREE.Texture();
    tex.needsUpdate = false;
    return tex;
  }

  it('creates, updates positions and removes Sprites on AOI enter/leave', () => {
    const textures: THREE.Texture[] = [];
    const view = new WorldMarkersView({
      textureFactory: () => {
        const t = fakeTexture();
        textures.push(t);
        return t;
      },
    });
    const markers = computeWorldMarkers({
      entities: [entity(2, 10, 4, 2), entity(3, -8, 2, 1)],
      localId: 1,
      localTeam: 1,
      match: match(),
    });
    view.update(markers);
    let debug = view.getDebug();
    expect(debug.active).toBe(3);
    expect(debug.nameplates).toBe(2);
    expect(debug.controlPoints).toBe(1);
    expect(debug.created).toBe(3);
    expect(view.group.children).toHaveLength(3);
    const sprite = view.group.getObjectByName('marker:nameplate:2') as THREE.Sprite;
    expect(sprite.position.x).toBeCloseTo(10);
    expect(sprite.position.z).toBeCloseTo(4);

    // Position updates with the interpolated entity; no React/store traffic.
    view.update(
      computeWorldMarkers({
        entities: [entity(2, 15, 4, 2)],
        localId: 1,
        localTeam: 1,
        match: match(),
      }),
    );
    debug = view.getDebug();
    expect(debug.active).toBe(2);
    expect(debug.removed).toBe(1);
    const moved = view.group.getObjectByName('marker:nameplate:2') as THREE.Sprite;
    expect(moved.position.x).toBeCloseTo(15);
    expect(view.group.getObjectByName('marker:nameplate:3')).toBeUndefined();
    expect(view.group.children).toHaveLength(2);

    // Team/health change triggers a texture refresh, not a new sprite.
    view.update(
      computeWorldMarkers({
        entities: [entity(2, 15, 4, 2, { health: 42 })],
        localId: 1,
        localTeam: 1,
        match: match(),
      }),
    );
    debug = view.getDebug();
    expect(debug.created).toBe(3);
    expect(debug.textureUpdates).toBe(1);
    expect(debug.active).toBe(2);

    view.update([]);
    expect(view.getDebug().active).toBe(0);
    expect(view.group.children).toHaveLength(0);
    view.dispose();
  });

  it('positions control-point marker sprites above the point and supports squad placeholder', () => {
    const view = new WorldMarkersView({ textureFactory: fakeTexture });
    const markers = computeWorldMarkers({
      entities: [],
      match: match(),
      squadMarkers: [{ id: 'alpha', pos: { x: 1, y: 2, z: 3 }, text: 'A 小队' }],
    });
    view.update(markers);
    const cp = view.group.getObjectByName('marker:cp:A') as THREE.Sprite;
    expect(cp.position.x).toBeCloseTo(0);
    expect(cp.position.y).toBeCloseTo(3.6);
    const squad = view.group.getObjectByName('marker:squad:alpha') as THREE.Sprite;
    expect(squad.position.y).toBeCloseTo(2);
    expect(view.getDebug()).toMatchObject({ controlPoints: 1, squads: 1 });
    view.dispose();
  });

  it('clamps world marker screen size by distance and hides point-blank nameplates', () => {
    const view = new WorldMarkersView({ textureFactory: fakeTexture });
    const markerAt = (x: number, z: number) =>
      computeWorldMarkers({
        entities: [entity(2, x, z, 1)],
        localId: 1,
        localTeam: 1,
        origin: { x: 0, y: 0, z: 0 },
      });
    view.update(markerAt(0, 1));
    const sprite = view.group.getObjectByName('marker:nameplate:2') as THREE.Sprite;
    expect(sprite.visible).toBe(false);
    expect((sprite.material as THREE.SpriteMaterial).opacity).toBeLessThan(0.5);

    view.update(markerAt(14, 0));
    expect(sprite.visible).toBe(true);
    expect(sprite.scale.x).toBeCloseTo(2.5);
    expect(sprite.scale.y).toBeCloseTo(0.62);
    expect((sprite.material as THREE.SpriteMaterial).opacity).toBeCloseTo(0.9);

    view.update(markerAt(140, 0));
    expect(sprite.scale.x).toBeCloseTo(2.5 * 1.6);
    expect(sprite.scale.y).toBeCloseTo(0.62 * 1.6);
    view.dispose();
  });

  it('hides dead-entity nameplates while keeping control-point and beacon markers', () => {
    const view = new WorldMarkersView({ textureFactory: fakeTexture });
    view.update(
      computeWorldMarkers({
        entities: [entity(2, 10, 0, 1, { health: 0, flags: AuthorityFlags.Dead })],
        localId: 1,
        localTeam: 1,
        origin: { x: 0, y: 0, z: 0 },
      }),
    );
    const dead = view.group.getObjectByName('marker:nameplate:2') as THREE.Sprite;
    expect(dead.visible).toBe(false);
    expect((dead.material as THREE.SpriteMaterial).opacity).toBe(0);
    view.dispose();
  });

  it('renders and removes beacon marker sprites with debug counts', () => {
    const view = new WorldMarkersView({ textureFactory: fakeTexture });
    const marker: BeaconState = {
      tick: 10,
      cooldownRemainingMs: 0,
      cooldownTotalMs: 120000,
      canPlace: false,
      hasActiveBeacon: true,
      activeBeaconId: 'blue-1-1',
      beacons: [
        { id: 'blue-1-1', squadId: 'blue-1', team: 1, ownerId: 1, posX: 5, posY: 1, posZ: -3, yaw: 0, health: 100, maxHealth: 150, remainingMs: 0 },
      ],
    };
    view.update(computeWorldMarkers({ entities: [], beaconState: marker }));
    const sprite = view.group.getObjectByName('marker:beacon:blue-1-1') as THREE.Sprite;
    expect(sprite.position.x).toBeCloseTo(5);
    expect(sprite.position.y).toBeCloseTo(3.2);
    expect(view.getDebug()).toMatchObject({ beacons: 1, active: 1 });
    view.update(computeWorldMarkers({ entities: [], beaconState: { ...marker, beacons: [] } }));
    expect(view.getDebug()).toMatchObject({ beacons: 0, active: 0 });
    view.dispose();
  });
});

describe('T29 world marker pings', () => {
  function markerState(overrides: Partial<MarkerState> = {}): MarkerState {
    return {
      tick: 100,
      markers: [
        {
          id: 7,
          ownerId: 3,
          team: 1,
          squadId: 'blue-1',
          type: MarkerType.Enemy,
          scope: MarkerScope.Team,
          posX: 10,
          posY: 1,
          posZ: -4,
          yaw: 0.5,
          createdTick: 90,
          expireTick: 100 + 15 * 60,
        },
        {
          id: 8,
          ownerId: 4,
          team: 1,
          squadId: 'blue-1',
          type: MarkerType.Attack,
          scope: MarkerScope.Squad,
          posX: 20,
          posY: 0,
          posZ: 5,
          yaw: 0,
          createdTick: 100,
          expireTick: 100,
        },
      ],
      ...overrides,
    };
  }

  it('computes ping markers with type/owner/scope/TTL/distance and drops expired', () => {
    const markers = computeWorldMarkers({
      entities: [],
      localTeam: 1,
      origin: { x: 0, y: 0, z: 0 },
      markerState: markerState(),
    });
    expect(markers).toHaveLength(1);
    const ping = markers[0];
    expect(ping.kind).toBe('ping');
    expect(ping.key).toBe('ping:7');
    expect(ping.text).toContain('敌情');
    expect(ping.text).toContain('玩家#3');
    expect(ping.subtext).toContain('队伍');
    expect(ping.subtext).toContain('15s');
    expect(ping.pos).toEqual({ x: 10, y: 2.2, z: -4 });
    expect(ping.distance).toBeCloseTo(Math.hypot(10, 4));
    expect(ping.markerType).toBe(MarkerType.Enemy);
    expect(ping.markerScope).toBe(MarkerScope.Team);
    expect(ping.expireTick).toBe(100 + 15 * 60);
  });

  it('syncs ping sprites into Three layer on add/update/expire/remove and reports pings debug', () => {
    const view = new WorldMarkersView({ textureFactory: () => new THREE.Texture() });
    const state = markerState();
    view.update(computeWorldMarkers({ entities: [], localTeam: 1, markerState: state }));
    let debug = view.getDebug();
    expect(debug.pings).toBe(1);
    expect(debug.active).toBe(1);
    const sprite = view.group.getObjectByName('marker:ping:7') as THREE.Sprite;
    expect(sprite).toBeDefined();
    expect(sprite.position.x).toBeCloseTo(10);
    expect(sprite.position.y).toBeCloseTo(2.2);

    // Server tick advances -> remaining seconds change -> texture/signature refresh, same sprite.
    const next = markerState({ tick: 100 + 60 });
    view.update(computeWorldMarkers({ entities: [], localTeam: 1, markerState: next }));
    debug = view.getDebug();
    expect(debug.pings).toBe(1);
    expect(debug.created).toBe(1);
    expect(debug.textureUpdates).toBeGreaterThanOrEqual(1);

    // Marker expires or is removed -> sprite removed.
    view.update(computeWorldMarkers({ entities: [], localTeam: 1, markerState: markerState({ tick: 100 + 15 * 60 }) }));
    debug = view.getDebug();
    expect(debug.pings).toBe(0);
    expect(debug.active).toBe(0);
    expect(debug.removed).toBe(1);
    expect(view.group.getObjectByName('marker:ping:7')).toBeUndefined();
    view.dispose();
  });
});
