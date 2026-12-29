# 2km 新图与调试叠加层渲染视觉检查清单（T33 / Issue #85）

验收范围：客户端通过 `?map=saltline-2km` 加载并渲染 `shared/maps/saltline-2km/baked/render.json`（2048m 地形 / 1536m 可玩区 / 5 据点 / 两端出生区 / 8 载具点），旧 `training-400m` 调试图继续可用，开发模式调试叠加层可开关并显示碰撞盒/高度场/据点/出生区/载具点。

入口与操作：
- 新图：`http://127.0.0.1:4173/?map=saltline-2km`；默认入口为旧 400m 图；右侧面板提供地图切换链接。
- 调试叠加层：`?debug=1`（可加 `&layers=collision,heightfield,controlPoints,spawnZones,vehicleSpawns|all`），或页面按 `F3`，或右侧「调试叠加层」面板开关 / 单层按钮；控制台 `window.__worldDebug` 提供 `getStats/getDebug/setDebugEnabled/setDebugLayer/toggleDebugLayer/getDebugRenderInfo/getPresets/setPreset`。
- 自动化验证：`npm run typecheck && npm test -- run && npm run build`，并用 `npm run preview --workspace client -- --host 127.0.0.1 --port 4173` 启动后通过 Chromium + Playwright 检查统计/截图（截图属于临时验证产物，不入库）。

## 自动化与统计断言（`npm test -- run` 已覆盖）

- [x] 数据加载与校验：`world-loader.test.ts` / `map-registry.test.ts` 校验 `saltline-2km` 渲染包（2048m / 1536m 可玩区 / 1025×1025 高度场 / renderResolution 4 / 256 个 128m chunk / 5 据点含初始归属 / 2 出生区 / 8 载具点含冷却 / 新 prefab 定义）与可选字段非法值报错、`?map` 与 `?debug` 解析。
- [x] Chunk 与预算：`chunk-builder.test.ts` 构建 256 个逻辑 128m chunk；大图地形按 4×4 chunk 合并为 16 个 512m tile 并生成 3 档 LOD（LOD0 每 tile 32,768 三角形、角块裁剪 [-1024,-512]），静态/可破坏跨 chunk 按材质全局合批、纯静态重复 prefab 全局实例化；全图鸟瞰 23 draw calls / 36,920 三角形，远低于 400 / 600k 预算；旧 400m 保留按 chunk 地形与合批（26 draws / 80,252 三角形）。
- [x] 调试叠加层：`debug-overlay.test.ts` 验证碰撞盒还原（400m 21 盒/5 可破坏；2km 261 盒/202 可破坏）、高度场网格、据点/出生区/载具点数据映射与各层开关；`DebugOverlayControls.test.tsx` 验证 UI 按钮经 CommandBus 发送 `debug.toggle` / `debug.toggleLayer` 并显示计数。
- [x] 服务端：`internal/mapbake` 固定哈希门禁与内容完整性、`internal/mapcollision` 2km 碰撞查询/射线/据点/出生区/载具点、`internal/game` 400m 32 人调试房与 `conquest-256` 256 人房配置。

## 关键机位与要素检查清单（实际浏览器验证）

固定机位由 `buildCameraPresets()` 按渲染包生成（`window.__worldDebug.getPresets()`）：

