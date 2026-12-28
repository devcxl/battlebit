import {
  AuthorityFlags,
  EventKind,
  type EntityState,
  type Event,
} from '../protocol';
import { CombatEffects, DecalPool } from './effects';
import { defaultPrimaryWeapon, getWeaponByNumericId } from './weapons';

function baseEvent(partial: Partial<Event> & Pick<Event, 'kind'>): Event {
  return {
    tick: 1,
    actorId: 0,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    dirX: 0,
    dirY: 0,
    dirZ: 0,
    ...partial,
  };
}

describe('combat effects (client visual echo)', () => {
  it('local fire triggers only immediate visual recoil/muzzle/tracer without predicting ballistics or hits', () => {
    const sounds: string[] = [];
    const effects = new CombatEffects({ sound: (slot) => sounds.push(slot) });
    const rifle = defaultPrimaryWeapon();
    effects.setLocalPlayerId(1);
    effects.initializeLocalWeapon(rifle);
    const before = effects.getState();

    effects.onLocalFire({ x: 0, y: 1.4, z: 0 }, { x: 0, y: 0, z: -1 }, rifle);
    const state = effects.getState();
    expect(state.recoilPitch).toBeGreaterThan(0);
    expect(state.muzzleFlash).toBeGreaterThan(0);
    expect(state.tracers).toHaveLength(1);
    expect(state.tracers[0].local).toBe(true);
    expect(state.tracers[0].origin).toEqual({ x: 0, y: 1.4, z: 0 });
    expect(sounds).toEqual([rifle.audioSlot]);

    // No predicted hit, decal, damage, death or ammo change.
    expect(state.hitMarker).toBe(0);
    expect(state.decalSpawned).toBe(0);
    expect(state.damageFlash).toBe(0);
    expect(state.hud.ammo).toBe(before.hud.ammo);
    expect(state.hud.health).toBe(100);
    expect(state.hud.dead).toBe(false);

    // Timers decay and tracers expire.
    effects.update(0.05);
    expect(effects.getState().muzzleFlash).toBeGreaterThanOrEqual(0);
    effects.update(0.2);
    const after = effects.getState();
    expect(after.tracers).toHaveLength(0);
    expect(after.muzzleFlash).toBe(0);
    expect(Math.abs(after.recoilPitch)).toBeLessThan(state.recoilPitch);
  });

  it('server events drive tracers, decals, hit markers, HUD ammo and alive state', () => {
    const sounds: string[] = [];
    const effects = new CombatEffects({
      sound: (slot) => sounds.push(slot),
      weaponAudioSlot: (id) => getWeaponByNumericId(id)?.audioSlot ?? 'weapon_fire_rifle',
    });
    const rifle = defaultPrimaryWeapon();
    effects.setLocalPlayerId(1);
    effects.initializeLocalWeapon(rifle);

    // Remote shot event -> tracer + muzzle + sound.
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.ShotFired,
        actorId: 2,
        param1: rifle.numericId,
        param2: 29,
        posX: 1,
        posY: 1.4,
        posZ: 0,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
      }),
    );
    expect(effects.getState().tracers).toHaveLength(1);
    expect(effects.getState().muzzleFlash).toBeGreaterThan(0);
    expect(sounds).toContain('weapon_fire_rifle');

    // Local shot confirmation updates authoritative ammo.
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.ShotFired,
        actorId: 1,
        param1: rifle.numericId,
        param2: 27,
        posX: 0,
        posY: 1.4,
        posZ: 0,
        dirZ: -1,
      }),
    );
    expect(effects.getState().hud.ammo).toBe(27);

    // World impact adds pooled decal, player impact does not.
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.BulletImpact,
        actorId: 1,
        param1: 0,
        text: 'box',
        posX: 3,
        posY: 0.5,
        posZ: -12,
      }),
    );
    expect(effects.getState().decalActive).toBe(1);
    expect(effects.getState().decalSpawned).toBe(1);

    // Headshot damage confirms hit marker.
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.CombatDamage,
        actorId: 1,
        targetId: 2,
        param1: rifle.numericId,
        param2: 1,
        value: 51,
      }),
    );
    expect(effects.getState().hitMarker).toBeGreaterThan(0);
    expect(effects.getState().hitHeadshot).toBe(true);
    expect(sounds).toContain('hit_marker');

    // Kill updates kill counter.
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.PlayerDied,
        actorId: 1,
        targetId: 2,
        param1: rifle.numericId,
        param2: 1,
      }),
    );
    expect(effects.getState().hud.kills).toBe(1);
    expect(effects.getState().hitKilled).toBe(true);

    // Damage to local player and death feedback.
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.CombatDamage,
        actorId: 2,
        targetId: 1,
        value: 34,
      }),
    );
    expect(effects.getState().damageFlash).toBeGreaterThan(0);
    expect(sounds).toContain('damage_taken');
    effects.onServerEvent(baseEvent({ kind: EventKind.PlayerDied, actorId: 2, targetId: 1 }));
    expect(effects.getState().hud.dead).toBe(true);
    expect(effects.getState().hud.deaths).toBe(1);

    // Reload/weapon switch events update HUD.
    effects.onServerEvent(baseEvent({ kind: EventKind.ReloadStarted, actorId: 1, param1: rifle.numericId }));
    expect(effects.getState().hud.reloading).toBe(true);
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.ReloadFinished,
        actorId: 1,
        param1: rifle.numericId,
        param2: 30,
        value: 120,
      }),
    );
    expect(effects.getState().hud.reloading).toBe(false);
    expect(effects.getState().hud.ammo).toBe(30);
    expect(effects.getState().hud.reserve).toBe(120);
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.WeaponSwitched,
        actorId: 1,
        param1: 2,
        param2: 15,
        value: 60,
      }),
    );
    expect(effects.getState().hud.weaponNumericId).toBe(2);
    expect(effects.getState().hud.ammo).toBe(15);
    expect(effects.getState().hud.reserve).toBe(60);

    // Snapshot sync updates health/armor/dead/ADS/reload flags.
    const self: EntityState = {
      id: 1,
      pos: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      vel: { x: 0, y: 0, z: 0 },
      health: 40,
      armor: 25,
      team: 1,
      anim: 0,
      flags: AuthorityFlags.ADS | AuthorityFlags.Reloading,
    };
    effects.syncLocalEntity(self);
    const hud = effects.getState().hud;
    expect(hud.health).toBe(40);
    expect(hud.armor).toBe(25);
    expect(hud.ads).toBe(true);
    expect(hud.reloading).toBe(true);
    expect(hud.dead).toBe(false);
    effects.syncLocalEntity({ ...self, health: 0, flags: AuthorityFlags.Dead });
    expect(effects.getState().hud.dead).toBe(true);
  });

  it('decal pool has a fixed capacity and reuses slots in a ring', () => {
    const pool = new DecalPool(3);
    for (let i = 0; i < 5; i++) {
      pool.spawn({ x: i, y: 0, z: -i }, 'box');
    }
    expect(pool.capacity).toBe(3);
    expect(pool.getSlots()).toHaveLength(3);
    expect(pool.activeCount()).toBe(3);
    expect(pool.spawned).toBe(5);
    expect(pool.reuses).toBe(2);
    const slots = pool.getSlots();
    // Newest two reused the first two ring slots.
    expect(slots[0].x).toBe(3);
    expect(slots[1].x).toBe(4);
    expect(slots[2].x).toBe(2);
    pool.clear();
    expect(pool.activeCount()).toBe(0);
    expect(pool.reuses).toBe(0);
  });

  it('effects decal pool never exceeds capacity under many impacts', () => {
    const effects = new CombatEffects({ maxDecals: 4 });
    for (let i = 0; i < 10; i++) {
      effects.onServerEvent(
        baseEvent({
          kind: EventKind.BulletImpact,
          actorId: 1,
          param1: 0,
          posX: i,
          posY: 0,
          posZ: 0,
        }),
      );
    }
    const state = effects.getState();
    expect(state.decalCapacity).toBe(4);
    expect(state.decalActive).toBe(4);
    expect(state.decalSpawned).toBe(10);
    expect(state.decalReuses).toBe(6);
    expect(effects.decals.getSlots().every((s) => s.active)).toBe(true);
  });

  it('renders M134 server gun fire events as visual tracers without changing HUD ammo', () => {
    const effects = new CombatEffects();
    effects.setLocalPlayerId(7);
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.VehicleGunFired,
        actorId: 7,
        targetId: 3,
        text: 'm134_left',
        param1: 2,
        param2: 399,
        value: 850,
        posX: 8,
        posY: 2,
        posZ: -4,
        dirX: -1,
        dirY: 0,
        dirZ: 0,
      }),
    );
    const state = effects.getState();
    expect(state.tracers).toHaveLength(1);
    expect(state.tracers[0].origin).toEqual({ x: 8, y: 2, z: -4 });
    expect(state.tracers[0].local).toBe(true);
    expect(state.muzzleFlash).toBeGreaterThan(0);
    expect(effects.lastMuzzlePosition).toEqual({ x: 8, y: 2, z: -4 });
    // M134 ammo is authoritative in VehiclesState, not combat HUD.
    expect(state.hud.ammo).toBe(0);
  });

  it('bounds tracers and drops expired visual tracers', () => {
    const effects = new CombatEffects({ maxTracers: 2, tracerDuration: 0.1 });
    for (let i = 0; i < 5; i++) {
      effects.onLocalFire({ x: i, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    }
    expect(effects.getState().tracers).toHaveLength(2);
    expect(effects.getState().tracers.map((t) => t.origin.x)).toEqual([3, 4]);
    effects.update(0.11);
    expect(effects.getState().tracers).toHaveLength(0);
  });
});

describe('T31 APC 25mm shell visual effects', () => {
  it('renders VehicleShellExploded as an explosion visual without changing HUD ammo', () => {
    const effects = new CombatEffects();
    effects.setLocalPlayerId(7);
    effects.onServerEvent(
      baseEvent({
        kind: EventKind.VehicleShellExploded,
        actorId: 7,
        targetId: 5,
        text: '25mm_autocannon',
        value: 5,
        posX: 12,
        posY: 0.5,
        posZ: -25,
      }),
    );
    const state = effects.getState();
    expect(state.explosions ?? []).toHaveLength(1);
    expect(state.explosions?.[0]).toMatchObject({ x: 12, y: 0.5, z: -25, radius: 5, variant: '25mm_autocannon' });
    expect(state.hud.ammo).toBe(0);
  });
});
