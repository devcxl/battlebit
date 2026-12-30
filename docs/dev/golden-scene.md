# Golden Scene：CC0 场景材质/天空/道具与金路径战场氛围（#200）

关联：wayfinder 地图 #195、任务 #200、研究票 #196（`docs/dev/research/golden-assets.md`）、Golden Gameplay #198（`docs/dev/golden-gameplay.md`）、Golden UI #197、Golden FP/Audio #199。  
> **#205 后续更新**：场景打磨（出生朝向修复、建筑顶点色/程序化细节、旗帜/标线/雾/曝光/散件增量与 high/medium/low 验证）见 [golden-scene-polish.md](golden-scene-polish.md)。当前权威数字：道具实例 `barrier=34, crate=60, rock=30, shrub=48, ammo_box=30, fort_wall=4`（#200 为 30/44/18/26/22/4）；golden 基准 `draw max 210 / tris max 559,132`（#200 为 203/367,966；分支 rebase 到最新 main 后角色模型升级抬高可见三角）；golden 地图已由 #205 更新为 203 prefab / 新哈希（见 golden-gameplay.md 顶部与 golden-scene-polish.md §3）。下文 #200 的资产清单/实现说明仍适用，布局数量/基准数字以 #205 文档为准。

本票仅改 `client/src/render/**`（golden 专用层 + golden 地形/道路/合批 UV/统计挂钩）、`client/src/assets/scene/**` + `client/src/assets/licenses/**`、`tools/scene-import/build-golden-scene-assets.py`、`client/e2e/golden-gameplay.spec.ts`（1 处死亡位置兜底，见 §6）与 `docs/dev/golden-scene*`；**未改** `client/src/ui/**` 组件/CSS、第一人称枪/音频、服务端规则/Bot/协议、地图 `source.json`/烘焙包/哈希。旧地图 `training-400m`/`saltline-2km` 的视觉与哈希未变。

## 1. 结论

- **CC0 材质/天空/光照**：Poly Haven CC0 2K PBR 贴图（asphalt_02 / grass_ground / brown_mud_03 / concrete_wall_004）离线压为 512px WebP，通过地形 splat（草地/泥地，`aSurf` 顶点属性 + `onBeforeCompile`）、世界尺度 UV 混凝土墙面（3.2m tile 盒投影）与沥青路面 UV 接入 `golden-frontline`；HDRI `qwantani_afternoon_puresky_1k.hdr` 经 `HDRLoader` + `PMREMGenerator` 提供环境 IBL 与天空背景。
- **CC0 道具/掩体/植被**：6 个 Poly Haven 模型（路障、军用木箱、弹药箱、岩石、灌木、模块化堡垒墙段）经顶点聚类减面 + 256/512px WebP PBR 贴图，全部用 `InstancedMesh` 一次性按确定性布局放置（`golden:barrier:30`、`crate:44`、`fort_wall:4`、`ammo_box:22`、`shrub:26`、`rock:18`）；路障/木箱/堡垒墙对齐现有 prefab 碰撞盒，弹药箱放木箱碰撞盒边缘，岩石/灌木/旗帜/烟柱明确为纯装饰（不参与碰撞）。
- **战场氛围**：中央 A 点 4 座掩体外侧贴合堡垒墙；三个据点旗帜（A 信号青、B 蓝、C 红，带轻微布料波动）；外围废墟 3 处远景烟柱；HDRI 天空/IBL、既有雾/ACES/阴影与 #150 统一；#199 第一人称枪色调保持协调。全部 New Asset 走独立 `GoldenSceneOverlay` 懒加载（`requestIdleCallback`，失败静默降级，不阻塞首屏/进入 Match）。
- **预算/回归**：golden 256 实体+破坏/粒子压力基准 `draw max 203/<400`、`tris max 367,966/<600k`（low：200 / 329,742），`ok=true`；旧 400m/2km 回归 `draw max 81`、`tris max 252,786`；静态包体 `dist 14.20 MiB ≤ 15 MiB`、entry 444.5 KiB gzip、entry+map/model 872.7 KiB gzip、首屏 0 WAV 不回归。
- **真实浏览器金路径**：独立 Compose 栈 `bb-g200`（`GAME_ROOM_PRESET=golden`）真实走完 登录→快速加入→出生第一人称→接触战→真实左键开火→击杀→占 A→死亡/重生→票尽结算（2:25–3:18 实测），页面/控制台/请求错误 0、无失败请求；7 个 UI/手感 E2E、6 个音频 E2E、playable E2E 全部通过。

