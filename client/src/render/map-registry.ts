import trainingSource from '../../../shared/maps/training-400m/source.json';
import { loadDefaultWorldPackage, fetchWorldPackage } from './world-loader';
import { validateWorldPackage, type RenderPackage } from './world-package';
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
  load: () => Promise<RenderPackage>;
  /** 源实例顺序（用于对齐服务端破坏位图索引：source.instances × prefab.parts）。 */
  loadSourceOrder?: () => Promise<MapSourceOrder>;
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
    load: async () => loadDefaultWorldPackage(),
    loadSourceOrder: async () => parseSourceOrder(trainingSource),
  },
  {
    id: 'saltline-2km',
    label: 'Saltline 2km（128v128 / 256 人）',
    description: '2km 地形、约 1.5km 可玩区、5 个据点、两端出生区与载具点的官方新图。',
    recommendedPlayers: 256,
    defaultMode: 'conquest-256',
    official: true,
    load: async () => {
      const mod = await import(
        '../../../shared/maps/saltline-2km/baked/render.json?raw'
      );
      return validateWorldPackage(JSON.parse(mod.default));
    },
    loadSourceOrder: async () => {
      const mod = await import('../../../shared/maps/saltline-2km/source.json?raw');
      return parseSourceOrder(JSON.parse(mod.default));
    },
  },
];

function parseSourceOrder(raw: unknown): MapSourceOrder {
  const obj = raw as { id?: unknown; instances?: Array<{ id?: unknown; prefab?: unknown }> };
  const instances: SourceInstanceOrder[] = [];
  if (Array.isArray(obj.instances)) {
    for (const inst of obj.instances) {
      if (typeof inst?.id === 'string' && typeof inst?.prefab === 'string') {
        instances.push({ id: inst.id, prefab: inst.prefab });
      }
    }
  }
  return { mapId: typeof obj.id === 'string' ? obj.id : '', instances };
}

export function getMapDefinition(mapId: string): MapDefinition | undefined {
  return AVAILABLE_MAPS.find((map) => map.id === mapId);
}

/** 按地图 id 加载并校验烘焙渲染包。 */
export async function loadWorldPackageById(mapId: string): Promise<RenderPackage> {
  const def = getMapDefinition(mapId);
  if (!def) {
    throw new Error(`未知地图: ${mapId}（可选: ${AVAILABLE_MAPS.map((m) => m.id).join(', ')}）`);
  }
  return def.load();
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
