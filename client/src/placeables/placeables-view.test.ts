import * as THREE from 'three';
import { PlaceablesView } from './placeables-view';
import {
  EventKind,
  PlaceableStateValue,
  type Event,
  type PlaceablesState,
  type RubbleBoxState,
} from '../protocol';

function keyframe(): PlaceablesState {
  return {
    tick: 10,
    placeables: [
      {
        id: 1,
        kind: 'c4',
        ownerId: 7,
        team: 1,
        posX: 1,
        posY: 0.5,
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
        yaw: 0,
        health: 350,
        maxHealth: 350,
        state: PlaceableStateValue.Active,
        repairing: false,
      },
    ],
  };
}

function event(partial: Partial<Event> & { kind: Event['kind'] }): Event {
  return {
    tick: 11,
    actorId: 7,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    ...partial,
  };
}

describe('PlaceablesView', () => {
  it('renders data-driven meshes, hides destroyed forts and emits T22 rubble', () => {
    const scene = new THREE.Scene();
    const rubble: RubbleBoxState[] = [];
    const view = new PlaceablesView({ scene, onRubble: (boxes) => rubble.push(...boxes) });
    expect(view.applyKeyframe(keyframe())).toBe(true);
    expect(view.getSummary().meshes).toBe(2);
    const fortMesh = view.group.children.find((c) => c.name === 'placeable:sandbag:2') as THREE.Mesh;
    expect(fortMesh).toBeDefined();
    expect(fortMesh.scale.x).toBeCloseTo(2.4, 5);
    expect(fortMesh.scale.y).toBeCloseTo(1.1, 5);
    expect(fortMesh.position.y).toBeCloseTo(0.55, 5);

    // Repairing pulses while update runs.
    view.applyEvent(event({ kind: EventKind.PlaceableRepairStarted, targetId: 2, value: 75 }));
    const baseY = fortMesh.scale.y;
    view.update(0.1);
    expect(fortMesh.scale.y).not.toBeCloseTo(baseY, 5);
    view.applyEvent(
      event({ kind: EventKind.PlaceableRepairCompleted, targetId: 2, param1: 350, param2: 350, value: 1 }),
    );
    view.update(0.1);
    expect(fortMesh.scale.y).toBeCloseTo(1.1, 5);

    // Destroy hides mesh and emits same-rule rubble once.
    view.applyEvent(event({ kind: EventKind.PlaceableDestroyed, targetId: 2, value: 400 }));
    view.applyEvent(event({ kind: EventKind.PlaceableDestroyed, targetId: 2, value: 400 }));
    expect(view.getSummary().meshes).toBe(1);
    expect(rubble).toHaveLength(1);
    expect(rubble[0].id).toBe('rubble/placeable/2');
    expect(rubble[0].maxY).toBeCloseTo(0.385, 4);
    // C4 detonation removes mesh.
    view.applyEvent(event({ kind: EventKind.PlaceableDetonated, targetId: 1, value: 9 }));
    expect(view.getSummary().meshes).toBe(0);
    // Keyframe restore after reset creates meshes again.
    view.reset();
    expect(view.getSummary().total).toBe(0);
    view.applyKeyframe(keyframe());
    expect(view.getSummary().meshes).toBe(2);
    view.dispose();
    expect(scene.children.includes(view.group)).toBe(false);
  });

  it('restores destroyed fort from keyframe and emits rubble', () => {
    const scene = new THREE.Scene();
    const rubble: RubbleBoxState[] = [];
    const view = new PlaceablesView({ scene, onRubble: (boxes) => rubble.push(...boxes) });
    const state = keyframe();
    state.placeables[1] = { ...state.placeables[1], state: PlaceableStateValue.Destroyed, health: 0 };
    view.applyKeyframe(state);
    expect(view.getSummary().meshes).toBe(1);
    expect(rubble).toHaveLength(1);
    expect(rubble[0].id).toBe('rubble/placeable/2');
    view.dispose();
  });
});
