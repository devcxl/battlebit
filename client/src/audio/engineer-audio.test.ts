import { EventKind, type Event } from '../protocol';
import { mapServerEventToSounds } from './event-mapping';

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

describe('engineer event -> audio mapping', () => {
  it('maps RPG shot/explosion and tool events', () => {
    const local = { localPlayerId: 7, localPosition: { x: 0, y: 1.5, z: 0 } };
    const shot = mapServerEventToSounds(
      ev({ kind: EventKind.ShotFired, actorId: 7, param1: 200, posX: 1, posY: 1.4, posZ: 0 }),
      local,
    );
    expect(shot[0].key).toBe('weapon_fire_sniper');

    const explosion = mapServerEventToSounds(
      ev({ kind: EventKind.RPGExploded, actorId: 2, posX: 5, posY: 1, posZ: -3 }),
      local,
    );
    expect(explosion[0].key).toBe('explosion');
    expect(explosion[0].position).toEqual({ x: 5, y: 1, z: -3 });

    expect(
      mapServerEventToSounds(
        ev({ kind: EventKind.AmmoVariantChanged, actorId: 7, text: 'frag' }),
        local,
      )[0].key,
    ).toBe('weapon_switch');
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.ToolDenied, actorId: 7, text: 'cooldown' }), local)[0]
        .key,
    ).toBe('ui_error');
    expect(
      mapServerEventToSounds(ev({ kind: EventKind.RepairState, actorId: 7, targetId: 3 }), local),
    ).toEqual([]);
  });
});
