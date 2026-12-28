import { AuthorityFlags, type AuthorityState } from '../protocol';
import { CollisionWorld, type CollisionPackage } from './collision';
import { DEFAULT_MOVE_CONFIG, FIXED_DT, createSpawnState } from './movement';
import { MovementPredictor } from './predictor';

function makeWorld(size = 100): CollisionWorld {
  const resolution = 2;
  const samples = Math.round(size / resolution) + 1;
  const pkg: CollisionPackage = {
    formatVersion: 1,
    mapId: 'synthetic',
    terrain: {
      size,
      resolution,
      samplesPerSide: samples,
      heights: new Array<number>(samples * samples).fill(0),
    },
    playableSize: size,
    staticBoxes: [],
  };
  return new CollisionWorld(pkg);
}

function authority(
  pos: { x: number; y: number; z: number },
  tick: number,
  seq: number,
  flags: number,
): AuthorityState {
  return {
    tick,
    playerId: 7,
    lastProcessedSeq: seq,
    pos,
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    flags,
    stamina: 100,
  };
}

describe('MovementPredictor grappling server-driven compatibility', () => {
  it('suppresses local movement prediction while AuthorityFlags.Grapple is set and resumes after release', () => {
    const world = makeWorld();
    const predictor = new MovementPredictor(world);
    const spawn = createSpawnState({ x: 0, y: 0, z: 0 }, DEFAULT_MOVE_CONFIG);
    predictor.applyAuthority(authority(spawn.pos, 1, 0, AuthorityFlags.Grounded));
    expect(predictor.isGrappling).toBe(false);

    // Server flags grapple: pending inputs are cleared and local movement is
    // not simulated, so the client cannot walk through walls while pulled.
    predictor.applyLocalInput({
      seq: 1,
      clientTick: 1,
      moveX: 0,
      moveZ: -1,
      yaw: 0,
      pitch: 0,
      buttons: 0,
    });
    predictor.applyAuthority(
      authority({ x: 0, y: 2, z: -3 }, 2, 1, AuthorityFlags.Grapple),
    );
    expect(predictor.isGrappling).toBe(true);
    expect(predictor.pendingCount()).toBe(0);
    const before = predictor.getPredictedState();
    predictor.applyLocalInput({
      seq: 2,
      clientTick: 2,
      moveX: 0,
      moveZ: -1,
      yaw: 0.5,
      pitch: 0.1,
      buttons: 0,
    });
    const after = predictor.getPredictedState();
    expect(after.pos.x).toBeCloseTo(before.pos.x, 6);
    expect(after.pos.z).toBeCloseTo(before.pos.z, 6);
    expect(after.yaw).toBeCloseTo(0.5, 6);
    expect(predictor.pendingCount()).toBe(0);

    // Authority pull movement updates predicted position (wall-safe authority).
    predictor.applyAuthority(
      authority({ x: 0, y: 3, z: -6.5 }, 3, 2, AuthorityFlags.Grapple),
    );
    expect(predictor.getPredictedState().pos.z).toBeCloseTo(-6.5, 6);
    expect(predictor.getPredictedState().pos.y).toBeCloseTo(3, 6);

    // Grapple released: local prediction resumes normally.
    predictor.applyAuthority(
      authority({ x: 0, y: 3, z: -6.5 }, 4, 2, 0),
    );
    expect(predictor.isGrappling).toBe(false);
    const releasedStart = predictor.getPredictedState();
    predictor.applyLocalInput({
      seq: 3,
      clientTick: 3,
      moveX: 0,
      moveZ: -1,
      yaw: 0,
      pitch: 0,
      buttons: 0,
    });
    expect(predictor.getPredictedState().pos.z).toBeLessThan(releasedStart.pos.z - 0.05);
    expect(predictor.pendingCount()).toBe(1);
    expect(FIXED_DT).toBeGreaterThan(0);
  });
});
