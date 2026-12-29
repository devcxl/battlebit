import { EventKind, type Event } from '../protocol';
import { AudioEngine } from './engine';
import { FakeAudioContext } from './fake-context';
import { defaultAudioManifest } from './manifest-data';
import {
  SOUND_EVENT_MAP,
  SOUND_EVENT_MAPPINGS,
  SoundEventRouter,
  hasAudioAsset,
  mapLocalActionToTriggers,
  mapServerEventToSounds,
  soundEventKeyForSlot,
  weaponFireEventKey,
  type SoundEventContext,
  type SoundEventRouterDebug,
} from './event-mapping';
import type { AudioLoader, PlayOptions, PlayResult } from './types';

function ev(partial: Partial<Event> & Pick<Event, 'kind'>): Event {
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

class RecordingSink {
  calls: Array<{ slotId: string; options?: PlayOptions }> = [];
  result: PlayResult | void = undefined;
  throwOnPlay = false;

  play(slotId: string, options?: PlayOptions): PlayResult | void {
    this.calls.push({ slotId, options });
    if (this.throwOnPlay) throw new Error('audio failure');
    return this.result;
  }
}

describe('sound event mapping table', () => {
  it('references only manifest slots and covers every manifest slot', () => {
    const manifestSlots = new Set(defaultAudioManifest.slots.map((slot) => slot.id));
    const referenced = new Set<string>();
    for (const mapping of SOUND_EVENT_MAPPINGS) {
      expect(mapping.variants.length).toBeGreaterThan(0);
      for (const slotId of mapping.variants) {
        expect(manifestSlots.has(slotId)).toBe(true);
        expect(hasAudioAsset(slotId)).toBe(true);
        referenced.add(slotId);
      }
      expect(mapping.throttleMs).toBeGreaterThanOrEqual(0);
    }
    for (const slotId of manifestSlots) {
      expect(referenced.has(slotId)).toBe(true);
    }
  });

  it('covers weapons, movement, combat, medical, destruction, vehicles and UI events', () => {
    const requiredKeys = [
      'weapon_fire_ar',
      'weapon_fire_pistol',
      'weapon_fire_carbine',
      'weapon_fire_pdw',
      'weapon_fire_smg',
      'weapon_fire_lsg',
      'weapon_fire_lmg',
      'weapon_fire_dmr',
      'weapon_fire_sniper',
      'weapon_reload',
      'weapon_dry_fire',
      'weapon_switch',
      'weapon_ads',
      'footstep',
      'sprint',
      'jump',
      'land',
      'hit',
      'headshot',
      'kill',
      'damage_taken',
      'player_death',
      'explosion',
      'grenade_throw',
      'medical_bandage',
      'medical_revive',
      'medical_kit',
      'part_damaged',
      'part_destroyed',
      'structure_collapsed',
      'rubble_debris',
      'vehicle_engine',
      'vehicle_engine_heli',
      'vehicle_horn',
      'vehicle_collision',
      'vehicle_weapon',
      'ui_click',
      'ui_confirm',
      'ui_error',
      'ui_countdown',
      'ui_announce',
      'ui_capture',
      'ui_score',
      'ui_match_end',
    ];
    for (const key of requiredKeys) expect(SOUND_EVENT_MAP[key]).toBeTruthy();
    // Random footstep variants.
    expect(SOUND_EVENT_MAP.footstep.variants.length).toBeGreaterThanOrEqual(2);
    // UI / announcements are non-spatial.
    for (const key of ['ui_click', 'ui_confirm', 'ui_error', 'ui_countdown', 'ui_announce', 'ui_capture', 'ui_score', 'ui_match_end']) {
      expect(SOUND_EVENT_MAP[key].spatial).toBe(false);
    }
    // Future T20/T23-T32 hooks are reserved in the same table.
    const reserved = SOUND_EVENT_MAPPINGS.filter((m) => m.reserved);
    expect(reserved.length).toBeGreaterThanOrEqual(6);
    for (const reservedMap of reserved) {
      for (const slotId of reservedMap.variants) {
        expect(defaultAudioManifest.slots.some((slot) => slot.id === slotId)).toBe(true);
      }
    }
  });

  it('maps weapon categories and slot ids back to fire event keys', () => {
    expect(weaponFireEventKey(1)).toBe('weapon_fire_ar');
    expect(weaponFireEventKey(2)).toBe('weapon_fire_pistol');
    expect(weaponFireEventKey(9999)).toBe('weapon_fire_ar');
    expect(soundEventKeyForSlot('weapon_fire_rifle')).toBe('weapon_fire_ar');
    expect(soundEventKeyForSlot('weapon_fire_sniper')).toBe('weapon_fire_sniper');
  });
});

describe('protocol event to sound trigger mapping', () => {
  it('maps T13 combat events with local actor/target filtering', () => {
    // Local ShotFired is skipped (local fire already echoed immediately).
    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.ShotFired, actorId: 1, param1: 1, posX: 1, posY: 1, posZ: 1 }),
        { localPlayerId: 1 },
      ),
    ).toEqual([]);
    const remoteShot = mapServerEventToSounds(
      ev({ kind: EventKind.ShotFired, actorId: 2, param1: 1, posX: 5, posY: 1.4, posZ: -3 }),
      { localPlayerId: 1 },
    );
    expect(remoteShot[0]).toMatchObject({
      key: 'weapon_fire_ar',
      position: { x: 5, y: 1.4, z: -3 },
      actorId: 2,
    });

    const hit = mapServerEventToSounds(
      ev({ kind: EventKind.CombatDamage, actorId: 1, targetId: 2, param2: 0 }),
      { localPlayerId: 1 },
    );
    expect(hit.map((t) => t.key)).toEqual(['hit']);
    const headshot = mapServerEventToSounds(
      ev({ kind: EventKind.CombatDamage, actorId: 1, targetId: 2, param2: 1 }),
      { localPlayerId: 1 },
    );
    expect(headshot.map((t) => t.key)).toEqual(['headshot']);
    const damage = mapServerEventToSounds(
      ev({ kind: EventKind.CombatDamage, actorId: 2, targetId: 1 }),
      { localPlayerId: 1 },
    );
    expect(damage.map((t) => t.key)).toContain('damage_taken');

    const kill = mapServerEventToSounds(
      ev({ kind: EventKind.PlayerDied, actorId: 1, targetId: 2 }),
      { localPlayerId: 1, lookupPosition: () => ({ x: 3, y: 0, z: 4 }) },
    );
    expect(kill.map((t) => t.key)).toEqual(expect.arrayContaining(['kill', 'player_death']));
    const localDeath = mapServerEventToSounds(
      ev({ kind: EventKind.PlayerDied, actorId: 2, targetId: 1 }),
      { localPlayerId: 1, localPosition: { x: 0, y: 0, z: 0 } },
    );
    expect(localDeath.map((t) => t.key)).toEqual(expect.arrayContaining(['player_downed', 'player_death']));

    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.ReloadStarted, actorId: 1 }),
        { localPlayerId: 1 },
      )[0].key,
    ).toBe('weapon_reload');
    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.WeaponSwitched, actorId: 1 }),
        { localPlayerId: 1 },
      )[0].key,
    ).toBe('weapon_switch');
    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.BulletImpact, actorId: 1, param1: 0, posX: 2, posY: 0, posZ: 2 }),
        { localPlayerId: 1 },
      )[0].key,
    ).toBe('bullet_impact_world');
    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.BulletImpact, actorId: 1, targetId: 2, param1: 1, posX: 2, posY: 0, posZ: 2 }),
        { localPlayerId: 1 },
      )[0].key,
    ).toBe('bullet_impact_flesh');
    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.GrenadeThrown, actorId: 1, posX: 1, posY: 1, posZ: 1 }),
        { localPlayerId: 1 },
      )[0].key,
    ).toBe('grenade_throw');
  });

  it('maps T14 rules and T21 destruction events plus local actions', () => {
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.CaptureProgress, text: 'A', param1: 1 })).map((t) => t.key),
    ).toEqual(['ui_capture']);
    expect(mapServerEventToSounds(ev({ kind: EventKind.MatchEnded })).map((t) => t.key)).toEqual([
      'ui_match_end',
    ]);
    expect(mapServerEventToSounds(ev({ kind: EventKind.RespawnDenied })).map((t) => t.key)).toEqual([
      'ui_error',
    ]);
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.PlayerSpawned, actorId: 1 }), { localPlayerId: 1 }).map(
        (t) => t.key,
      ),
    ).toEqual(['ui_confirm']);
    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.PartDamaged, posX: 4, posY: 1, posZ: 2, text: 'house/wall' }),
      )[0],
    ).toMatchObject({ key: 'part_damaged', position: { x: 4, y: 1, z: 2 } });
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.PartDestroyed, posX: 4, posY: 1, posZ: 2 }))[0].key,
    ).toBe('part_destroyed');
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.StructureCollapsed, posX: 10, posY: 0, posZ: 10 }))[0].key,
    ).toBe('structure_collapsed');

    expect(mapLocalActionToTriggers('footstep', { position: { x: 1, y: 0, z: 0 } })[0].key).toBe('footstep');
    expect(mapLocalActionToTriggers('sprint')[0].key).toBe('sprint');
    expect(mapLocalActionToTriggers('jump')[0].key).toBe('jump');
    expect(mapLocalActionToTriggers('land')[0].key).toBe('land');
    expect(mapLocalActionToTriggers('fire', { slot: 'weapon_fire_sniper' })[0].key).toBe(
      'weapon_fire_sniper',
    );
    expect(mapLocalActionToTriggers('fire', { weaponNumericId: 2 })[0].key).toBe('weapon_fire_pistol');
  });
});

