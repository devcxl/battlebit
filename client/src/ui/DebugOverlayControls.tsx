import type { CommandBus } from '../state/command-bus';
import {
  DEBUG_LAYER_IDS,
  DEBUG_LAYER_LABELS,
  type DebugLayerId,
  type DebugOverlayViewState,
} from '../render/debug-overlay';

export interface DebugOverlayControlsProps {
  debug: DebugOverlayViewState | null;
  bus: CommandBus;
}

function layerCount(debug: DebugOverlayViewState, layer: DebugLayerId): string {
  switch (layer) {
    case 'collision':
      return `${debug.counts.collisionBoxes} 盒（可破坏 ${debug.counts.destructibleBoxes}）`;
    case 'heightfield':
      return `${debug.counts.heightfieldSegments} 线段`;
    case 'controlPoints':
      return `${debug.counts.controlPoints} 个`;
    case 'spawnZones':
      return `${debug.counts.spawnZones} 区 / ${debug.counts.spawnPoints} 点`;
    case 'vehicleSpawns':
      return `${debug.counts.vehicleSpawns} 个`;
  }
}

/** 调试叠加层开关 UI：只通过 CommandBus 发送命令，不直接触碰 Three.js。 */
export function DebugOverlayControls({ debug, bus }: DebugOverlayControlsProps) {
  if (!debug) return null;
  return (
    <section className="debug-layers" data-testid="debug-controls">
      <h3>调试叠加层</h3>
      <p className="debug-note">
        按 F3 或下方按钮切换；URL 参数 `?debug=1&layers=collision,heightfield,...` 可直接开启。
      </p>
      <button
        type="button"
        className={debug.enabled ? 'preset active' : 'preset'}
        data-testid="debug-toggle"
        aria-pressed={debug.enabled}
        onClick={() => bus.execute('debug.toggle')}
      >
        {debug.enabled ? '关闭调试叠加层' : '开启调试叠加层'}
      </button>
      <div className="debug-layer-buttons" aria-label="调试图层">
        {DEBUG_LAYER_IDS.map((layer) => (
          <button
            key={layer}
            type="button"
            className={debug.layers[layer] ? 'preset active' : 'preset'}
            data-testid={`debug-layer-${layer}`}
            aria-pressed={debug.layers[layer]}
            onClick={() => bus.execute('debug.toggleLayer', layer)}
          >
            {DEBUG_LAYER_LABELS[layer]} · {layerCount(debug, layer)}
          </button>
        ))}
      </div>
      <p className="debug-note" data-testid="debug-render-stats">
        叠加层独立渲染，不计入主渲染统计
        {debug.render
          ? `（${debug.render.calls} calls · ${debug.render.triangles} tris）`
          : debug.enabled
            ? '（等待首帧）'
            : ''}
      </p>
    </section>
  );
}
