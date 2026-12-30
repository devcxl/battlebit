# Golden Scene Polish：出生第一人称构图、建筑细节与战场氛围（#205）

关联：wayfinder 地图 #195、任务票 #205；前置 Golden Gameplay #198（`docs/dev/golden-gameplay.md`）、Golden Scene #200（`docs/dev/golden-scene.md`）、Golden FP/Audio #199、Golden UI #197。
本票修改范围：golden 地图生成器 / source / 烘焙包 / 哈希 / 测试、`client/src/render/**`、少量首次出生输入同步（`client/src/net/game-client.ts`、`server/internal/room/room_loadout.go`）、`client/e2e/golden-gameplay.spec.ts` 与文档；**未改** `client/src/ui/**` 组件/CSS、第一人称枪/音频、角色模型、服务端规则/协议、旧图 `training-400m`/`saltline-2km` 数据与哈希。

## 1. 结论

- **出生第一人称不再正对混凝土墙**：根因是客户端首包 authority 状态没有采纳服务器 `spawnYaw`，`input.yaw` 仍为 0 并在首个输入 tick 覆盖服务端朝向；同时服务端初始 `currentInput.Yaw` 为 0，会在首帧把玩家转到 -Z。现在客户端首次收到 authority 时同步 `yaw/pitch`，服务端加入时用出生朝向初始化输入缓存；真实浏览器实测出生 `predictedYaw ≈ -1.35`，落地即面向 A 点通道、A 旗杆（高于基地门横幅）与远处山体，HUD 目标显示 `目标 A（中立）· 40–45 m`。
- **打破白盒单调感**：golden 地图下 prefab 用确定性 per-instance 顶点/实例色板（`golden-tint.ts`），并叠加 4 个合并 mesh 的程序化建筑细节（坡屋顶/山墙/窗/百叶/门框/雨棚/烟囱/招牌；女儿墙/壁柱/高窗/卷帘门/卸货雨棚/排水管/天窗/空调/天线；射击孔/钢门/台阶/沙袋/屋顶设备；集装箱角柱/波纹肋/门锁杆/补丁/编号牌；瞭望塔屋顶/栏杆/沙袋/爬梯/探照灯；门架/横幅/点阵字体招牌；出生门架 `BLUE BASE` / `RED BASE`、`SECTOR A`、`DEPOT 04` 等），只增加 4 个 draw call，不改碰撞与通行视觉。
- **场景布局更新**：golden-frontline 由 178 增至 **203 个 prefab 实例 / 343 个静态碰撞盒（263 可破坏）**；仓库外移让出视野，补充出生→A 通道/侧翼掩体、出生门架/侧翼集装箱、通道树带；A 点旗杆加高到 16.5m 并带程序化旗面纹理。为保持 #198 的占点/对局节奏，未保留会令 Bot 提前抢占 A 的 mid barriers 与 A 侧第二组集装箱（见 §3 调参记录）。1024 场景 / 400 可玩 / 16 槽 / 每队 8 Bot / 5 分钟 120 票 / 出生距 A 约 40–45m 保持不变；确定性仿真 `shot=3.8s / damage=4.2s / death=11.7s / capture=51.8s(A) / settle=196.2s`（#198 基线 50.5s / 210.5s）。
- **三档画质**：high/medium 完整加载 HDRI + PMREM/IBL、PBR 贴图、地形 splat、雾/曝光/阴影与全部 6 类道具；low 保留视觉骨架（建筑轮廓与程序化细节、集装箱/木箱/路障/堡垒墙、旗帜、道路标线与程序化天空/山体；仅跳过岩石/灌木/弹药箱散件），仅跳过 HDRI/IBL、法线/粗糙度/泥地 splat 与岩石/灌木/弹药箱散件，避免软件渲染进一步降速。
- **验证**：真实独立栈 `bb-g205`（`GAME_ROOM_PRESET=golden`）重跑 golden-gameplay E2E **1 passed**（3.5m，3:16 自然结算，kills 1/deaths 3/captures 1，页面/控制台/请求错误 0），三档真实栈截图与 `scene-evidence.json` 0 错误；`npm test -- run` **122 files / 696 tests passed**，`go test ./...` / `go build ./...` / 三图 `map-tool verify` / `render-budget-check` / `perf:budget` 全部通过；旧 2km/400m 回归 `ok=true`。

## 2. 根因与修复：出生朝向

问题现象：旧版进入 golden 出生点第一人称正对近处巨型混凝土墙，HUD 目标却在背后。

