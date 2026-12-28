import { EventKind, type Event } from '../protocol';
import { CombatEffects } from '../combat/effects';
import { CombatEffectsView } from './combat-effects-view';

function impact(i: number): Event {
  return {
    kind: EventKind.BulletImpact,
    tick: i,
    actorId: 1,
    targetId: 0,
    text: 'box',
    param1: 0,
    param2: 0,
    value: 10,
    posX: i,
    posY: 1,
    posZ: -10,
    dirX: 0,
    dirY: 0,
    dirZ: -1,
  };
}

describe('CombatEffectsView', () => {
  it('uses fixed-size Three.js pools and mirrors effects state', () => {
    const effects = new CombatEffects({ maxDecals: 4, maxTracers: 3, tracerDuration: 0.1 });
    const view = new CombatEffectsView(effects);

    // 4 decal meshes + 3 tracer lines + 1 muzzle flash mesh.
    expect(view.group.children).toHaveLength(8);
    expect(view.getDebug().decalMeshes).toBe(4);
    expect(view.getDebug().tracerMeshes).toBe(3);

    for (let i = 0; i < 6; i++) effects.onServerEvent(impact(i));
    view.syncFromState();
    expect(view.getDebug().visibleDecals).toBe(4);
    const decalNames = view.group.children.map((c) => c.name);
    expect(decalNames.filter((n) => n.startsWith('decal-'))).toHaveLength(4);
    expect(effects.getState().decalReuses).toBe(2);

    effects.onLocalFire({ x: 0, y: 1.4, z: 0 }, { x: 0, y: 0, z: -1 });
    view.syncFromState();
    expect(view.getDebug().visibleTracers).toBe(1);
    expect(view.getDebug().muzzleVisible).toBe(true);
    expect(view.getRecoilOffset().pitch).toBeGreaterThan(0);

    view.update(0.2);
    expect(view.getDebug().visibleTracers).toBe(0);
    expect(view.getDebug().muzzleVisible).toBe(false);
    // Pool mesh counts never grow with events.
    expect(view.group.children).toHaveLength(8);
    view.dispose();
  });
});
