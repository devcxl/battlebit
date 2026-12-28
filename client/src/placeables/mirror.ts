import {
  EventKind,
  PlaceableStateValue,
  type Event,
  type PlaceableStateData,
  type PlaceablesState,
} from '../protocol';

export type PlaceableMirrorChange =
  | { kind: 'keyframe'; tick: number; count: number }
  | { kind: 'placed'; record: PlaceableStateData }
  | { kind: 'damaged'; record: PlaceableStateData; damage: number }
  | { kind: 'destroyed'; record: PlaceableStateData; damage: number }
  | { kind: 'detonated'; record: PlaceableStateData; cause: number; vehicleId: number }
  | { kind: 'triggered'; record: PlaceableStateData; vehicleId: number }
  | { kind: 'repair-started'; record: PlaceableStateData; rate: number }
  | { kind: 'repair-progress'; record: PlaceableStateData; progress: number }
  | { kind: 'repair-completed'; record: PlaceableStateData }
  | { kind: 'cleared'; record: PlaceableStateData; reason: string }
  | { kind: 'denied'; reason: string; playerId: number; action: number };

export interface PlaceableMirrorSummary {
  total: number;
  active: number;
  destroyed: number;
  c4: number;
  mines: number;
  fortifications: number;
  repairing: number;
  lastKeyframeTick: number;
  tick: number;
}

function copyRecord(p: PlaceableStateData): PlaceableStateData {
  return { ...p };
}

function isPlaceableEvent(kind: number): boolean {
  return kind >= EventKind.PlaceablePlaced && kind <= EventKind.PlaceableDenied;
}

/**
 * Client authoritative placeable mirror (pure logic, no Three.js):
 * - PlaceablesState keyframe is a full snapshot (new join/periodic/forced);
 * - reliable events apply idempotent incremental updates by placeable id;
 * - older ticks than the last applied keyframe/event are ignored.
 */
export class PlaceablesMirror {
  private entries = new Map<number, PlaceableStateData>();
  private lastKeyframeTick = -1;
  private lastTick = 0;

  reset(): void {
    this.entries.clear();
    this.lastKeyframeTick = -1;
    this.lastTick = 0;
  }

  applyKeyframe(state: PlaceablesState): PlaceableMirrorChange | null {
    if (state.tick < this.lastKeyframeTick) return null;
    const next = new Map<number, PlaceableStateData>();
    for (const p of state.placeables) {
      next.set(p.id, copyRecord(p));
    }
    this.entries = next;
    this.lastKeyframeTick = state.tick;
    if (state.tick > this.lastTick) this.lastTick = state.tick;
    return { kind: 'keyframe', tick: state.tick, count: next.size };
  }