根因链（两层）：

1. 客户端 `GameSession` 在收到首个 `AuthorityState` 后只更新预测器位置，没有把 `auth.yaw/pitch` 写入 `this.input`；输入控制器初始 `yaw=0`，下一输入 tick 把 0 发给服务器，覆盖服务端刚设置的出生朝向，玩家永远面向 -Z。
2. 服务端 `room_loadout.go` 创建玩家时 `currentInput` 零值（Yaw=0）；即使客户端尚未发输入，首个模拟 tick 也会按 `currentInput.Yaw` 覆盖出生姿态。`room_rules.go` 的重生路径原本已有 `p.currentInput.Yaw = yaw`，初始加入路径缺失。

修复：

- `client/src/net/game-client.ts`：首次从无 authority 到有 authority 时同步 `yaw/pitch`（仅一次，不干扰后续玩家/重生输入）。
- `server/internal/room/room_loadout.go`：加入时 `p.currentInput.Yaw = spawnYaw`、`Pitch = 0`，与重生路径一致。
- 测试：`client/src/net/game-client-input.test.ts` 新增“首次 authority 采纳 spawn yaw”单测；`server/internal/game/golden_test.go` 新增真人加入后 `auth.Yaw == atan2(x, z)` 断言。
- 说明：重生通过既有 `room_rules.go` 已同步朝向；本次未改重生协议/逻辑。

## 3. 地图布局与哈希

生成器 `tools/map-import/generate-golden-frontline.mjs` 的可视布局变化：

- `a-warehouse-nw` 移至 `(-58,-42)`、`a-warehouse-se` 移至 `(58,42)`（旋转 90°），打开出生→A 的中央视野并露出建筑立面。
- 出生→A 通道补齐分段掩体：approach barriers（x=38, z=±16）、approach crates（33,±18）、gate posts（35.5,±14）；出生侧翼集装箱（±44,±20）与木箱（±48,±15）；通道侧翼新增 8 棵 lane 树（全图共 59 棵松树）。
- **节奏调参记录**：新增 mid barriers（x=27/20, z=±11）或 A 侧第二组集装箱（25,±16）会把确定性首次占点从 ~52s 提前到 ~19s、结算提前到 ~140s（压缩 Bot 进点路径/提供过强前排掩体），也会让真实浏览器 E2E 的玩家来不及参与占点；因此不纳入最终布局。最终确定性 `capture=51.8s / settle=196.2s` 与 #198 基线（50.5s / 210.5s）接近，真实栈 E2E 3:16 自然结算。
- 修正 `flank-container-1/2` 重叠（第二只外移至 z=-87），`/tmp` 下的布局校验脚本最终 `instances 203 issues 0`。
- 三据点、出生区（`|x|∈[39,45], |z|≤12`）、A 半径 36、B/C 位置与初始归属不变；未新增车辆刷点或其他地图元素。

布局类型统计：`barrier-4x1.2x1` 34、`crate-3x1.5x3` 30、`container-6x2.6x2.5` 26、`pillar-2x3x2` 10、`bunker-10x3.5x8` 14、`warehouse-24x8x16` 7、`house-12x5x10` 13、`watchtower-4x9x4` 10、`tree-pine` 59。

重新生成并烘焙：

```bash
node tools/map-import/generate-golden-frontline.mjs
cd server && go run ./cmd/map-tool bake --source ../shared/maps/golden-frontline/source.json
```

哈希门禁（`server/internal/mapbake/bake_test.go`、`client/src/render/compact-data.test.ts` 已同步）：

| 项 | 值 |
| --- | --- |
| `sourceHash` | `52e6eac6afc431ab5e09706d9317297c22c8d6100c2a41f1ee83d4e7329cd79c` |
| `collision.contentHash` | `05686f9c44c884eb9622f4643d7cd7c7ee859b6435e8228a82f49b0ae926fe62` |
| `render.contentHash` | `f3fedf0dd399550e4598c57e38e3fd414954d09304f2a1509e53a4782738f2c4` |

确定性仿真（`TestGoldenPresetBotsEngageImmediatelyAndMatchSettles`）：`shot=3.8s damage=4.2s death=11.7s capture=51.8s(A) settle=196.2s reason=tickets_depleted winner=2`；`TestGoldenHumanCapturesCentralPointAndTicketsBleed` 通过（单人站 A ≤10s、占点计分与票数流失）。

