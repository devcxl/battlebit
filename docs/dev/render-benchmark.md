# 渲染性能基座、画质档位与 256 占位基准（T12 / Issue #64）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.4、§5.1–5.3、§5.6、§9.2
- 关联 ADR：`docs/adr/2026-12-28-battlebit-client-render-rewrite.md`（ADR-6）
- 静态世界基线：`docs/dev/render-check-400m.md`（T11）
- 代码：
  - `client/src/render/interpolation.ts`：快照插值
  - `client/src/render/entities-renderer.ts`：角色/载具数据驱动 VAT `InstancedMesh` 单批渲染（T35；缺失时回退占位几何，详见 `docs/dev/model-rendering.md`）
  - `client/src/render/quality.ts`：三档画质、自动检测、覆盖、像素预算/DPR、动态分辨率、自动降档阶梯
  - `client/src/render/postprocess.ts`：轻量后处理链与 ≤2ms 预算测量接口
  - `client/src/render/first-person.ts`：第一人称相机与独立武器层
  - `client/src/render/benchmark.ts`：可复现基准场景、统计与 JSON 报告
  - `client/src/render/world-renderer.ts`：渲染器集成（保留 T11 静态世界与 10Hz React 边界）
  - `server/internal/room` / `server/internal/game`：Room 256 确定性占位实体与真实网关下行路径

## 1. 画质档位

| 档位 | 像素预算 | DPR 上限 | 阴影 | Bloom | 后处理（色调/FXAA 基线） | 粒子密度 |
| --- | --- | --- | --- | --- | --- | --- |
| low | 1,000,000 | 2 | 关 | 关 | 关（前向渲染） | 0.4 |
| medium | 1,500,000 | 2 | 开（1024 map，2 帧更新） | 关 | 开 | 0.7 |
| high | 2,300,000 | 2 | 开（2048 map，2 帧更新） | 开 | 开 | 1.0 |

- **自动检测**：`detectQualityTier(info)` 可注入检测信息（GPU renderer 字符串、`devicePixelRatio`、`hardwareConcurrency`、`deviceMemory`）。SwiftShader/llvmpipe/software → low；RTX/Radeon RX/Apple M → high；GTX/Iris/GTG 等 → medium；低内存/低核心数/高 DPR 进一步降档。浏览器检测通过 WebGL `WEBGL_debug_renderer_info` 读取 GPU 名称。
- **用户覆盖**：优先级 `URL ?quality=low|medium|high|auto` > `localStorage['battlebit.quality']` > 自动检测。调试面板提供下拉框（`data-testid="quality-select"`），命令总线支持 `quality.set`，调试 API 支持 `window.__worldDebug.setQuality()` / `getQuality()`。
- **像素预算与 DPR**：`computeRenderPixelRatio()` 取 `min(devicePixelRatio, 2, sqrt(pixelBudget / (width*height))) * dynamicScale`，保证渲染目标像素数不超过当前档位预算（`pixelBudgetUsage()` 可断言）。
- **动态分辨率**：`DynamicResolutionController` 在 `0.6–1.0` 间按窗口平均帧时间调整（默认 30 帧窗口、>20ms 降 0.05、<13ms 回升 0.05，边界钳制 0.6/1.0）。
- **自动降档顺序**（`DEGRADATION_LADDER`，超阈持续 30 帧触发一步）：
  1. `bloom`：关闭 Bloom
  2. `shadowQuality`：阴影降级（map 尺寸减半、更新间隔翻倍）
  3. `particles`：粒子密度减半
  4. `resolution`：分辨率比例上限降至 0.8（并立即压低动态分辨率）
  5. `shadowsOff`：完全关闭阴影
- 档位切换会重置降档等级与动态分辨率；`AutoQualityController` 与 `effectiveRenderSettings` 均为纯逻辑，可在测试中完整触发全部阶梯。

## 2. 角色/载具实例化渲染（T12 占位 → T35 数据驱动 VAT）

> T35 起 `EntitiesRenderer` 默认按 `shared/models/registry.json` + 烘焙产物加载 `synthetic_character` / `synthetic_vehicle` JSON 模型，角色 16 顶点/12 三角形、载具 8 顶点/6 三角形，使用 VAT 顶点着色器骨骼动画；模型缺失/损坏时自动回退下方 T12 程序化占位。完整管线、VAT 布局与 benchmark 详见 `docs/dev/model-rendering.md`。

