import trainingRenderRaw from '../../../shared/maps/training-400m/baked/render.json';
import { validateWorldPackage, type RenderPackage } from '../render/world-package';

let cachedTraining: RenderPackage | null = null;

/** Synchronous training-400m fixture for unit tests that do not exercise network loading. */
export function loadTrainingWorldPackageForTests(): RenderPackage {
  if (!cachedTraining) {
    cachedTraining = validateWorldPackage(trainingRenderRaw);
  }
  return cachedTraining;
}