## 2. 资产清单 / 许可 / SHA-256 / 体积

全部 **Poly Haven CC0-1.0**（原始 2K/1K 源文件来自 `/tmp/opencode/asset-scout/`，不入库、不随产物分发）。落库路径：`client/src/assets/scene/{textures,env,models}`；完整逐文件 SHA-256、来源页面、作者、下载日期、原文件 SHA 与本地改动见 `client/src/assets/licenses/ASSET_MANIFEST.json`（`golden_scene_*` 12 条）与 `NOTICE.md`；离线转换脚本 `tools/scene-import/build-golden-scene-assets.py`（Pillow+numpy，仅离线工具）。

| 运行时资产 | 作者 / 来源 | 许可 | 本地改动 | 运行时体积 / 主文件 SHA-256 |
| --- | --- | --- | --- | --- |
| `textures/asphalt_02/{diffuse,normal,arm}.webp` | Rob Tuytel / polyhaven.com/a/asphalt_02 | CC0-1.0 | 2K JPG → 512px WebP（q62/q60） | 123,650 B；diffuse `cfd49b2d0605…` |
| `textures/grass_ground/{…}.webp` | Charlotte Baglioni / polyhaven.com/a/grass_ground | CC0-1.0 | 同上 | 64,534 B；diffuse `779fc6605184…` |
| `textures/brown_mud_03/{…}.webp` | Rob Tuytel / polyhaven.com/a/brown_mud_03 | CC0-1.0 | 同上 | 146,416 B；diffuse `406192c9c51a…` |
| `textures/concrete_wall_004/{…}.webp` | Dario Barresi + Charlotte Baglioni / polyhaven.com/a/concrete_wall_004 | CC0-1.0 | 同上 | 25,892 B；diffuse `914f994e25f9…` |
| `env/qwantani_afternoon_puresky_1k.hdr` | Greg Zaal + Jarod Guest / polyhaven.com/a/qwantani_afternoon_puresky | CC0-1.0 | 原样复制（1024×512 RGBE，≤1024 规范） | 1,086,770 B；`fe51588d9957afe0fc24b24433df8bebff507be9b6630211d6f618e15f3921a9` |
| `models/barrier.glb` + `tex/concrete_road_barrier_*` | Amal Kumar / polyhaven.com/a/concrete_road_barrier | CC0-1.0 | 60,928 → **545 tris**（275 verts），256px WebP | 74,608 B；glb `0b88505a15a8…` |
| `models/crate.glb` + `tex/old_military_crate_*` | Jack Mavar / polyhaven.com/a/old_military_crate | CC0-1.0 | 单箱变体 a；10,476 → **432 tris** | 66,306 B；glb `aedf5320dc41…` |
| `models/ammo_box.glb` + `tex/ammo_box_*` | DanKit / polyhaven.com/a/ammo_box | CC0-1.0 | 4,382 → **452 tris**；256px WebP | 24,118 B；glb `33f9c249c9d1…` |
| `models/rock.glb` + `tex/rock_07_*` | Jenelle van Heerden / polyhaven.com/a/rock_07 | CC0-1.0 | 14,844 → **404 tris** | 28,122 B；glb `50c5a9940020…` |
| `models/shrub.glb` + `tex/shrub_03_*` | Rico Cilliers / polyhaven.com/a/shrub_03 | CC0-1.0 | 4 丛合并；8,287 → **808 tris** | 50,206 B；glb `e162c03fc3a6…` |
| `models/fort_wall.glb` + `tex/modular_fort_01_{wall,trim}_*` | Rico Cilliers / polyhaven.com/a/modular_fort_01 | CC0-1.0 | `wall_thin_straight_02` 墙段；2,376 → **966 tris**，2 材质 | 91,668 B；glb `54287dfd7d81…` |

合计运行时场景资产 **1,782,290 B（1.70 MiB）**（含 HDRI 1.04 MiB；12 张地面/墙贴图 360 KB；6 个 GLB + 21 张道具 WebP 约 347 KB）。原始资产、`old_military_crate` 的变体 b、fort 其余 21 个模块均未入库。