describe('SoundEventRouter variants, throttling and priority', () => {
  it('chooses random variants and forwards one of the mapped slots', () => {
    const sink = new RecordingSink();
    const router = new SoundEventRouter({
      sink,
      now: () => 1000,
      random: () => 0,
    });
    expect(router.trigger('footstep', { position: { x: 0, y: 0, z: 0 } })).toBe(true);
    expect(sink.calls[0].slotId).toBe('player_footstep');

    const sink2 = new RecordingSink();
    const router2 = new SoundEventRouter({
      sink: sink2,
      now: () => 1000,
      random: () => 0.99,
    });
    expect(router2.trigger('footstep', { position: { x: 0, y: 0, z: 0 } })).toBe(true);
    expect(sink2.calls[0].slotId).toBe('player_footstep_alt');
  });

  it('throttles per event key, merges nearby spatial events and prioritizes', () => {
    const sink = new RecordingSink();
    let now = 1000;
    const router = new SoundEventRouter({
      sink,
      now: () => now,
      random: () => 0,
    });
    expect(router.trigger('weapon_fire_ar', { position: { x: 0, y: 0, z: 0 }, volume: 0.5, priority: 7 })).toBe(
      true,
    );
    expect(sink.calls[0].options).toMatchObject({ volume: 0.5, priority: 7 });
    now += 5;
    expect(router.trigger('weapon_fire_ar', { position: { x: 0.2, y: 0, z: 0 } })).toBe(false);
    expect(router.getDebugState().throttled).toBe(1);
    now += 30;
    // Same-key nearby events inside the spatial merge window are coalesced.
    expect(router.trigger('weapon_fire_ar', { position: { x: 0.2, y: 0, z: 0 } })).toBe(false);
    expect(router.getDebugState().merged).toBe(1);
    now += 400;
    expect(router.trigger('weapon_fire_ar', { position: { x: 0.2, y: 0, z: 0 } })).toBe(true);
    expect(sink.calls).toHaveLength(2);

    // Spatial merge: two explosions within merge radius inside the merge window are coalesced.
    now = 2000;
    expect(router.trigger('explosion', { position: { x: 10, y: 0, z: 10 } })).toBe(true);
    now += 60;
    expect(router.trigger('explosion', { position: { x: 11, y: 0, z: 10 } })).toBe(false);
    expect(router.getDebugState().merged).toBe(2);
    now += 60;
    expect(router.trigger('explosion', { position: { x: 50, y: 0, z: 50 } })).toBe(true);
    expect(sink.calls).toHaveLength(4);

    // UI clicks are non-spatial and throttled independently.
    now = 3000;
    expect(router.trigger('ui_click', { position: { x: 100, y: 0, z: 100 } })).toBe(true);
    now += 10;
    expect(router.trigger('ui_click')).toBe(false);
    const uiCall = sink.calls[sink.calls.length - 1];
    // Position survives to engine, which ignores it for non-spatial slots.
    expect(uiCall.slotId).toBe('ui_click');
  });

  it('never throws when the sink fails or result is dropped', () => {
    const sink = new RecordingSink();
    sink.throwOnPlay = true;
    const router = new SoundEventRouter({ sink, now: () => 0 });
    expect(router.trigger('ui_click')).toBe(false);
    expect(router.getDebugState().failed).toBe(1);
    expect(router.trigger('unknown_event')).toBe(false);
    expect(router.getDebugState().unknown).toBe(1);

    const dropped = new RecordingSink();
    dropped.result = { slotId: 'x', played: false, reason: 'no-context' };
    const router2 = new SoundEventRouter({ sink: dropped, now: () => 0 });
    expect(router2.trigger('ui_click')).toBe(false);
    expect(router2.getDebugState().failed).toBe(1);
  });

  it('routes server events through mapping and local actions', () => {
    const sink = new RecordingSink();
    const router = new SoundEventRouter({ sink, now: () => 0, random: () => 0 });
    router.handleServerEvent(ev({ kind: EventKind.StructureCollapsed, posX: 4, posY: 0, posZ: 4 }));
    router.handleLocalAction('fire', { slot: 'weapon_fire_rifle', position: { x: 0, y: 1.4, z: 0 } });
    expect(sink.calls.map((c) => c.slotId)).toEqual([
      'structure_collapsed',
      'rubble_debris',
      'weapon_fire_rifle',
    ]);
    const debug: SoundEventRouterDebug = router.getDebugState();
    expect(debug.attempted).toBe(3);
    expect(debug.played).toBe(3);
  });
});