## 4. 视觉实现

### 4.1 建筑与道具配色（`client/src/render/golden-tint.ts`、`chunk-builder.ts`）

- 仅 `golden-frontline` 下启用：prefab 材质改为白色基底 + `vertexColors`；合并几何按实例写入线性 RGB 顶点色；`InstancedMesh` 增加白色颜色属性与 `setColorAt` per-instance tint。
- 调色板确定性（不依赖随机数）：混凝土/木/金属/树叶基色，集装箱色板（军绿/土黄/赭红/蓝灰等），仓库/掩体/民居/路障/柱/木箱/树各自变化；旧地图路径与材质缓存完全不变（单测断言 legacy concrete 仍 `vertexColors=false` 且颜色 `0x9a9c98`）。

### 4.2 程序化建筑细节（`client/src/render/golden-structures.ts`）

- 单个几何构建器把所有细节合并成 4 个 mesh：`golden:structures:{matte,metal,glass,signs}` → 4 个 draw calls（约 1500+ box、matte >8000 tri、glass >1000 tri、signs >100 tri）。
- 内容：民居坡屋顶/山墙/窗/百叶/门框/门扇/雨棚/烟囱/招牌；仓库女儿墙/壁柱/高窗/卷帘门/卸货雨棚/排水管/天窗/空调/天线/招牌；掩体射击孔/钢门/台阶/沙袋/屋顶设备；集装箱角柱/波纹肋/双开门锁杆/斑驳补丁/编号牌；瞭望塔屋顶/栏杆/沙袋/X 撑/爬梯/探照灯/招牌；柱顶盖/钢筋/警示带；出生门架与横幅/字体 atlas（`BLUE BASE`、`RED BASE`、`SECTOR A`、`DEPOT 04`、`DANGER`、`KEEP CLEAR`、`WAREHOUSE`、`SUPPLY`、`CROSSING`、`WATCH`、`MEDICAL` 等）。
- 细节全部为非碰撞视觉，保留门洞/道路/窗口通行；low 档同样显示（视觉骨架），不改变 #198 碰撞/玩法数据。

### 4.3 场景氛围与三档画质（`golden-scene.ts`、`scene-dressing.ts`）

- `GoldenSceneOverlay` 仍为 golden 专用懒加载层，可完整 dispose 还原；构造器始终挂载结构细节，`getRenderStats()` 递归统计嵌套 group。
- 旗帜：A 点旗杆 16.5m、B/C 10.5m；旗面尺寸随旗杆缩放并改用程序化条纹+菱形徽记 DataTexture，使出生视角可辨认 A 旗；保留波浪动画。
- 道路/据点标线：golden-only 道路边线、出生区斑马线+停止线（含队伍强调色）、A 点 9.2m 环形标线与内圈虚线；`scene-dressing` 草丛在 golden 下降低据点 pad 避让半径，让草延伸到战场边缘（旧图不变）。
- 散件布置：`shrub` 48、`rock` 30（较 #200 的 26/18 增加）；avoid prefab bounds +1.6m、避让道路/据点/出生走廊，沿 lane 侧翼与建筑基座分布。
- 光照/大气（low/medium/high 均调用，dispose 还原）：tone mapping exposure 1.12、雾 near 100 / far 2600 / color 0xbccad4；HDRI 环境强度 1.08、hemisphere 强度 `WORLD_LIGHTING.hemiIntensity * 1.15`；混凝土基色提亮到 `setRGB(1.48, 1.44, 1.34)`；远山调为蓝灰（`0.5,0.6,0.72`、envMapIntensity 0.18），外圈平原 env 强度 0.35，避免被 HDRI+太阳曝白。
- 低档（`tier==='low'`）：保留程序化细节（4 mesh）、barrier 34 / crate 60 / fort_wall 4、旗帜、道路标线、程序化天空/山体/雾；跳过 HDRI/IBL、地形 normal/roughness/mud splat、rock/shrub/ammo_box 散件。`getGoldenSceneInfo()` 实际输出：high/medium `hdri=loaded, environmentIbl=true, 12 textures, 6 models, rock=30, shrub=48, ammo_box=30`；low `hdri=skipped, environmentIbl=false, 12 textures, 3 models, rock=0, shrub=0, ammo_box=0`，`errors=[]`。

## 5. 性能预算

基准命令（本机 headless Chromium + SwiftShader，1280×720，256 实体 + 破坏/粒子压力）：

