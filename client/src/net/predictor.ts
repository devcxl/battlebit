import { AuthorityFlags, type AuthorityState, type ClientInput } from '../protocol';
import type { CollisionWorld, Vec3 } from './collision';
import {
  DEFAULT_MOVE_CONFIG,
  FIXED_DT,
  cloneMoveState,
  createSpawnState,
  stepMovement,
  type MoveConfig,
  type PlayerMoveState,
} from './movement';

export interface PredictorOptions {
  config?: MoveConfig;
  /** Fixed simulation step used for replay, default 1/60s. */
  dt?: number;
  /** Position smoothing time constant in seconds, default 0.08s. */
  smoothingTau?: number;
  /** Corrections larger than this snap instead of smoothing (meters). */
  snapThreshold?: number;
}

/**
 * Corrections below this magnitude are wire-position quantization noise
 * (position quantum is 1/64 m) and are not counted as desync corrections.
 */
const CORRECTION_COUNT_EPSILON = 0.05;

export interface PendingInput {
  seq: number;
  input: ClientInput;
}

export interface ReconcileResult {
  /** Pre-smoothing position error magnitude in meters. */
  correction: number;
  /** Number of unacknowledged inputs replayed. */
  replayed: number;
}

export function stateFromAuthority(auth: AuthorityState, cfg: MoveConfig = DEFAULT_MOVE_CONFIG): PlayerMoveState {
  return {
    pos: { x: auth.pos.x, y: auth.pos.y, z: auth.pos.z },
    vel: { x: auth.vel.x, y: auth.vel.y, z: auth.vel.z },
    yaw: auth.yaw,
    pitch: auth.pitch,
    grounded: (auth.flags & AuthorityFlags.Grounded) !== 0,
    sprinting: (auth.flags & AuthorityFlags.Sprinting) !== 0,
    stamina: Math.min(cfg.staminaMax, Math.max(0, auth.stamina)),
  };
}

/**
 * Local movement predictor + server reconciliation.
 *
 * - Local inputs are applied immediately to the predicted state (zero latency).
 * - The server echoes its authoritative state plus lastProcessedSeq.
 * - On authority update the predictor discards acknowledged inputs, resets to
 *   the authoritative state and replays all still-pending inputs.
 * - The visual offset between the old displayed position and the corrected
 *   simulation is smoothed out over time instead of snapping.
 */
export class MovementPredictor {
  readonly world: CollisionWorld;
  readonly config: MoveConfig;
  readonly dt: number;
  readonly smoothingTau: number;
  readonly snapThreshold: number;

  private predicted: PlayerMoveState;
  private pending: PendingInput[] = [];
  private offset: Vec3 = { x: 0, y: 0, z: 0 };
  private initialized = false;
  private riding = false;
  private grappling = false;

  playerId = 0;
  lastProcessedSeq = 0;
  lastAuthorityTick = 0;
  correctionCount = 0;
  lastCorrection = 0;

  constructor(world: CollisionWorld, options: PredictorOptions = {}) {
    this.world = world;
    this.config = options.config ?? DEFAULT_MOVE_CONFIG;
    this.dt = options.dt ?? FIXED_DT;
    this.smoothingTau = options.smoothingTau ?? 0.08;
    this.snapThreshold = options.snapThreshold ?? 2.0;
    this.predicted = createSpawnState({ x: 0, y: 0, z: 0 }, this.config);
  }

  get hasAuthority(): boolean {
    return this.initialized;
  }

  /** True while the local player is a vehicle occupant (prediction disabled). */
  get isRiding(): boolean {
    return this.riding;
  }

  /** True while the local player is server-pulled by a grappling hook. */
  get isGrappling(): boolean {
    return this.grappling;
  }

