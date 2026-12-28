import * as THREE from 'three';
import { sampleHeight, type Box3Tuple, type PrefabDef, type RenderPackage, type Vec3Tuple } from './world-package';

export type DebugLayerId =
  | 'collision'
  | 'heightfield'
  | 'controlPoints'
  | 'spawnZones'
  | 'vehicleSpawns';

export interface DebugLayerFlags {
  collision: boolean;
  heightfield: boolean;
  controlPoints: boolean;
  spawnZones: boolean;
  vehicleSpawns: boolean;
}

export const DEBUG_LAYER_IDS: DebugLayerId[] = [
  'collision',
  'heightfield',
  'controlPoints',
  'spawnZones',
  'vehicleSpawns',
];

export const DEBUG_LAYER_LABELS: Record<DebugLayerId, string> = {
  collision: '碰撞盒',
  heightfield: '高度场',
  controlPoints: '据点',
  spawnZones: '出生区',
  vehicleSpawns: '载具点',
};

export const ALL_DEBUG_LAYERS: DebugLayerFlags = {
  collision: true,
  heightfield: true,
  controlPoints: true,
  spawnZones: true,
  vehicleSpawns: true,
};

export interface DebugOverlayCounts {
  collisionBoxes: number;
  destructibleBoxes: number;
  heightfieldSegments: number;
  controlPoints: number;
  spawnZones: number;
  spawnPoints: number;
  vehicleSpawns: number;
}

export interface DebugOverlayState {
  enabled: boolean;
  layers: DebugLayerFlags;
  counts: DebugOverlayCounts;
}

export interface DebugOverlayRenderInfo {
  calls: number;
  triangles: number;
}

export type DebugOverlayViewState = DebugOverlayState & {
  render: DebugOverlayRenderInfo | null;
};

export interface DebugCollisionBox {
  id: string;
  min: Vec3Tuple;
  max: Vec3Tuple;
  destructible: boolean;
  material: string;
}

export interface HeightfieldWireframe {
  positions: Float32Array;
  segments: number;
  gridLinesPerAxis: number;
}

function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

/** 与 mapbake.worldBox 相同的 Y 轴旋转 + 局部盒体展开。 */
function worldBox(position: Vec3Tuple, yawDeg: number, local: Box3Tuple): Box3Tuple {
  if (!yawDeg) {
    return {
      min: [
        round6(position[0] + local.min[0]),
        round6(position[1] + local.min[1]),
        round6(position[2] + local.min[2]),
      ],
      max: [
        round6(position[0] + local.max[0]),
        round6(position[1] + local.max[1]),
        round6(position[2] + local.max[2]),
      ],
    };
  }
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const min: Vec3Tuple = [Infinity, Infinity, Infinity];
  const max: Vec3Tuple = [-Infinity, -Infinity, -Infinity];
  for (const x of [local.min[0], local.max[0]]) {
    for (const y of [local.min[1], local.max[1]]) {
      for (const z of [local.min[2], local.max[2]]) {
        const wx = round6(x * c - z * s + position[0]);
        const wy = round6(y + position[1]);
        const wz = round6(x * s + z * c + position[2]);
        if (wx < min[0]) min[0] = wx;
        if (wy < min[1]) min[1] = wy;
        if (wz < min[2]) min[2] = wz;
        if (wx > max[0]) max[0] = wx;
        if (wy > max[1]) max[1] = wy;
        if (wz > max[2]) max[2] = wz;
      }
    }
  }
  return { min, max };
}

/**
 * 从渲染包还原静态碰撞盒数据（与烘焙碰撞包同源算法）。
 * 大实例在多个 chunk 中重复引用，按实例 id 去重。
 */
export function collectCollisionBoxes(pkg: RenderPackage): DebugCollisionBox[] {
  const prefabById = new Map<string, PrefabDef>();
  for (const prefab of pkg.prefabs) prefabById.set(prefab.id, prefab);
  const seenInstances = new Set<string>();
  const boxes: DebugCollisionBox[] = [];
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      if (seenInstances.has(inst.id)) continue;
      seenInstances.add(inst.id);
      const prefab = prefabById.get(inst.prefabId);
      if (!prefab) continue;
      for (const part of prefab.parts) {
        if (!part.collidable) continue;
        const wb = worldBox(inst.position, inst.yawDeg ?? 0, part.localBox);
        boxes.push({
          id: `${inst.id}/${part.id}`,
          min: wb.min,
          max: wb.max,
          destructible: part.destructible,
          material: part.material,
        });
      }
    }
  }
  return boxes;
}

