import defaultRenderPackage from '../../../shared/maps/training-400m/baked/render.json';
import {
  validateWorldPackage,
  WorldPackageError,
  type RenderPackage,
} from './world-package';

export const DEFAULT_WORLD_ID = 'training-400m';

/** 校验并加载一份渲染包（接受已解析 JSON）。 */
export function loadWorldPackage(raw: unknown): RenderPackage {
  return validateWorldPackage(raw);
}

/** 旧 400m 训练图烘焙包（构建期打包进客户端，作为默认静态世界）。 */
export function loadDefaultWorldPackage(): RenderPackage {
  return validateWorldPackage(defaultRenderPackage);
}

/** 从 URL 拉取并校验渲染包（供后续多地图按需加载使用）。 */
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
 */
export async function verifyWorldPackageHash(
  pkg: RenderPackage,
): Promise<HashCheckResult | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const ordered: RenderPackage = { ...pkg, contentHash: '' };
  const compact = JSON.stringify(ordered);
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(compact));
  const actual = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return { valid: actual === pkg.contentHash, expected: pkg.contentHash, actual };
}
