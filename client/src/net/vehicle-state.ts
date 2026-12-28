import type {
  VehicleStateData,
  VehiclesState,
  VehicleWeaponState,
} from '../protocol';

/** Matches the server room default Vehicles.EnterRange design parameter (m). */
export const VEHICLE_ENTER_RANGE = 5.0;

export const VEHICLE_SEAT_COUNTS: Record<string, number> = {
  truck: 6,
  apc: 9,
  helicopter: 8,
};

export interface LocalVehicleSummary {
  vehicleId: number;
  type: string;
  team: number;
  seat: number;
  seatCount: number;
  speed: number;
  verticalSpeed: number;
  pitch: number;
  roll: number;
  weapons: VehicleWeaponState[];
  health: number;
  maxHealth: number;
  alive: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  driver: boolean;
  occupants: Array<{ seat: number; playerId: number }>;
}

export interface NearVehicleSummary {
  vehicleId: number;
  type: string;
  team: number;
  distance: number;
  alive: boolean;
}

export function vehicleSeatCount(vehicle: VehicleStateData): number {
  if (vehicle.seatCount > 0) return vehicle.seatCount;
  return VEHICLE_SEAT_COUNTS[vehicle.type] ?? 0;
}

export function vehicleTypeLabel(type: string): string {
  switch (type) {
    case 'truck':
      return '运输卡车';
    case 'apc':
      return '装甲车';
    case 'helicopter':
      return '直升机';
    default:
      return type || '载具';
  }
}

export function findLocalVehicle(
  state: VehiclesState | null,
  playerId: number,
): { vehicle: VehicleStateData; seat: number } | null {
  if (!state || playerId <= 0) return null;
  for (const vehicle of state.vehicles) {
    for (const seat of vehicle.seats) {
      if (seat.playerId === playerId) {
        return { vehicle, seat: seat.seat };
      }
    }
  }
  return null;
}

export function summarizeLocalVehicle(
  state: VehiclesState | null,
  playerId: number,
): LocalVehicleSummary | null {
  const found = findLocalVehicle(state, playerId);
  if (!found) return null;
  const v = found.vehicle;
  return {
    vehicleId: v.id,
    type: v.type,
    team: v.team,
    seat: found.seat,
    seatCount: vehicleSeatCount(v),
    speed: v.speed,
    verticalSpeed: v.verticalSpeed ?? 0,
    pitch: v.pitch ?? 0,
    roll: v.roll ?? 0,
    weapons: (v.weapons ?? []).map((w) => ({ ...w })),
    health: v.health,
    maxHealth: v.maxHealth,
    alive: v.alive,
    x: v.posX,
    y: v.posY,
    z: v.posZ,
    yaw: v.yaw,
    driver: found.seat === 0,
    occupants: v.seats.map((s) => ({ seat: s.seat, playerId: s.playerId })),
  };
}

export function findNearVehicle(
  state: VehiclesState | null,
  pos: { x: number; z: number } | null,
  playerId: number,
  range: number = VEHICLE_ENTER_RANGE,
): NearVehicleSummary | null {
  if (!state || !pos) return null;
  if (findLocalVehicle(state, playerId)) return null;
  let best: NearVehicleSummary | null = null;
  for (const v of state.vehicles) {
    if (!v.alive) continue;
    const distance = Math.hypot(v.posX - pos.x, v.posZ - pos.z);
    if (distance > range) continue;
    if (!best || distance < best.distance) {
      best = {
        vehicleId: v.id,
        type: v.type,
        team: v.team,
        distance,
        alive: v.alive,
      };
    }
  }
  return best;
}

export function nextFreeSeat(
  vehicle: VehicleStateData,
  currentSeat: number | null,
): number | null {
  const total = vehicleSeatCount(vehicle);
  if (total <= 0) return null;
  const occupied = new Set(vehicle.seats.map((s) => s.seat));
  if (currentSeat === null) {
    for (let i = 0; i < total; i += 1) {
      if (!occupied.has(i)) return i;
    }
    return null;
  }
  for (let step = 1; step <= total; step += 1) {
    const candidate: number = (currentSeat + step) % total;
    if (candidate !== currentSeat && !occupied.has(candidate)) return candidate;
  }
  return null;
}

export function isSeatOccupied(vehicle: VehicleStateData, seat: number): boolean {
  return vehicle.seats.some((s) => s.seat === seat);
}

/** Returns the local occupant's mounted gun state (M134) if seated at one. */
export function localGunState(summary: LocalVehicleSummary | null): VehicleWeaponState | null {
  if (!summary) return null;
  return summary.weapons.find((w) => w.seat === summary.seat) ?? null;
}

/** Human-readable seat label (helicopter door gun seats highlighted). */
export function vehicleSeatLabel(type: string, seat: number): string {
  if (type === 'apc') {
    if (seat === 0) return '驾驶/25mm炮手';
    if (seat === 1) return '车长位';
  }
  if (type === 'helicopter') {
    if (seat === 0) return '驾驶位';
    if (seat === 2) return '左舱门 M134';
    if (seat === 3) return '右舱门 M134';
  }
  return `${seat + 1}号位`;
}