- `EntitiesRenderer` 使用两个 `InstancedMesh`：
  - 角色批次容量 512，单批渲染全部角色（数据驱动模型 + VAT 材质；缺失时回退低多边形人形占位 48 三角形）。位置/朝向由实例矩阵写入，队伍颜色由 `instanceColor` 写入（蓝 `#3b82f6` / 红 `#ef4444`）；实例属性 `aAnimState` / `aTimeOffset` 驱动 VAT 动画状态（idle/run）与时间偏移。
  - 载具批次容量 128，单批渲染载具（数据驱动载具模型 + VAT；缺失时回退低多边形盒体占位 48 三角形）。
- 256 实体场景（240 角色 + 16 载具）：实体 **2 draw calls / 2,976 三角形**；与 training-400m 世界合计 28 draw calls / 83,228 三角形（预算 400 / 600k）。
- 占位协议约定：`EntityState.anim & 0x80`（`ENTITY_ANIM_VEHICLE`）标记载具，其余为角色；`anim & 0x7f` 低 7 位可用于动画状态（0=idle/自动，1=run；移动实体自动切 run）。
- 本地玩家在第一人称模式下从第三人称实例批次中隐藏。

## 3. 快照插值

- `SnapshotInterpolator` 消费 `GameSession` 解码后的完整合并快照（关键帧或 delta 合并结果；`GameSession.onSnapshot()` / `getLatestSnapshot()`）。
- 默认参数：`tickRate=60`、`interpolationDelayMs=100`、`maxExtrapolationMs=250`、`maxHistory=16`、`maxGapTicks=24`。
- 行为：
  - 按服务器 tick 在两个快照间线性插值位置/速度/pitch，yaw 走最短弧（处理 ±π 环绕）。
  - 渲染 tick 超过最新快照时用最新速度做有界外推（最多 250ms），并尝试外推 yaw；无历史时保持。
  - 快照间隔 > `maxGapTicks` 时保持旧状态而非长距离插值；旧 tick/乱序快照忽略；同 tick 覆盖。
  - AOI 进入：新实体直接以新快照状态出现；AOI 离开：新快照中不存在的实体立即移除。
- 测试覆盖：位置/朝向/角度环绕插值、外推边界、丢包/间隔、AOI 进入离开、多快照顺序、256 实体快照对。

## 4. 第一人称相机与独立武器层

- `computeFirstPersonCameraPose` / `applyFirstPersonPose`：脚底位置 + 眼高 `1.62m`，俯仰钳制 `±89°`，遵循协议 yaw 约定（yaw=0 朝 -Z，正 yaw 朝 -X）。
- 本地位姿来自 `GameSession.getLocalPose()`（预测+平滑后的本地位置/朝向/开镜状态），无会话时可用调试 API `setLocalPose()` 注入。
- `WeaponLayer`：独立 `Scene` + 独立 `PerspectiveCamera(near=0.01, far=10)`；T35 起武器几何/材质默认来自 JSON 模型（`shared/models` 烘焙的 `weapon` 槽位，缺失时回退程序化枪模）；主场景渲染后 `clearDepth()` 再渲染武器层，武器网格永不加入世界场景，避免穿墙/被世界几何裁剪。ADS 开镜改变 FOV（×0.7）与枪模位置。
- 切换入口：调试面板「第一人称 / 武器层」按钮（`data-testid="first-person-toggle"`）、命令 `camera.setFirstPerson`、调试 API `setFirstPerson()` / `isWeaponLayerIsolated()`。退出第一人称恢复 T11 轨道相机。

## 5. 基准模式与统计接口

### 5.1 启动方式

- URL 参数：`?benchmark=1&quality=high|medium|low|auto&entities=256&duration=2&warmupMs=500&vehicles=16`
  - `duration` 单位秒（或 `durationMs` 毫秒），`warmupMs` 预热剔除时长，`entities` 总占位实体数，`vehicles` 默认 `floor(entities/16)`。