  /** Apply one reliable placeable event; idempotent/late events return null. */
  applyEvent(ev: Event): PlaceableMirrorChange | null {
    if (!isPlaceableEvent(ev.kind)) return null;
    if (ev.tick < this.lastKeyframeTick) return null;
    if (ev.tick < this.lastTick) return null;
    if (ev.tick > this.lastTick) this.lastTick = ev.tick;
    switch (ev.kind) {
      case EventKind.PlaceablePlaced: {
        const maxHealth = ev.param2 || 0;
        const rec: PlaceableStateData = {
          id: ev.targetId,
          kind: ev.text,
          ownerId: ev.actorId,
          team: ev.param1,
          posX: ev.posX ?? 0,
          posY: ev.posY ?? 0,
          posZ: ev.posZ ?? 0,
          normalX: ev.dirX ?? 0,
          normalY: ev.dirY ?? 1,
          normalZ: ev.dirZ ?? 0,
          yaw: ev.value,
          health: maxHealth,
          maxHealth,
          state: PlaceableStateValue.Active,
          repairing: false,
        };
        this.entries.set(rec.id, rec);
        return { kind: 'placed', record: copyRecord(rec) };
      }
      case EventKind.PlaceableDamaged: {
        const rec = this.entries.get(ev.targetId);
        if (!rec || rec.state !== PlaceableStateValue.Active) return null;
        rec.health = ev.param1;
        return { kind: 'damaged', record: copyRecord(rec), damage: ev.value };
      }
      case EventKind.PlaceableDestroyed: {
        const rec = this.entries.get(ev.targetId);
        if (!rec) return null;
        if (rec.state === PlaceableStateValue.Destroyed) return null;
        rec.state = PlaceableStateValue.Destroyed;
        rec.health = 0;
        rec.repairing = false;
        return { kind: 'destroyed', record: copyRecord(rec), damage: ev.value };
      }
      case EventKind.PlaceableDetonated: {
        const rec = this.entries.get(ev.targetId);
        if (!rec) return null;
        this.entries.delete(ev.targetId);
        return {
          kind: 'detonated',
          record: copyRecord(rec),
          cause: ev.param1,
          vehicleId: ev.param2,
        };
      }
      case EventKind.PlaceableTriggered: {
        const rec = this.entries.get(ev.targetId);
        if (!rec) return null;
        return { kind: 'triggered', record: copyRecord(rec), vehicleId: ev.param1 };
      }
      case EventKind.PlaceableRepairStarted: {
        const rec = this.entries.get(ev.targetId);
        if (!rec || rec.state !== PlaceableStateValue.Active) return null;
        rec.repairing = true;
        return { kind: 'repair-started', record: copyRecord(rec), rate: ev.value };
      }
      case EventKind.PlaceableRepairProgress: {
        const rec = this.entries.get(ev.targetId);
        if (!rec || rec.state !== PlaceableStateValue.Active) return null;
        rec.health = ev.param1;
        rec.maxHealth = ev.param2 || rec.maxHealth;
        rec.repairing = true;
        return { kind: 'repair-progress', record: copyRecord(rec), progress: ev.value };
      }
      case EventKind.PlaceableRepairCompleted: {
        const rec = this.entries.get(ev.targetId);
        if (!rec || rec.state !== PlaceableStateValue.Active) return null;
        rec.health = ev.param1 || rec.maxHealth;
        rec.maxHealth = ev.param2 || rec.maxHealth;
        rec.repairing = false;
        return { kind: 'repair-completed', record: copyRecord(rec) };
      }
      case EventKind.PlaceableCleared: {
        const rec = this.entries.get(ev.targetId);
        if (!rec) return null;
        this.entries.delete(ev.targetId);
        return { kind: 'cleared', record: copyRecord(rec), reason: ev.text };
      }
      case EventKind.PlaceableDenied:
        return { kind: 'denied', reason: ev.text, playerId: ev.actorId, action: ev.param1 };
      default:
        return null;
    }
  }

  getEntries(): PlaceableStateData[] {
    return Array.from(this.entries.values(), copyRecord);
  }

  getEntry(id: number): PlaceableStateData | null {
    const rec = this.entries.get(id);
    return rec ? copyRecord(rec) : null;
  }

  activeCount(kind: string, ownerId?: number): number {
    let n = 0;
    for (const rec of this.entries.values()) {
      if (rec.kind !== kind || rec.state !== PlaceableStateValue.Active) continue;
      if (ownerId !== undefined && rec.ownerId !== ownerId) continue;
      n += 1;
    }
    return n;
  }

  getSummary(): PlaceableMirrorSummary {
    let active = 0;
    let destroyed = 0;
    let c4 = 0;
    let mines = 0;
    let fortifications = 0;
    let repairing = 0;
    for (const rec of this.entries.values()) {
      if (rec.state === PlaceableStateValue.Active) active += 1;
      else destroyed += 1;
      if (rec.repairing) repairing += 1;
      if (rec.kind === 'c4') c4 += 1;
      else if (rec.kind === 'landmine') mines += 1;
      else fortifications += 1;
    }
    return {
      total: this.entries.size,
      active,
      destroyed,
      c4,
      mines,
      fortifications,
      repairing,
      lastKeyframeTick: this.lastKeyframeTick,
      tick: this.lastTick,
    };
  }

  getTick(): number {
    return this.lastTick;
  }
}