/** 生成高度场网格线（按目标线数自适应采样步长，2km 图不会生成百万线段）。 */
export function buildHeightfieldWireframe(
  pkg: RenderPackage,
  maxLinesPerAxis = 48,
): HeightfieldWireframe {
  const terrain = pkg.terrain;
  const n = terrain.samplesPerSide;
  const half = terrain.size / 2;
  const lineStep = Math.max(1, Math.round((n - 1) / maxLinesPerAxis));
  const indices: number[] = [];
  for (let i = 0; i < n; i += lineStep) indices.push(i);
  if (indices[indices.length - 1] !== n - 1) indices.push(n - 1);

  const positions: number[] = [];
  const addVertex = (ix: number, iz: number) => {
    const x = -half + ix * terrain.resolution;
    const z = -half + iz * terrain.resolution;
    const y = (terrain.heights[iz * n + ix] ?? 0) + 0.25;
    positions.push(x, y, z);
  };
  const addPolyline = (points: Array<[number, number]>) => {
    for (let i = 0; i < points.length - 1; i += 1) {
      addVertex(points[i][0], points[i][1]);
      addVertex(points[i + 1][0], points[i + 1][1]);
    }
  };
  for (const iz of indices) {
    addPolyline(indices.map((ix) => [ix, iz] as [number, number]));
  }
  for (const ix of indices) {
    addPolyline(indices.map((iz) => [ix, iz] as [number, number]));
  }
  return {
    positions: new Float32Array(positions),
    segments: positions.length / 6,
    gridLinesPerAxis: indices.length,
  };
}

function teamColor(team: 'blue' | 'red' | string): number {
  if (team === 'blue') return 0x4fa3ff;
  if (team === 'red') return 0xff6b6b;
  return 0xffd166;
}

function makeBoxHelper(min: Vec3Tuple, max: Vec3Tuple, color: number): THREE.Box3Helper {
  const helper = new THREE.Box3Helper(
    new THREE.Box3(
      new THREE.Vector3(min[0], min[1], min[2]),
      new THREE.Vector3(max[0], max[1], max[2]),
    ),
    color,
  );
  const material = helper.material as THREE.LineBasicMaterial;
  material.depthTest = false;
  material.transparent = true;
  material.opacity = 0.9;
  material.toneMapped = false;
  return helper;
}

function makeLine(points: Vec3Tuple[], color: number, opacity = 0.95): THREE.LineSegments {
  const positions: number[] = [];
  for (const p of points) positions.push(p[0], p[1], p[2]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      toneMapped: false,
    }),
  );
}

function makeCircle(
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  color: number,
  segments = 48,
): THREE.LineLoop {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    points.push(new THREE.Vector3(cx + Math.cos(a) * radius, cy, cz + Math.sin(a) * radius));
  }
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  return new THREE.LineLoop(
    geometry,
    new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      toneMapped: false,
    }),
  );
}

/**
 * 开发模式调试叠加层：独立 Three.js Scene（不加入主世界统计），
 * 显示碰撞盒、高度场网格、据点、出生区与载具点。
 */
export class DebugOverlay {
  readonly scene: THREE.Scene;
  readonly root: THREE.Group;
  readonly counts: DebugOverlayCounts;
  private readonly pkg: RenderPackage;
  private readonly layerGroups: Record<DebugLayerId, THREE.Group>;
  private enabled = false;
  private layers: DebugLayerFlags = { ...ALL_DEBUG_LAYERS };