- 调试面板按钮「运行 256 占位基准」（`data-testid="benchmark-run"`）。
- 调试 API：`window.__worldDebug.runBenchmark({entities:256,quality:'high',durationMs:2000})`、`getBenchmarkReport()`、`exportBenchmarkJson()`；完成后报告同时写入 `window.__renderBenchmark` / `window.__renderBenchmarkJson`。
- 可复现场景：`BenchmarkScenario` 按 `elapsedMs + seed` 确定性生成 16×16 网格附近的圆形轨迹（256 实体默认 = 240 角色 + 16 载具）；不依赖真实时间/丢包/网络。

### 5.2 报告内容与预算断言

JSON 报告包含：配置（entities/characters/vehicles/quality/duration/warmup/seed）、帧时间 `p50/p95/p99/mean/min/max/fps`、`targetFps` 与 `fpsMet`（high/medium 60、low 30）、渲染指标（draw calls / 可见三角形 / 后处理 p50/p95/max / 批次）、预算判定、环境信息（GPU renderer、viewport、DPR、pixelRatio、resolutionScale、降档等级）。

- 预算：`evaluateRenderBudget()` 严格断言 **draw calls <400**、**可见三角形 <600k**、**后处理 ≤2ms**；`computeFrameStats(world, camera, gpu, extras)` 已把实体 draw calls/三角形与后处理耗时合并进帧统计与 `withinBudget`。
- 后处理测量接口：`PostProcessPass.render()` 返回单帧耗时、`getMeasurement()` 输出 p50/p95/max 与预算判断；`measurePostProcess()` / `evaluatePostProcessBudget()` 支持注入时钟。后处理异常自动回退前向渲染并标记 `fallback=true`。

### 5.3 本地实测结果（SwiftShader 软件渲染）

> T12 基线数据（占位几何）。T35 数据驱动 VAT 模型接入后的实测数据（draw calls 28、三角形 83,228、shader 0 错误）见 `docs/dev/model-rendering.md` §6.2。

环境：无独立 GPU 的本地 headless Chromium，`/usr/bin/chromium`，启动参数 `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`；GPU 字符串 `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`；viewport 640×360，DPR=1；256 占位实体（240 角色 + 16 载具）。**软件渲染帧率不代表 RTX 3060 / GTX 1050 / 核显硬件目标。**

| 档位 | 实测帧数 | fps | p50 (ms) | p95 (ms) | p99 (ms) | draw calls | 三角形 | 后处理 p50/p95 (ms) | 预算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| high | 37 | 15.9 | 43.9 | 138.0 | 491.4 | 28 | 92,540 | 1.2 / 4.0 | draw/tri 达标；后处理 p95 未达标 |
| medium | 40 | 17.2 | 42.9 | 107.6 | 490.4 | 28 | 92,540 | 1.2 / 2.2 | draw/tri 达标；后处理 p95 未达标 |
| low | 27 | 13.3 | 73.4 | 136.7 | 251.6 | 28 | 92,540 | —（后处理关闭） | 达标 |

未达标项与说明：
- 本机为软件渲染（SwiftShader），三档帧率均远低于硬件目标（RTX 3060 high ≥60、GTX 1050 medium ≥60、核显 low ≥30fps），需在真实 GPU 机器复测并归档。
- high/medium 后处理 p95 在 SwiftShader 下超过 2ms（p50 约 1.2ms）；真实 GPU 上需复测确认 ≤2ms，否则需降级/简化后处理 pass。
- 场景为 100% 静态世界 + 256 占位实体，未包含破坏/粒子系统完整负载。

复现命令：

```bash
cd /data/Projects/battlebit-worktrees/t12-quality
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4173
# 另开终端用 Playwright/CDP 打开（headless Chromium + SwiftShader）：
# http://127.0.0.1:4173/?benchmark=1&quality=high&entities=256&duration=2&warmupMs=500
# 等待 window.__renderBenchmark 出现后读取 JSON。
```

## 6. 真实 Room → 网关 → 客户端 256 占位路径

