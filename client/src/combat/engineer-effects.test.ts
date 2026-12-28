import { EventKind, type Event } from '../protocol';
import { CombatEffects } from './effects';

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

describe('CombatEffects engineer toolchain presentation', () => {
  it('drives RPG explosion visuals, sounds and variant/ammo HUD from server events', () => {
    const sounds: string[] = [];
    const effects = new CombatEffects({ sound: (slot) => sounds.push(slot) });
    effects.setLocalPlayerId(7);

    // Authoritative ToolState mirror.
    effects.syncToolState({
      accepted: true,
      reason: '',
      toolId: 'rpg7',
      variant: 'heat',
      variants: [
        { id: 'heat', ammo: 1, reserve: 5 },
        { id: 'frag', ammo: 1, reserve: 5 },
        { id: 'tandem', ammo: 1, reserve: 2 },
      ],
      repairing: false,
      targetId: 0,
      targetHealth: 0,
      targetMaxHealth: 0,
    });
    expect(effects.getState().hud.toolId).toBe('rpg7');
    expect(effects.getState().hud.rpgVariant).toBe('heat');
    expect(effects.getState().hud.rpgAmmo).toBe(1);

    // Local RPG ShotFired updates RPG ammo (not primary weapon ammo).
    effects.onServerEvent(
      ev({
        kind: EventKind.ShotFired,
        actorId: 7,
        param1: 200,
        param2: 0,
        value: 110,
        posX: 0,
        posY: 1.4,
        posZ: 0,
        dirZ: -1,
      }),
    );
    expect(effects.getState().hud.rpgAmmo).toBe(0);
    expect(effects.getState().hud.ammo).toBe(0);
    expect(effects.getState().tracers).toHaveLength(1);

    // Variant switch event.
    effects.onServerEvent(
      ev({
        kind: EventKind.AmmoVariantChanged,
        actorId: 7,
        text: 'tandem',
        param1: 2,
        param2: 1,
        value: 2,
      }),
    );
    expect(effects.getState().hud.rpgVariant).toBe('tandem');
    expect(effects.getState().hud.rpgAmmo).toBe(1);
    expect(effects.getState().hud.rpgReserve).toBe(2);
    expect(sounds).toContain('weapon_switch');

    // Explosion event adds a bounded visual explosion and plays sound.
    effects.onServerEvent(
      ev({
        kind: EventKind.RPGExploded,
        actorId: 7,
        text: 'tandem',
        param1: 200,
        param2: 2,
        value: 5,
        posX: 3,
        posY: 1,
        posZ: -10,
      }),
    );
    let state = effects.getState();
    expect(state.explosions).toHaveLength(1);
    expect(state.explosions![0].variant).toBe('tandem');
    expect(state.explosions![0].radius).toBe(5);
    expect(sounds).toContain('explosion');
    effects.update(0.5);
    expect(effects.getState().explosions).toHaveLength(0);

    // Repair state + denied notice.
    effects.syncToolState({
      accepted: true,
      reason: '',
      toolId: 'repair_tool',
      variant: '',
      variants: [],
      repairing: true,
      targetId: 4,
      targetHealth: 223,
      targetMaxHealth: 300,
    });
    effects.onServerEvent(
      ev({ kind: EventKind.RepairState, actorId: 7, targetId: 4, param1: 246, param2: 300, value: 23 }),
    );
    state = effects.getState();
    expect(state.hud.repairActive).toBe(true);
    expect(state.hud.repairHealth).toBe(246);
    expect(state.hud.repairMaxHealth).toBe(300);
    expect(state.repairFlash).toBeGreaterThan(0);
    effects.onServerEvent(ev({ kind: EventKind.ToolDenied, actorId: 7, text: 'too_far' }));
    expect(effects.getState().hud.toolNotice).toBe('too_far');
    expect(sounds).toContain('ui_error');
  });

  it('bounds explosion pool size', () => {
    const effects = new CombatEffects();
    effects.maxExplosions = 3;
    for (let i = 0; i < 6; i++) {
      effects.onServerEvent(ev({ kind: EventKind.RPGExploded, actorId: 1, posX: i, value: 6 }));
    }
    expect(effects.getState().explosions).toHaveLength(3);
  });
});
