import * as THREE from 'three';
import {
  EventKind,
  PartState,
  type DestructionState,
  type Event,
  type RubbleBoxState,
} from '../protocol';
import {
  isPartVisualHidden,
  resetPartVisuals,
  setPartVisualHidden,
  type BuiltWorld,
} from '../render/chunk-builder';
import type { RenderPackage } from '../render/world-package';
import { DebrisPool, type DebrisPoolStats } from './debris-pool';
import {
  buildDestructionMapData,
  type DestructionMapData,
  type DestructionPartMeta,
  type MapSourceOrder,
  type SourceInstanceOrder,
} from './map-data';
import { DestructionMirror, type DestructionMirrorSummary } from './mirror';
import { deriveRubbleBoxes, loadDestructionClientConfig, type DestructionClientConfig } from './rubble-rule';
import { RubbleRenderer } from './rubble-view';

export interface DestructionViewOptions {
  pkg: RenderPackage;
  world: BuiltWorld;
  scene: THREE.Object3D;
  sourceOrder?: MapSourceOrder | SourceInstanceOrder[] | null;
  config?: DestructionClientConfig;
  debrisCapacity?: number;
  groundHeight?: (x: number, z: number) => number;
}

export interface DestructionRenderStats {
  drawCalls: number;
  triangles: number;
  debrisActive: number;
  debrisCapacity: number;
  debrisTriangles: number;
  rubbleBoxes: number;
  rubbleTriangles: number;
}

export interface DestructionDebugSummary extends DestructionMirrorSummary {
  mapId: string;
  indexAligned: boolean;
  instanceCount: number;
  debris: DebrisPoolStats;
  rubbleBoxes: number;
  rubbleRenderBoxes: number;
  rubbleCapacity: number;
  render: DestructionRenderStats;
  collapsedInstanceIds: string[];
}

export interface DestructionPartStatus {
  id: string;
  index: number;
  instanceId: string;
  state: number;
  hp: number;
  hidden: boolean;
  visualHidden: boolean;
}

/**
 * 客户端破坏表现控制器（T22）：
 * - 镜像服务端 DestructionState 关键帧与可靠事件；
 * - 按部件 id 隐藏/恢复合批几何（不重建网格、不参与碰撞）；
 * - 使用固定容量碎块池本地播放预破碎动画（纯本地、不联网）；
 * - 坍塌废墟使用同源规则/协议盒渲染，几何与碰撞包数值一致；
 * - 关键帧全量恢复并重置本地表现与碎块池。
 */
export class DestructionView {
  readonly mapData: DestructionMapData;
  readonly mirror: DestructionMirror;
  readonly config: DestructionClientConfig;
  readonly group: THREE.Group;
  readonly debrisPool: DebrisPool;
  readonly rubbleRenderer: RubbleRenderer;
  private readonly world: BuiltWorld;
  private readonly pkg: RenderPackage;
  private readonly scene: THREE.Object3D;

  constructor(options: DestructionViewOptions) {
    this.pkg = options.pkg;
    this.world = options.world;
    this.scene = options.scene;
    this.config = options.config ?? loadDestructionClientConfig();
    this.mapData = buildDestructionMapData(options.pkg, options.sourceOrder);
    this.mirror = new DestructionMirror(this.mapData, this.config);
    this.group = new THREE.Group();
    this.group.name = `destruction:${options.pkg.mapId}`;
    this.group.userData = { kind: 'destruction-root' };
    this.debrisPool = new DebrisPool({
      capacity: options.debrisCapacity ?? 256,
      groundHeight: options.groundHeight,
    });
    this.rubbleRenderer = new RubbleRenderer();
    this.group.add(this.rubbleRenderer.mesh);
    this.group.add(this.debrisPool.mesh);
    this.scene.add(this.group);
    // 初始全完好：同步一次保证几何可见。
    this.syncAllVisuals(false);
  }

  private setPartHidden(part: DestructionPartMeta, hidden: boolean): void {
    setPartVisualHidden(this.world, part.id, hidden);
  }

  private syncAllVisuals(clearDebris: boolean): void {
    for (const part of this.mapData.parts) {
      this.setPartHidden(part, this.mirror.isPartHidden(part.index));
    }
    this.rubbleRenderer.setBoxes(Array.from(this.mirror.getRubbleBoxes()));
    if (clearDebris) this.debrisPool.clear();
  }

  /** 应用全量 DestructionState（新加入/重连/周期关键帧/坍塌广播）。 */
  applyKeyframe(state: DestructionState): boolean {
    const change = this.mirror.applyKeyframe(state);
    if (!change) return false;
    // 关键帧全量恢复：重置本地部件可见性、废墟表现与碎块池。
    this.syncAllVisuals(true);
    return true;
  }

  /** 应用可靠增量事件（PartDamaged/PartDestroyed/StructureCollapsed）；幂等。 */
  applyEvent(ev: Event): boolean {
    const changes = this.mirror.applyEvent(ev);
    if (changes.length === 0) return false;
    for (const change of changes) {
      if (change.kind === 'part-damaged') {
        // 受损提示可选：当前仅维护镜像 HP/状态，不隐藏几何。
        continue;
      }
      if (change.kind === 'part-destroyed') {
        this.setPartHidden(change.part, true);
        this.debrisPool.spawnForPart(change.part);
        continue;
      }
      if (change.kind === 'structure-collapsed') {
        for (const part of change.newlyRubbleParts) {
          this.setPartHidden(part, true);
          if (part.destructible) this.debrisPool.spawnForPart(part, 4);
        }
        this.rubbleRenderer.setBoxes(Array.from(this.mirror.getRubbleBoxes()));
      }
    }
    return changes.length > 0;
  }

