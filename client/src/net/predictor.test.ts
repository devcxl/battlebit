import {
  AuthorityFlags,
  type AuthorityState,
  type ClientInput,
} from '../protocol';
import { CollisionWorld, type CollisionBox, type CollisionPackage } from './collision';
import {
  DEFAULT_MOVE_CONFIG,
  FIXED_DT,
  createSpawnState,
  stepMovement,
  type MoveConfig,
  type PlayerMoveState,
} from './movement';
import { MovementPredictor } from './predictor';

function makeWorld(size = 100, boxes: CollisionBox[] = []): CollisionWorld {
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
    staticBoxes: boxes,
  };
  return new CollisionWorld(pkg);
}

function makeAuthority(state: PlayerMoveState, tick: number, seq: number, playerId = 7): AuthorityState {
  let flags = 0;
  if (state.grounded) flags |= AuthorityFlags.Grounded;
  if (state.sprinting) flags |= AuthorityFlags.Sprinting;
  return {
    tick,
    playerId,
    lastProcessedSeq: seq,
    pos: { ...state.pos },
    vel: { ...state.vel },
    yaw: state.yaw,
    pitch: state.pitch,
    flags,
    stamina: Math.round(state.stamina),
  };
}

function input(seq: number, moveX: number, moveZ: number, buttons = 0, yaw = 0): ClientInput {
  return {
    seq,
    clientTick: seq,
    moveX,
    moveZ,
    yaw,
    pitch: 0,
    buttons,
  };
}

