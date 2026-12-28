import type { BakedModel } from './types';
import {
  isPlainObject,
  validateBakedBundle,
  validateBakedModel,
} from './validate';

export interface ModelCatalog {
  get(key: string): BakedModel | null;
  has(key: string): boolean;
  keys(): string[];
  /** Load/validation failures retained for debug overlays and fallback reporting. */
  errors: string[];
}

export function createEmptyModelCatalog(errors: string[] = []): ModelCatalog {
  return {
    errors,
    get: () => null,
    has: () => false,
    keys: () => [],
  };
}

/**
 * Validate a baked model bundle into a lookup catalog. Invalid models or a
 * missing/corrupt bundle never throw: they are skipped so renderers can fall
 * back to procedural placeholders without blocking match entry.
 */
export function createModelCatalog(raw: unknown): ModelCatalog {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return createEmptyModelCatalog(['baked bundle is not an object']);
  }
  if (raw.schemaVersion !== 'battlebit.model-baked-bundle/v1') {
    return createEmptyModelCatalog([`unsupported baked bundle schemaVersion: ${String(raw.schemaVersion)}`]);
  }
  if (!isPlainObject(raw.models)) {
    return createEmptyModelCatalog(['baked bundle has no models map']);
  }
  const models = new Map<string, BakedModel>();
  try {
    // Validate the bundle envelope too so generator issues surface in diagnostics.
    validateBakedBundle(raw);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  for (const [key, value] of Object.entries(raw.models)) {
    try {
      const model = validateBakedModel(value);
      if (model.source.registryKey && model.source.registryKey !== key) {
        errors.push(`model ${key}: source.registryKey mismatch (${model.source.registryKey})`);
        continue;
      }
      models.set(key, model);
    } catch (error) {
      errors.push(`model ${key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    errors,
    get: (key: string) => models.get(key) ?? null,
    has: (key: string) => models.has(key),
    keys: () => Array.from(models.keys()).sort(),
  };
}