  /** T24: 工事摧毁时增量加入同源废墟盒（与 T22 废墟渲染/镜像联动）。 */
  addRubbleBoxes(boxes: RubbleBoxState[]): boolean {
    const added = this.mirror.addRubbleBoxes(boxes);
    if (added.length === 0) return false;
    this.rubbleRenderer.setBoxes(Array.from(this.mirror.getRubbleBoxes()));
    return true;
  }

  /** 新局/新会话重置：恢复全部部件、清空废墟与碎块池。 */
  reset(): void {
    this.mirror.reset();
    resetPartVisuals(this.world);
    this.rubbleRenderer.setBoxes([]);
    this.debrisPool.clear();
  }

  update(dt: number): void {
    this.debrisPool.update(dt);
  }

  /** 调试：回放服务端 PartDestroyed 事件（仅测试/调试，不联网）。 */
  debugDestroyPart(partId: string): boolean {
    const part = this.mapData.partById.get(partId);
    if (!part) return false;
    return this.applyEvent(this.makePartEvent(EventKind.PartDestroyed, part, 0, part.hp));
  }

  /** 调试：回放服务端 PartDamaged 事件（remainingHP 为剩余 HP）。 */
  debugDamagePart(partId: string, remainingHP: number, damage = 1): boolean {
    const part = this.mapData.partById.get(partId);
    if (!part) return false;
    return this.applyEvent(this.makePartEvent(EventKind.PartDamaged, part, remainingHP, damage));
  }

  /** 调试：回放服务端 StructureCollapsed 事件（废墟盒按同源规则本地生成）。 */
  debugCollapseInstance(instanceId: string, reason = 2, ratio = 1): boolean {
    const instance = this.mapData.instances.get(instanceId);
    if (!instance) return false;
    const boxes = deriveRubbleBoxes(instance, this.config);
    const ev: Event = {
      kind: EventKind.StructureCollapsed,
      tick: this.mirror.getTick() + 1,
      actorId: 0,
      targetId: 0,
      text: instanceId,
      param1: reason,
      param2: boxes.length,
      value: ratio,
    };
    return this.applyEvent(ev);
  }

  private makePartEvent(kind: EventKind, part: DestructionPartMeta, remainingHP: number, damage: number): Event {
    return {
      kind,
      tick: this.mirror.getTick() + 1,
      actorId: 0,
      targetId: 0,
      text: part.id,
      param1: part.index,
      param2: remainingHP,
      value: damage,
      posX: (part.min[0] + part.max[0]) / 2,
      posY: (part.min[1] + part.max[1]) / 2,
      posZ: (part.min[2] + part.max[2]) / 2,
    };
  }

  getPartStatus(partId: string): DestructionPartStatus | null {
    const part = this.mapData.partById.get(partId);
    if (!part) return null;
    return {
      id: part.id,
      index: part.index,
      instanceId: part.instanceId,
      state: this.mirror.getState(part.index),
      hp: this.mirror.getHP(part.index),
      hidden: this.mirror.isPartHidden(part.index),
      visualHidden: isPartVisualHidden(this.world, part.id),
    };
  }

  getRubbleBoxes(): RubbleBoxState[] {
    return Array.from(this.mirror.getRubbleBoxes(), (b) => ({ ...b }));
  }

  /** 调试/测试用：导出当前破坏镜像为完整关键帧（与服务端 DestructionState 同构）。 */
  getKeyframeState(): DestructionState {
    return this.mirror.toDestructionState();
  }

  getRenderStats(): DestructionRenderStats {
    const debris = this.debrisPool.getStats();
    const rubbleBoxes = this.rubbleRenderer.mesh.count;
    const debrisDraw = debris.active > 0 ? 1 : 0;
    const rubbleDraw = rubbleBoxes > 0 ? 1 : 0;
    return {
      drawCalls: debrisDraw + rubbleDraw,
      triangles: this.debrisPool.getActiveTriangleCount() + this.rubbleRenderer.getTriangles(),
      debrisActive: debris.active,
      debrisCapacity: debris.capacity,
      debrisTriangles: this.debrisPool.getActiveTriangleCount(),
      rubbleBoxes,
      rubbleTriangles: this.rubbleRenderer.getTriangles(),
    };
  }

  getSummary(): DestructionDebugSummary {
    const base = this.mirror.summary();
    const debris = this.debrisPool.getStats();
    const render = this.getRenderStats();
    return {
      ...base,
      mapId: this.pkg.mapId,
      indexAligned: this.mapData.indexAligned,
      instanceCount: this.mapData.instances.size,
      debris,
      rubbleBoxes: base.rubbleBoxes,
      rubbleRenderBoxes: this.rubbleRenderer.mesh.count,
      rubbleCapacity: this.rubbleRenderer.capacity,
      render,
      collapsedInstanceIds: Array.from(this.mirror.getCollapsedInstances()),
    };
  }

  getDestructionMapData(): DestructionMapData {
    return this.mapData;
  }

  getStateCounts(): { intact: number; damaged: number; destroyed: number; rubble: number } {
    const s = this.mirror.summary();
    return {
      intact: s.intact,
      damaged: s.damaged,
      destroyed: s.destroyed,
      rubble: s.rubbleParts,
    };
  }

  isPartState(partId: string, state: number): boolean {
    const part = this.mapData.partById.get(partId);
    if (!part) return false;
    return this.mirror.getState(part.index) === state;
  }

  static stateName(state: number): string {
    switch (state) {
      case PartState.Intact:
        return 'intact';
      case PartState.Damaged:
        return 'damaged';
      case PartState.Destroyed:
        return 'destroyed';
      case PartState.Rubble:
        return 'rubble';
      default:
        return 'unknown';
    }
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.group.removeFromParent();
    this.debrisPool.dispose();
    this.rubbleRenderer.dispose();
  }
}
