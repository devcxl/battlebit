import type { VehiclesState } from '../protocol';
import {
  VEHICLE_ENTER_RANGE,
  findLocalVehicle,
  findNearVehicle,
  nextFreeSeat,
  summarizeLocalVehicle,
  vehicleSeatCount,
  vehicleTypeLabel,
} from './vehicle-state';

function state(): VehiclesState {
  return {
    tick: 100,
    vehicles: [
      {
        id: 1,
        type: 'truck',
        team: 1,
        posX: 10,
        posY: 0,
        posZ: 0,
        yaw: 0,
        speed: 5.5,
        health: 280,
        maxHealth: 300,
        alive: true,
        seats: [
          { seat: 0, playerId: 7 },
          { seat: 2, playerId: 42 },
        ],
        seatCount: 6,
      },
      {
        id: 2,
        type: 'apc',
        team: 2,
        posX: 9,
        posY: 0,
        posZ: 0,
        yaw: 0,
        speed: 0,
        health: 600,
        maxHealth: 600,
        alive: true,
        seats: [],
        seatCount: 9,
      },
      {
        id: 3,
        type: 'truck',
        team: 1,
        posX: 200,
        posY: 0,
        posZ: 0,
        yaw: 0,
        speed: 0,
        health: 0,
        maxHealth: 300,
        alive: false,
        seats: [],
        seatCount: 6,
      },
    ],
  };
}

describe('vehicle state helpers', () => {
  it('finds local vehicle/seat and summarizes seat/speed/health/occupants', () => {
    const s = state();
    expect(findLocalVehicle(s, 7)?.vehicle.id).toBe(1);
    expect(findLocalVehicle(s, 7)?.seat).toBe(0);
    expect(findLocalVehicle(s, 8)).toBeNull();
    const summary = summarizeLocalVehicle(s, 42)!;
    expect(summary.vehicleId).toBe(1);
    expect(summary.seat).toBe(2);
    expect(summary.seatCount).toBe(6);
    expect(summary.driver).toBe(false);
    expect(summary.speed).toBe(5.5);
    expect(summary.health).toBe(280);
    expect(summary.maxHealth).toBe(300);
    expect(summary.occupants).toEqual([
      { seat: 0, playerId: 7 },
      { seat: 2, playerId: 42 },
    ]);
    expect(vehicleSeatCount(s.vehicles[1])).toBe(9);
    expect(vehicleTypeLabel('truck')).toBe('运输卡车');
  });

  it('finds nearest alive vehicle within interaction range only', () => {
    const s = state();
    expect(findNearVehicle(s, { x: 12, z: 0 }, 8)?.vehicleId).toBe(1);
    expect(findNearVehicle(s, { x: 12, z: 0 }, 7)).toBeNull(); // already riding
    expect(findNearVehicle(s, { x: 12 + VEHICLE_ENTER_RANGE + 1, z: 0 }, 8)).toBeNull();
    expect(findNearVehicle(s, { x: 200, z: 0 }, 8)).toBeNull(); // destroyed hidden
  });

  it('cycles to the next free seat and respects occupied seats', () => {
    const s = state();
    const truck = s.vehicles[0];
    expect(nextFreeSeat(truck, null)).toBe(1);
    expect(nextFreeSeat(truck, 0)).toBe(1);
    expect(nextFreeSeat(truck, 1)).toBe(3);
    expect(nextFreeSeat(truck, 5)).toBe(1);
    const full = { ...truck, seats: [0, 1, 2, 3, 4, 5].map((seat) => ({ seat, playerId: seat + 1 })) };
    expect(nextFreeSeat(full, 0)).toBeNull();
  });
});