## 3. 实现方式

### 3.1 懒加载与降级（`client/src/render/golden-scene.ts`）

- `GoldenSceneOverlay` 仅在 `pkg.mapId === 'golden-frontline'` 且 URL 未带 `?goldenScene=0` 时创建；`WorldRenderer` 构造完成后经 `requestIdleCallback(timeout=1200ms)` 启动 `load()`，不阻塞地图加载/首屏/进入 Match。
- 贴图/HDRI/GLB 分别 `Promise.allSettled` 异步加载；任何失败只记录在 `getGoldenSceneInfo().errors` 并保留原程序化场景（地形保留旧顶点色调色板与细节贴图、天空穹顶保持可见、无实例化道具仍显示旗帜/烟柱），不抛出、不产生 console error。
- **低/软件画质档（`tier==='low'`，SwiftShader 自动降档）**：保留 CC0 草地/沥青/混凝土 diffuse 贴图与路障/木箱/堡垒墙实例，跳过 HDRI IBL/天空（保持 #150 程序化天空）、地形泥地 splat/法线/粗糙度贴图及岩石/灌木/弹药箱散件，避免软件光栅化帧率进一步下降；中/高档加载完整 HDRI PMREM/IBL + 天空背景、草地/泥地 splat、全部 6 类道具（`getGoldenSceneInfo()` 暴露 `hdri`/`environmentIbl`/`texturesLoaded`/`modelsLoaded`/`propCounts`）。
- GLB 贴图引用外部 `tex/*.webp` URI，由 `LoadingManager.setURLModifier` 映射到 Vite 指纹 URL（同源 https）；**不使用内嵌 bufferView/blob**（Caddy CSP `connect-src 'self' https: wss: ws:` 会拦截 three `ImageBitmapLoader` 的 blob fetch，真栈实测规避）。

### 3.2 地形 / 道路 / 墙面材质

- `terrain-style.ts`：`golden-frontline` 仍写入原调色板顶点色（供 overlay 禁用/资源失败时回退旧观感）+ 额外 `aSurf`（mud/pad/rock 混合权重，0 草地 → 1 泥地）。
- `golden-scene.ts`：贴图加载成功后地形 `MeshStandardMaterial` 使用 grass diffuse（UV 重复 3× = 4m tile）+ `onBeforeCompile` 采样 grass/mud 双贴图按 `aSurf` 混合（草地偏绿、泥地暖褐校正）；关闭 `vertexColors` 避免旧调色板叠乘；中/高档叠加 normalMap/roughnessMap。
- `chunk-builder.ts`：`golden-frontline` 盒体合并网格按世界坐标盒投影重算 UV（3.2m tile），使 `concrete_wall_004` 在不同尺寸 prefab 上平铺一致；旧图路径不变。
- `scene-dressing.ts`：道路几何增加世界 UV（4m tile），材质命名 `environment:road-material`；`golden-scene.ts` 在 golden 上把 `asphalt_02` diffuse/normal/roughness 接入道路材质并关闭旧道路顶点色。

### 3.3 道具布置（`computeGoldenSceneLayout`，确定性、纯函数）

| 类型 | 数量（实例） | 放置/碰撞语义 |
| --- | --- | --- |
| `barrier` 混凝土路障 | 30 | 与 `barrier-4x1.2x1` prefab 同位姿，模型缩放贴合 4×1.2×1m 碰撞盒 |
| `crate` 军用木箱 | 44（每个 crate prefab 2 箱） | 箱体位于 3×1.5×3m prefab 碰撞盒内，带 ±6°/±10° 偏转 |
| `fort_wall` 模块化堡垒墙 | 4 | 贴合中央 A 四座 `bunker-10x3.5x8` 外侧（东西面）齐平，不侵入通道；装饰性，碰撞仍由 bunker 盒承担 |
| `ammo_box` 弹药箱 | 22 | 每个 crate 碰撞盒边缘 1 个（盒内边缘）；装饰性不新增碰撞 |
| `shrub` 灌木 | 26 | 确定性散布：避开出生区外扩 12m、中央走廊 `|z|<16 && |x|<72`、据点核心 72% 半径、距其他 prefab 中心 11m；纯装饰 |
| `rock` 岩石 | 18 | 同上规则；纯装饰 |
| 据点旗帜 | 3（A/B/C） | 据点中心旗杆 7.4m + 2.3×1.25m 队色布旗（A 信号青 `0x6fe0cf`、B 蓝、C 红），顶点波动；纯装饰 |
| 远景烟柱 | 3 | 外围废墟 (-152,54)/(152,54)/(0,-132) 半透明 Sprite；纯装饰 |

