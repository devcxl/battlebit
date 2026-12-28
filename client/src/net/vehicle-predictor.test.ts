import { AuthorityFlags, type AuthorityState } from '../protocol';
import { CollisionWorld, type CollisionPackage } from './collision';
import { MovementPredictor } from './predictor';

function makeWorld(): CollisionWorld {
  const size = 100;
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

function authority(flags: number, tick: number, seq: number, x: number): AuthorityState {
  return {
    tick,
    playerId: 7,
    lastProcessedSeq: seq,
    pos: { x, y: 0.55, z: 0 },
    vel: { x: 0, y: 0, z: -8 },
    yaw: 0.5,
    pitch: 0,
    flags,
    stamina: 100,
  };
}

describe('MovementPredictor while riding a vehicle', () => {
  it('disables local movement prediction and follows authoritative seat pose', () => {
    const predictor = new MovementPredictor(makeWorld());
    predictor.applyAuthority(authority(AuthorityFlags.Grounded, 1, 1, 0));
    expect(predictor.isRiding).toBe(false);

    predictor.applyAuthority(authority(AuthorityFlags.Grounded | AuthorityFlags.Riding, 2, 2, 10));
    expect(predictor.isRiding).toBe(true);
    // Local movement input must not advance the predicted position while riding.
    predictor.applyLocalInput({
      seq: 3,
      clientTick: 3,
      moveX: 0,
      moveZ: -1,
      yaw: 0,
      pitch: 0,
      buttons: 0,
    });
    expect(predictor.getPredictedState().pos.x).toBeCloseTo(10);
    expect(predictor.pendingCount()).toBe(0);

    // Authority seat movement updates the predicted pose; smoothing keeps continuity.
    predictor.applyAuthority(authority(AuthorityFlags.Grounded | AuthorityFlags.Riding, 3, 3, 11));
    const disp = predictor.getDisplayState();
    // Smoothing keeps the displayed position continuous (no teleport) ...
    expect(disp.pos.x).toBeCloseTo(10, 5);
    // ... then converges toward the new authoritative seat pose over time.
    for (let i = 0; i < 60; i += 1) predictor.update(1 / 60);
    expect(predictor.getDisplayState().pos.x).toBeCloseTo(11, 2);
    // Exit clears riding and prediction resumes.
    predictor.applyAuthority(authority(AuthorityFlags.Grounded, 4, 4, 11));
    expect(predictor.isRiding).toBe(false);
    predictor.applyLocalInput({
      seq: 5,
      clientTick: 5,
      moveX: 0,
      moveZ: -1,
      yaw: 0,
      pitch: 0,
      buttons: 0,
    });
    expect(predictor.getPredictedState().pos.z).toBeLessThan(0);
    expect(predictor.pendingCount()).toBe(1);
  });
});
