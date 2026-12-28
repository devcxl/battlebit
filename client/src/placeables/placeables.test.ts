import {
  classAllowedForPlaceable,
  derivePlaceableRubbleBox,
  fortificationFor,
  loadPlaceablesClientConfig,
  placeableDenyReasonLabel,
  placeableKindLabel,
} from './config';
import { PlaceablesMirror } from './mirror';
import {
  EventKind,
  PlaceableAction,
  PlaceableStateValue,
  type Event,
  type PlaceablesState,
} from '../protocol';

const config = loadPlaceablesClientConfig();

function event(partial: Partial<Event> & { kind: Event['kind'] }): Event {
  return {
    tick: 10,
    actorId: 7,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    ...partial,
  };
}

describe('placeables client config', () => {
  it('loads shared design parameters and class permissions', () => {
    expect(config.c4.maxPerPlayer).toBe(6);
    expect(config.mine.maxPerPlayer).toBe(4);
    expect(config.fortifications.map((f) => f.kind)).toEqual(['large_hesco_wall', 'sandbag']);
    expect(classAllowedForPlaceable('engineer', config.classes.c4)).toBe(true);
    expect(classAllowedForPlaceable('support', config.classes.c4)).toBe(false);
    expect(classAllowedForPlaceable('support', config.classes.fortification)).toBe(true);
    expect(classAllowedForPlaceable('engineer', config.classes.fortification)).toBe(false);
    expect(classAllowedForPlaceable('engineer', config.classes.repair)).toBe(true);
    expect(classAllowedForPlaceable('support', config.classes.repair)).toBe(true);
    expect(classAllowedForPlaceable('assault', config.classes.repair)).toBe(false);
    expect(placeableKindLabel(config, 'sandbag')).toBe('沙袋工事');
    expect(placeableDenyReasonLabel('limit_reached')).toContain('上限');
  });

  it('derives rubble box identical to server formula', () => {
    const def = fortificationFor(config, 'sandbag')!;
    const box = derivePlaceableRubbleBox(2, def, { x: -10, y: 0, z: 8 }, 0, config.rubble);
    // yaw=0 => hx=width/2=1.2, hz=depth/2=0.45
    // height = clamp(1.1*0.35=0.385, 0.35, 1.2)=0.385
    expect(box.id).toBe('rubble/placeable/2');
    expect(box.instanceId).toBe('placeable/2');
    expect(box.minX).toBeCloseTo(-11.2, 5);
    expect(box.maxX).toBeCloseTo(-8.8, 5);
    expect(box.minY).toBe(0);
    expect(box.maxY).toBeCloseTo(0.385, 4);
    expect(box.minZ).toBeCloseTo(7.55, 5);
    expect(box.maxZ).toBeCloseTo(8.45, 5);
  });
});

