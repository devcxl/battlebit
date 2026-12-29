import type { CommandBus } from '../state/command-bus';
import type { WorldUiState } from '../render/world-renderer';
import { AVAILABLE_MAPS, buildWorldHref } from '../render/map-registry';
import { DebugOverlayControls } from './DebugOverlayControls';
import { ModelPreviewPanel } from './ModelPreviewPanel';

export interface WorldDebugPanelProps {
  world: WorldUiState;
  bus: CommandBus;
  onWeaponChange: (weaponId: string) => void;
  onClassChange: (classId: string) => void;
}

/**
 * 世界调试模块（仅 ?debug=1 或 F3 显式开启）：渲染统计、地图切换、调试图层、
 * 相机机位、画质档位/动态降级、第一人称/基准与模型预览。
 * 由 App 在调试可见且世界就绪时条件渲染，避免大厅默认订阅 10Hz 统计。
 */
export function WorldDebugPanel({
  world,
  bus,
  onWeaponChange,
  onClassChange,
}: WorldDebugPanelProps) {
  return (
    <aside className="debug-overlay" data-testid="world-debug">
      <h2>世界渲染统计</h2>
      <p className="debug-note">调试模式：UI 订阅节流 10Hz</p>
      {world.stats ? (
        <dl>
          <dt>Draw calls</dt>
          <dd data-testid="stat-draw-calls">
            {world.stats.drawCalls} / {world.stats.budget.maxDrawCalls}
          </dd>
          <dt>三角形</dt>
          <dd data-testid="stat-triangles">
            {world.stats.triangles} / {world.stats.budget.maxTriangles}
          </dd>
          <dt>Chunk</dt>
          <dd data-testid="stat-chunks">
            {world.stats.chunks.visible} / {world.stats.chunks.total}
          </dd>
          <dt>网格</dt>
          <dd data-testid="stat-meshes">
            {world.stats.meshes.visible} / {world.stats.meshes.total}
          </dd>
          <dt>网格分类</dt>
          <dd data-testid="stat-mesh-kinds">
            terrain {world.stats.meshes.terrain} · static {world.stats.meshes.static} ·
            destructible {world.stats.meshes.destructible} · instanced{' '}
            {world.stats.meshes.instanced}
          </dd>
          <dt>实例</dt>
          <dd data-testid="stat-instances">
            {world.stats.instances.visible} / {world.stats.instances.total}（
            {world.stats.instances.instancedMeshes} 个 InstancedMesh）
          </dd>
          <dt>实体</dt>
          <dd data-testid="stat-entities">
            角色 {world.stats.entities.characters} · 载具 {world.stats.entities.vehicles} ·{' '}
            {world.stats.entities.drawCalls} draws
          </dd>
          <dt>后处理</dt>
          <dd data-testid="stat-postprocess">
            {world.stats.postProcess
              ? `${world.stats.postProcess.ms.toFixed(2)} ms / ${world.stats.postProcess.budgetMs} ms`
              : '未启用'}
          </dd>
          <dt>GPU</dt>
          <dd data-testid="stat-gpu">
            {world.stats.gpu
              ? `${world.stats.gpu.calls} calls · ${world.stats.gpu.triangles} tris`
              : '—'}
          </dd>
          <dt>材质</dt>
          <dd data-testid="stat-materials">{world.stats.materials.join(', ')}</dd>
          <dt>预算</dt>
          <dd data-testid="stat-budget">
            {world.stats.budget.withinBudget ? '达标' : '超预算'}
          </dd>
          {world.destruction && (
            <>
              <dt>破坏</dt>
              <dd data-testid="stat-destruction">
                完好 {world.destruction.intact} · 受损 {world.destruction.damaged} · 被毁{' '}
                {world.destruction.destroyed} · 废墟部件 {world.destruction.rubbleParts} · 废墟盒{' '}
                {world.destruction.rubbleBoxes} · 坍塌 {world.destruction.collapsedInstances} ·
                碎块 {world.destruction.debris.active}/{world.destruction.debris.capacity}
                （复用 {world.destruction.debris.reused}）
              </dd>
            </>
          )}
        </dl>
      ) : (
        <p className="muted" data-testid="stats-pending">
          构建场景…
        </p>
      )}

      <div className="map-links" aria-label="地图选择" data-testid="map-links">
        {AVAILABLE_MAPS.map((map) => (
          <a
            key={map.id}
            className={map.id === world.mapId ? 'preset active' : 'preset'}
            data-testid={`map-link-${map.id}`}
            href={buildWorldHref(map.id, Boolean(world.debug?.enabled))}
          >
            {map.id === world.mapId ? `当前：${map.id}` : map.label}
          </a>
        ))}
      </div>

      <DebugOverlayControls debug={world.debug} bus={bus} />

      <div className="presets" aria-label="相机机位">
        {world.presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={preset.id === world.presetId ? 'preset active' : 'preset'}
            data-testid={`preset-${preset.id}`}
            onClick={() => bus.execute('camera.setPreset', preset.id)}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="quality-panel" data-testid="quality-panel">
        <h3>画质</h3>
        <label>
          档位
          <select
            data-testid="quality-select"
            value={world.quality?.preference ?? 'auto'}
            onChange={(e) => bus.execute('quality.set', e.target.value)}
          >
            <option value="auto">自动（检测：{world.quality?.detectedTier ?? '—'}）</option>
            <option value="low">低（1M 像素）</option>
            <option value="medium">中（1.5M 像素）</option>
            <option value="high">高（2.3M 像素）</option>
          </select>
        </label>
        {world.quality && (
          <p className="hint" data-testid="quality-status">
            当前 {world.quality.tier} · 分辨率 {world.quality.resolutionScale.toFixed(2)} ·
            降档 {world.quality.degradationLevel}/5
          </p>
        )}
        <button
          type="button"
          className="btn secondary"
          data-testid="first-person-toggle"
          onClick={() => bus.execute('camera.setFirstPerson', !world.firstPerson)}
        >
          {world.firstPerson ? '退出第一人称' : '第一人称 / 武器层'}
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="benchmark-run"
          onClick={() => bus.execute('benchmark.run')}
        >
          运行渲染基准
        </button>
        <ModelPreviewPanel onWeaponChange={onWeaponChange} onClassChange={onClassChange} />
        {world.benchmark && (
          <p className="hint" data-testid="benchmark-result">
            基准：{world.benchmark.frameTime.fps.toFixed(1)} fps（目标 {world.benchmark.targetFps}）·
            {world.benchmark.render.drawCalls.max} draws · {world.benchmark.render.triangles.max} tris ·
            后处理 {world.benchmark.render.postProcess.p95Ms.toFixed(2)} ms ·
            {world.benchmark.withinBudget ? '预算达标' : '预算超限'}
          </p>
        )}
      </div>
    </aside>
  );
}