- `room.Config.Placeholders`（房间侧）与 `game.Config.Placeholders` / 环境变量 `GAME_PLACEHOLDERS=256`：在 Room 中创建最多 1024 个确定性非会话占位实体（占用稳定槽位，参数化跟随蓝方出生点附近并保持在该监听者 AOI 128m 内），每个 tick 按确定性圆形轨迹运动，参与 AOI/关键帧/delta 快照，不接受输入、不发送 `AuthorityState`。
- 256 占位关键帧约 7.4KB，默认 4KiB 可靠帧上限不足；当 `Placeholders > 0` 时网关自动把 `MaxReliableMessage` 提升到至少 `128 + 32*placeholders`（留出 delta 余量）字节，普通模式仍保持 4096B 默认限制。
- 客户端 `GameSession.onSnapshot()` 提供解码/合并后的完整快照，经 `WorldRenderer.attachSession()` 推入 `SnapshotInterpolator`，下一帧更新 `EntitiesRenderer` 实例矩阵。
- 验证：
  - `server/internal/room/placeholders_test.go`：256 占位确定性运动/摘要一致、AOI 内全部实体进入快照、占位不接受输入/不被 Leave 移除。
  - `server/internal/game/placeholders_test.go`：真实 gateway（WebSocket 会话）从真实 Room 收到 >4096B 的 256+自身关键帧，发送 `SnapshotAck` 后继续收到 delta，占位实体位置发生变化。
  - `client/src/render/interpolation.test.ts` / `entities-renderer.test.ts`：256 实体快照插值与单批实例化渲染。
- 未验证项：浏览器端到端自动连接真实 gateway（需要真实 JWT/API 栈）未纳入 CI；当前由 Go 网关真实会话测试 + 客户端协议/插值/渲染逻辑测试分别覆盖，手动联调可按 `GAME_PLACEHOLDERS=256` 启动 game 服务后登录加入房间观察。

## 7. 测试与 CI

- 新增 vitest：`quality.test.ts`（档位/检测/覆盖/像素预算/DPR/动态分辨率边界/降档阶梯全部触发）、`interpolation.test.ts`（插值/丢包外推/间隔保持/AOI/多快照/256 实体）、`entities-renderer.test.ts`（256 角色单批/载具批次/颜色/容量/隐藏本地）、`first-person.test.ts`（相机眼高/俯仰/朝向/武器独立层与 clearDepth/ADS + T35 数据驱动武器模型/回退）、`postprocess.test.ts`（≤2ms 边界/注入时钟/回退/统计）、`benchmark.test.ts`（参数解析/分位数/预算/场景复现/报告/未达标标记）；T35 新增 `models.test.ts`（JSON 校验/烘焙/VAT CPU 采样/替换 fixture/fallback）、`vat-renderer.test.ts`（VAT 单批/实例动画属性/256 预算/回退/替换模型）。
- 新增 Go 测试：Room 256 占位与真实网关 256 占位关键帧/delta 路径。
- CI 校验命令：

```bash
npm run typecheck
npm test -- run
npm run build
cd server && go test ./... && go build ./...
```

## 8. M4 完整压力场景基准（T41：2km 新图 ∪ 256 模型实体 ∪ 破坏/废墟/碎块）

- 日期：2026-12-29
- 工具：`client/scripts/render-benchmark.mjs`（Playwright + headless Chromium 159 + SwiftShader 软件渲染；1280×720；DPR=1）
- 场景：`entities=256`（240 角色覆盖 5 兵种 + 16 载具覆盖 3 类型 + 240 第三人称武器覆盖 47 武器层）；加破坏压力：每张图先触发 80 个可破坏部件 `PartDestroyed` 事件（碎块池峰值 256/256，2km `spawned=345`、峰值后动画 1.4s 结束）+ 坍塌事件生成废墟盒（2km 8 个废墟盒、400m 1 个废墟盒），破坏渲染统计并入帧 draw calls/三角形。
- 原始汇总：`docs/dev/m4-render-benchmark.json`（12 组：2km/400m × high/medium/low × center/overview）
- 复核命令：

```bash
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4174
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/render-benchmark.mjs \
  --base http://127.0.0.1:4174 --out /tmp/render-benchmark.json \
  --maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview \
  --entities 256 --duration 4000 --warmup 500
```

### 8.1 实测结果（SwiftShader 软件渲染，帧率不代表硬件目标）

