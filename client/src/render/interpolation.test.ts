import type { EntityState, Snapshot } from '../protocol';
import { SnapshotInterpolator, angleDelta, lerpAngle } from './interpolation';

function entity(
  id: number,
  pos: [number, number, number],
  extra: Partial<EntityState> = {},
): EntityState {
  return {
    id,
    pos: { x: pos[0], y: pos[1], z: pos[2] },
    yaw: 0,
    pitch: 0,
    vel: { x: 0, y: 0, z: 0 },
    health: 100,
    armor: 0,
    team: 1,
    anim: 0,
    flags: 1,
    ...extra,
  };
}

function snapshot(tick: number, entities: EntityState[]): Snapshot {
  return { tick, entities, removed: [] };
}

describe('snapshot interpolation', () => {
  it('interpolates position, yaw and pitch between two snapshots', () => {
    const interp = new SnapshotInterpolator({ interpolationDelayMs: 0 });
    interp.pushSnapshot(
      snapshot(10, [entity(1, [0, 0, 0], { yaw: 0, pitch: 0, vel: { x: 1, y: 0, z: 0 } })],),
      1000,
    );
    interp.pushSnapshot(
      snapshot(
        20,
        [entity(1, [10, 4, -2], { yaw: Math.PI / 2, pitch: 0.4, vel: { x: 2, y: 0, z: 0 } })],
      ),
      1100,
    );

    const start = interp.getEntityAt(10, 1)!;
    expect(start.pos).toEqual({ x: 0, y: 0, z: 0 });
    const mid = interp.getEntityAt(15, 1)!;
    expect(mid.pos.x).toBeCloseTo(5);
    expect(mid.pos.y).toBeCloseTo(2);
    expect(mid.pos.z).toBeCloseTo(-1);
    expect(mid.yaw).toBeCloseTo(Math.PI / 4);
    expect(mid.pitch).toBeCloseTo(0.2);
    expect(mid.vel.x).toBeCloseTo(1.5);
    const end = interp.getEntityAt(20, 1)!;
    expect(end.pos.x).toBeCloseTo(10);
  });

  it('uses shortest angle path for yaw wrap-around', () => {
    expect(angleDelta(Math.PI - 0.2, -Math.PI + 0.2)).toBeCloseTo(0.4);
    expect(lerpAngle(Math.PI - 0.2, -Math.PI + 0.2, 0.5)).toBeCloseTo(Math.PI);
    const interp = new SnapshotInterpolator({ interpolationDelayMs: 0 });
    interp.pushSnapshot(snapshot(1, [entity(1, [0, 0, 0], { yaw: Math.PI - 0.1 })]), 0);
    interp.pushSnapshot(snapshot(2, [entity(1, [0, 0, 0], { yaw: -Math.PI + 0.1 })]), 20);
    const mid = interp.getEntityAt(1.5, 1)!;
    expect(Math.abs(Math.abs(mid.yaw) - Math.PI)).toBeLessThan(1e-4);
  });

  it('extrapolates with velocity beyond the latest snapshot up to a bounded time', () => {
    const interp = new SnapshotInterpolator({
      interpolationDelayMs: 0,
      tickRate: 60,
      maxExtrapolationMs: 200,
    });
    interp.pushSnapshot(
      snapshot(3, [entity(1, [0, 0, 0], { vel: { x: 6, y: 0, z: 0 }, yaw: 0 })]),
      0,
    );
    // 6 ticks = 100ms => 0.6m at 6 m/s
    const extrap = interp.getEntityAt(9, 1)!;
    expect(extrap.pos.x).toBeCloseTo(0.6, 4);
    // 60 ticks = 1s => clamp to 200ms => 1.2m
    const clamped = interp.getEntityAt(63, 1)!;
    expect(clamped.pos.x).toBeCloseTo(1.2, 4);
  });

  it('holds oldest snapshot before window and handles time-based render tick', () => {
    const interp = new SnapshotInterpolator({
      tickRate: 60,
      interpolationDelayMs: 100,
    });
    interp.pushSnapshot(snapshot(3, [entity(1, [0, 0, 0])]), 1000);
    interp.pushSnapshot(snapshot(6, [entity(1, [6, 0, 0])]), 1050);

    // latest tick 6 at 1050ms, 100ms interpolation delay = 6 ticks => renderTick 0.
    expect(interp.renderTickAt(1050)).toBeCloseTo(0, 5);
    const at1050 = interp.sampleAt(1050);
    expect(at1050[0].pos.x).toBeCloseTo(0, 5);
    // +50ms => renderTick 3 => oldest snapshot state.
    expect(interp.renderTickAt(1100)).toBeCloseTo(3, 5);
    expect(interp.sampleAt(1100)[0].pos.x).toBeCloseTo(0, 5);
    // +100ms => renderTick 6 => latest state.
    expect(interp.sampleAt(1150)[0].pos.x).toBeCloseTo(6, 5);
  });

  it('interpolates across moderate snapshot loss but holds on excessive gaps', () => {
    const interp = new SnapshotInterpolator({ interpolationDelayMs: 0, maxGapTicks: 20 });
    interp.pushSnapshot(snapshot(10, [entity(1, [0, 0, 0])]), 0);
    interp.pushSnapshot(snapshot(22, [entity(1, [12, 0, 0])]), 200);
    // gap 12 <= 20 => interpolate.
    expect(interp.getEntityAt(16, 1)!.pos.x).toBeCloseTo(6, 4);

    interp.clear();
    interp.pushSnapshot(snapshot(10, [entity(1, [0, 0, 0])]), 0);
    interp.pushSnapshot(snapshot(50, [entity(1, [40, 0, 0])]), 700);
    // gap 40 > 20 => hold lower snapshot instead of interpolating far.
    expect(interp.getEntityAt(30, 1)!.pos.x).toBeCloseTo(0, 4);
  });

  it('handles AOI enter and leave plus multiple snapshot ordering', () => {
    const interp = new SnapshotInterpolator({ interpolationDelayMs: 0 });
    interp.pushSnapshot(
      snapshot(5, [entity(1, [0, 0, 0]), entity(2, [5, 0, 0])]),
      100,
    );
    // out-of-order old tick ignored
    interp.pushSnapshot(snapshot(3, [entity(99, [9, 0, 0])]), 90);
    expect(interp.latestTick).toBe(5);
    expect(interp.snapshotCount).toBe(1);

    // entity 2 leaves AOI, entity 3 enters; entity 1 moves.
    interp.pushSnapshot(
      snapshot(10, [entity(1, [10, 0, 0]), entity(3, [50, 0, 0])]),
      200,
    );
    const mid = interp.sampleTick(7.5);
    expect(mid.map((e) => e.id).sort()).toEqual([1, 3]);
    expect(mid.find((e) => e.id === 1)!.pos.x).toBeCloseTo(5, 4);
    // newly entered entity appears at its snapshot position (no bogus lerp from origin).
    expect(mid.find((e) => e.id === 3)!.pos.x).toBeCloseTo(50, 4);
    // entity 2 gone.
    expect(mid.find((e) => e.id === 2)).toBeUndefined();
  });

  it('interpolates a full 256-entity snapshot pair (T12 wind tunnel)', () => {
    const interp = new SnapshotInterpolator({ interpolationDelayMs: 0 });
    const make = (tick: number): Snapshot => ({
      tick,
      entities: Array.from({ length: 256 }, (_, i) =>
        entity(i + 1, [tick * 2 + i * 0.1, 0, -tick], {
          yaw: (i / 256) * Math.PI,
          team: i % 2 === 0 ? 1 : 2,
          vel: { x: 2, y: 0, z: -1 },
        }),
      ),
      removed: [],
    });
    interp.pushSnapshot(make(10), 0);
    interp.pushSnapshot(make(20), 100);
    const sampled = interp.sampleTick(15);
    expect(sampled).toHaveLength(256);
    expect(sampled[0].pos.x).toBeCloseTo(30 + 0 * 0.1, 5);
    expect(sampled[255].pos.x).toBeCloseTo(30 + 255 * 0.1, 5);
    expect(sampled[0].pos.z).toBeCloseTo(-15, 5);
  });

  it('clears history and ignores push before any snapshot', () => {
    const interp = new SnapshotInterpolator();
    expect(interp.sampleTick(5)).toEqual([]);
    expect(interp.sampleAt(1000)).toEqual([]);
    expect(interp.renderTickAt(1000)).toBeNull();
    interp.pushSnapshot(snapshot(1, [entity(1, [0, 0, 0])]), 0);
    expect(interp.snapshotCount).toBe(1);
    interp.clear();
    expect(interp.snapshotCount).toBe(0);
    expect(interp.latestTick).toBeNull();
  });
});
