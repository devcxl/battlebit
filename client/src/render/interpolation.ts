import type { EntityState, Snapshot, Vec3 } from '../protocol';

/**
 * 快照插值：按服务器 tick 在两个快照之间线性插值位置/朝向，丢包或空窗时
 * 用速度做有界外推，AOI 进入/离开按快照实体集合增删。
 */

export interface RenderEntity {
  id: number;
  pos: Vec3;
  yaw: number;
  pitch: number;
  vel: Vec3;
  team: number;
  health: number;
  armor: number;
  anim: number;
  flags: number;
  /** Optional model-selection hints (client-side; absent in legacy snapshots). */
  classId?: string;
  vehicleType?: string;
  weaponId?: string;
  roll?: number;
}

export interface SnapshotInterpolatorOptions {
  tickRate?: number;
  /** 渲染时间落后服务器估计时间的延迟（毫秒），用于吸收抖动与丢包。 */
  interpolationDelayMs?: number;
  /** 超过最新快照后允许的最大外推时长（毫秒）。 */
  maxExtrapolationMs?: number;
  /** 保留的快照历史数量上限。 */
  maxHistory?: number;
  /** 跨帧间隔超过该 tick 数时不做长距离插值（保持旧值，避免跳变）。 */
  maxGapTicks?: number;
}

interface StoredSnapshot {
  tick: number;
  receivedAtMs: number;
  entities: Map<number, EntityState>;
}

function cloneEntity(e: EntityState): EntityState {
  return {
    ...e,
    pos: { ...e.pos },
    vel: { ...e.vel },
  };
}

function cloneSnapshot(snapshot: Snapshot): Snapshot {
  return {
    tick: snapshot.tick,
    entities: snapshot.entities.map(cloneEntity),
    removed: [...(snapshot.removed ?? [])],
  };
}

