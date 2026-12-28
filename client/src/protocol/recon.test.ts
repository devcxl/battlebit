import {
  EventKind,
  MarkerAction,
  MarkerScope,
  MarkerType,
  MessageType,
  ReconAction,
  decodeMarkerState,
  decodeReconCommand,
  decodeReconState,
  encodeMarkerState,
  encodeReconCommand,
  encodeReconState,
  type ReconState,
} from './index';

describe('T26 recon protocol', () => {
  it('keeps append-only numbering', () => {
    expect(MessageType.ReconState).toBe(33);
    expect(MessageType.ReconCommand).toBe(34);
    expect(EventKind.DroneDeployed).toBe(76);
    expect(EventKind.DroneDetected).toBe(77);
    expect(EventKind.DroneDetonated).toBe(78);
    expect(EventKind.DroneRemoved).toBe(79);
    expect(EventKind.DroneDenied).toBe(80);
  });

  it('round-trips ReconCommand deploy/control/detonate/recall', () => {
    for (const cmd of [
      { action: ReconAction.Deploy },
      { action: ReconAction.Control, moveX: 0.5, moveZ: -1, vertical: 0.25, yaw: 1.25 },
      { action: ReconAction.Detonate },
      { action: ReconAction.Recall },
    ]) {
      const wire = encodeReconCommand(cmd);
      expect(wire[0]).toBe(MessageType.ReconCommand);
      const dec = decodeReconCommand(wire);
      expect(dec.action).toBe(cmd.action);
      expect(dec.moveX ?? 0).toBeCloseTo(cmd.moveX ?? 0, 5);
      expect(dec.moveZ ?? 0).toBeCloseTo(cmd.moveZ ?? 0, 5);
      expect(dec.vertical ?? 0).toBeCloseTo(cmd.vertical ?? 0, 5);
      expect(dec.yaw ?? 0).toBeCloseTo(cmd.yaw ?? 0, 5);
    }
  });

  it('round-trips ReconState with drone, detections and marker bonus', () => {
    const state: ReconState = {
      accepted: true,
      reason: '',
      classId: 'recon',
      droneActive: true,
      droneId: 4,
      droneX: 5.5,
      droneY: 8.25,
      droneZ: -12.5,
      droneYaw: 0.75,
      droneHealth: 60,
      droneMaxHealth: 60,
      droneExpireMs: 21000,
      droneCooldown: 1.5,
      droneUses: 1,
      droneMaxUses: 2,
      droneMaxActive: 1,
      droneScanRadius: 22,
      droneScanEnabled: true,
      droneDetonateEnabled: true,
      droneAutoMark: true,
      detected: [
        { playerId: 9, team: 2, posX: 12, posY: 0.5, posZ: -8, distance: 14.5, lastSeenTick: 1301 },
      ],
      markerBonus: true,
      markerTtlMultiplier: 1.5,
      markerCooldownMultiplier: 0.5,
      markerMaxPerPlayer: 6,
      markerRangeMultiplier: 1.5,
      drones: [
        {
          id: 4,
          ownerId: 7,
          team: 1,
          posX: 5.5,
          posY: 8.25,
          posZ: -12.5,
          yaw: 0.75,
          health: 60,
          maxHealth: 60,
          expireMs: 21000,
          detected: [
            { playerId: 9, team: 2, posX: 12, posY: 0.5, posZ: -8, distance: 14.5, lastSeenTick: 1301 },
          ],
        },
      ],
    };
    const wire = encodeReconState(state);
    expect(wire[0]).toBe(MessageType.ReconState);
    const dec = decodeReconState(wire);
    expect(dec).toEqual(state);
  });

  it('appends optional bonus field to Marker without changing default vectors', () => {
    const base = {
      id: 1,
      ownerId: 2,
      team: 1,
      squadId: '',
      type: MarkerType.Enemy,
      scope: MarkerScope.Team,
      posX: 1,
      posY: 0,
      posZ: 2,
      yaw: 0,
      createdTick: 10,
      expireTick: 910,
    };
    const plain = decodeMarkerState(encodeMarkerState({ tick: 10, markers: [base] }));
    expect(plain.markers[0].bonus).toBeUndefined();
    const bonus = decodeMarkerState(encodeMarkerState({ tick: 10, markers: [{ ...base, bonus: true }] }));
    expect(bonus.markers[0].bonus).toBe(true);
    expect(MarkerAction.Place).toBe(0);
  });
});