```bash
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4183
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/render-benchmark.mjs \
  --base http://127.0.0.1:4183 --out docs/dev/golden-scene-polish/render-benchmark.json \
  --maps golden-frontline --qualities high,medium,low --presets center,overview \
  --entities 256 --duration 15000 --warmup 2500
node client/scripts/render-budget-check.mjs docs/dev/golden-scene-polish/render-benchmark.json \
  --out docs/dev/golden-scene-polish/render-budget-summary.json
```

| 档位 | 机位 | draw calls max | 可见三角形 max | 软件 fps | 后处理 p95 (ms) | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| high | center | 155 | 484,720 | 1.63 | 9.6（软件） | counts ✅ / 环境跳过 |
| high | overview | **210** | **559,132** | 1.74 | 440.3（软件峰值） | counts ✅ / 环境跳过 |
| medium | center | 155 | 484,720 | 1.82 | 681.6（软件） | counts ✅ / 环境跳过 |
| medium | overview | **210** | **559,132** | 1.66 | 765.1（软件） | counts ✅ / 环境跳过 |
| low | center | 152 | 420,256 | 2.47 | 0（关闭） | ✅ withinBudget |
| low | overview | 207 | 494,668 | 2.20 | 0（关闭） | ✅ withinBudget |

- `render-budget-check`：`ok=true reports=6 maxDraw=210/<400 maxTris=559,132/<600000 hardwareVerified=0 softwareSkipped=6`（报告 `render-benchmark.json`，摘要 `render-budget-summary.json`）。
- 旧图回归（同脚本 `--maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview --duration 4000 --warmup 1000`，报告存 `legacy-render-benchmark.json` / `legacy-render-budget-summary.json`）：`ok=true reports=12 maxDraw=81/<400 maxTris=350,130/<600000`（分支已 rebase 到最新 main，角色模型升级抬高可见三角，draw 基线不变）；`npm run perf:render:check` 通过（默认基准 12 reports 全部通过，硬件项环境跳过）。
- 静态包体（`npm run perf:budget`）：dist **14663.3 KiB（14.32 MiB）≤15 MiB**；entry **456.4 KiB gzip**；entry+默认地图/模型 **927.5 KiB gzip**；最大非语音 JS 775.7 KiB ≤1 MiB；无原始大 JSON；5/5 PASS。
- 分支已 rebase 到最新 `main`（含 #206/#207/#209/#210 角色与 HUD 改动），可见三角较 #200 基线上升（场景视角 230–364k、鸟瞰 391k；基准压力视角最高 559k、旧图最高 350k），仍低于 400 draw / 600k tri 预算。

## 6. 真实浏览器截图与证据

独立 Compose 栈：`bb-g205`（从 `/tmp/opencode/bbplay.conf` 复制改端口，权限 600，未提交/未输出密钥），`HTTP 18099 / HTTPS 18489 / WT UDP 14499`，`GAME_ROOM_PRESET=golden`、`GAME_ROOM_MAX_PLAYERS=16`、`GAME_TRAINING_ROOM=1`、`GAME_MAX_SESSIONS_PER_ACCOUNT=64`；**用完已 `docker compose -p bb-g205 down -v` 清理**，未触碰共享 `battlebit` 栈。浏览器 `/usr/bin/chromium` headless + ANGLE SwiftShader，1280×720；真实 UI 注册/登录→点击加入房间→进入第一人称。

### 6.1 截图清单（`docs/dev/golden-scene-polish/`）