  constructor(pkg: RenderPackage) {
    this.pkg = pkg;
    this.scene = new THREE.Scene();
    this.scene.name = `debug-overlay:${pkg.mapId}`;
    this.root = new THREE.Group();
    this.root.name = 'debug-overlay-root';
    this.scene.add(this.root);
    this.layerGroups = {
      collision: this.makeLayerGroup('collision'),
      heightfield: this.makeLayerGroup('heightfield'),
      controlPoints: this.makeLayerGroup('controlPoints'),
      spawnZones: this.makeLayerGroup('spawnZones'),
      vehicleSpawns: this.makeLayerGroup('vehicleSpawns'),
    };
    this.counts = {
      collisionBoxes: 0,
      destructibleBoxes: 0,
      heightfieldSegments: 0,
      controlPoints: 0,
      spawnZones: 0,
      spawnPoints: 0,
      vehicleSpawns: 0,
    };
    this.buildCollision();
    this.buildHeightfield();
    this.buildControlPoints();
    this.buildSpawnZones();
    this.buildVehicleSpawns();
    this.applyVisibility();
  }

  private makeLayerGroup(layer: DebugLayerId): THREE.Group {
    const group = new THREE.Group();
    group.name = `debug-layer:${layer}`;
    group.userData = { kind: 'debug-layer', layer };
    this.root.add(group);
    return group;
  }

  private buildCollision(): void {
    const boxes = collectCollisionBoxes(this.pkg);
    for (const box of boxes) {
      const color = box.destructible ? 0xff9f43 : 0x4dd2ff;
      const helper = makeBoxHelper(box.min, box.max, color);
      helper.name = `collision:${box.id}`;
      helper.userData = {
        kind: 'debug-collision',
        boxId: box.id,
        destructible: box.destructible,
        material: box.material,
      };
      this.layerGroups.collision.add(helper);
      this.counts.collisionBoxes += 1;
      if (box.destructible) this.counts.destructibleBoxes += 1;
    }
  }

