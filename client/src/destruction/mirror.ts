import {
  EventKind,
  PartState,
  type DestructionState,
  type Event,
  type RubbleBoxState,
} from '../protocol';
import type { DestructionInstanceMeta, DestructionMapData, DestructionPartMeta } from './map-data';
import { deriveRubbleBoxes, type DestructionClientConfig } from './rubble-rule';

export type PartStateValue = (typeof PartState)[keyof typeof PartState];

export type MirrorChange =
  | { kind: 'keyframe'; tick: number }
  | { kind: 'part-damaged'; part: DestructionPartMeta; hp: number; tick: number; damage: number }
  | { kind: 'part-destroyed'; part: DestructionPartMeta; tick: number; damage: number }
  | {
      kind: 'structure-collapsed';
      instance: DestructionInstanceMeta;
      tick: number;
      reason: number;
      ratio: number;
      rubbleCount: number;
      rubble: RubbleBoxState[];
      newlyRubbleParts: DestructionPartMeta[];
    };

export interface DestructionMirrorSummary {
  partCount: number;
  intact: number;
  damaged: number;
  destroyed: number;
  rubbleParts: number;
  rubbleBoxes: number;
  collapsedInstances: number;
  lastKeyframeTick: number;
  tick: number;
}

function copyRubbleBox(box: RubbleBoxState): RubbleBoxState {
  return { ...box };
}

/**
 * 客户端权威破坏状态镜像（纯逻辑，不依赖 Three.js）。
 *
 * - 关键帧（DestructionState）全量覆盖部件位图/HP/废墟盒；
 * - 可靠增量事件（PartDamaged/PartDestroyed/StructureCollapsed）按 tick 幂等合并；
 * - StructureCollapsed 事件使用与服务端同源的规则本地推导废墟盒，随后续关键帧
 *   携带的权威废墟盒覆盖（数值一致）。
 */
export class DestructionMirror {
  readonly mapData: DestructionMapData;
  readonly config: DestructionClientConfig;
  private readonly states: Uint8Array;
  private readonly hp: Uint32Array;
  private readonly lastChangeTick: Int32Array;
  private rubbleList: RubbleBoxState[] = [];
  private collapsed = new Set<string>();
  private lastKeyframeTick = -1;
  private lastTick = 0;

  constructor(mapData: DestructionMapData, config: DestructionClientConfig) {
    this.mapData = mapData;
    this.config = config;
    this.states = new Uint8Array(mapData.parts.length);
    this.hp = new Uint32Array(mapData.parts.length);
    this.lastChangeTick = new Int32Array(mapData.parts.length).fill(-1);
    for (let i = 0; i < mapData.parts.length; i += 1) {
      this.hp[i] = mapData.parts[i].hp;
    }
  }

  /** 恢复初始状态（新局/新会话），清空废墟与事件进度。 */
  reset(): void {
    this.states.fill(PartState.Intact);
    for (let i = 0; i < this.mapData.parts.length; i += 1) {
      this.hp[i] = this.mapData.parts[i].hp;
      this.lastChangeTick[i] = -1;
    }
    this.rubbleList = [];
    this.collapsed.clear();
    this.lastKeyframeTick = -1;
    this.lastTick = 0;
  }

  getState(partIndex: number): PartStateValue {
    return (this.states[partIndex] ?? PartState.Intact) as PartStateValue;
  }

  getHP(partIndex: number): number {
    return this.hp[partIndex] ?? 0;
  }

  getRubbleBoxes(): readonly RubbleBoxState[] {
    return this.rubbleList;
  }

  /** T24: add incrementally derived placeable rubble boxes (deduped by id). */
  addRubbleBoxes(boxes: RubbleBoxState[]): RubbleBoxState[] {
    const existing = new Set(this.rubbleList.map((b) => b.id));
    const added: RubbleBoxState[] = [];
    for (const box of boxes) {
      const copy = copyRubbleBox(box);
      if (existing.has(copy.id)) continue;
      existing.add(copy.id);
      this.rubbleList.push(copy);
      this.collapsed.add(copy.instanceId);
      added.push(copy);
    }
    return added;
  }

