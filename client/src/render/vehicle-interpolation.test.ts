import type { VehicleStateData } from '../protocol';
import { VehicleInterpolator } from './vehicle-interpolation';

function truck(id: number, posX: number, extra: Partial<VehicleStateData> = {}): VehicleStateData {
  return {
    id,
    type: 'truck',
    team: 1,
    posX,
    posY: 0.5,
    posZ: 0,
    yaw: 0,
    speed: 0,
    health: 300,
    maxHealth: 300,
    alive: true,
    seats: [],
    seatCount: 6,
    verticalSpeed: 0,
    pitch: 0,
    roll: 0,
    weapons: [],
    ...extra,
  };
}

describe('vehicle interpolation (no client prediction)', () => {
  it('interpolates position/yaw/speed between server snapshots without teleporting', () => {
    const interp = new VehicleInterpolator({ interpolationDelayMs: 0 });
    interp.pushVehicles(100, [truck(1, 0, { yaw: 0, speed: 4 })], 1000);
    interp.pushVehicles(106, [truck(1, 12, { yaw: Math.PI / 2, speed: 8 })], 1100);
    const mid = interp.sampleTick(103);
    expect(mid).toHaveLength(1);
    expect(mid[0].pos.x).toBeCloseTo(6);
    expect(mid[0].yaw).toBeCloseTo(Math.PI / 4);
    expect(mid[0].speed).toBeCloseTo(6);
    expect(interp.sampleTick(100)[0].pos.x).toBeCloseTo(0);
    expect(interp.sampleTick(106)[0].pos.x).toBeCloseTo(12);
    // Consecutive rendered ticks move continuously (no jump between frames).
    let prev = interp.sampleTick(100)[0].pos.x;
    for (let tick = 100.5; tick <= 106; tick += 0.5) {
      const x = interp.sampleTick(tick)[0].pos.x;
      expect(Math.abs(x - prev)).toBeLessThan(1.1);
      prev = x;
    }
  });

  it('takes the shortest yaw arc across ±π and extrapolates with speed bounds', () => {
    const interp = new VehicleInterpolator({ interpolationDelayMs: 0, maxExtrapolationMs: 100 });
    interp.pushVehicles(1, [truck(1, 0, { yaw: Math.PI - 0.2 })], 1000);
    interp.pushVehicles(3, [truck(1, 0, { yaw: -Math.PI + 0.2 })], 1033);
    const mid = interp.sampleTick(2);
    expect(Math.abs(mid[0].yaw)).toBeCloseTo(Math.PI, 2);

    const moving = new VehicleInterpolator({ interpolationDelayMs: 0, maxExtrapolationMs: 100 });
    moving.pushVehicles(10, [truck(1, 0, { yaw: 0, speed: 10 })], 1000);
    // Forward yaw=0 is -Z; 100ms extrapolation cap => at most 1m.
    const ahead = moving.sampleTick(20)[0];
    expect(ahead.pos.z).toBeCloseTo(-1, 5);
    const far = moving.sampleTick(100)[0];
    expect(far.pos.z).toBeCloseTo(-1, 5);
  });

  it('hides destroyed vehicles, handles new spawns and stale frames', () => {
    const interp = new VehicleInterpolator({ interpolationDelayMs: 0 });
    interp.pushVehicles(10, [truck(1, 0)], 1000);
    interp.pushVehicles(9, [truck(1, 99)], 1050); // stale tick ignored
    expect(interp.latestTick).toBe(10);
    interp.pushVehicles(16, [truck(1, 6, { alive: false }), truck(2, 20)], 1100);
    const mid = interp.sampleTick(13);
    expect(mid.map((v) => v.id)).toEqual([2]);
    expect(mid[0].pos.x).toBeCloseTo(20);
    interp.pushVehicles(22, [], 1200);
    expect(interp.sampleTick(25)).toEqual([]);
  });

  it('interpolates helicopter vertical speed, pitch and roll without jumps', () => {
    const interp = new VehicleInterpolator({ interpolationDelayMs: 0 });
    const heli = (tickPos: number, extra: Partial<VehicleStateData>) =>
      truck(1, tickPos, { type: 'helicopter', seatCount: 8, ...extra });
    interp.pushVehicles(
      10,
      [heli(0, { posY: 4, verticalSpeed: 2, pitch: 0, roll: 0, weapons: [
        { seat: 2, slot: 'm134_left', ammo: 400, reserve: 800, heat: 0, overheated: false, reloading: false },
      ] })],
      1000,
    );
    interp.pushVehicles(
      16,
      [heli(12, { posY: 10, verticalSpeed: 4, pitch: 0.4, roll: 0.2, weapons: [
        { seat: 2, slot: 'm134_left', ammo: 380, reserve: 800, heat: 0.2, overheated: false, reloading: false },
      ] })],
      1100,
    );
    const mid = interp.sampleTick(13)[0];
    expect(mid.pos.y).toBeCloseTo(7);
    expect(mid.verticalSpeed).toBeCloseTo(3);
    expect(mid.pitch).toBeCloseTo(0.2);
    expect(mid.roll).toBeCloseTo(0.1);
    expect(mid.weapons[0].ammo).toBe(380);
    // Extrapolation also follows vertical speed (bounded).
    const up = new VehicleInterpolator({ interpolationDelayMs: 0, maxExtrapolationMs: 100 });
    up.pushVehicles(10, [heli(0, { posY: 5, verticalSpeed: 3 })], 1000);
    expect(up.sampleTick(16)[0].pos.y).toBeCloseTo(5.3, 5);
  });

  it('holds the previous pose on oversized frame gaps and samples by wall clock', () => {
    const interp = new VehicleInterpolator({
      interpolationDelayMs: 0,
      maxGapTicks: 4,
      tickRate: 60,
    });
    interp.pushVehicles(1, [truck(1, 0)], 1000);
    interp.pushVehicles(100, [truck(1, 500)], 2000);
    const gap = interp.sampleTick(50);
    expect(gap[0].pos.x).toBeCloseTo(0);
    const sampled = interp.sampleAt(1000 + (16 / 60) * 1000);
    expect(sampled[0].id).toBe(1);
  });
});
