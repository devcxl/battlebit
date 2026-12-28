import * as THREE from 'three';
import { SpecialView } from './special-view';
import { EventKind, SpecialAction, type Event, type SpecialState } from '../protocol';

function event(partial: Partial<Event> & { kind: Event['kind'] }): Event {
  return {
    tick: 1,
    actorId: 7,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    ...partial,
  };
}

function state(partial: Partial<SpecialState> = {}): SpecialState {
  return {
    accepted: true,
    reason: '',
    classId: 'assault',
    gadget: 'riot_shield',
    shieldActive: true,
    shieldCooldown: 0,
    swingCooldown: 0,
    swingTool: 'sledge_hammer',
    grappleActive: false,
    grappleAnchorX: 0,
    grappleAnchorY: 0,
    grappleAnchorZ: 0,
    grappleCooldown: 0,
    grappleUses: 3,
    grappleMaxUses: 3,
    ammoKitKind: 'small_ammo_kit',
    ammoKitUses: 2,
    ammoKitMaxUses: 2,
    ammoKitCooldown: 0,
    ammoKits: [
      {
        id: 5,
        kind: 'heavy_ammo_kit',
        ownerId: 9,
        team: 2,
        posX: 3,
        posY: 0,
        posZ: -4,
        radius: 5,
        charges: 3,
        maxCharges: 6,
        remainingMs: 8000,
      },
    ],
    grenades: 2,
    maxGrenades: 2,
    explosives: 1,
    maxExplosives: 1,
    ammoReserve: 90,
    ...partial,
  };
}

describe('SpecialView', () => {
  it('renders ammo kits, shield slabs, grapple ropes and melee swings from authoritative state/events', () => {
    const scene = new THREE.Scene();
    const view = new SpecialView(scene);
    view.applyState(state());
    view.update(0.016, {
      localId: 7,
      getActorPose: (id) => (id === 7 ? { x: 0, y: 0, z: 0, yaw: 0 } : undefined),
    });
    expect(view.getSummary().ammoKitMeshes).toBe(1);
    expect(view.getSummary().shieldMeshes).toBe(1);
    expect(view.getSummary().shieldActive).toBe(true);

    view.applyEvent(
      event({
        kind: EventKind.GrappleFired,
        actorId: 7,
        text: 'grappling_hook',
        param1: 1,
        value: 12,
        posX: 4,
        posY: 6,
        posZ: -8,
      }),
    );
    view.applyEvent(
      event({
        kind: EventKind.MeleeSwing,
        actorId: 7,
        text: 'sledge_hammer',
        param1: 1,
        param2: 2,
        value: 1.8,
        posX: 1,
        posY: 2,
        posZ: -1,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
      }),
    );
    view.update(0.016, {
      localId: 7,
      getActorPose: (id) => (id === 7 ? { x: 0, y: 0, z: 0, yaw: 0 } : undefined),
    });
    const summary = view.getSummary();
    expect(summary.grappleRopes).toBe(1);
    expect(summary.grappleActive).toBe(true);
    expect(summary.swingEffects).toBe(1);
    expect(summary.lastSwingTool).toBe('sledge_hammer');
    const rope = view.group.children.find((c) => c.name === 'grapple-rope:7') as THREE.Line;
    expect(rope).toBeDefined();
    expect(rope.visible).toBe(true);

    view.update(0.3, { localId: 7 });
    expect(view.getSummary().swingEffects).toBe(0);

    // Shield deactivation event removes actor shield even if state lags.
    view.applyEvent(event({ kind: EventKind.ShieldState, actorId: 7, param1: 0 }));
    view.applyState(state({ shieldActive: false }));
    view.update(0.016, { localId: 7, getActorPose: (id) => (id === 7 ? { x: 0, y: 0, z: 0 } : undefined) });
    expect(view.getSummary().shieldMeshes).toBe(0);

    view.applyEvent(event({ kind: EventKind.GrappleReleased, actorId: 7, text: 'released' }));
    view.update(0.016, { localId: 7 });
    expect(view.getSummary().grappleRopes).toBe(0);

    view.reset();
    expect(view.getSummary().ammoKitMeshes).toBe(0);
    expect(view.getSummary().grappleRopes).toBe(0);
    view.dispose();
    expect(scene.children.includes(view.group)).toBe(false);
  });

  it('keeps protocol action constants aligned for HUD/command tests', () => {
    expect(SpecialAction.ShieldSet).toBe(0);
    expect(SpecialAction.MeleeSwing).toBe(1);
    expect(SpecialAction.GrappleFire).toBe(2);
    expect(SpecialAction.GrappleRelease).toBe(3);
    expect(SpecialAction.AmmoKitPlace).toBe(4);
  });
});