未改 `shared/maps/golden-frontline/source.json` 或生成器；出生距离（A 39.6–45m）、Bot/占点/票数/碰撞与 #198 完全一致。

### 3.4 性能统计

`golden-scene.ts#getRenderStats()` 返回可见实例化道具/旗帜/烟柱的 draw（16）与三角形（~72–77k）；`world-renderer.ts` 把它作为 `goldenScene` 注入 `computeFrameStats`（`stats.ts`），基准报告统计包含新场景，非仅 world 合批部分。

## 4. 预算与基准（本机 headless Chromium + SwiftShader，1280×720）

命令（`client/scripts/render-benchmark.mjs`，256 实体 + 破坏/粒子压力）：

```bash
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4183
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/render-benchmark.mjs \
  --base http://127.0.0.1:4183 --out docs/dev/golden-scene/render-benchmark.json \
  --maps golden-frontline --qualities high,medium,low --presets center,overview \
  --entities 256 --duration 15000 --warmup 2500
node client/scripts/render-budget-check.mjs docs/dev/golden-scene/render-benchmark.json \
  --out docs/dev/golden-scene/render-budget-summary.json
```

| 档位 | 机位 | draw calls max | 可见三角形 max | 软件 fps | 后处理 p95 (ms) | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| high | center | 147 | 293,542 | 1.72 | 10.9（软件） | counts ✅ / 后处理环境跳过 |
| high | overview | **203** | **367,966** | 2.02 | 8.9（软件） | counts ✅ / 后处理环境跳过 |
| medium | center | 147 | 293,542 | 1.90 | 12.0（软件） | counts ✅ |
| medium | overview | **203** | **367,966** | 1.90 | 682.9（软件峰值） | counts ✅ |
| low | center | 144 | 255,318 | 3.01 | —（关闭） | ✅ withinBudget |
| low | overview | 200 | 329,742 | 2.72 | —（关闭） | ✅ withinBudget |

- `render-budget-check`：`ok=true reports=6 environmentSkipped=6 maxDraw=203/<400 maxTris=367,966/<600k`；全部组 page error / model error / fallback 均为 0（原始报告 `render-benchmark.json`，摘要 `render-budget-summary.json`）。
- 旧图回归（同脚本 `--maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview --duration 4000 --warmup 1000`，临时报告）：`ok=true reports=12 maxDraw=81/<400 maxTris=252,786/<600k`，与 #150/#165 基线一致。
- 静态包体（`npm run perf:budget`）：dist **14894057 B（14.20 MiB）≤15 MiB**；entry **444.5 KiB gzip** ≤1.5 MiB；entry+默认地图/模型 **872.7 KiB gzip** ≤1.5 MiB；最大非语音 JS 743.8 KiB ≤1 MiB；无原始 15MB render/collision JSON。新增资产仅 golden 地图按需请求（首屏不请求任何 WebP/GLB/HDRI/HDR/WAV）。
- `npm run perf:render:check`（默认 `docs/dev/runtime-performance/render-benchmark.json`）：`ok=true reports=12 maxDraw=81/<400 maxTris=252,786/<600k`，硬件项 `environment-skipped=12`。

## 5. 真实浏览器证据（独立 Compose 栈 `bb-g200`）

- 栈：`docker compose -p bb-g200 --env-file /tmp/opencode/bb-g200.conf up -d --build`，端口 HTTP 18098 / HTTPS 18488 / WT UDP 14498，`GAME_ROOM_PRESET=golden`、`GAME_TRAINING_ROOM=1`、`GAME_MAX_SESSIONS_PER_ACCOUNT=64`（env 由 `/tmp/opencode/bbplay.conf` 复制修改、权限 600，未提交/未输出密钥；**已 down -v 清理**）。未触碰共享 `battlebit` 栈。
- 浏览器：`/usr/bin/chromium` headless + ANGLE SwiftShader，1280×720；真实 UI 登录/快速加入/键鼠，E2E 证据见 `docs/dev/golden-scene/golden-path/`。