| 地图 | 档位 | 机位 | 帧数 | fps | p50/p95/p99 (ms) | draw calls max | 三角形 max | 后处理 p50/p95 (ms) | 预算（draw/tri/post） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| saltline-2km | high | center | 31 | 6.80 | 129.7 / 250.4 / 630.8 | 199 | 263,124 | 6.4 / 11.4 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | high | overview | 21 | 4.61 | 192.9 / 382.6 / 663.1 | 399 | 575,956 | 8.4 / 14.0 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | medium | center | 35 | 8.35 | 118.5 / 165.7 / 244.8 | 199 | 263,124 | 6.0 / 12.3 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | medium | overview | 22 | 4.87 | 185.8 / 342.1 / 528.2 | 399 | 575,956 | 7.4 / 16.8 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | low | center | 18 | 3.92 | 229.9 / 897.4 / 897.4 | 199 | 263,124 | —（关闭） | ✅ 达标 |
| saltline-2km | low | overview | 11 | 2.42 | 389.6 / 1136.8 / 1136.8 | 399 | 575,956 | —（关闭） | ✅ 达标 |
| training-400m | high | center | 33 | 7.97 | 121.2 / 150.5 / 263.6 | 70 | 102,352 | 4.1 / 10.4 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | high | overview | 34 | 8.32 | 120.8 / 131.7 / 132.9 | 78 | 126,016 | 4.4 / 9.7 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | medium | center | 37 | 8.76 | 110.2 / 239.9 / 254.5 | 70 | 102,352 | 4.1 / 9.0 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | medium | overview | 37 | 8.97 | 111.7 / 124.7 / 126.6 | 78 | 126,016 | 3.9 / 7.6 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | low | center | 26 | 6.19 | 163.7 / 170.5 / 253.5 | 70 | 102,352 | —（关闭） | ✅ 达标 |
| training-400m | low | overview | 29 | 6.86 | 148.3 / 157.4 / 246.1 | 78 | 126,016 | —（关闭） | ✅ 达标 |

全部 12 组：页面错误 0、5 兵种/3 载具/47 武器模型层齐全且 `fallback=false`、`errors=[]`；2km 场景 draw calls max 399（<400）、可见三角形 max 575,956（<600k），训练图 max 78 / 126,016。overview 为全图鸟瞰调试机位（256 个地形 chunk 全可见），游戏内 center/据点机位余量更大。

### 8.2 结论与未验证项

- **渲染预算**：两图三档的 draw calls <400、可见三角形 <600k 全部达标（含 256 实体 + 破坏/废墟压力）；low 档关闭后处理后预算全过。high/medium 后处理 p95 在 SwiftShader 软件光栅化下为 7.6–16.8ms，超过 ≤2ms 目标（p50 3.9–8.4ms），为软件渲染限制，需真实 GPU 复测；`low` 后处理关闭不计入。
- **帧率目标（未验证）**：本机无独立 GPU/核显直通，SwiftShader 帧率（2km high center 6.8fps、overview 4.6fps）不能代表 RTX 3060 high ≥60 / GTX 1050 medium ≥60 / 核显 low ≥30 的硬件目标；需在对应真机用同一 `render-benchmark.mjs` 命令复测并归档。
- **粒子压力**：基准复用破坏碎块池（峰值 256 active、无运行时对象分配），未包含持续粒子发射器（火焰/烟雾等独立系统尚未作为常驻场景负载）；破坏动画 1.4s 生命周期内峰值覆盖，4s 统计末尾已回收为 0。
- 同一 2km overview 场景下 256 实体 + 世界 draw calls 达到 399/400、三角形 575,956/600k，已接近预算上限；后续新增模型批次/特效需优先合并或分层剔除。

## 9. #165 运行时/对象池/画质降级与压力基准预算断言

- 新增运行时策略、画质降级提示、粒子压力池与基准预算断言见 `docs/dev/runtime-performance.md`。
- 复现/断言：`client/scripts/render-benchmark.mjs`（默认 `--assert 1`，256 实体 + 破坏 + 512 粒子压力）、`client/scripts/render-budget-check.mjs`、`docs/dev/runtime-performance/render-benchmark.json`、`render-budget-assertion.json`、`soak.json`。
- SwiftShader 下计数/稳定性/对象池断言必须通过；真机 GPU 帧率与后处理 ≤2ms 在报告中标注 `environment-skipped`（阈值未放宽，真机复测待 #166）。
