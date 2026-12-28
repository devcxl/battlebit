import type { VehicleSeat, VehicleStateData, VehicleWeaponState } from '../protocol';
import { lerpAngle } from './interpolation';

/**
 * 载具状态插值：服务器按 ~10Hz（变化时强制）下发完整 VehiclesState，
 * 客户端不做载具预测，只在两个服务器快照位姿间线性插值位置/朝向，
 * 丢包或空窗时用有界外推（沿朝向 × 速度）避免瞬移/跳变。
 */
export interface RenderVehicle {
  id: number;
  type: string;
  team: number;
  pos: { x: number; y: number; z: number };
  yaw: number;
  speed: number;
  health: number;
  maxHealth: number;
  alive: boolean;
  seatCount: number;
  seats: VehicleSeat[];
  verticalSpeed: number;
  pitch: number;
  roll: number;
  weapons: VehicleWeaponState[];
}

export interface VehicleInterpolatorOptions {
  tickRate?: number;
  /** 渲染时间落后服务器估计时间的延迟（毫秒），吸收抖动与丢包。 */
  interpolationDelayMs?: number;
  /** 超过最新快照后允许的最大外推时长（毫秒）。 */
  maxExtrapolationMs?: number;
  maxHistory?: number;
  /** 跨帧间隔超过该 tick 数时保持旧位姿，避免长距离跳变。 */
  maxGapTicks?: number;
}

interface StoredVehicleFrame {
  tick: number;
  receivedAtMs: number;
  vehicles: Map<number, VehicleStateData>;
}

