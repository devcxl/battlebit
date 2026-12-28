import { createEmptyModelCatalog, createModelCatalog, type ModelCatalog } from './catalog';
import { ClientDataError, fetchMaybeGzip } from '../render/compact-data';

let cachedCatalog: ModelCatalog | null = null;
let loadingCatalog: Promise<ModelCatalog> | null = null;

function defaultModelsUrl(): string {
  const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
    ? import.meta.env.BASE_URL
    : '/';
  return `${base.replace(/\/$/, '')}/models/models.baked.json.gz`;
}

export interface ModelCatalogLoadOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  url?: string;
}

/**
 * Synchronous accessor used by renderers as a safety net. In production App
 * awaits `loadDefaultModelCatalog()` before constructing the world renderer;
 * unit tests pre-populate the catalog through `setDefaultModelCatalogForTests`.
 */
export function getDefaultModelCatalog(): ModelCatalog {
  if (!cachedCatalog) {
    return createEmptyModelCatalog(['模型目录尚未加载']);
  }
  return cachedCatalog;
}

/**
 * Fetch the build-time bundled models (gzip JSON asset, not part of the entry
 * JS chunk) and validate it into a catalog. Failures reject so callers can
 * fall back to procedural placeholders and offer retry.
 */
export function loadDefaultModelCatalog(options: ModelCatalogLoadOptions = {}): Promise<ModelCatalog> {
  if (cachedCatalog) {
    options.onProgress?.(1);
    return Promise.resolve(cachedCatalog);
  }
  if (loadingCatalog) return loadingCatalog;
  const url = options.url ?? defaultModelsUrl();
  const pending = (async () => {
    let buffer: ArrayBuffer;
    try {
      buffer = await fetchMaybeGzip(url, {
        signal: options.signal,
        onProgress: options.onProgress,
      });
    } catch (err) {
      if (err instanceof ClientDataError) throw err;
      throw new ClientDataError(
        `加载模型数据失败: ${url} (${err instanceof Error ? err.message : String(err)})`,
      );
    }
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(buffer));
    } catch (err) {
      throw new ClientDataError(
        `解析模型数据失败: ${url} (${err instanceof Error ? err.message : String(err)})`,
      );
    }
    const catalog = createModelCatalog(raw);
    cachedCatalog = catalog;
    return catalog;
  })().catch((err) => {
    loadingCatalog = null;
    throw err;
  });
  loadingCatalog = pending;
  return pending;
}

/** Test helper: replace/preload the cached catalog. */
export function setDefaultModelCatalogForTests(catalog: ModelCatalog | null): void {
  cachedCatalog = catalog;
  loadingCatalog = null;
}

/** Test helper: clear the module cache after replacing fixtures in tests. */
export function resetDefaultModelCatalogForTests(): void {
  cachedCatalog = null;
  loadingCatalog = null;
}
