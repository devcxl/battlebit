import {
  EventKind,
  MessageType,
  RepairTargetStructure,
  RepairTargetVehicle,
  ToolActionRepair,
  ToolActionSelectVariant,
  decodeToolCommand,
  decodeToolState,
  encodeToolCommand,
  encodeToolState,
  type ToolCommand,
  type ToolState,
} from './index';

describe('T23 engineer tool protocol', () => {
  it('uses append-only message/event numbers', () => {
    expect(MessageType.ToolCommand).toBe(23);
    expect(MessageType.ToolState).toBe(24);
    expect(EventKind.RPGExploded).toBe(35);
    expect(EventKind.AmmoVariantChanged).toBe(36);
    expect(EventKind.RepairState).toBe(37);
    expect(EventKind.ToolDenied).toBe(38);
    expect(MessageType.ToolCommand).toBeGreaterThan(MessageType.VehicleCommand);
    expect(EventKind.ToolDenied).toBeGreaterThan(EventKind.MarkerRejected);
  });

  it('round-trips ToolCommand select variant and repair requests', () => {
    const select: ToolCommand = {
      action: ToolActionSelectVariant,
      variant: 'tandem',
      targetId: 0,
      targetKind: 0,
      targetText: '',
    };
    const raw = encodeToolCommand(select);
    expect(raw[0]).toBe(MessageType.ToolCommand);
    expect(decodeToolCommand(raw)).toEqual(select);
    const repair: ToolCommand = {
      action: ToolActionRepair,
      variant: '',
      targetId: 4,
      targetKind: RepairTargetVehicle,
      targetText: '',
    };
    expect(decodeToolCommand(encodeToolCommand(repair))).toEqual(repair);
    const structure: ToolCommand = {
      action: ToolActionRepair,
      variant: '',
      targetId: 0,
      targetKind: RepairTargetStructure,
      targetText: 'house/wall-1',
    };
    expect(decodeToolCommand(encodeToolCommand(structure))).toEqual(structure);
  });

  it('round-trips ToolState ammo/cooldown/repair progress', () => {
    const state: ToolState = {
      accepted: true,
      reason: '',
      toolId: 'rpg7',
      variant: 'heat',
      variants: [
        { id: 'heat', ammo: 1, reserve: 5 },
        { id: 'frag', ammo: 0, reserve: 4 },
        { id: 'tandem', ammo: 1, reserve: 2 },
      ],
      cooldown: 1.25,
      repairing: false,
      targetId: 0,
      targetHealth: 0,
      targetMaxHealth: 0,
    };
    const raw = encodeToolState(state);
    expect(raw[0]).toBe(MessageType.ToolState);
    expect(decodeToolState(raw)).toEqual(state);
    const repair: ToolState = {
      accepted: false,
      reason: 'cooldown',
      toolId: 'repair_tool',
      variant: '',
      variants: [],
      cooldown: 0,
      repairing: true,
      targetId: 4,
      targetHealth: 223,
      targetMaxHealth: 300,
    };
    expect(decodeToolState(encodeToolState(repair))).toEqual(repair);
  });

  it('rejects wrong frame type', () => {
    const bad = encodeToolCommand({
      action: 0,
      variant: '',
      targetId: 0,
      targetKind: 0,
      targetText: '',
    });
    bad[0] = MessageType.VehicleCommand;
    expect(() => decodeToolCommand(bad)).toThrow();
  });
});