### 5.1 金路径 E2E（`e2e/golden-gameplay.spec.ts`，最终构建）

| 步骤 | 实测结果 | 证据 |
| --- | --- | --- |
| 加入 | `joinElapsedMs=5.7s`，`room-10`、`map=golden-frontline`、`mode=golden`、`players=1/bots=15/maxPlayers=16`，第一人称 true，出生距 A **39.57m** | `01-lobby.jpg`、`02-spawn-first-person.jpg` |
| 15s 内接触战 | 入场 **0.98s** 观测到点进度/近距离敌人 | `03-contact-engagement.jpg` |
| 真实输入 | `KeyW` 1.2s 位移 1.80m；真实左键 30→27 发 | `golden-browser-evidence.json` `realInput` |
| 击杀 / 占点 | 38.7s 击杀（kills 1）；41.5s 占 A（captures 1） | `04-kill-feedback.jpg`、`05-capture-point.jpg` |
| 死亡/重生/结算 | 死亡→重生位移 **36.57m**/生命 100；196s 自然票尽结算（3:18，红胜，kills 1/deaths 3/score 350/captures 1，`golden-frontline / golden`） | `06-death-respawn-panel.jpg`、`06b-respawn-ready.jpg`、`07-respawned.jpg`、`08-match-settlement.jpg` |
| 错误 | pageerror 0、console error 0、失败请求 0 | 证据 JSON `errors=[]`/`failedRequests=[]` |

- 另一次通过运行（2.7m）：A 占点 12.9s、击杀 46.9s、重生位移 15.1m、2:25 结算（kills 2/deaths 3/captures 1），同样 0 错误。
- E2E 中的 `02-spawn-first-person.jpg` 为 SwiftShader 自动 low 档（见 §3.1）：显示 CC0 草地/沥青/混凝土贴图与路障/木箱/堡垒墙；完整 HDRI+IBL+泥地 splat+岩石/灌木/弹药箱证据见 §5.2 high 档截图。

### 5.2 场景高画质截图与对照（`?quality=high`，同一栈/同一机位）

| 文件 | 内容 |
| --- | --- |
| `hq-spawn-first-person-hud.jpg` / `hq-spawn-first-person-clean.jpg` | 真实登录→快速加入 golden 的第一人称出生视野（high 档）；混凝土墙、草地、沥青路、路障/木箱/堡垒墙清晰可见 |
| `hq-approach-clean.jpg` | 第一人称向前接近后的建筑材质/地面近景 |
| `after-blue-spawn.jpg` / `after-center.jpg` / `after-overview.jpg` | golden 全场景（完整 HDRI + IBL + splat + 6 类道具 + 旗帜/烟柱） |
| `before-blue-spawn.jpg` / `before-center.jpg` / `before-overview.jpg` | 同机位 `?goldenScene=0` 对照（原 #198 程序化场景：单色地面/白盒建筑/无道具） |
| `scene-evidence.json` | 各机位 renderer calls/tris、`getGoldenSceneInfo()`（`hdri: loaded`、`environmentIbl: true`、12 贴图 / 6 模型 / 0 错误）、errors/failedRequests 均 0 |
| `golden-path/`（10 张 JPEG + JSON） | 金路径 E2E 完整证据（见 §5.1） |

对照可见：单色平涂地面 → 草地/泥地/道路真实材质与据点压实土过渡；方盒白墙 → 世界尺度混凝土纹理、堡垒墙、路障/木箱/弹药箱/岩石/灌木、据点旗帜与远景烟柱；程序化天空 → HDRI 天空/IBL（high 档）。

### 5.3 其它 E2E（同栈，分预设）

