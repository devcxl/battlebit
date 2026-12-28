import { BeaconView } from './beacon-view';
import type { BeaconState } from '../protocol';

function state(overrides: Partial<BeaconState> = {}): BeaconState {
  return {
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
        yaw: 0.5,
        health: 150,
        maxHealth: 150,
        remainingMs: 0,
      },
    ],
    ...overrides,
  };
}

describe('BeaconView', () => {
  it('creates, positions and removes beacon meshes from authoritative state', () => {
    const view = new BeaconView();
    view.update(state());
    expect(view.getDebug()).toMatchObject({ active: 1, ids: ['blue-1-1'], created: 1, removed: 0 });
    const group = view.group.getObjectByName('squad-beacon:blue-1-1') as import('three').Group;
    expect(group).toBeDefined();
    expect(group.position.x).toBeCloseTo(5);
    expect(group.position.y).toBeCloseTo(1);
    expect(group.position.z).toBeCloseTo(-3);

    // Damage updates existing mesh without recreating; health affects emissive.
    view.update(state({
      beacons: [{ ...state().beacons[0], health: 30 }],
    }));
    expect(view.getDebug()).toMatchObject({ active: 1, created: 1, removed: 0 });

    // Destruction removes the mesh immediately.
    view.update(state({ hasActiveBeacon: false, activeBeaconId: '', beacons: [] }));
    expect(view.getDebug()).toMatchObject({ active: 0, created: 1, removed: 1 });
    expect(view.group.getObjectByName('squad-beacon:blue-1-1')).toBeUndefined();
    view.dispose();
  });

  it('renders all teams beacons (enemies see beacons too)', () => {
    const view = new BeaconView();
    const base = state().beacons[0];
    view.update(state({
      beacons: [
        base,
        { ...base, id: 'red-1-1', squadId: 'red-1', team: 2, posX: -10 },
      ],
    }));
    expect(view.getDebug()).toMatchObject({ active: 2, ids: ['blue-1-1', 'red-1-1'] });
    view.dispose();
  });
});
