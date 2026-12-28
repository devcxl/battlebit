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
          verticalSpeed: 0,
          pitch: 0,
          roll: 0,
          weapons: [],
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
          verticalSpeed: 0,
          pitch: 0,
          roll: 0,
          weapons: [],
        },
        {
          id: 3,
          type: 'helicopter',
          team: 1,
          posX: 10,
          posY: 12.5,
          posZ: -20,
          yaw: 0.75,
          speed: 5.5,
          health: 320,
          maxHealth: 350,
          alive: true,
          seats: [
            { seat: 0, playerId: 7 },
            { seat: 2, playerId: 42 },
          ],
          seatCount: 8,
          verticalSpeed: 1.5,
          pitch: 0.2,
          roll: -0.1,
          weapons: [
            { seat: 2, slot: 'm134_left', ammo: 399, reserve: 800, heat: 0.012, overheated: false, reloading: false },
            { seat: 3, slot: 'm134_right', ammo: 400, reserve: 800, heat: 0.6, overheated: true, reloading: true },
          ],
        },
      ],
    };
    const wire = encodeVehiclesState(state);
    expect(wire[0]).toBe(MessageType.VehiclesState);
    expect(decodeVehiclesState(wire)).toEqual(state);
    expect(() => decodeVehicleCommand(wire)).toThrow();
  });

  it('round-trips helicopter flight fields and M134 weapon states', () => {
    const state: VehiclesState = {
      tick: 42,
      vehicles: [
        {
          id: 3,
          type: 'helicopter',
          team: 1,
          posX: 10,
          posY: 12.5,
          posZ: -20,
          yaw: 0.75,
          speed: 5.5,
          health: 320,
          maxHealth: 350,
          alive: true,
          seats: [{ seat: 2, playerId: 7 }],
          seatCount: 8,
          verticalSpeed: -2.25,
          pitch: 0.15,
          roll: 0.2,
          weapons: [
            { seat: 2, slot: 'm134_left', ammo: 120, reserve: 800, heat: 0.5, overheated: false, reloading: true },
          ],
        },
      ],
    };
    const wire = encodeVehiclesState(state);
    expect(decodeVehiclesState(wire)).toEqual(state);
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
    expect(MessageType.VehiclesState).toBe(17);
    expect(MessageType.VehicleCommand).toBe(18);
    expect(VehicleAction.GunFire).toBe(3);
    expect(VehicleAction.GunReload).toBe(4);
    expect(EventKind.VehicleEntered).toBe(26);
    expect(EventKind.VehicleExited).toBe(27);
    expect(EventKind.VehicleSeatChanged).toBe(28);
    expect(EventKind.VehicleDamaged).toBe(29);
    expect(EventKind.VehicleDestroyed).toBe(30);
    expect(EventKind.VehicleDenied).toBe(31);
    expect(EventKind.VehicleSpawned).toBe(32);
    expect(EventKind.VehicleGunFired).toBe(39);
    expect(EventKind.VehicleGunReloadStarted).toBe(40);
    expect(EventKind.VehicleGunReloadFinished).toBe(41);
    expect(AuthorityFlags.Riding).toBe(1 << 6);
    expect(SEAT_AUTO).toBe(0xffffffff);
  });
});

describe('T31 APC 25mm protocol extensions', () => {
  it('round-trips APC weapon cooldown and turret aim fields', () => {
    const state: VehiclesState = {
      tick: 77,
      vehicles: [
        {
          id: 5,
          type: 'apc',
          team: 1,
          posX: -145,
          posY: 0,
          posZ: -180,
          yaw: 1.5,
          speed: 3,
          health: 600,
          maxHealth: 600,
          alive: true,
          seats: [{ seat: 0, playerId: 7 }],
          seatCount: 9,
          verticalSpeed: 0,
          pitch: 0,
          roll: 0,
          weapons: [
            {
              seat: 0,
              slot: '25mm_autocannon',
              ammo: 49,
              reserve: 150,
              heat: 0.025,
              overheated: false,
              reloading: false,
              cooldown: 0.4,
              aimYaw: 0.5,
              aimPitch: -0.1,
            },
          ],
        },
      ],
    };
    const decoded = decodeVehiclesState(encodeVehiclesState(state));
    expect(decoded.vehicles[0].weapons[0]).toEqual(state.vehicles[0].weapons[0]);
    expect(EventKind.VehicleShellExploded).toBe(60);
  });
});
