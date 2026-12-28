import {
  validateWorldPackage,
  WorldPackageError,
  type RenderPackage,
} from './world-package';
import { fetchGzipJson, fetchTerrainHeights } from './compact-data';

export const DEFAULT_WORLD_ID = 'training-400m';

export interface WorldLoadProgressOptions {
  signal?: AbortSignal;
  /** 0..1 progress for map asset loading/decoding. */
  onProgress?: (fraction: number, label: string) => void;
}

/** 校验并加载一份渲染包（接受已解析 JSON）。 */
export function loadWorldPackage(raw: unknown): RenderPackage {
  return validateWorldPackage(raw);
}

/**
 * 从构建期生成的紧凑资产加载渲染包：render.meta.json + terrain.bin.gz。
 * 高度场以 BBT1 int16 行差分二进制存储，解压由浏览器 DecompressionStream
 * 完成，避免 15MB JSON 进入 JS chunk 或长时间同步 JSON.parse。
 */
export async function fetchCompactWorldPackage(
  baseUrl: string,
  options: WorldLoadProgressOptions = {},
): Promise<RenderPackage> {
  options.onProgress?.(0, '加载地图元数据');
  const metaPromise = fetchGzipJson(`${baseUrl}/render.meta.json`, { signal: options.signal });
  const terrainPromise = fetchTerrainHeights(`${baseUrl}/terrain.bin.gz`, {
    signal: options.signal,
    onProgress: (fraction) => options.onProgress?.(0.1 + fraction * 0.78, '加载地形数据'),
  });
  const [rawMeta, heights] = await Promise.all([metaPromise, terrainPromise]);
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    throw new WorldPackageError('渲染包元数据必须是对象');
  }
  const meta = rawMeta as Record<string, unknown>;
  const terrain = meta.terrain;
  if (!terrain || typeof terrain !== 'object' || Array.isArray(terrain)) {
    throw new WorldPackageError('渲染包元数据缺少 terrain');
  }
  options.onProgress?.(0.9, '校验地图数据');
  const pkg = validateWorldPackage({
    ...meta,
    terrain: { ...(terrain as Record<string, unknown>), heights },
  });
  options.onProgress?.(1, '地图就绪');
  return pkg;
}

/** 从 URL 拉取并校验完整 JSON 渲染包（供外部/自定义地图服务使用）。 */
export async function fetchWorldPackage(url: string, signal?: AbortSignal): Promise<RenderPackage> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new WorldPackageError(`加载渲染包失败: ${url} (HTTP ${response.status})`);
  }
  const raw: unknown = await response.json();
  return validateWorldPackage(raw);
}

export interface HashCheckResult {
  valid: boolean;
  expected: string;
  actual: string;
}

/**
 * 校验 contentHash：清空 contentHash 后对紧凑 JSON 求 SHA-256。
 * 与 T3 Go 烘焙工具的定义一致（固定字段顺序的 JSON.stringify）。
 * 浏览器无 WebCrypto 或非安全上下文时返回 null（哈希校验为可选兜底）。
 * 注意：紧凑二进制高度场按 1mm 量化重建，原烘焙包的长小数浮点噪声可能
 * 改变 JS JSON.stringify 文本；sourceHash/contentHash 仍原样保留在元数据中，
 * 烘焙源文件与服务器哈希门禁不受影响。
 */
export async function verifyWorldPackageHash(
  pkg: RenderPackage,
): Promise<HashCheckResult | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const heights = Array.isArray(pkg.terrain.heights)
    ? pkg.terrain.heights
    : Array.from(pkg.terrain.heights);
  const ordered: RenderPackage = {
    ...pkg,
    terrain: { ...pkg.terrain, heights },
    contentHash: '',
  };
  const compact = JSON.stringify(ordered);
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(compact));
  const actual = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return { valid: actual === pkg.contentHash, expected: pkg.contentHash, actual };
}