  private buildHeightfield(): void {
    const wire = buildHeightfieldWireframe(this.pkg);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(wire.positions, 3));
    const lines = new THREE.LineSegments(
      geometry,
      new THREE.LineBasicMaterial({
        color: 0x8be9fd,
        transparent: true,
        opacity: 0.55,
        toneMapped: false,
      }),
    );
    lines.name = 'heightfield-wireframe';
    lines.userData = {
      kind: 'debug-heightfield',
      segments: wire.segments,
      gridLinesPerAxis: wire.gridLinesPerAxis,
    };
    this.layerGroups.heightfield.add(lines);
    this.counts.heightfieldSegments = wire.segments;
  }

  private buildControlPoints(): void {
    for (const cp of this.pkg.controlPoints) {
      const [x, , z] = cp.position;
      const ground = sampleHeight(this.pkg.terrain, x, z);
      const color =
        cp.initialOwner === 'blue'
          ? 0x4fa3ff
          : cp.initialOwner === 'red'
            ? 0xff6b6b
            : 0xffd166;
      const ring = makeCircle(x, ground + 0.6, z, cp.radius, color);
      ring.name = `control-point:${cp.id}`;
      ring.userData = {
        kind: 'debug-control-point',
        id: cp.id,
        name: cp.name,
        radius: cp.radius,
        initialOwner: cp.initialOwner ?? 'neutral',
      };
      const pole = makeLine(
        [
          [x, ground, z],
          [x, ground + 14, z],
        ],
        color,
      );
      pole.name = `control-point-pole:${cp.id}`;
      this.layerGroups.controlPoints.add(ring, pole);
      this.counts.controlPoints += 1;
    }
  }

  private buildSpawnZones(): void {
    for (const zone of this.pkg.spawnZones) {
      const color = teamColor(zone.team);
      const box = makeBoxHelper(zone.min, zone.max, color);
      box.name = `spawn-zone:${zone.id}`;
      box.userData = {
        kind: 'debug-spawn-zone',
        id: zone.id,
        team: zone.team,
        points: zone.points.length,
      };
      this.layerGroups.spawnZones.add(box);
      this.counts.spawnZones += 1;

      const crossPoints: Vec3Tuple[] = [];
      for (const p of zone.points) {
        const y = p[1] + 0.4;
        crossPoints.push(
          [p[0] - 1.5, y, p[2]],
          [p[0] + 1.5, y, p[2]],
          [p[0], y, p[2] - 1.5],
          [p[0], y, p[2] + 1.5],
          [p[0], y, p[2]],
          [p[0], y + 4, p[2]],
        );
      }
      if (crossPoints.length > 0) {
        const points = makeLine(crossPoints, color);
        points.name = `spawn-points:${zone.id}`;
        points.userData = { kind: 'debug-spawn-points', id: zone.id, count: zone.points.length };
        this.layerGroups.spawnZones.add(points);
      }
      this.counts.spawnPoints += zone.points.length;
    }
  }

  private buildVehicleSpawns(): void {
    for (const spawn of this.pkg.vehicleSpawns) {
      const color = teamColor(spawn.team);
      const [x, y, z] = spawn.position;
      const group = new THREE.Group();
      group.name = `vehicle-spawn:${spawn.id}`;
      group.userData = {
        kind: 'debug-vehicle-spawn',
        id: spawn.id,
        team: spawn.team,
        vehicle: spawn.vehicle,
        cooldownSeconds: spawn.cooldownSeconds ?? 0,
      };
      const box = makeBoxHelper([x - 1.6, y, z - 1.6], [x + 1.6, y + 2.2, z + 1.6], color);
      box.name = `vehicle-box:${spawn.id}`;
      group.add(box);
      const yaw = ((spawn.yawDeg ?? 0) * Math.PI) / 180;
      const dirX = -Math.sin(yaw);
      const dirZ = Math.cos(yaw);
      const arrow = makeLine(
        [
          [x, y + 1.1, z],
          [x + dirX * 5, y + 1.1, z + dirZ * 5],
        ],
        color,
      );
      arrow.name = `vehicle-arrow:${spawn.id}`;
      group.add(arrow);
      this.layerGroups.vehicleSpawns.add(group);
      this.counts.vehicleSpawns += 1;
    }
  }

  getState(): DebugOverlayState {
    return {
      enabled: this.enabled,
      layers: { ...this.layers },
      counts: { ...this.counts },
    };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.applyVisibility();
  }

  toggle(): void {
    this.setEnabled(!this.enabled);
  }

  setLayer(layer: DebugLayerId, visible: boolean): void {
    if (!(layer in this.layers)) return;
    this.layers[layer] = visible;
    this.applyVisibility();
  }

  setLayers(flags: Partial<DebugLayerFlags>): void {
    for (const layer of DEBUG_LAYER_IDS) {
      const value = flags[layer];
      if (value !== undefined) this.layers[layer] = value;
    }
    this.applyVisibility();
  }

  toggleLayer(layer: DebugLayerId): boolean {
    if (!(layer in this.layers)) return false;
    this.layers[layer] = !this.layers[layer];
    this.applyVisibility();
    return this.layers[layer];
  }

  getLayerGroup(layer: DebugLayerId): THREE.Group {
    return this.layerGroups[layer];
  }

  private applyVisibility(): void {
    this.root.visible = this.enabled;
    for (const layer of DEBUG_LAYER_IDS) {
      this.layerGroups[layer].visible = this.layers[layer];
    }
  }

  dispose(): void {
    this.scene.traverse((obj) => {
      const mesh = obj as unknown as {
        geometry?: { dispose?: () => void };
        material?: { dispose?: () => void } | Array<{ dispose?: () => void }>;
      };
      mesh.geometry?.dispose?.();
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const m of material) m.dispose?.();
      } else {
        material?.dispose?.();
      }
    });
    this.scene.remove(this.root);
    this.root.removeFromParent();
  }
}

export interface ParsedDebugQuery {
  enabled: boolean;
  layers: DebugLayerFlags;
}

/** 解析 ?debug=1&layers=collision,heightfield 等调试参数。 */
export function parseDebugQuery(search: string): ParsedDebugQuery {
  const params = new URLSearchParams(search);
  const debugParam = params.get('debug');
  const enabled = debugParam === '1' || debugParam === 'true';
  const layersParam = params.get('layers');
  let layers: DebugLayerFlags = { ...ALL_DEBUG_LAYERS };
  if (layersParam !== null) {
    const tokens = layersParam
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    if (tokens.includes('all')) {
      layers = { ...ALL_DEBUG_LAYERS };
    } else {
      layers = {
        collision: false,
        heightfield: false,
        controlPoints: false,
        spawnZones: false,
        vehicleSpawns: false,
      };
      for (const token of tokens) {
        if (token in layers) layers[token as DebugLayerId] = true;
      }
    }
  }
  return { enabled, layers };
}

export function debugOverlayStateWithRender(
  state: DebugOverlayState,
  render: DebugOverlayRenderInfo | null,
): DebugOverlayViewState {
  return { ...state, render };
}