  /** Apply an authoritative state frame and reconcile pending inputs. */
  applyAuthority(auth: AuthorityState): ReconcileResult | null {
    const riding = (auth.flags & AuthorityFlags.Riding) !== 0;
    const grappling = (auth.flags & AuthorityFlags.Grapple) !== 0;
    this.riding = riding;
    this.grappling = grappling;
    const serverDriven = riding || grappling;
    if (!this.initialized) {
      this.initialized = true;
      this.playerId = auth.playerId;
      this.lastAuthorityTick = auth.tick;
      this.lastProcessedSeq = auth.lastProcessedSeq;
      this.pending = serverDriven ? [] : this.pending.filter((p) => p.seq > auth.lastProcessedSeq);
      let st = stateFromAuthority(auth, this.config);
      if (!serverDriven) {
        for (const p of this.pending) {
          st = stepMovement(this.world, this.config, st, p.input, this.dt);
        }
      }
      this.predicted = st;
      this.offset = { x: 0, y: 0, z: 0 };
      return { correction: 0, replayed: this.pending.length };
    }
    if (auth.tick < this.lastAuthorityTick) return null;
    if (auth.tick === this.lastAuthorityTick && auth.lastProcessedSeq < this.lastProcessedSeq) {
      return null;
    }

    const displayed = this.getDisplayState();
    this.playerId = auth.playerId;
    this.lastAuthorityTick = auth.tick;
    this.lastProcessedSeq = auth.lastProcessedSeq;
    this.pending = serverDriven ? [] : this.pending.filter((p) => p.seq > auth.lastProcessedSeq);

    let st = stateFromAuthority(auth, this.config);
    if (!serverDriven) {
      for (const p of this.pending) {
        st = stepMovement(this.world, this.config, st, p.input, this.dt);
      }
    }
    this.predicted = st;

    const err: Vec3 = {
      x: displayed.pos.x - st.pos.x,
      y: displayed.pos.y - st.pos.y,
      z: displayed.pos.z - st.pos.z,
    };
    const mag = Math.hypot(err.x, err.y, err.z);
    this.offset = mag > this.snapThreshold ? { x: 0, y: 0, z: 0 } : err;
    if (mag > CORRECTION_COUNT_EPSILON) {
      this.correctionCount += 1;
      this.lastCorrection = mag;
    }
    return { correction: mag, replayed: this.pending.length };
  }

  /** Apply a local input immediately and queue it for reconciliation. */
  applyLocalInput(input: ClientInput, dt: number = this.dt): PlayerMoveState {
    if (!this.initialized) {
      throw new Error('MovementPredictor requires an initial authority state before local input');
    }
    if (this.riding) {
      // Vehicle occupants are server-driven (no client movement prediction).
      return this.getDisplayState();
    }
    if (this.grappling) {
      // Grappling hook pull is server-driven; keep look direction local while
      // reconciliation follows authoritative rope movement (no wall clipping).
      this.predicted = {
        ...this.predicted,
        yaw: input.yaw,
        pitch: input.pitch,
        sprinting: false,
      };
      return this.getDisplayState();
    }
    this.pending.push({ seq: input.seq, input: { ...input } });
    this.predicted = stepMovement(this.world, this.config, this.predicted, input, dt);
    return this.getDisplayState();
  }

  /** Decay the smoothed visual correction offset. */
  update(dt: number): void {
    if (dt <= 0) return;
    if (this.smoothingTau <= 0) {
      this.offset = { x: 0, y: 0, z: 0 };
      return;
    }
    const factor = Math.exp(-dt / this.smoothingTau);
    this.offset.x *= factor;
    this.offset.y *= factor;
    this.offset.z *= factor;
    if (Math.hypot(this.offset.x, this.offset.y, this.offset.z) < 1e-4) {
      this.offset = { x: 0, y: 0, z: 0 };
    }
  }

  /** Smoothed visual state: predicted simulation + decaying correction offset. */
  getDisplayState(): PlayerMoveState {
    const st = cloneMoveState(this.predicted);
    st.pos.x += this.offset.x;
    st.pos.y += this.offset.y;
    st.pos.z += this.offset.z;
    return st;
  }

  /** Raw predicted simulation state (before visual smoothing). */
  getPredictedState(): PlayerMoveState {
    return cloneMoveState(this.predicted);
  }

  getSmoothingOffset(): Vec3 {
    return { ...this.offset };
  }

  getPendingInputs(): PendingInput[] {
    return this.pending.map((p) => ({ seq: p.seq, input: { ...p.input } }));
  }

  pendingCount(): number {
    return this.pending.length;
  }
}
