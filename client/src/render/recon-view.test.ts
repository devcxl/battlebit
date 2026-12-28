import * as THREE from 'three';
import { ReconView } from './recon-view';
import { EventKind, type Event, type ReconState } from '../protocol';

function state(partial: Partial<ReconState> = {}): ReconState {
  return {
    accepted: true,
    reason: '',
    classId: 'recon',
    droneActive: true,
    droneId: 4,
    droneX: 2,
    droneY: 5,
    droneZ: -3,
    droneYaw: 0.5,
    droneHealth: 60,
    droneMaxHealth: 60,
    droneExpireMs: 10000,
    droneCooldown: 0,
    droneUses: 1,
    droneMaxUses: 2,
    droneMaxActive: 1,
    droneScanRadius: 22,
    droneScanEnabled: true,
    droneDetonateEnabled: true,
    droneAutoMark: true,
    detected: [],
    markerBonus: true,
    markerTtlMultiplier: 1.5,
    markerCooldownMultiplier: 0.5,
    markerMaxPerPlayer: 6,
    markerRangeMultiplier: 1.5,
    drones: [
      { id: 4, ownerId: 7, team: 1, posX: 2, posY: 5, posZ: -3, yaw: 0.5, health: 60, maxHealth: 60, expireMs: 10000, detected: [] },
    ],
    ...partial,
  };
}

function event(partial: Partial<Event> & { kind: Event['kind'] }): Event {
  return { tick: 1, actorId: 7, targetId: 4, text: '', param1: 0, param2: 0, value: 0, ...partial };
}

describe('ReconView', () => {
  it('renders drone/scan ring from state and detonation flash, then cleans up', () => {
    const scene = new THREE.Scene();
    const view = new ReconView(scene);
    view.applyState(state());
    view.update(0.016);
    expect(view.getSummary().drones).toBe(1);
    expect(view.getSummary().scanRings).toBe(1);
    expect(view.getSummary().droneActive).toBe(true);
    const drone = view.group.children.find((c) => c.name === 'air-drone:4') as THREE.Mesh;
    expect(drone.position.x).toBe(2);
    const ring = view.group.children.find((c) => c.name === 'air-drone-scan:4') as THREE.Mesh;
    expect(ring.scale.x).toBeGreaterThan(20);

    view.applyEvent(event({ kind: EventKind.DroneDetonated, posX: 2, posY: 5, posZ: -3 }));
    expect(view.getSummary().explosionEffects).toBe(1);
    view.update(0.7);
    expect(view.getSummary().explosionEffects).toBe(0);
    view.applyState(state({ droneActive: false, drones: [] }));
    view.update(0.016);
    expect(view.getSummary().drones).toBe(0);
    view.dispose();
    expect(scene.children.includes(view.group)).toBe(false);
  });
});