/** Deterministic PRNG for artificial latency/loss simulation. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('MovementPredictor', () => {
  it('applies local input immediately before any server response', () => {
    const world = makeWorld();
    const predictor = new MovementPredictor(world);
    const spawn = createSpawnState({ x: 0, y: 0, z: 0 }, DEFAULT_MOVE_CONFIG);
    predictor.applyAuthority(makeAuthority(spawn, 1, 0));

    const before = predictor.getDisplayState();
    const displayed = predictor.applyLocalInput(input(1, 0, -1));
    expect(displayed.pos.z).toBeLessThan(before.pos.z - 0.05);
    expect(predictor.pendingCount()).toBe(1);
  });

  it('reconciles acknowledged inputs and replays unacked ones', () => {
    const world = makeWorld();
    const cfg = DEFAULT_MOVE_CONFIG;
    const predictor = new MovementPredictor(world);
    let server = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
    predictor.applyAuthority(makeAuthority(server, 1, 0));

    const inputs: ClientInput[] = [];
    for (let i = 1; i <= 10; i++) {
      const inp = input(i, 0, -1, i > 5 ? 0 : 0);
      inputs.push(inp);
      predictor.applyLocalInput(inp);
      server = stepMovement(world, cfg, server, inp, FIXED_DT);
    }
    const localBefore = predictor.getPredictedState();
    expect(localBefore.pos.z).toBeCloseTo(server.pos.z, 6);

    // Server acknowledges only the first 5 inputs.
    let serverAt5 = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
    for (let i = 0; i < 5; i++) serverAt5 = stepMovement(world, cfg, serverAt5, inputs[i], FIXED_DT);
    const result = predictor.applyAuthority(makeAuthority(serverAt5, 10, 5));
    expect(result?.replayed).toBe(5);
    expect(predictor.pendingCount()).toBe(5);
    expect(predictor.lastProcessedSeq).toBe(5);
    // Replay reproduces the local prediction when authority matches.
    expect(predictor.getPredictedState().pos.z).toBeCloseTo(localBefore.pos.z, 5);
    expect(predictor.getPredictedState().pos.x).toBeCloseTo(localBefore.pos.x, 5);

    // Server acknowledges all 10 inputs -> pending empty and state matches.
    const finalResult = predictor.applyAuthority(makeAuthority(server, 11, 10));
    expect(finalResult?.replayed).toBe(0);
    expect(predictor.pendingCount()).toBe(0);
    expect(predictor.getPredictedState().pos.z).toBeCloseTo(server.pos.z, 5);
  });

  it('smooths position correction and decays the visual offset', () => {
    const world = makeWorld();
    const cfg = DEFAULT_MOVE_CONFIG;
    const predictor = new MovementPredictor(world, { smoothingTau: 0.08 });
    const spawn = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
    predictor.applyAuthority(makeAuthority(spawn, 1, 0));
    for (let i = 1; i <= 4; i++) {
      predictor.applyLocalInput(input(i, 0, -1));
    }
    const displayedBefore = predictor.getDisplayState().pos;

    // Server authoritative state at seq 2 differs by 0.2m in X (e.g. collision/speed).
    let server = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
    const shifts: Array<[number, number]> = [
      [1, -1],
      [2, -1],
    ];
    for (const [seq, mz] of shifts) {
      server = stepMovement(world, cfg, server, input(seq, 0, mz), FIXED_DT);
    }
    server.pos.x += 0.2;
    const result = predictor.applyAuthority(makeAuthority(server, 20, 2));
    expect(result?.correction).toBeGreaterThan(0.1);
    expect(result?.replayed).toBe(2);
    expect(predictor.pendingCount()).toBe(2);
    // Visual position stays continuous on the reconciliation frame.
    const displayedAfter = predictor.getDisplayState().pos;
    expect(displayedAfter.x).toBeCloseTo(displayedBefore.x, 5);
    expect(Math.abs(displayedAfter.z - displayedBefore.z)).toBeLessThan(1e-5);

    const offsetBefore = predictor.getSmoothingOffset();
    expect(Math.abs(offsetBefore.x)).toBeGreaterThan(0.05);
    predictor.update(FIXED_DT);
    const offsetMid = predictor.getSmoothingOffset();
    expect(Math.abs(offsetMid.x)).toBeLessThan(Math.abs(offsetBefore.x));
    for (let i = 0; i < 120; i++) predictor.update(FIXED_DT);
    const finalOffset = predictor.getSmoothingOffset();
    expect(Math.hypot(finalOffset.x, finalOffset.y, finalOffset.z)).toBeLessThan(1e-4);
    const pred = predictor.getPredictedState();
    const disp = predictor.getDisplayState();
    expect(disp.pos.x).toBeCloseTo(pred.pos.x, 5);
    expect(disp.pos.z).toBeCloseTo(pred.pos.z, 5);
  });

  it('does not count wire-quantization-sized jitter as desync corrections', () => {
    const world = makeWorld();
    const predictor = new MovementPredictor(world);
    const spawn = createSpawnState({ x: 0, y: 0, z: 0 });
    predictor.applyAuthority(makeAuthority(spawn, 1, 0));
    const near = createSpawnState({ x: 0.01, y: 0, z: 0 });
    const result = predictor.applyAuthority(makeAuthority(near, 2, 0));
    expect(result?.correction).toBeCloseTo(0.01, 5);
    expect(predictor.correctionCount).toBe(0);
    expect(predictor.lastCorrection).toBe(0);
  });

  it('snaps instantly for large desyncs beyond the threshold', () => {
    const world = makeWorld();
    const predictor = new MovementPredictor(world, { snapThreshold: 2 });
    predictor.applyAuthority(makeAuthority(createSpawnState({ x: 0, y: 0, z: 0 }), 1, 0));
    predictor.applyLocalInput(input(1, 0, -1));
    const far = createSpawnState({ x: 20, y: 0, z: 0 });
    const result = predictor.applyAuthority(makeAuthority(far, 2, 1));
    expect(result?.correction).toBeGreaterThan(2);
    expect(predictor.getDisplayState().pos.x).toBeCloseTo(20, 5);
    expect(Math.hypot(predictor.getSmoothingOffset().x, predictor.getSmoothingOffset().y, predictor.getSmoothingOffset().z)).toBe(0);
  });

  it('converges under artificial latency and packet loss without penetrating walls', () => {
    const wall: CollisionBox = { id: 'wall', min: [10, 0, -20], max: [12, 4, 20] };
    const world = makeWorld(100, [wall]);
    const cfg: MoveConfig = { ...DEFAULT_MOVE_CONFIG };
    const predictor = new MovementPredictor(world, { config: cfg });
    const rng = mulberry32(20261228);

    let serverState = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
    let serverLastSeq = 0;
    predictor.applyAuthority(makeAuthority(serverState, 1, 0));

    const LATENCY = 6; // ticks each way (~100ms one way)
    const DROP = 0.1;
    interface PendingDelivery {
      due: number;
      input?: ClientInput;
      auth?: { tick: number; seq: number; state: PlayerMoveState };
    }
    const toServer: PendingDelivery[] = [];
    const toClient: PendingDelivery[] = [];
    const serverQueue: ClientInput[] = [];

    let maxPredictedX = 0;
    let maxDisplayedX = 0;
    let maxDisplayStep = 0;
    let prevDisplayed = predictor.getDisplayState().pos;
    let sentSeq = 0;

    const totalTicks = 300;
    const activeEnd = 190;
    const flushEnd = 210;
    for (let tick = 1; tick <= totalTicks; tick++) {
      // Client tick.
      predictor.update(FIXED_DT);
      if (tick <= activeEnd) {
        const inp = input(++sentSeq, 1, -0.2, 0, 0);
        predictor.applyLocalInput(inp);
        if (rng() >= DROP) {
          toServer.push({ due: tick + LATENCY, input: inp });
        }
      } else if (tick <= flushEnd) {
        // Final flush: send reliable trailing neutral inputs so the server acks.
        const inp = input(++sentSeq, 0, 0);
        predictor.applyLocalInput(inp);
        toServer.push({ due: tick + LATENCY, input: inp });
      }

      // Deliver client inputs to server.
      for (let i = toServer.length - 1; i >= 0; i--) {
        if (toServer[i].due <= tick) {
          const d = toServer.splice(i, 1)[0];
          if (d.input) serverQueue.push(d.input);
        }
      }
      // Server step: one queued input per tick (like the room), otherwise neutral.
      let serverInput: ClientInput;
      if (serverQueue.length > 0) {
        serverInput = serverQueue.shift() as ClientInput;
        serverLastSeq = serverInput.seq;
      } else {
        serverInput = input(serverLastSeq, 0, 0, 0, serverState.yaw);
      }
      serverState = stepMovement(world, cfg, serverState, serverInput, FIXED_DT);
      if (tick % 3 === 0) {
        const auth = {
          tick,
          seq: serverLastSeq,
          state: {
            ...serverState,
            pos: { ...serverState.pos },
            vel: { ...serverState.vel },
          },
        };
        if (rng() >= DROP || tick > totalTicks - 30) {
          toClient.push({ due: tick + LATENCY, auth });
        }
      }
      // Deliver authority frames to client.
      for (let i = toClient.length - 1; i >= 0; i--) {
        if (toClient[i].due <= tick) {
          const d = toClient.splice(i, 1)[0];
          if (d.auth) {
            const authState: PlayerMoveState = d.auth.state;
            predictor.applyAuthority({
              tick: d.auth.tick,
              playerId: 7,
              lastProcessedSeq: d.auth.seq,
              pos: { ...authState.pos },
              vel: { ...authState.vel },
              yaw: authState.yaw,
              pitch: authState.pitch,
              flags:
                (authState.grounded ? AuthorityFlags.Grounded : 0) |
                (authState.sprinting ? AuthorityFlags.Sprinting : 0),
              stamina: Math.round(authState.stamina),
            });
          }
        }
      }

      const pred = predictor.getPredictedState();
      const disp = predictor.getDisplayState();
      maxPredictedX = Math.max(maxPredictedX, pred.pos.x);
      maxDisplayedX = Math.max(maxDisplayedX, disp.pos.x);
      maxDisplayStep = Math.max(
        maxDisplayStep,
        Math.hypot(disp.pos.x - prevDisplayed.x, disp.pos.y - prevDisplayed.y, disp.pos.z - prevDisplayed.z),
      );
      prevDisplayed = disp.pos;
    }

    // No wall penetration anywhere (wall starts at x=10, player radius 0.35).
    expect(maxPredictedX).toBeLessThanOrEqual(10);
    expect(maxDisplayedX).toBeLessThanOrEqual(10);
    expect(serverState.pos.x).toBeLessThanOrEqual(10);
    // Server processed movement and reached the wall area despite 10% loss.
    expect(serverState.pos.x).toBeGreaterThan(8);
    // Smoothing avoids huge visual jumps between frames.
    expect(maxDisplayStep).toBeLessThan(0.5);
    // Prediction converges to server authority after flush.
    expect(predictor.lastProcessedSeq).toBe(sentSeq);
    expect(predictor.pendingCount()).toBe(0);
    const finalPred = predictor.getPredictedState();
    expect(Math.abs(finalPred.pos.x - serverState.pos.x)).toBeLessThan(0.05);
    expect(Math.abs(finalPred.pos.z - serverState.pos.z)).toBeLessThan(0.05);
    // Let smoothing settle; displayed position matches predicted/server.
    for (let i = 0; i < 120; i++) predictor.update(FIXED_DT);
    const finalDisp = predictor.getDisplayState();
    expect(Math.abs(finalDisp.pos.x - finalPred.pos.x)).toBeLessThan(1e-3);
    expect(Math.abs(finalDisp.pos.z - finalPred.pos.z)).toBeLessThan(1e-3);
  });
});