| 机位 / 检查项 | 操作 | 期望看到 | 实测结果 |
| --- | --- | --- | --- |
| 新图全图鸟瞰 `overview` | `?map=saltline-2km` 默认机位 | 2048m 地形完整覆盖、据点/聚落分布、道路与远山/天空、无缺块/空洞；预算内 | 通过：23 draw calls / 36,920 三角形 / 256/256 逻辑 chunk（16 地形 tile LOD2），预算余量充足（Screenshot 核对，见 `docs/dev/visual-a/`） |
| 高空俯视 `overview-top` | 点击「高空俯视」 | 16×16 共 256 个 128m chunk 拼合完整 | 通过：地形 16 tile LOD2 拼合完整 / 23 draw calls 量级 / 256 逻辑 chunk |
| 地图中心 `center` | 点击「地图中心」 | 中心地形、道路交叉与远处聚落/远山可见，高度起伏正常 | 通过：17 draw calls / 98,360 三角形 / 104 可见 chunk（Screenshot 核对） |
| 红方出生区 `red-spawn` | 点击「红方出生区」 | 东侧镜像出生区与聚落 | 通过：21 draw calls / 81,976 三角形 / 169 可见 chunk（Screenshot 核对） |
| 据点 A Harbor `cp-a` | 点击「据点 Harbor」 | 仓库/民居/掩体与树木群，初始归属蓝色 | 通过：11 draw calls / 61,496 三角形 / 33 可见 chunk |
| 据点 B Quarry `cp-b` | 点击「据点 Quarry」 | 民居/掩体/集装箱与树林 | 通过：15 draw calls / 51,256 三角形 / 68 可见 chunk |
| 据点 C Crossroads `cp-c` | 点击「据点 Crossroads」 | 仓库/民居/瞭望塔/掩体/集装箱与道路交叉 | 通过：15 draw calls / 88,120 三角形 / 64 可见 chunk（Screenshot 核对） |
| 据点 D Ridge `cp-d` | 点击「据点 Ridge」 | 民居/瞭望塔/掩体 | 通过：12 draw calls / 69,688 三角形 / 42 可见 chunk |
| 据点 E Airfield `cp-e` | 点击「据点 Airfield」 | 两座仓库/两座瞭望塔/掩体，初始归属红色 | 通过：11 draw calls / 61,496 三角形 / 38 可见 chunk（Screenshot 核对） |
| 调试叠加层总开关 | `?debug=1` / F3 / UI 按钮 | 显示/隐藏全部图层；关闭后独立渲染统计归零且主渲染统计不变 | 通过：叠加层独立渲染统计不并入主渲染；关闭后 debugRender=null，主统计不变 |
| 碰撞盒图层 | UI「碰撞盒」或 `layers=collision` | 261 个静态盒体（202 可破坏橙色、其余青色），覆盖基地/据点 prefab | 通过：计数 261/202，Screenshot 核对 |
| 高度场图层 | UI「高度场」或 `layers=heightfield` | 4,900 段高度网格线贴合地形起伏 | 通过：计数 4,900，Screenshot 核对 |
| 据点图层 | UI「据点」或 `layers=controlPoints` | 5 个据点圆圈（半径 65–80m）与中心立杆，A 蓝 / E 红 / 其余黄 | 通过：计数 5，Screenshot 核对 |
| 出生区图层 | UI「出生区」 | 蓝/红两端出生区盒体与各 8 个出生点十字 | 通过：计数 2 区 / 16 点，Screenshot 核对 |
| 载具点图层 | UI「载具点」 | 8 个载具点盒体 + 朝向箭头（双端 apc/truck/helicopter） | 通过：计数 8，Screenshot 核对 |
| 旧 400m 调试图回归 | `?map=training-400m&debug=1` | 旧图仍可加载，关键机位保留，叠加层显示 21 盒（5 可破坏）/3 据点/2 出生区 | 通过：26 draw calls / 80,252 三角形 / 16 chunk；debug 21/5/5,100 线段/3/2/8/2（Screenshot 核对，见 `docs/dev/visual-a/after-training-400m-high-overview.jpg`） |
| 光照/后处理与雾 | 任意机位 | 共享半球光 + 方向光 + 跟焦阴影 + 程序化天空/远山/雾/ACES 色调映射生效；三档画质与自动降级正常，无纯黑/过曝/穿帮 | 通过（Screenshot 核对；high/medium 后处理色调映射/色彩空间修复，详见 `docs/dev/visual-style.md`） |
| 地图参数化 | `?map=training-400m` / `?map=saltline-2km` | 地形尺寸、可玩区、雾距、相机远裁剪面、机位均由渲染包派生 | 通过：400m 与 2km 共用同一渲染器与预设生成逻辑 |

## 调试统计基线（saltline-2km，构建后实测，视觉重构 A #150 后）

- 场景规模：256 个逻辑 128m chunk；地形按 4×4 chunk 合并为 16 个 tile × 3 档 LOD（鸟瞰用 LOD2 = 32,768 三角形）；静态 3 个全局合批 mesh + 可破坏 3 个全局合批 mesh + 1 个全局 InstancedMesh（瞭望塔 10 实例）；另有程序化环境层（天空 1、远山 1、外圈海面 1、云 1、道路 1、标线 1、草丛 1、岩石 1）。
- 全图鸟瞰：23 draw calls、36,920 三角形（预算 400 / 600k，余量充足）；近距据点/出生区机位 11–21 draw calls、51k–98k 三角形。
- 调试叠加层：独立场景渲染（线框不产生三角形）；不计入主渲染统计；所有调试对象不在 `BuiltWorld`/`computeFrameStats` 内。
- 旧 400m 回归：26 draw calls / 80,252 三角形（与 `render-check-400m.md` 基线一致）。
- 视觉/光照/材质/预算说明与前后对比截图见 `docs/dev/visual-style.md`、`docs/dev/visual-a/`、`docs/dev/visual-a-render-benchmark.json`。
- #152 验收复验（最新 main、真实浏览器 Compose 栈、紧凑懒加载管线、256 实体压力与旧 400m 回归）：见 `docs/dev/visual-acceptance.md` 与 `docs/dev/visual-acceptance/`。

## 验证方式

```bash
npm run typecheck
npm test -- run
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4173
# 可用 Chromium/Playwright 打开：
#   http://127.0.0.1:4173/?map=saltline-2km&debug=1
#   http://127.0.0.1:4173/?map=training-400m&debug=1
# 并在控制台核对 window.__worldDebug.getStats()/getDebug()/getDebugRenderInfo() 与截图。
```
