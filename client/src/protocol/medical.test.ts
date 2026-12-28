import {
  EventKind,
  MedicalAction,
  MedicalActionState,
  MessageType,
  SpawnKind,
  decodeMedicalRequest,
  decodeMedicalState,
  encodeMedicalRequest,
  encodeMedicalState,
  type MedicalState,
} from './index';

function sampleMedical(): MedicalState {
  return {
    tick: 1234,
    playerId: 7,
    downed: true,
    dead: false,
    health: 0,
    maxHealth: 100,
    bleedingRemainingMs: 21500,
    bandages: 19,
    maxBandages: 20,
    bandageCooldownMs: 500,
    action: MedicalActionState.None,
    actionTargetId: 0,
    actionProgress: 0,
    beingRevivedBy: 9,
    reviveProgress: 0.5,
    draggedBy: 11,
    draggingTargetId: 0,
    medicKitActive: true,
    medicKitRemainingMs: 8000,
    medicKitCooldownMs: 12000,
    medicKitPlaceCooldownMs: 3000,
    kits: [
      {
        id: 3,
        ownerId: 11,
        team: 1,
        posX: 1.5,
        posY: 0.5,
        posZ: -2.25,
        health: 80,
        maxHealth: 100,
        remainingMs: 15000,
        radius: 5,
      },
    ],
    canGiveUp: true,
  };
}

describe('T20 medical protocol', () => {
  it('round-trips MedicalRequest and MedicalState', () => {
    const req = { action: MedicalAction.Revive, targetId: 9 };
    const reqWire = encodeMedicalRequest(req);
    expect(reqWire[0]).toBe(MessageType.MedicalRequest);
    expect(decodeMedicalRequest(reqWire)).toEqual(req);

    const state = sampleMedical();
    const wire = encodeMedicalState(state);
    expect(wire[0]).toBe(MessageType.MedicalState);
    expect(decodeMedicalState(wire)).toEqual(state);
    expect(() => decodeMedicalState(reqWire)).toThrow();
  });

  it('keeps appended message/event/spawn/flag numbering stable', () => {
    expect(MessageType.MedicalRequest).toBe(17);
    expect(MessageType.MedicalState).toBe(18);
    expect(EventKind.PlayerDowned).toBe(26);
    expect(EventKind.PlayerRevived).toBe(27);
    expect(EventKind.BandageUsed).toBe(28);
    expect(EventKind.DragChanged).toBe(29);
    expect(EventKind.MedicalHeal).toBe(30);
    expect(EventKind.MedicKitPlaced).toBe(31);
    expect(EventKind.MedicKitRemoved).toBe(32);
    expect(EventKind.MedicalDenied).toBe(33);
    expect(SpawnKind.SquadMember).toBe(2);
    expect(SpawnKind.Beacon).toBe(3);
    expect(SpawnKind.Vehicle).toBe(4);
  });
});