| 套件 | 预设 | 结果 |
| --- | --- | --- |
| `e2e/ui-hud.spec.ts`、`e2e/ui-lobby.spec.ts`、`e2e/feel-a.spec.ts`、`e2e/feel-b.spec.ts` | `GAME_ROOM_PRESET=conquest-256`（避免 golden 2 分钟近距离 Bot 在 UI/手感用例期间击倒玩家） | **7 passed**（3.0m） |
| `e2e/audio.spec.ts`（`E2E_AUDIO_URL=http://127.0.0.1:4183` 预览构建） | — | **6 passed**（54.1s） |
| `test:e2e:playable`（`e2e/playable.spec.ts`） | `GAME_ROOM_PRESET=debug-400m` + `GAME_MATCH_DURATION_SECONDS=100` 短结算测试栈 | **1 passed**（1.9m） |

> 说明：首次在 golden 预设下跑 ui-hud/feel-b 失败是玩家在 2 分钟紧凑战斗中被 Bot 击倒/击杀导致 `medical-hud` 出现、准星缺失、切枪超时（非 UI/像素回归）；换回非战斗测试预设后全绿。

## 6. 测试与验证记录

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **122 files / 685 tests 通过**（新增 `golden-scene.test.ts` 7 用例：布局确定性/碰撞对齐/散布避让、golden 地形 `aSurf`/世界 UV/旧图不变、清单形态、材质与实例化成功路径、全资产失败降级、low 档降级、道路 UV 兼容） |
| `npm run build` | 通过（39 sidecars 4001.3 KiB） |
| `npm run perf:budget` | 5/5 PASS（见 §4） |
| `npm run perf:render:check` | `ok=true`（默认基准 12 reports，硬件项环境跳过） |
| `cd server && go test ./... && go build ./...` | 全部包通过 / 构建通过 |
| `go run ./cmd/map-tool verify --source ../shared/maps/{golden-frontline,training-400m,saltline-2km}/source.json` | 三图均 verified，哈希与 #198/旧图基线一致 |
| 基准 `render-budget-check`（golden 新图） | `ok=true failures=0`（maxDraw 203 / maxTris 367,966） |
| E2E | golden-gameplay 1 passed；ui-hud/ui-lobby/feel-a/feel-b 7 passed；audio 6 passed；playable 1 passed |

代码注释补充：`client/e2e/golden-gameplay.spec.ts` 修复一处测试自身竞态——若战斗段结束时玩家已处于死亡状态，`deathPos` 未初始化导致 `respawnedDistance` 为 null；现初始化为 `deathState0.displayedPos`，不改变断言语义与产品逻辑。

## 7. 未验证项 / 已知限制

1. **真机 GPU 帧率与后处理 p95 ≤2ms**：本机无独立 GPU，全部为 headless Chromium + SwiftShader 软件渲染；high/medium 后处理 p95 与 fps 为软件值（报告已标 environment-skipped），需在 RTX 3060/核显真机复测。SwiftShader 下 high/medium fps ~1.7–2.0，低档可玩性由自动降档 + low 档精简策略保证（E2E 通过）。
2. **主观观感/听感**：截图可确认材质/道具/天光提升，但 HDRI PMREM 反射与草地/泥地混合的主观“成品感”、布料/烟柱动画、真机高刷手感仍需用户本机试玩签收；草地颜色在 shader 内做了偏绿校正（源 grass_ground 偏枯黄），已记入本地改动。
3. **low 档与 high 档观感差异**：low/软件档按 §3.1 跳过 HDRI/IBL、泥地 splat、法线/粗糙度贴图与岩石/灌木/弹药箱；这是为守住 SwiftShader 帧率与 E2E 稳定性的有意降级，真机 GPU 默认 high/medium 不受影响。
4. **资产范围**：`modular_fort_01` 仅用 1 个墙段（`wall_thin_straight_02`），其余 21 个模块未入库；`old_military_crate` 仅用变体 a；岩石/灌木/烟柱/旗帜为纯装饰不参与碰撞（路障/木箱/堡垒墙已对齐现有碰撞盒）。纹理用 512px WebP q60–62（离线压体积），近景极近距离仍可见分辨率限制；未引入 KTX2/Basis。
5. **未跑项**：多真人同房配合/对抗、256 人 30 分钟长稳、真实 GPU 上 256 实体 10 分钟 soak、其它预设专项 E2E（loadout/squad/vehicles/medical 等）未在本次逐项重跑；沿用既有测试与 #197/#198 结论。
6. **布局未改**：golden-frontline 地图源/烘焙/哈希、Bot 规则、占点/票数、出生距离均未变；不涉及载具或新据点。