function cloneVehicle(v: VehicleStateData): VehicleStateData {
  return {
    ...v,
    seats: v.seats.map((s) => ({ ...s })),
    weapons: (v.weapons ?? []).map((w) => ({ ...w })),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function freeze(v: VehicleStateData): RenderVehicle {
  return {
    id: v.id,
    type: v.type,
    team: v.team,
    pos: { x: v.posX, y: v.posY, z: v.posZ },
    yaw: v.yaw,
    speed: v.speed,
    health: v.health,
    maxHealth: v.maxHealth,
    alive: v.alive,
    seatCount: v.seatCount,
    seats: v.seats.map((s) => ({ ...s })),
    verticalSpeed: v.verticalSpeed ?? 0,
    pitch: v.pitch ?? 0,
    roll: v.roll ?? 0,
    weapons: (v.weapons ?? []).map((w) => ({ ...w })),
  };
}

function extrapolate(v: VehicleStateData, dtSec: number): RenderVehicle {
  const out = freeze(v);
  const fx = -Math.sin(v.yaw);
  const fz = -Math.cos(v.yaw);
  out.pos = {
    x: v.posX + fx * v.speed * dtSec,
    y: v.posY + (v.verticalSpeed ?? 0) * dtSec,
    z: v.posZ + fz * v.speed * dtSec,
  };
  return out;
}

export class VehicleInterpolator {
  readonly tickRate: number;
  readonly interpolationDelayMs: number;
  readonly maxExtrapolationMs: number;
  readonly maxHistory: number;
  readonly maxGapTicks: number;
  private frames: StoredVehicleFrame[] = [];

  constructor(options: VehicleInterpolatorOptions = {}) {
    this.tickRate = options.tickRate ?? 60;
    this.interpolationDelayMs = options.interpolationDelayMs ?? 100;
    this.maxExtrapolationMs = options.maxExtrapolationMs ?? 150;
    this.maxHistory = Math.max(2, options.maxHistory ?? 16);
    this.maxGapTicks = Math.max(1, options.maxGapTicks ?? 24);
  }

  get frameCount(): number {
    return this.frames.length;
  }

  get latestTick(): number | null {
    const latest = this.frames[this.frames.length - 1];
    return latest ? latest.tick : null;
  }

  clear(): void {
    this.frames = [];
  }

  pushVehicles(
    tick: number,
    vehicles: VehicleStateData[],
    receivedAtMs: number = Date.now(),
  ): void {
    const stored: StoredVehicleFrame = {
      tick,
      receivedAtMs,
      vehicles: new Map(vehicles.map((v) => [v.id, cloneVehicle(v)])),
    };
    const existingIndex = this.frames.findIndex((f) => f.tick === tick);
    if (existingIndex >= 0) {
      this.frames[existingIndex] = stored;
    } else {
      const last = this.frames[this.frames.length - 1];
      if (last && tick < last.tick) return;
      this.frames.push(stored);
      this.frames.sort((a, b) => a.tick - b.tick);
    }
    while (this.frames.length > this.maxHistory) {
      this.frames.shift();
    }
  }

  renderTickAt(nowMs: number): number | null {
    const latest = this.frames[this.frames.length - 1];
    if (!latest) return null;
    const elapsedMs = Math.max(0, nowMs - latest.receivedAtMs);
    const estimatedServerTick = latest.tick + (elapsedMs / 1000) * this.tickRate;
    return estimatedServerTick - (this.interpolationDelayMs / 1000) * this.tickRate;
  }

  sampleAt(nowMs: number): RenderVehicle[] {
    const renderTick = this.renderTickAt(nowMs);
    if (renderTick === null) return [];
    return this.sampleTick(renderTick);
  }

  sampleTick(renderTick: number): RenderVehicle[] {
    if (this.frames.length === 0) return [];
    const newest = this.frames[this.frames.length - 1];
    const oldest = this.frames[0];

    if (renderTick <= oldest.tick) {
      return Array.from(oldest.vehicles.values())
        .filter((v) => v.alive)
        .map(freeze);
    }

    if (renderTick >= newest.tick) {
      const dtSec = clamp(
        (renderTick - newest.tick) / this.tickRate,
        0,
        this.maxExtrapolationMs / 1000,
      );
      return Array.from(newest.vehicles.values())
        .filter((v) => v.alive)
        .map((v) => extrapolate(v, dtSec));
    }

    let lower = oldest;
    let upper = newest;
    for (let i = 0; i < this.frames.length - 1; i += 1) {
      const a = this.frames[i];
      const b = this.frames[i + 1];
      if (renderTick >= a.tick && renderTick <= b.tick) {
        lower = a;
        upper = b;
        break;
      }
    }
    const span = upper.tick - lower.tick;
    if (span <= 0) {
      return Array.from(upper.vehicles.values())
        .filter((v) => v.alive)
        .map(freeze);
    }
    const gapTooLarge = span > this.maxGapTicks;
    const t = gapTooLarge ? 0 : clamp((renderTick - lower.tick) / span, 0, 1);

    const out: RenderVehicle[] = [];
    for (const next of upper.vehicles.values()) {
      if (!next.alive) continue;
      const prev = lower.vehicles.get(next.id);
      if (!prev || !prev.alive) {
        // A newly spawned / re-appearing vehicle: no previous pose to
        // interpolate; render at the authoritative pose.
        out.push(freeze(next));
        continue;
      }
      if (gapTooLarge) {
        out.push(freeze(prev));
        continue;
      }
      const e = freeze(next);
      e.pos = {
        x: prev.posX + (next.posX - prev.posX) * t,
        y: prev.posY + (next.posY - prev.posY) * t,
        z: prev.posZ + (next.posZ - prev.posZ) * t,
      };
      e.yaw = lerpAngle(prev.yaw, next.yaw, t);
      e.speed = prev.speed + (next.speed - prev.speed) * t;
      e.verticalSpeed =
        (prev.verticalSpeed ?? 0) + ((next.verticalSpeed ?? 0) - (prev.verticalSpeed ?? 0)) * t;
      e.pitch = (prev.pitch ?? 0) + ((next.pitch ?? 0) - (prev.pitch ?? 0)) * t;
      e.roll = (prev.roll ?? 0) + ((next.roll ?? 0) - (prev.roll ?? 0)) * t;
      out.push(e);
    }
    return out;
  }
}
