import rawBakedBundle from '../../../shared/models/baked/models.baked.json';
import { createModelCatalog, type ModelCatalog } from './catalog';

let cachedCatalog: ModelCatalog | null = null;

/** Load the build-time baked model bundle imported through the JSON manifest pipeline. */
export function getDefaultModelCatalog(): ModelCatalog {
  if (!cachedCatalog) {
    cachedCatalog = createModelCatalog(rawBakedBundle);
  }
  return cachedCatalog;
}

/** Test helper: clear the module cache after replacing fixtures in tests. */
export function resetDefaultModelCatalogForTests(): void {
  cachedCatalog = null;
}
