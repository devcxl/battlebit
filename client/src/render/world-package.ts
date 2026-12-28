/**
 * 烘焙渲染包（shared/maps/<map>/baked/render.json）的类型定义与校验。
 * 结构与 docs/dev/map-pipeline.md 中 T3 的渲染包格式保持一致。
 */

export type Vec3Tuple = [number, number, number];

export interface Box3Tuple {
  min: Vec3Tuple;
  max: Vec3Tuple;
}

export type HeightField = number[] | Float32Array;

export interface TerrainPackage {
  size: number;
  resolution: number;
  samplesPerSide: number;
  /** 行主序高度场（z 外层、x 内层），长度 = samplesPerSide^2；紧凑加载为 Float32Array。 */
  heights: HeightField;
  /** 渲染网格采样间距（米）；缺省等于 resolution（碰撞仍使用 resolution）。 */
  renderResolution?: number;
}

export interface PartDebris extends Box3Tuple {}

export interface PrefabPartDef {
  id: string;
  material: string;
  localBox: Box3Tuple;
  collidable: boolean;
  destructible: boolean;
  hp?: number;
  debris?: PartDebris[];
  /** T21 destruction metadata (optional, append-only). */
  type?: string;
  critical?: boolean;
  weight?: number;
  damageMultiplier?: number;
  debrisShape?: string;
}

export interface PrefabDef {
  id: string;
  kind: string;
  tags?: string[];
  parts: PrefabPartDef[];
}

export interface ChunkInstance {
  id: string;
  prefabId: string;
  position: Vec3Tuple;
  yawDeg?: number;
  bounds: Box3Tuple;
}

export interface ChunkDef {
  id: string;
  coord: [number, number];
  origin: Vec3Tuple;
  size: number;
  instances: ChunkInstance[];
}

export interface ChunkGrid {
  minX: number;
  minZ: number;
  countX: number;
  countZ: number;
}

export type TeamOwner = 'blue' | 'red' | 'neutral';

export interface ControlPointDef {
  id: string;
  name: string;
  position: Vec3Tuple;
  radius: number;
  initialOwner?: TeamOwner;
}

export interface SpawnZoneDef {
  id: string;
  team: 'blue' | 'red';
  min: Vec3Tuple;
  max: Vec3Tuple;
  points: Vec3Tuple[];
}

export interface VehicleSpawnDef {
  id: string;
  team: 'blue' | 'red';
  vehicle: string;
  position: Vec3Tuple;
  yawDeg?: number;
  cooldownSeconds?: number;
}

export interface RenderPackage {
  formatVersion: number;
  mapId: string;
  sourceHash: string;
  contentHash: string;
  terrain: TerrainPackage;
  bounds: Box3Tuple;
  playableSize: number;
  chunkSize: number;
  chunkGrid: ChunkGrid;
  chunks: ChunkDef[];
  prefabs: PrefabDef[];
  controlPoints: ControlPointDef[];
  spawnZones: SpawnZoneDef[];
  vehicleSpawns: VehicleSpawnDef[];
}

export class WorldPackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorldPackageError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function expectFiniteNumber(value: unknown, path: string): number {
  if (!isFiniteNumber(value)) {
    throw new WorldPackageError(`${path} 必须是有限数字`);
  }
  return value;
}

function expectPositive(value: unknown, path: string): number {
  const n = expectFiniteNumber(value, path);
  if (n <= 0) throw new WorldPackageError(`${path} 必须大于 0`);
  return n;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new WorldPackageError(`${path} 必须是非空字符串`);
  }
  return value;
}

function expectVec3(value: unknown, path: string): Vec3Tuple {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new WorldPackageError(`${path} 必须是长度为 3 的数组`);
  }
  return [
    expectFiniteNumber(value[0], `${path}[0]`),
    expectFiniteNumber(value[1], `${path}[1]`),
    expectFiniteNumber(value[2], `${path}[2]`),
  ];
}

function expectBox3(value: unknown, path: string): Box3Tuple {
  if (!isRecord(value)) throw new WorldPackageError(`${path} 必须是对象`);
  const min = expectVec3(value.min, `${path}.min`);
  const max = expectVec3(value.max, `${path}.max`);
  for (let i = 0; i < 3; i += 1) {
    if (min[i] > max[i]) throw new WorldPackageError(`${path} 的 min 不能大于 max`);
  }
  return { min, max };
}