| 文件 | 内容 |
| --- | --- |
| `after-high-spawn-first-person-hud.jpg` / `...-clean.jpg` | high 档真实出生第一人称（带 HUD / 隐藏 HUD）：面向 A 通道、旗帜、建筑轮廓、掩体、标线、远山与 HDRI 天空 |
| `after-medium-spawn-first-person-hud.jpg` / `...-clean.jpg` | medium 档同一出生视角（完整 HDRI/IBL/PBR/雾/阴影） |
| `after-low-spawn-first-person-hud.jpg` / `...-clean.jpg` | low 档同一出生视角（保留门架/建筑/集装箱/木箱/路障/旗帜/标线/程序化天空与山体） |
| `after-high-approach.jpg`、`after-high-a-point.jpg`、`after-high-a-inside.jpg` | A 点接近、交战距离与据点内近景（建筑立面、细节、标线、沙袋/掩体） |
| `after-high-warehouse.jpg`、`after-high-house.jpg`、`after-high-bunker.jpg` | 仓库/民居坡屋顶窗门/掩体细节近景 |
| `after-high-aerial.jpg`、`after-high-aerial-reverse.jpg` | 鸟瞰全图（道路、据点、两侧建筑群、树带、山体） |
| `after-medium-a-point.jpg`、`after-low-a-point.jpg`、`after-low-aerial.jpg` | medium A 点、low A 点与 low 鸟瞰 |
| `scene-evidence.json`（及分档 `scene-evidence-{high,medium,low}.json`） | 各视角 renderer calls/tris、quality tier、`getGoldenSceneInfo()` 与 pageerror/console/requestfailed/HTTP≥400 记录；**全部 0 错误、0 失败请求、0 HTTP 错误** |
| `golden-path/`（9 张 JPEG + `golden-browser-evidence.json`） | 独立栈 golden-gameplay E2E 全路径证据 |
| `render-benchmark.json` / `render-budget-summary.json` | golden 正式性能基准与预算检查 |
| `legacy-render-benchmark.json` / `legacy-render-budget-summary.json` | `saltline-2km` + `training-400m` 回归基准与预算检查 |

旧基线对照见 `docs/dev/golden-scene/`（#200 的 `before-blue-spawn.jpg`/`before-center.jpg`/`before-overview.jpg`、`golden-path/` 旧图）；本票新图在 `docs/dev/golden-scene-polish/`。对照可见：旧图出生视角正对近处墙/白盒与单一灰蓝；新图出生即见 A 通道纵深、彩色建筑群/坡屋顶/窗门/招牌/集装箱/门架横幅、道路标线与薄雾远山；high/medium 有完整 HDRI 天空与 IBL，low 也保留可辨认的战场骨架。

### 6.2 真实栈 golden-gameplay E2E（最终构建）

命令：

```bash
E2E_BASE_URL=https://localhost:18489 \
E2E_GOLDEN_DIR=$PWD/docs/dev/golden-scene-polish/golden-path \
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium \
npm run test:e2e --workspace client -- e2e/golden-gameplay.spec.ts --workers=1
```

结果：**1 passed（3.0m）**，`golden-browser-evidence.json` 记录：

| 步骤 | 实测 |
| --- | --- |
| 加入 | `room-1` / `map=golden-frontline` / `mode=golden` / `players=1, bots=15, maxPlayers=16`；出生 `(-43.59, 9.80)`，距 A **44.68m**，`predictedYaw=-1.3496`，目标 `目标 A（中立）· 45 m` |
| 15s 内接触战 | 1.33s 观测到战斗接触与近距离敌人 |
| 真实输入 | KeyW 1.2s 位移 1.81m；真实左键开火 30→27 发 |
| 占点 / 击杀 | 39.6s 占 A（`insideA=true`，owner=蓝，kills 0/deaths 1）；41.6s 首次记录击杀（kills 1/deaths 1） |
| 死亡/重生/结算 | 55.3s 阵亡（重生面板可见）→63.4s 面板重生（位移 36.50m、生命 100）→194.7s 自然结算 **3:16**（红队胜/票数耗尽，蓝 0 : 红 70.9，kills 1/deaths 3/score 350/captures 1，`golden-frontline / golden`） |
| 错误 | `errors=[]`、`failedRequests=[]`（0 页面错误/控制台错误/失败请求） |

E2E 测试自身两处健壮性修正（不改产品逻辑/断言目标）：

1. 占点检测只接受当前存活窗口内新产生的 `capture` feed（`event.tick >= aliveSinceTick - 6`），避免把重生前的旧“蓝队占领了据点 A”误判为玩家参与占点；同时要求 `insideA`、存活且 owner 为已方。
2. 测试用 autopilot 在目标圈外优先持续向 A 推进（此前敌人在 22m 内时会在出生点原地横移被击倒）；到达圈内后再进入对枪/横移逻辑，使真实玩家能及时参与占点与交战。

### 6.3 其它 E2E