describe('256-player event flood performance budget', () => {
  it('keeps WebAudio node creation, concurrency and processing time bounded', async () => {
    const ctx = new FakeAudioContext();
    const loader: AudioLoader = async (_slot, c) => {
      const buffer = c.createBuffer(1, 64, c.sampleRate);
      return buffer;
    };
    const engine = new AudioEngine({
      manifest: defaultAudioManifest,
      createContext: () => ctx,
      loader,
      maxVoices: 24,
    });
    await engine.whenAllReady();
    const buffersBefore = ctx.createdBuffers.length;
    let now = 0;
    const router = new SoundEventRouter({
      sink: { play: (slotId, options) => engine.play(slotId, options) },
      now: () => now,
    });
    const actors = Array.from({ length: 256 }, (_, i) => ({
      id: i + 1,
      pos: { x: (i % 16) * 4, y: 0, z: Math.floor(i / 16) * 4 },
    }));
    const started = performance.now();
    // 5 simulated seconds at 60Hz: 256 actors firing at 10Hz plus periodic explosions.
    for (let step = 0; step < 300; step += 1) {
      now = (step * 1000) / 60;
      if (step % 6 === 0) {
        for (const actor of actors) {
          router.handleServerEvent(
            ev({
              kind: EventKind.ShotFired,
              actorId: actor.id,
              param1: actor.id % 2 === 0 ? 1 : 2,
              posX: actor.pos.x,
              posY: 1.4,
              posZ: actor.pos.z,
            }),
            { localPlayerId: 9999 },
          );
        }
      }
      if (step % 30 === 0) {
        for (let i = 0; i < 4; i += 1) {
          router.handleServerEvent(
            ev({
              kind: EventKind.PartDestroyed,
              actorId: i + 1,
              posX: i * 5,
              posY: 0,
              posZ: i * 5,
            }),
            { localPlayerId: 9999 },
          );
        }
      }
    }
    const elapsedMs = performance.now() - started;
    const debug = router.getDebugState();
    const state = engine.getDebugState();
    // 12,800 shots + 40 PartDestroyed events (each maps part_destroyed + rubble_debris = 80 triggers).
    expect(debug.attempted).toBe(12880);
    expect(debug.played).toBeLessThanOrEqual(600);
    expect(debug.throttled + debug.merged).toBeGreaterThan(10000);
    expect(ctx.createdSources.length).toBeLessThanOrEqual(600);
    expect(state.activeVoices).toBeLessThanOrEqual(24);
    expect(state.maxVoices).toBe(24);
    // Only the one-time reverb impulse may add a buffer; never one per event.
    expect(ctx.createdBuffers.length).toBeLessThanOrEqual(buffersBefore + 2);
    expect(elapsedMs).toBeLessThan(1500);
  });

  it('maps M134 gun fire and reload events to vehicle_weapon/weapon_reload slots', () => {
    const fire = mapServerEventToSounds(
      ev({
        kind: EventKind.VehicleGunFired,
        actorId: 7,
        targetId: 3,
        text: 'm134_left',
        param1: 2,
        param2: 399,
        posX: 5,
        posY: 2,
        posZ: -3,
      }),
      { localPlayerId: 7 },
    );
    expect(fire).toHaveLength(1);
    expect(fire[0].key).toBe('vehicle_weapon');
    expect(fire[0].position).toEqual({ x: 5, y: 2, z: -3 });
    const reload = mapServerEventToSounds(
      ev({ kind: EventKind.VehicleGunReloadStarted, actorId: 7, targetId: 3 }),
      { localPlayerId: 7 },
    );
    expect(reload[0]?.key).toBe('weapon_reload');
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.VehicleGunReloadFinished, actorId: 7, targetId: 3 })),
    ).toEqual([]);
  });
});