function parsePrefab(raw: unknown, path: string): PrefabDef {
  if (!isRecord(raw)) throw new WorldPackageError(`${path} 必须是对象`);
  const id = expectString(raw.id, `${path}.id`);
  const kind = expectString(raw.kind, `${path}.kind`);
  if (!Array.isArray(raw.parts) || raw.parts.length === 0) {
    throw new WorldPackageError(`${path}.parts 必须是非空数组`);
  }
  const parts: PrefabPartDef[] = raw.parts.map((partRaw, index) => {
    const partPath = `${path}.parts[${index}]`;
    if (!isRecord(partRaw)) throw new WorldPackageError(`${partPath} 必须是对象`);
    const localBox = expectBox3(partRaw.localBox, `${partPath}.localBox`);
    const destructible = partRaw.destructible === true;
    const hp = partRaw.hp === undefined ? undefined : expectFiniteNumber(partRaw.hp, `${partPath}.hp`);
    if (destructible && (hp === undefined || hp <= 0)) {
      throw new WorldPackageError(`${partPath} 可破坏部件必须提供 hp > 0`);
    }
    const debrisRaw = partRaw.debris;
    let debris: PartDebris[] | undefined;
    if (debrisRaw !== undefined) {
      if (!Array.isArray(debrisRaw)) {
        throw new WorldPackageError(`${partPath}.debris 必须是数组`);
      }
      debris = debrisRaw.map((box, i) => expectBox3(box, `${partPath}.debris[${i}]`));
    }
    const part: PrefabPartDef = {
      id: expectString(partRaw.id, `${partPath}.id`),
      material: expectString(partRaw.material, `${partPath}.material`),
      localBox,
      collidable: partRaw.collidable !== false,
      destructible,
    };
    if (hp !== undefined) part.hp = hp;
    if (debris) part.debris = debris;
    if (typeof partRaw.type === 'string' && partRaw.type.length > 0) part.type = partRaw.type;
    if (partRaw.critical === true) part.critical = true;
    if (partRaw.weight !== undefined) part.weight = expectFiniteNumber(partRaw.weight, `${partPath}.weight`);
    if (partRaw.damageMultiplier !== undefined) {
      part.damageMultiplier = expectFiniteNumber(partRaw.damageMultiplier, `${partPath}.damageMultiplier`);
    }
    if (typeof partRaw.debrisShape === 'string' && partRaw.debrisShape.length > 0) {
      part.debrisShape = partRaw.debrisShape;
    }
    return part;
  });
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag): tag is string => typeof tag === 'string')
    : undefined;
  // 保持与烘焙包一致的字段顺序（contentHash 依赖紧凑 JSON 的键顺序）。
  return tags ? { id, kind, tags, parts } : { id, kind, parts };
}

/**
 * 校验未知 JSON 是否为本客户端可渲染的烘焙渲染包，返回带类型的副本。
 * 校验失败抛出 WorldPackageError，消息中带字段路径便于排查。
 */