- 音频：`E2E_AUDIO_URL=http://127.0.0.1:4183 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:audio --workspace client` → **6 passed（54.5s）**。
- UI：在独立非战斗预设栈（`bb-g205ui`，`GAME_ROOM_PRESET=conquest-256`，端口 HTTP 18105 / HTTPS 18495 / WT 14505，用完 `down -v`）运行 `e2e/ui-acceptance.spec.ts e2e/ui-hud.spec.ts e2e/ui-lobby.spec.ts`。
  - rebase 到最新 main 之前：**6 passed（2.9m）**。
  - 分支 rebase 到含 #207 HUD 折叠改动的最新 main 后：**5 passed / 1 failed（3.1m）**；失败项为 `ui-acceptance.spec.ts:331` 在切换医疗兵后断言 `medical-hud` 可见，但 #207 默认折叠左侧面板（`hud-side-left` 仅在展开面板或重伤时渲染），该上游用例未同步点击 `hud-panels-edge-toggle`/`hud-panels-toggle`。本票未改 `client/src/ui/**`，也未改该 UI 验收用例（保持 #205 范围）；`ui-hud`/`ui-lobby` 5 项均通过。golden 预设栈直接跑这组 UI 用例仍会因紧凑战斗/结算面板遮挡失败，与 #200 文档 §5.3 结论一致。

## 7. 测试与验证记录

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **122 test files / 696 tests passed**（rebase 到最新 main 后；含 `golden-scene.test.ts` 10 用例：新增结构细节/签名 atlas、golden 顶点 tint 与旧图不变、道路标线、更新后的数量/避让断言；`compact-data.test.ts` 哈希与 203 实例同步；`game-client-input.test.ts` 8 用例） |
| `npm run build` | 通过（39 sidecars 4024.6 KiB） |
| `npm run perf:budget` | 5/5 PASS（见 §5） |
| `npm run perf:render:check` | 通过（`ok=true`，硬件项环境跳过） |
| 基准 `render-budget-check`（golden） | `ok=true`（maxDraw 210 / maxTris 559,132） |
| 旧图回归基准（2km + 400m，`legacy-render-benchmark.json`） | `ok=true`（maxDraw 81 / maxTris 350,130） |
| `cd server && go test ./...` | 全部包 ok（含 golden 确定性/真人占点/出生朝向测试、mapbake 哈希门禁） |
| `cd server && go build ./...` | 通过 |
| `go run ./cmd/map-tool verify --source ../shared/maps/{golden-frontline,training-400m,saltline-2km}/source.json` | 三图 verified；golden 新哈希见 §3，旧图哈希未变 |
| `e2e/golden-gameplay.spec.ts` | 1 passed（真实独立栈 3.5m，见 §6.2） |
| `test:e2e:audio` | 6 passed（54.5s） |
| `e2e/ui-acceptance/ui-hud/ui-lobby` | rebase 前 6 passed；rebase 到最新 main（含 #207）后 5 passed / 1 upstream 失败（见 §6.3，非 #205 改动） |

## 8. 未验证项 / 已知限制

1. **真机 GPU 帧率与后处理 p95**：本机无独立 GPU，全部基准为 headless Chromium + SwiftShader 软件值；high/medium 的 fps 与后处理 p95 在报告中标记 environment-skipped，需在真机 GPU（如 RTX 3060 / 核显）复测 high 档稳定性。draw/三角预算已由真实报告满足。
2. **low 档降级**：low 档为保软件渲染与 E2E 稳定，不加载 HDRI/IBL、地形法线/粗糙度/泥地 splat、岩石/灌木/弹药箱散件；保留建筑细节/集装箱/木箱/路障/堡垒墙/旗帜/道路标线/程序化天空与山体。若需 low 也显示散件，需要评估软件帧率与预算。
3. **E2E autopilot/占点检测为测试代码改动**：仅提升真实浏览器用例对紧凑战斗节奏的稳定性，不改变服务端占点/计分/重生规则；场景内 A 点归属会随 Bot 战斗快速翻转，结算 captures 仍以服务端玩家统计为准。
4. **UI E2E / 上游 #207 依赖**：本票未改 UI/组件/CSS；golden 预设下 Bot 战斗会让 UI 用例中的 HUD/结算状态变化导致失败，因此按 #200 约定在独立 `conquest-256` 栈验证（不触碰共享栈）。rebase 前 6/6 通过；rebase 到最新 main（含 #207 默认折叠左侧面板）后 `ui-acceptance.spec.ts:331` 的 `medical-hud` 可见性断言需要展开面板，属于上游 UI 用例与本票无关的遗留缺口，已在 §6.3 说明；`ui-hud`/`ui-lobby` 5 项通过。
5. **未跑项**：多真人同房、256 人 30 分钟长稳、10 分钟 GPU soak、其它预设专项 E2E（loadout/squad/vehicles/medical 等）未在本票逐项重跑，沿用既有测试与 #197–#200 结论。
