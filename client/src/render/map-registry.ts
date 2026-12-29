import {
  fetchCompactWorldPackage,
  fetchWorldPackage,
  type WorldLoadProgressOptions,
} from './world-loader';
import { fetchGzipJson } from './compact-data';
import type { RenderPackage } from './world-package';
import type { MapSourceOrder, SourceInstanceOrder } from '../destruction/map-data';

/**
 * 可加载的地图注册表。地图的尺寸、可玩边界、据点、出生区、载具点均来自
 * 烘焙渲染包（shared/maps/<id>/baked/render.json），这里只保存展示元数据
 * 与按需加载入口，避免把 2km 高度场打进首屏 bundle。
 */
export interface MapDefinition {
  id: string;
  label: string;
  description: string;
  /** 官方房间模板对应的人数上限（仅展示/调试参考，非地图几何参数）。 */
  recommendedPlayers: number;
  defaultMode: string;
  /** 是否属于官方 128v128 房间池；旧 400m 仅作调试房。 */
  official: boolean;
  load: (options?: WorldLoadProgressOptions) => Promise<RenderPackage>;
  /** 源实例顺序（用于对齐服务端破坏位图索引：source.instances × prefab.parts）。 */
  loadSourceOrder?: () => Promise<MapSourceOrder>;
}

function mapAssetBase(mapId: string): string {
  const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
    ? import.meta.env.BASE_URL
    : '/';
  return `${base.replace(/\/$/, '')}/maps/${mapId}`;
}

/** 无 ?map 时的默认渲染地图：与官方房间模板（saltline-2km）一致。 */
export const DEFAULT_MAP_ID = 'saltline-2km';

export const AVAILABLE_MAPS: MapDefinition[] = [
  {
    id: 'training-400m',
    label: '旧 400m 训练图（调试房 ≤32 人）',
    description: '旧单人版 400m 地图转换而来，用作 ≤32 人调试房与渲染回归场景。',
    recommendedPlayers: 32,
    defaultMode: 'conquest',
    official: false,
    load: (options) => loadCompactWorldPackage('training-400m', options),
    loadSourceOrder: async () => loadCompactSourceOrder('training-400m'),
  },
  {
    id: 'saltline-2km',
    label: 'Saltline 2km（128v128 / 256 人）',
    description: '2km 地形、约 1.5km 可玩区、5 个据点、两端出生区与载具点的官方新图。',
    recommendedPlayers: 256,
    defaultMode: 'conquest-256',
    official: true,
    load: (options) => loadCompactWorldPackage('saltline-2km', options),
    loadSourceOrder: async () => loadCompactSourceOrder('saltline-2km'),
  },
  {
    id: 'golden-frontline',
    label: 'Golden Frontline（紧凑快速战场 16 人）',
    description: '2 分钟金路径紧凑战场：出生即近据点、密集多层掩体、短对局快节奏。',
    recommendedPlayers: 16,
    defaultMode: 'golden',
    official: true,
    load: (options) => loadCompactWorldPackage('golden-frontline', options),
    loadSourceOrder: async () => loadCompactSourceOrder('golden-frontline'),
  },
];

const packageCache = new Map<string, Promise<RenderPackage>>();

function loadCompactWorldPackage(
  mapId: string,
  options: WorldLoadProgressOptions = {},
): Promise<RenderPackage> {
  const cached = packageCache.get(mapId);
  if (cached) {
    options.onProgress?.(1, '地图就绪');
    return cached;
  }
  const pending = fetchCompactWorldPackage(mapAssetBase(mapId), options).catch((err) => {
    packageCache.delete(mapId);
    throw err;
  });
  packageCache.set(mapId, pending);
  return pending;
}

async function loadCompactSourceOrder(mapId: string): Promise<MapSourceOrder> {
  const raw = await fetchGzipJson(`${mapAssetBase(mapId)}/source.order.json`);
  return parseSourceOrder(raw);
}

/** Test helper: clear cached compact packages (e.g. failure/retry tests). */
export function clearMapPackageCacheForTests(): void {
  packageCache.clear();
}

function parseSourceOrder(raw: unknown): MapSourceOrder {
  const obj = raw as { id?: unknown; mapId?: unknown; instances?: Array<{ id?: unknown; prefab?: unknown }> };
  const instances: SourceInstanceOrder[] = [];
  if (Array.isArray(obj.instances)) {
    for (const inst of obj.instances) {
      if (typeof inst?.id === 'string' && typeof inst?.prefab === 'string') {
        instances.push({ id: inst.id, prefab: inst.prefab });
      }
    }
  }
  return {
    mapId:
      typeof obj.mapId === 'string'
        ? obj.mapId
        : typeof obj.id === 'string'
          ? obj.id
          : '',
    instances,
  };
}

export function getMapDefinition(mapId: string): MapDefinition | undefined {
  return AVAILABLE_MAPS.find((map) => map.id === mapId);
}

/** 按地图 id 加载并校验烘焙渲染包（紧凑资产按需加载，不进入首屏 JS）。 */
export async function loadWorldPackageById(
  mapId: string,
  options?: WorldLoadProgressOptions,
): Promise<RenderPackage> {
  const def = getMapDefinition(mapId);
  if (!def) {
    throw new Error(`未知地图: ${mapId}（可选: ${AVAILABLE_MAPS.map((m) => m.id).join(', ')}）`);
  }
  return def.load(options);
}

/** 按地图 id 加载源实例顺序（对齐破坏位图索引；无则返回 null）。 */
export async function loadMapSourceOrderById(mapId: string): Promise<MapSourceOrder | null> {
  const def = getMapDefinition(mapId);
  if (!def || !def.loadSourceOrder) return null;
  return def.loadSourceOrder();
}

/** 从任意 URL 加载渲染包（供外部/后续地图服务使用）。 */
export function loadWorldPackageFromUrl(
  url: string,
  signal?: AbortSignal,
): Promise<RenderPackage> {
  return fetchWorldPackage(url, signal);
}

export interface WorldQuery {
  /** 解析后的地图 id；未指定或无法识别时回退默认地图。 */
  mapId: string;
  /** ?debug=1/true 开启调试叠加层（具体图层由 debug-overlay 解析）。 */
  debug: boolean;
  /** 原始 ?map= 参数（未指定为 null）。 */
  requestedMapId: string | null;
}

export function parseWorldQuery(search: string): WorldQuery {
  const params = new URLSearchParams(search);
  const rawMap = params.get('map');
  const requestedMapId = rawMap && rawMap.trim() !== '' ? rawMap.trim() : null;
  const mapId = requestedMapId && getMapDefinition(requestedMapId) ? requestedMapId : DEFAULT_MAP_ID;
  const debugParam = params.get('debug');
  const debug = debugParam === '1' || debugParam === 'true';
  return { mapId, debug, requestedMapId };
}

/** 构造带地图与调试参数的页面地址（供调试 UI 快速切换地图）。 */
export function buildWorldHref(mapId: string, debug = false): string {
  const params = new URLSearchParams();
  if (mapId !== DEFAULT_MAP_ID) params.set('map', mapId);
  if (debug) params.set('debug', '1');
  const qs = params.toString();
  return qs ? `/?${qs}` : '/';
}