describe('PlaceablesMirror', () => {
  it('applies keyframes and incremental events with replacement/repair/destroy/detonate', () => {
    const mirror = new PlaceablesMirror();
    const keyframe: PlaceablesState = {
      tick: 100,
      placeables: [
        {
          id: 1,
          kind: 'c4',
          ownerId: 7,
          team: 1,
          posX: 1,
          posY: 0,
          posZ: 2,
          normalX: 0,
          normalY: 1,
          normalZ: 0,
          yaw: 0,
          health: 20,
          maxHealth: 20,
          state: PlaceableStateValue.Active,
          repairing: false,
        },
        {
          id: 2,
          kind: 'sandbag',
          ownerId: 7,
          team: 1,
          posX: 10,
          posY: 0,
          posZ: 10,
          normalX: 0,
          normalY: 1,
          normalZ: 0,
          yaw: 0.5,
          health: 350,
          maxHealth: 350,
          state: PlaceableStateValue.Active,
          repairing: false,
        },
      ],
    };
    expect(mirror.applyKeyframe(keyframe)?.kind).toBe('keyframe');
    expect(mirror.getSummary()).toMatchObject({ total: 2, active: 2, c4: 1, fortifications: 1 });
    expect(mirror.activeCount('c4', 7)).toBe(1);

    // Old keyframe ignored.
    expect(mirror.applyKeyframe({ ...keyframe, tick: 90 })).toBeNull();
    // Damaged event updates HP.
    const damaged = mirror.applyEvent(
      event({ kind: EventKind.PlaceableDamaged, tick: 101, targetId: 2, param1: 250, value: 100 }),
    );
    expect(damaged?.kind).toBe('damaged');
    expect(mirror.getEntry(2)?.health).toBe(250);
    // Repair started/progress/completed.
    mirror.applyEvent(event({ kind: EventKind.PlaceableRepairStarted, tick: 102, targetId: 2, value: 75 }));
    expect(mirror.getEntry(2)?.repairing).toBe(true);
    mirror.applyEvent(
      event({ kind: EventKind.PlaceableRepairProgress, tick: 103, targetId: 2, param1: 310, param2: 350, value: 0.886 }),
    );
    expect(mirror.getEntry(2)?.health).toBe(310);
    expect(mirror.getEntry(2)?.repairing).toBe(true);
    mirror.applyEvent(
      event({ kind: EventKind.PlaceableRepairCompleted, tick: 104, targetId: 2, param1: 350, param2: 350, value: 1 }),
    );
    expect(mirror.getEntry(2)?.repairing).toBe(false);
    expect(mirror.getEntry(2)?.health).toBe(350);
    // Destroyed keeps destroyed fort entry for hiding/rubble state.
    const destroyed = mirror.applyEvent(
      event({ kind: EventKind.PlaceableDestroyed, tick: 105, targetId: 2, value: 400 }),
    );
    expect(destroyed?.kind).toBe('destroyed');
    expect(mirror.getEntry(2)?.state).toBe(PlaceableStateValue.Destroyed);
    expect(mirror.applyEvent(event({ kind: EventKind.PlaceableDestroyed, tick: 106, targetId: 2 }))).toBeNull();
    // Detonated removes C4.
    const detonated = mirror.applyEvent(
      event({ kind: EventKind.PlaceableDetonated, tick: 107, targetId: 1, param1: 0 }),
    );
    expect(detonated?.kind).toBe('detonated');
    expect(mirror.getEntry(1)).toBeNull();
    // Placed event upserts.
    const placed = mirror.applyEvent(
      event({
        kind: EventKind.PlaceablePlaced,
        tick: 108,
        actorId: 7,
        targetId: 3,
        text: 'landmine',
        param1: 1,
        param2: 60,
        value: 0,
        posX: 4,
        posY: 0,
        posZ: 5,
      }),
    );
    expect(placed?.kind).toBe('placed');
    expect(mirror.getEntry(3)).toMatchObject({ kind: 'landmine', health: 60, maxHealth: 60 });
    expect(mirror.getSummary()).toMatchObject({ total: 2, active: 1, destroyed: 1, mines: 1 });
    // Denied reason surfaces without state changes.
    const denied = mirror.applyEvent(
      event({ kind: EventKind.PlaceableDenied, tick: 109, text: 'limit_reached', param1: PlaceableAction.Place }),
    );
    expect(denied).toMatchObject({ kind: 'denied', reason: 'limit_reached', action: PlaceableAction.Place });
    // Late event ignored.
    expect(mirror.applyEvent(event({ kind: EventKind.PlaceableDenied, tick: 50, text: 'dead' }))).toBeNull();
    // Cleared removes entry.
    const cleared = mirror.applyEvent(
      event({ kind: EventKind.PlaceableCleared, tick: 110, targetId: 3, text: 'owner_death' }),
    );
    expect(cleared).toMatchObject({ kind: 'cleared', reason: 'owner_death' });
    expect(mirror.getEntry(3)).toBeNull();
    mirror.reset();
    expect(mirror.getSummary().total).toBe(0);
  });
});