/** 最短弧差归一化到 [-π, π]。 */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function lerpAngle(from: number, to: number, t: number): number {
  return from + angleDelta(from, to) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

export class SnapshotInterpolator {
  readonly tickRate: number;
  readonly interpolationDelayMs: number;
  readonly maxExtrapolationMs: number;
  readonly maxHistory: number;
  readonly maxGapTicks: number;
  private snapshots: StoredSnapshot[] = [];

  constructor(options: SnapshotInterpolatorOptions = {}) {
    this.tickRate = options.tickRate ?? 60;
    this.interpolationDelayMs = options.interpolationDelayMs ?? 100;
    this.maxExtrapolationMs = options.maxExtrapolationMs ?? 250;
    this.maxHistory = Math.max(2, options.maxHistory ?? 16);
    this.maxGapTicks = Math.max(1, options.maxGapTicks ?? 24);
  }

  get snapshotCount(): number {
    return this.snapshots.length;
  }

  get latestTick(): number | null {
    const latest = this.snapshots[this.snapshots.length - 1];
    return latest ? latest.tick : null;
  }

  get oldestTick(): number | null {
    return this.snapshots.length > 0 ? this.snapshots[0].tick : null;
  }

  clear(): void {
    this.snapshots = [];
  }

  /**
   * 推入一个已合并（含 delta 应用后完整实体列表）的快照。
   * 旧 tick 被忽略；同 tick 覆盖为最新；历史裁剪到 maxHistory。
   */
  pushSnapshot(snapshot: Snapshot, receivedAtMs: number = Date.now()): void {
    const stored: StoredSnapshot = {
      tick: snapshot.tick,
      receivedAtMs,
      entities: new Map(snapshot.entities.map((e) => [e.id, cloneEntity(e)])),
    };
    const existingIndex = this.snapshots.findIndex((s) => s.tick === snapshot.tick);
    if (existingIndex >= 0) {
      this.snapshots[existingIndex] = stored;
    } else {
      const last = this.snapshots[this.snapshots.length - 1];
      if (last && snapshot.tick < last.tick) return;
      this.snapshots.push(stored);
      this.snapshots.sort((a, b) => a.tick - b.tick);
    }
    while (this.snapshots.length > this.maxHistory) {
      this.snapshots.shift();
    }
  }

  /** 根据当前时间估算应渲染的服务器 tick（含插值延迟）。 */
  renderTickAt(nowMs: number): number | null {
    const latest = this.snapshots[this.snapshots.length - 1];
    if (!latest) return null;
    const elapsedMs = Math.max(0, nowMs - latest.receivedAtMs);
    const estimatedServerTick = latest.tick + (elapsedMs / 1000) * this.tickRate;
    return estimatedServerTick - (this.interpolationDelayMs / 1000) * this.tickRate;
  }

  /** 按当前时间采样插值后的可见实体。 */
  sampleAt(nowMs: number): RenderEntity[] {
    const renderTick = this.renderTickAt(nowMs);
    if (renderTick === null) return [];
    return this.sampleTick(renderTick);
  }

  /** 按显式服务器 tick 采样（测试与可复用逻辑）。 */
  sampleTick(renderTick: number): RenderEntity[] {
    if (this.snapshots.length === 0) return [];
    const newest = this.snapshots[this.snapshots.length - 1];
    const oldest = this.snapshots[0];

    if (renderTick <= oldest.tick) {
      return Array.from(oldest.entities.values()).map((e) => this.freeze(e));
    }

    if (renderTick >= newest.tick) {
      const prev = this.snapshots.length >= 2 ? this.snapshots[this.snapshots.length - 2] : null;
      const dtTicks = renderTick - newest.tick;
      const dtSec = clamp(
        dtTicks / this.tickRate,
        0,
        this.maxExtrapolationMs / 1000,
      );
      const spanTicks = prev ? newest.tick - prev.tick : 0;
      const out: RenderEntity[] = [];
      for (const current of newest.entities.values()) {
        const before = prev?.entities.get(current.id);
        const result = this.freeze(current);
        result.pos = {
          x: current.pos.x + current.vel.x * dtSec,
          y: current.pos.y + current.vel.y * dtSec,
          z: current.pos.z + current.vel.z * dtSec,
        };
        if (before && spanTicks > 0) {
          const yawPerTick = angleDelta(before.yaw, current.yaw) / spanTicks;
          result.yaw = current.yaw + yawPerTick * Math.min(dtTicks, spanTicks);
        }
        out.push(result);
      }
      return out;
    }

    // 找到 bracketing 快照：lower.tick <= renderTick <= upper.tick
    let lower = oldest;
    let upper = newest;
    for (let i = 0; i < this.snapshots.length - 1; i += 1) {
      const a = this.snapshots[i];
      const b = this.snapshots[i + 1];
      if (renderTick >= a.tick && renderTick <= b.tick) {
        lower = a;
        upper = b;
        break;
      }
    }
    const span = upper.tick - lower.tick;
    if (span <= 0) {
      return Array.from(upper.entities.values()).map((e) => this.freeze(e));
    }
    const rawT = (renderTick - lower.tick) / span;
    const gapTooLarge = span > this.maxGapTicks;
    const t = gapTooLarge ? 0 : clamp(rawT, 0, 1);

    const out: RenderEntity[] = [];
    for (const next of upper.entities.values()) {
      const prev = lower.entities.get(next.id);
      if (!prev) {
        // AOI 新进入：没有旧状态可插值，直接使用新快照状态。
        out.push(this.freeze(next));
        continue;
      }
      const e = this.freeze(next);
      e.pos = lerpVec(prev.pos, next.pos, t);
      e.vel = lerpVec(prev.vel, next.vel, t);
      e.yaw = lerpAngle(prev.yaw, next.yaw, t);
      e.pitch = prev.pitch + (next.pitch - prev.pitch) * t;
      out.push(e);
    }
    return out;
  }

  /** 按 id 查询指定 tick 的插值实体（调试/测试）。 */
  getEntityAt(renderTick: number, id: number): RenderEntity | null {
    const entities = this.sampleTick(renderTick);
    return entities.find((e) => e.id === id) ?? null;
  }

  private freeze(e: EntityState): RenderEntity {
    const extra = e as EntityState & {
      classId?: string;
      vehicleType?: string;
      weaponId?: string;
    };
    const out: RenderEntity = {
      id: e.id,
      pos: { ...e.pos },
      yaw: e.yaw,
      pitch: e.pitch,
      vel: { ...e.vel },
      team: e.team,
      health: e.health,
      armor: e.armor,
      anim: e.anim,
      flags: e.flags,
    };
    if (extra.classId !== undefined) out.classId = extra.classId;
    if (extra.vehicleType !== undefined) out.vehicleType = extra.vehicleType;
    if (extra.weaponId !== undefined) out.weaponId = extra.weaponId;
    return out;
  }
}

export { cloneSnapshot };
