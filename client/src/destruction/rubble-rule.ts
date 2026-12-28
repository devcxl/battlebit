import destructionConfigJson from '../../../shared/data/destruction.json';
import type { RubbleBoxState } from '../protocol';
import type { Vec3Tuple } from '../render/world-package';
import type { DestructionInstanceMeta } from './map-data';

export interface RubbleConfig {
  heightFraction: number;
  minHeight: number;
  maxHeight: number;
  maxFootprintExtent: number;
}

export interface DestructionClientConfig {
  collapseThreshold: number;
  minPartsForRatioCollapse: number;
  criticalPartCollapse: boolean;
  weightedRatio: boolean;
  keyframeIntervalTicks: number;
  rubble: RubbleConfig;
}

const DEFAULT_RUBBLE: RubbleConfig = {
  heightFraction: 0.3,
  minHeight: 0.6,
  maxHeight: 1.6,
  maxFootprintExtent: 12,
};

/** 读取 shared/data/destruction.json 的客户端参数（与服务端同源数据文件）。 */
export function loadDestructionClientConfig(): DestructionClientConfig {
  const raw = destructionConfigJson as Partial<{
    collapseThreshold: number;
    minPartsForRatioCollapse: number;
    criticalPartCollapse: boolean;
    weightedRatio: boolean;
    keyframeIntervalTicks: number;
    rubble: Partial<RubbleConfig>;
  }>;
  return normalizeDestructionConfig(raw);
}

export function normalizeDestructionConfig(raw: {
  collapseThreshold?: number;
  minPartsForRatioCollapse?: number;
  criticalPartCollapse?: boolean;
  weightedRatio?: boolean;
  keyframeIntervalTicks?: number;
  rubble?: Partial<RubbleConfig>;
}): DestructionClientConfig {
  const rubble = raw.rubble ?? {};
  return {
    collapseThreshold: raw.collapseThreshold ?? 0.6,
    minPartsForRatioCollapse: raw.minPartsForRatioCollapse ?? 2,
    criticalPartCollapse: raw.criticalPartCollapse ?? true,
    weightedRatio: raw.weightedRatio ?? true,
    keyframeIntervalTicks: raw.keyframeIntervalTicks ?? 300,
    rubble: {
      heightFraction: rubble.heightFraction ?? DEFAULT_RUBBLE.heightFraction,
      minHeight: rubble.minHeight ?? DEFAULT_RUBBLE.minHeight,
      maxHeight: rubble.maxHeight ?? DEFAULT_RUBBLE.maxHeight,
      maxFootprintExtent: rubble.maxFootprintExtent ?? DEFAULT_RUBBLE.maxFootprintExtent,
    },
  };
}

function cleanFloat(v: number): number {
  return v === 0 ? 0 : v;
}

/**
 * 与 server/internal/destruction.generateRubbleBoxesLocked 完全同源的简化废墟盒规则：
 * - XZ 按 maxFootprintExtent 均匀切分（z 外层、x 内层，id 递增）
 * - 高度 = clamp(fullHeight * heightFraction, minHeight, maxHeight) 且不超过原高
 * - 底边取原实例 AABB minY
 */
export function deriveRubbleBoxes(
  instance: DestructionInstanceMeta,
  config: Pick<DestructionClientConfig, 'rubble'>,
): RubbleBoxState[] {
  const min: Vec3Tuple = instance.min;
  const max: Vec3Tuple = instance.max;
  const width = max[0] - min[0];
  const depth = max[2] - min[2];
  const fullHeight = max[1] - min[1];
  if (width <= 0 || depth <= 0 || fullHeight <= 0) return [];
  const maxExtent = config.rubble.maxFootprintExtent > 0 ? config.rubble.maxFootprintExtent : 12;
  const nx = Math.max(1, Math.ceil(width / maxExtent));
  const nz = Math.max(1, Math.ceil(depth / maxExtent));
  let height = fullHeight * config.rubble.heightFraction;
  if (height < config.rubble.minHeight) height = config.rubble.minHeight;
  if (height > config.rubble.maxHeight) height = config.rubble.maxHeight;
  if (height > fullHeight) height = fullHeight;
  const cellW = width / nx;
  const cellD = depth / nz;
  const out: RubbleBoxState[] = [];
  let k = 0;
  for (let iz = 0; iz < nz; iz += 1) {
    for (let ix = 0; ix < nx; ix += 1) {
      const minX = cleanFloat(min[0] + ix * cellW);
      const maxX = cleanFloat(min[0] + (ix + 1) * cellW);
      const minZ = cleanFloat(min[2] + iz * cellD);
      const maxZ = cleanFloat(min[2] + (iz + 1) * cellD);
      out.push({
        id: `rubble/${instance.id}/${k}`,
        instanceId: instance.id,
        minX,
        minY: min[1],
        minZ,
        maxX,
        maxY: cleanFloat(min[1] + height),
        maxZ,
      });
      k += 1;
    }
  }
  return out;
}
