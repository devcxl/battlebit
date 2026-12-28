import {
  AuthorityFlags,
  EventKind,
  MessageType,
  SEAT_AUTO,
  VehicleAction,
  decodeVehicleCommand,
  decodeVehiclesState,
  encodeVehicleCommand,
  encodeVehiclesState,
  type VehiclesState,
} from './index';

describe('T30 vehicle protocol', () => {
  it('round-trips VehiclesState including seat occupancy and append-only fields', () => {
    const state: VehiclesState = {
      tick: 1234,
      vehicles: [
        {
          id: 1,
          type: 'truck',
          team: 1,
          posX: -140,
          posY: 1.25,
          posZ: -120.5,
          yaw: 1.57,
          speed: 8.25,
          health: 260,
          maxHealth: 300,
          alive: true,
          seats: [
            { seat: 0, playerId: 7 },
            { seat: 3, playerId: 42 },
          ],
          seatCount: 6,
        },
        {
          id: 2,
          type: 'apc',
          team: 2,
          posX: 100,
          posY: 0,
          posZ: 50,
          yaw: -1.57,
          speed: 0,
          health: 0,
          maxHealth: 600,
          alive: false,
          seats: [],
          seatCount: 9,
        },
      ],
    };
    const wire = encodeVehiclesState(state);
    expect(wire[0]).toBe(MessageType.VehiclesState);
    expect(decodeVehiclesState(wire)).toEqual(state);
    expect(() => decodeVehicleCommand(wire)).toThrow();
  });

  it('round-trips VehicleCommand with action/vehicle/seat including SeatAuto', () => {
    const auto = encodeVehicleCommand({ action: VehicleAction.Enter, vehicleId: 3, seat: SEAT_AUTO });
    expect(auto[0]).toBe(MessageType.VehicleCommand);
    const decoded = decodeVehicleCommand(auto);
    expect(decoded.action).toBe(VehicleAction.Enter);
    expect(decoded.vehicleId).toBe(3);
    expect(decoded.seat).toBe(SEAT_AUTO);
    expect(decodeVehiclesState(encodeVehiclesState({ tick: 1, vehicles: [] }))).toEqual({
      tick: 1,
      vehicles: [],
    });
    expect(() => decodeVehiclesState(auto)).toThrow();
    expect(() =>
      decodeVehiclesState(encodeVehiclesState({ tick: 1, vehicles: [] }).slice(0, 2)),
    ).toThrow();
  });

  it('keeps append-only message types, event ids and riding flag', () => {
    expect(MessageType.VehiclesState).toBe(15);
    expect(MessageType.VehicleCommand).toBe(16);
    expect(EventKind.VehicleEntered).toBe(22);
    expect(EventKind.VehicleExited).toBe(23);
    expect(EventKind.VehicleSeatChanged).toBe(24);
    expect(EventKind.VehicleDamaged).toBe(25);
    expect(EventKind.VehicleDestroyed).toBe(26);
    expect(EventKind.VehicleDenied).toBe(27);
    expect(EventKind.VehicleSpawned).toBe(28);
    expect(AuthorityFlags.Riding).toBe(1 << 6);
    expect(SEAT_AUTO).toBe(0xffffffff);
  });
});