  getCollapsedInstances(): ReadonlySet<string> {
    return this.collapsed;
  }

  getLastKeyframeTick(): number {
    return this.lastKeyframeTick;
  }

  getTick(): number {
    return this.lastTick;
  }

  isCollapsed(instanceId: string): boolean {
    return this.collapsed.has(instanceId);
  }

  /** 部件是否应从静态/可破坏几何中隐藏（被毁或转废墟）。 */
  isPartHidden(partIndex: number): boolean {
    const st = this.states[partIndex] ?? PartState.Intact;
    return st === PartState.Destroyed || st === PartState.Rubble;
  }

  private resolvePart(ev: Event): DestructionPartMeta | null {
    if (ev.text) {
      const byId = this.mapData.partById.get(ev.text);
      if (byId) return byId;
    }
    if (Number.isInteger(ev.param1) && ev.param1 >= 0 && ev.param1 < this.mapData.parts.length) {
      return this.mapData.parts[ev.param1];
    }
    return null;
  }

  private addRubble(boxes: RubbleBoxState[]): void {
    if (boxes.length === 0) return;
    const existing = new Set(this.rubbleList.map((b) => b.id));
    for (const box of boxes) {
      if (existing.has(box.id)) continue;
      existing.add(box.id);
      this.rubbleList.push(copyRubbleBox(box));
    }
  }

  private collapsedInstancesFromStates(): Set<string> {
    const out = new Set<string>();
    for (let i = 0; i < this.mapData.parts.length; i += 1) {
      const st = this.states[i];
      if (st !== PartState.Rubble) continue;
      const part = this.mapData.parts[i];
      if (part) out.add(part.instanceId);
    }
    return out;
  }

  /**
   * 应用全量关键帧（新加入/重连/周期关键帧/坍塌广播）。
   * 忽略比已应用关键帧更旧的 tick；重复同 tick 为幂等覆盖。
   */
  applyKeyframe(state: DestructionState): MirrorChange | null {
    if (state.tick < this.lastKeyframeTick) return null;
    const n = this.mapData.parts.length;
    if (state.partStates.length !== n || state.partHP.length !== n) {
      return null;
    }
    if (state.partStates.some((s) => s < 0 || s > 3)) return null;

    for (let i = 0; i < n; i += 1) {
      this.states[i] = state.partStates[i];
      this.hp[i] = state.partHP[i] >>> 0;
      this.lastChangeTick[i] = state.tick;
    }
    this.rubbleList = [...state.rubble, ...(state.placeableRubble ?? [])].map(copyRubbleBox);
    this.collapsed = this.collapsedInstancesFromStates();
    for (const rb of this.rubbleList) this.collapsed.add(rb.instanceId);
    this.lastKeyframeTick = state.tick;
    if (state.tick > this.lastTick) this.lastTick = state.tick;
    return { kind: 'keyframe', tick: state.tick };
  }