describe('T31 APC 25mm shell event mapping', () => {
  it('maps VehicleShellExploded to the explosion sound at the impact position', () => {
    const sounds = mapServerEventToSounds(
      ev({
        kind: EventKind.VehicleShellExploded,
        actorId: 7,
        targetId: 5,
        text: '25mm_autocannon',
        value: 5,
        posX: 10,
        posY: 1,
        posZ: -30,
      }),
      { localPlayerId: 7 },
    );
    expect(sounds).toHaveLength(1);
    expect(sounds[0].key).toBe('explosion');
    expect(sounds[0].position).toEqual({ x: 10, y: 1, z: -30 });
  });
});

describe('full combat feedback chain event coverage (#169)', () => {
  function soundsOf(
    kind: EventKind,
    partial: Partial<Event> = {},
    ctx: SoundEventContext = { localPlayerId: 1 },
  ) {
    return mapServerEventToSounds(ev({ kind, ...partial }), ctx).map((t) => t.key);
  }

  it('maps local/remote shot, reload, dry fire, hit, headshot, kill, damage, downed, death, explosion and destruction', () => {
    // weapon fire per category -> 9 fire slots
    const categorySlots: Array<[number, string]> = [
      [1, 'weapon_fire_ar'],
      [2, 'weapon_fire_pistol'],
    ];
    for (const [id, slot] of categorySlots) {
      expect(weaponFireEventKey(id)).toBe(slot);
    }
    for (const id of [
      'weapon_fire_rifle',
      'weapon_fire_pistol',
      'weapon_fire_carbine',
      'weapon_fire_pdw',
      'weapon_fire_smg',
      'weapon_fire_lsg',
      'weapon_fire_lmg',
      'weapon_fire_dmr',
      'weapon_fire_sniper',
    ]) {
      expect(SOUND_EVENT_MAP[soundEventKeyForSlot(id)!].variants).toContain(id);
    }
    // local shot echo skipped; remote mapped; RPG launch always maps
    expect(soundsOf(EventKind.ShotFired, { actorId: 1, param1: 1 })).toEqual([]);
    expect(soundsOf(EventKind.ShotFired, { actorId: 2, param1: 1 })).toEqual(['weapon_fire_ar']);
    expect(soundsOf(EventKind.ShotFired, { actorId: 1, param1: 200 })).toEqual(['weapon_fire_sniper']);

    expect(soundsOf(EventKind.ReloadStarted, { actorId: 1, targetId: 1 })).toEqual(['weapon_reload']);
    expect(soundsOf(EventKind.WeaponSwitched, { actorId: 1, targetId: 1 })).toEqual(['weapon_switch']);
    expect(soundsOf(EventKind.CombatDamage, { actorId: 1, targetId: 2, param2: 0 })).toEqual(['hit']);
    expect(soundsOf(EventKind.CombatDamage, { actorId: 1, targetId: 2, param2: 1 })).toEqual(['headshot']);
    expect(soundsOf(EventKind.CombatDamage, { actorId: 2, targetId: 1 })).toEqual(['damage_taken']);
    expect(
      soundsOf(
        EventKind.PlayerDied,
        { actorId: 1, targetId: 2 },
        { localPlayerId: 1, lookupPosition: () => ({ x: 3, y: 0, z: 4 }) },
      ),
    ).toEqual(expect.arrayContaining(['kill', 'player_death']));
    expect(
      soundsOf(
        EventKind.PlayerDowned,
        { actorId: 1, targetId: 2, param2: 1 },
        { localPlayerId: 1, lookupPosition: () => ({ x: 1, y: 0, z: 1 }) },
      ),
    ).toEqual(expect.arrayContaining(['kill', 'headshot', 'player_death']));
    expect(
      soundsOf(
        EventKind.PlayerDowned,
        { actorId: 2, targetId: 1 },
        { localPlayerId: 1 },
      ),
    ).toEqual(['player_downed']);
    expect(soundsOf(EventKind.RPGExploded, { actorId: 2, posX: 1, posY: 0, posZ: 1 })).toEqual([
      'explosion',
    ]);
    expect(soundsOf(EventKind.VehicleShellExploded, { actorId: 2, posX: 1, posY: 0, posZ: 1 })).toEqual([
      'explosion',
    ]);
    expect(soundsOf(EventKind.PartDamaged, { actorId: 2, posX: 1, posY: 0, posZ: 1 })).toEqual([
      'part_damaged',
    ]);
    expect(soundsOf(EventKind.PartDestroyed, { actorId: 2, posX: 1, posY: 0, posZ: 1 })).toEqual([
      'part_destroyed',
      'rubble_debris',
    ]);
    expect(soundsOf(EventKind.StructureCollapsed, { actorId: 2, posX: 1, posY: 0, posZ: 1 })).toEqual([
      'structure_collapsed',
      'rubble_debris',
    ]);
  });

  it('maps movement/local actions, capture, tickets, victory/defeat, UI, vehicles and medical', () => {
    // Local action -> mapping key -> slot
    const keyToSlot = (key: string) => SOUND_EVENT_MAP[key].variants[0];
    for (const [action, key, slot] of [
      ['footstep', 'footstep', 'player_footstep'],
      ['sprint', 'sprint', 'player_sprint'],
      ['jump', 'jump', 'player_jump'],
      ['land', 'land', 'player_land'],
      ['reload', 'weapon_reload', 'weapon_reload'],
      ['dry_fire', 'weapon_dry_fire', 'weapon_dry_fire'],
      ['switch', 'weapon_switch', 'weapon_switch'],
      ['ads', 'weapon_ads', 'weapon_ads'],
      ['bandage', 'medical_bandage', 'medical_bandage_use'],
      ['revive', 'medical_revive', 'medical_revive'],
      ['medkit', 'medical_kit', 'medical_kit_place'],
      ['grenade_throw', 'grenade_throw', 'grenade_throw'],
      ['vehicle_horn', 'vehicle_horn', 'vehicle_horn'],
      ['vehicle_weapon', 'vehicle_weapon', 'vehicle_weapon'],
    ] as const) {
      const triggers = mapLocalActionToTriggers(action, { slot: 'weapon_fire_rifle' });
      expect(triggers[0].key).toBe(key);
      expect(keyToSlot(triggers[0].key)).toBe(slot);
    }

    // UI / match result / ticket warning
    expect(soundsOf(EventKind.CaptureProgress)).toEqual(['ui_capture']);
    expect(SOUND_EVENT_MAP.ui_ticket_warning.variants).toEqual(['ui_ticket_warning']);
    expect(SOUND_EVENT_MAP.ui_victory.variants).toEqual(['ui_victory']);
    expect(SOUND_EVENT_MAP.ui_defeat.variants).toEqual(['ui_defeat']);
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.MatchEnded, actorId: 1 }), { localTeam: 1 }).map(
        (t) => t.key,
      ),
    ).toEqual(['ui_victory']);
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.MatchEnded, actorId: 2 }), { localTeam: 1 }).map(
        (t) => t.key,
      ),
    ).toEqual(['ui_defeat']);
    expect(mapServerEventToSounds(ev({ kind: EventKind.MatchEnded, actorId: 0 }), { localTeam: 1 })).toEqual([
      { key: 'ui_match_end' },
    ]);
    expect(mapServerEventToSounds(ev({ kind: EventKind.MatchEnded })).map((t) => t.key)).toEqual([
      'ui_match_end',
    ]);

    // Vehicles (enter/exit use low-volume switch clunk; collision reserved for impacts)
    expect(soundsOf(EventKind.VehicleEntered, { actorId: 1 })).toEqual(['weapon_switch']);
    expect(soundsOf(EventKind.VehicleExited, { actorId: 1 })).toEqual(['weapon_switch']);
    expect(soundsOf(EventKind.VehicleSeatChanged, { actorId: 1 })).toEqual(['weapon_switch']);
    expect(soundsOf(EventKind.VehicleDamaged, { actorId: 2, targetId: 3 })).toEqual(['part_damaged']);
    expect(
      soundsOf(EventKind.VehicleDamaged, { actorId: 2, targetId: 3, text: 'collision' }),
    ).toEqual(['vehicle_collision']);
    expect(soundsOf(EventKind.VehicleDestroyed, { actorId: 2, targetId: 3 })).toEqual(['explosion']);
    expect(soundsOf(EventKind.VehicleDenied, { actorId: 1 })).toEqual(['ui_error']);
    expect(soundsOf(EventKind.VehicleGunFired, { actorId: 1, targetId: 3 })).toEqual(['vehicle_weapon']);

    // Medical
    expect(soundsOf(EventKind.BandageUsed, { actorId: 1, targetId: 1 })).toEqual(['medical_bandage']);
    expect(soundsOf(EventKind.PlayerRevived, { actorId: 1, targetId: 2 })).toEqual(['medical_revive']);
    expect(
      soundsOf(EventKind.PlayerRevived, { actorId: 2, targetId: 1 }, { localPlayerId: 1 }),
    ).toEqual(['ui_confirm']);
    expect(soundsOf(EventKind.MedicalHeal, { actorId: 2, targetId: 1 })).toEqual(['medical_revive']);
    expect(soundsOf(EventKind.MedicKitPlaced, { actorId: 1, posX: 1, posY: 0, posZ: 1 })).toEqual([
      'medical_kit',
    ]);
    expect(soundsOf(EventKind.MedicalDenied, { actorId: 1 })).toEqual(['ui_error']);
  });

  it('keeps failed/rejected/denied UI feedback and key visual-audio cues readable', () => {
    expect(soundsOf(EventKind.RespawnDenied)).toEqual(['ui_error']);
    expect(soundsOf(EventKind.ToolDenied, { actorId: 1 })).toEqual(['ui_error']);
    expect(soundsOf(EventKind.PlaceableDenied, { actorId: 1 })).toEqual(['ui_error']);
    expect(soundsOf(EventKind.SpecialDenied, { actorId: 1 })).toEqual(['ui_error']);
    expect(soundsOf(EventKind.DroneDenied, { actorId: 1 })).toEqual(['ui_error']);
    // Every required mapping still points to an existing slot id.
    const slotIds = new Set(defaultAudioManifest.slots.map((s) => s.id));
    for (const mapping of SOUND_EVENT_MAPPINGS) {
      for (const slotId of mapping.variants) expect(slotIds.has(slotId)).toBe(true);
    }
  });
});