export function validateWorldPackage(raw: unknown): RenderPackage {
  if (!isRecord(raw)) throw new WorldPackageError('渲染包根节点必须是对象');
  if (raw.formatVersion !== 1) {
    throw new WorldPackageError(`不支持的渲染包 formatVersion: ${String(raw.formatVersion)}`);
  }
  const mapId = expectString(raw.mapId, 'mapId');
  const sourceHash = typeof raw.sourceHash === 'string' ? raw.sourceHash : '';
  const contentHash = typeof raw.contentHash === 'string' ? raw.contentHash : '';

  if (!isRecord(raw.terrain)) throw new WorldPackageError('terrain 必须是对象');
  const terrainSize = expectPositive(raw.terrain.size, 'terrain.size');
  const resolution = expectPositive(raw.terrain.resolution, 'terrain.resolution');
  const samplesPerSide = expectPositive(raw.terrain.samplesPerSide, 'terrain.samplesPerSide');
  if (!Number.isInteger(samplesPerSide)) {
    throw new WorldPackageError('terrain.samplesPerSide 必须是整数');
  }
  const ratio = terrainSize / resolution;
  if (Math.abs(ratio - Math.round(ratio)) > 1e-9) {
    throw new WorldPackageError('terrain.size / terrain.resolution 必须是整数');
  }
  if (Math.round(ratio) + 1 !== samplesPerSide) {
    throw new WorldPackageError(
      `terrain.samplesPerSide=${samplesPerSide} 与 size/resolution+1=${Math.round(ratio) + 1} 不一致`,
    );
  }
  const rawHeights: unknown = raw.terrain.heights;
  const isTypedHeights = rawHeights instanceof Float32Array;
  if (!Array.isArray(rawHeights) && !isTypedHeights) {
    throw new WorldPackageError('terrain.heights 必须是数组或 Float32Array');
  }
  const expectedSamples = samplesPerSide * samplesPerSide;
  if (rawHeights.length !== expectedSamples) {
    throw new WorldPackageError(
      `terrain.heights 长度 ${rawHeights.length} 与 ${expectedSamples} 不一致`,
    );
  }
  let heights: HeightField;
  if (isTypedHeights) {
    for (let i = 0; i < rawHeights.length; i += 1) {
      if (!Number.isFinite(rawHeights[i])) {
        throw new WorldPackageError(`terrain.heights[${i}] 必须是有限数字`);
      }
    }
    heights = rawHeights;
  } else {
    const rawArray = rawHeights as unknown[];
    heights = new Array<number>(expectedSamples);
    for (let i = 0; i < expectedSamples; i += 1) {
      heights[i] = expectFiniteNumber(rawArray[i], `terrain.heights[${i}]`);
    }
  }
  let renderResolution: number | undefined;
  if (raw.terrain.renderResolution !== undefined) {
    renderResolution = expectPositive(raw.terrain.renderResolution, 'terrain.renderResolution');
    const stride = renderResolution / resolution;
    if (Math.abs(stride - Math.round(stride)) > 1e-9 || Math.round(stride) < 1) {
      throw new WorldPackageError('terrain.renderResolution 必须是 resolution 的正整数倍');
    }
    const renderCells = terrainSize / renderResolution;
    if (Math.abs(renderCells - Math.round(renderCells)) > 1e-9) {
      throw new WorldPackageError('terrain.size / terrain.renderResolution 必须是整数');
    }
  }
  const terrain: TerrainPackage =
    renderResolution === undefined
      ? { size: terrainSize, resolution, samplesPerSide, heights }
      : { size: terrainSize, resolution, samplesPerSide, heights, renderResolution };

  const bounds = expectBox3(raw.bounds, 'bounds');
  const playableSize = expectPositive(raw.playableSize, 'playableSize');
  const chunkSize = expectPositive(raw.chunkSize, 'chunkSize');
  if (!isRecord(raw.chunkGrid)) throw new WorldPackageError('chunkGrid 必须是对象');
  const minX = expectFiniteNumber(raw.chunkGrid.minX, 'chunkGrid.minX');
  const minZ = expectFiniteNumber(raw.chunkGrid.minZ, 'chunkGrid.minZ');
  const countX = expectPositive(raw.chunkGrid.countX, 'chunkGrid.countX');
  const countZ = expectPositive(raw.chunkGrid.countZ, 'chunkGrid.countZ');
  if (!Number.isInteger(minX) || !Number.isInteger(minZ)) {
    throw new WorldPackageError('chunkGrid.minX/minZ 必须是整数');
  }
  if (!Number.isInteger(countX) || !Number.isInteger(countZ)) {
    throw new WorldPackageError('chunkGrid.countX/countZ 必须是整数');
  }
  const chunkGrid: ChunkGrid = { minX, minZ, countX, countZ };

  if (!Array.isArray(raw.prefabs)) throw new WorldPackageError('prefabs 必须是数组');
  const prefabs = raw.prefabs.map((prefab, i) => parsePrefab(prefab, `prefabs[${i}]`));
  const prefabIds = new Set<string>();
  for (const prefab of prefabs) {
    if (prefabIds.has(prefab.id)) {
      throw new WorldPackageError(`prefabs 中存在重复 id: ${prefab.id}`);
    }
    prefabIds.add(prefab.id);
  }

  const expectedChunkCount = countX * countZ;
  if (!Array.isArray(raw.chunks)) throw new WorldPackageError('chunks 必须是数组');
  if (raw.chunks.length !== expectedChunkCount) {
    throw new WorldPackageError(
      `chunks 数量 ${raw.chunks.length} 与 chunkGrid 期望 ${expectedChunkCount} 不一致`,
    );
  }
  const chunkCoords = new Set<string>();
  const chunks: ChunkDef[] = raw.chunks.map((chunkRaw, index) => {
    const path = `chunks[${index}]`;
    if (!isRecord(chunkRaw)) throw new WorldPackageError(`${path} 必须是对象`);
    const id = expectString(chunkRaw.id, `${path}.id`);
    if (!Array.isArray(chunkRaw.coord) || chunkRaw.coord.length !== 2) {
      throw new WorldPackageError(`${path}.coord 必须是 [cx, cz]`);
    }
    const cx = expectFiniteNumber(chunkRaw.coord[0], `${path}.coord[0]`);
    const cz = expectFiniteNumber(chunkRaw.coord[1], `${path}.coord[1]`);
    if (!Number.isInteger(cx) || !Number.isInteger(cz)) {
      throw new WorldPackageError(`${path}.coord 必须是整数`);
    }
    if (cx < minX || cx >= minX + countX || cz < minZ || cz >= minZ + countZ) {
      throw new WorldPackageError(`${path}.coord [${cx}, ${cz}] 超出 chunkGrid 范围`);
    }
    const key = `${cx}_${cz}`;
    if (chunkCoords.has(key)) throw new WorldPackageError(`重复的 chunk 坐标: ${key}`);
    chunkCoords.add(key);
    const origin = expectVec3(chunkRaw.origin, `${path}.origin`);
    const size = expectPositive(chunkRaw.size, `${path}.size`);
    if (Math.abs(size - chunkSize) > 1e-9) {
      throw new WorldPackageError(`${path}.size=${size} 与 chunkSize=${chunkSize} 不一致`);
    }
    if (!Array.isArray(chunkRaw.instances)) {
      throw new WorldPackageError(`${path}.instances 必须是数组`);
    }
    const instances: ChunkInstance[] = chunkRaw.instances.map((instRaw, j) => {
      const instPath = `${path}.instances[${j}]`;
      if (!isRecord(instRaw)) throw new WorldPackageError(`${instPath} 必须是对象`);
      const yawDeg =
        instRaw.yawDeg === undefined
          ? undefined
          : expectFiniteNumber(instRaw.yawDeg, `${instPath}.yawDeg`);
      const inst: ChunkInstance =
        yawDeg === undefined
          ? {
              id: expectString(instRaw.id, `${instPath}.id`),
              prefabId: expectString(instRaw.prefabId, `${instPath}.prefabId`),
              position: expectVec3(instRaw.position, `${instPath}.position`),
              bounds: expectBox3(instRaw.bounds, `${instPath}.bounds`),
            }
          : {
              id: expectString(instRaw.id, `${instPath}.id`),
              prefabId: expectString(instRaw.prefabId, `${instPath}.prefabId`),
              position: expectVec3(instRaw.position, `${instPath}.position`),
              yawDeg,
              bounds: expectBox3(instRaw.bounds, `${instPath}.bounds`),
            };
      if (!prefabIds.has(inst.prefabId)) {
        throw new WorldPackageError(`${instPath}.prefabId 未在 prefabs 中定义: ${inst.prefabId}`);
      }
      return inst;
    });
    return { id, coord: [cx, cz], origin, size, instances };
  });

  const controlPointsRaw = raw.controlPoints ?? [];
  if (!Array.isArray(controlPointsRaw)) throw new WorldPackageError('controlPoints 必须是数组');
  const controlPoints: ControlPointDef[] = controlPointsRaw.map((cpRaw, i) => {
    const path = `controlPoints[${i}]`;
    if (!isRecord(cpRaw)) throw new WorldPackageError(`${path} 必须是对象`);
    let initialOwner: TeamOwner | undefined;
    if (cpRaw.initialOwner !== undefined) {
      if (
        cpRaw.initialOwner !== 'blue' &&
        cpRaw.initialOwner !== 'red' &&
        cpRaw.initialOwner !== 'neutral'
      ) {
        throw new WorldPackageError(`${path}.initialOwner 必须是 blue/red/neutral`);
      }
      initialOwner = cpRaw.initialOwner;
    }
    const cp: ControlPointDef = {
      id: expectString(cpRaw.id, `${path}.id`),
      name: expectString(cpRaw.name, `${path}.name`),
      position: expectVec3(cpRaw.position, `${path}.position`),
      radius: expectPositive(cpRaw.radius, `${path}.radius`),
    };
    if (initialOwner !== undefined) cp.initialOwner = initialOwner;
    return cp;
  });

  const spawnZonesRaw = raw.spawnZones ?? [];
  if (!Array.isArray(spawnZonesRaw)) throw new WorldPackageError('spawnZones 必须是数组');
  const spawnZones: SpawnZoneDef[] = spawnZonesRaw.map((zoneRaw, i) => {
    const path = `spawnZones[${i}]`;
    if (!isRecord(zoneRaw)) throw new WorldPackageError(`${path} 必须是对象`);
    if (zoneRaw.team !== 'blue' && zoneRaw.team !== 'red') {
      throw new WorldPackageError(`${path}.team 必须是 blue 或 red`);
    }
    if (!Array.isArray(zoneRaw.points)) {
      throw new WorldPackageError(`${path}.points 必须是数组`);
    }
    return {
      id: expectString(zoneRaw.id, `${path}.id`),
      team: zoneRaw.team,
      min: expectVec3(zoneRaw.min, `${path}.min`),
      max: expectVec3(zoneRaw.max, `${path}.max`),
      points: zoneRaw.points.map((p, j) => expectVec3(p, `${path}.points[${j}]`)),
    };
  });

  const vehicleSpawnsRaw = raw.vehicleSpawns ?? [];
  if (!Array.isArray(vehicleSpawnsRaw)) {
    throw new WorldPackageError('vehicleSpawns 必须是数组');
  }
  const vehicleSpawns: VehicleSpawnDef[] = vehicleSpawnsRaw.map((vRaw, i) => {
    const path = `vehicleSpawns[${i}]`;
    if (!isRecord(vRaw)) throw new WorldPackageError(`${path} 必须是对象`);
    if (vRaw.team !== 'blue' && vRaw.team !== 'red') {
      throw new WorldPackageError(`${path}.team 必须是 blue 或 red`);
    }
    const vehicle: VehicleSpawnDef = {
      id: expectString(vRaw.id, `${path}.id`),
      team: vRaw.team,
      vehicle: expectString(vRaw.vehicle, `${path}.vehicle`),
      position: expectVec3(vRaw.position, `${path}.position`),
    };
    if (vRaw.yawDeg !== undefined) {
      vehicle.yawDeg = expectFiniteNumber(vRaw.yawDeg, `${path}.yawDeg`);
    }
    if (vRaw.cooldownSeconds !== undefined) {
      const cooldown = expectFiniteNumber(vRaw.cooldownSeconds, `${path}.cooldownSeconds`);
      if (cooldown < 0) {
        throw new WorldPackageError(`${path}.cooldownSeconds 不能为负数`);
      }
      vehicle.cooldownSeconds = cooldown;
    }
    return vehicle;
  });

  return {
    formatVersion: 1,
    mapId,
    sourceHash,
    contentHash,
    terrain,
    bounds,
    playableSize,
    chunkSize,
    chunkGrid,
    chunks,
    prefabs,
    controlPoints,
    spawnZones,
    vehicleSpawns,
  };
}

/** 高度场行主序采样（越界钳制到边缘）。 */
export function sampleHeight(terrain: TerrainPackage, x: number, z: number): number {
  const half = terrain.size / 2;
  const fx = Math.min(
    Math.max((x + half) / terrain.resolution, 0),
    terrain.samplesPerSide - 1,
  );
  const fz = Math.min(
    Math.max((z + half) / terrain.resolution, 0),
    terrain.samplesPerSide - 1,
  );
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(x0 + 1, terrain.samplesPerSide - 1);
  const z1 = Math.min(z0 + 1, terrain.samplesPerSide - 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const h = (ix: number, iz: number) => terrain.heights[iz * terrain.samplesPerSide + ix] ?? 0;
  const top = h(x0, z0) * (1 - tx) + h(x1, z0) * tx;
  const bottom = h(x0, z1) * (1 - tx) + h(x1, z1) * tx;
  return top * (1 - tz) + bottom * tz;
}