  /** 应用可靠增量事件；重复/迟到事件静默忽略（幂等）。 */
  applyEvent(ev: Event): MirrorChange[] {
    if (ev.tick > this.lastTick) this.lastTick = ev.tick;
    // 比最近关键帧更旧（或同 tick，关键帧已包含）的增量视为迟到。
    if (this.lastKeyframeTick >= 0 && ev.tick <= this.lastKeyframeTick) return [];

    switch (ev.kind) {
      case EventKind.PartDamaged: {
        const part = this.resolvePart(ev);
        if (!part) return [];
        const idx = part.index;
        const st = this.states[idx];
        if (st === PartState.Destroyed || st === PartState.Rubble) return [];
        const tick = ev.tick >>> 0;
        if (tick < this.lastChangeTick[idx]) return [];
        const nextHP = Math.min(part.hp > 0 ? part.hp : 0xffffffff, Math.max(0, ev.param2 >>> 0));
        // 同一/更旧伤害或 HP 未下降视为重复事件。
        if (st === PartState.Damaged && nextHP >= this.hp[idx]) return [];
        if (st === PartState.Intact && part.hp > 0 && nextHP >= part.hp) return [];
        this.states[idx] = PartState.Damaged;
        this.hp[idx] = nextHP;
        this.lastChangeTick[idx] = tick;
        return [
          {
            kind: 'part-damaged',
            part,
            hp: nextHP,
            tick,
            damage: ev.value,
          },
        ];
      }
      case EventKind.PartDestroyed: {
        const part = this.resolvePart(ev);
        if (!part) return [];
        const idx = part.index;
        const st = this.states[idx];
        if (st === PartState.Destroyed || st === PartState.Rubble) return [];
        const tick = ev.tick >>> 0;
        if (tick < this.lastChangeTick[idx]) return [];
        this.states[idx] = PartState.Destroyed;
        this.hp[idx] = 0;
        this.lastChangeTick[idx] = tick;
        return [
          {
            kind: 'part-destroyed',
            part,
            tick,
            damage: ev.value,
          },
        ];
      }
      case EventKind.StructureCollapsed: {
        const instance = this.mapData.instances.get(ev.text);
        if (!instance) return [];
        if (this.collapsed.has(instance.id)) return [];
        const tick = ev.tick >>> 0;
        this.collapsed.add(instance.id);
        const newlyRubbleParts: DestructionPartMeta[] = [];
        for (const idx of instance.partIndices) {
          const p = this.mapData.parts[idx];
          if (!p) continue;
          const st = this.states[idx];
          if (st !== PartState.Destroyed && st !== PartState.Rubble) {
            this.states[idx] = PartState.Rubble;
            newlyRubbleParts.push(p);
          }
          this.hp[idx] = 0;
          this.lastChangeTick[idx] = tick;
        }
        // 与服务器同源规则本地生成废墟盒（服务端随后全量关键帧会携带权威盒值）。
        const rubble = deriveRubbleBoxes(instance, this.config);
        this.addRubble(rubble);
        return [
          {
            kind: 'structure-collapsed',
            instance,
            tick,
            reason: ev.param1,
            ratio: ev.value,
            rubbleCount: rubble.length,
            rubble: rubble.map(copyRubbleBox),
            newlyRubbleParts,
          },
        ];
      }
      default:
        return [];
    }
  }

  /** 调试/回放用：导出当前镜像为完整 DestructionState（与服务端关键帧同构）。 */
  toDestructionState(tick?: number): DestructionState {
    return {
      tick: tick ?? (this.lastTick > this.lastKeyframeTick ? this.lastTick : Math.max(0, this.lastKeyframeTick)),
      partStates: Array.from(this.states),
      partHP: Array.from(this.hp),
      rubble: this.rubbleList.map(copyRubbleBox),
    };
  }

  summary(): DestructionMirrorSummary {
    let intact = 0;
    let damaged = 0;
    let destroyed = 0;
    let rubbleParts = 0;
    for (let i = 0; i < this.states.length; i += 1) {
      switch (this.states[i]) {
        case PartState.Damaged:
          damaged += 1;
          break;
        case PartState.Destroyed:
          destroyed += 1;
          break;
        case PartState.Rubble:
          rubbleParts += 1;
          break;
        default:
          intact += 1;
      }
    }
    return {
      partCount: this.states.length,
      intact,
      damaged,
      destroyed,
      rubbleParts,
      rubbleBoxes: this.rubbleList.length,
      collapsedInstances: this.collapsed.size,
      lastKeyframeTick: this.lastKeyframeTick,
      tick: this.lastTick,
    };
  }
}

/** 应用事件前的旧 keyframe 判定（测试/调试辅助）。 */
export function isDestructionEvent(ev: { kind: EventKind }): boolean {
  return (
    ev.kind === EventKind.PartDamaged ||
    ev.kind === EventKind.PartDestroyed ||
    ev.kind === EventKind.StructureCollapsed
  );
}
