# 2 分钟金路径：紧凑战场 / 快速模式 / 出生即战斗（#198）

关联：wayfinder 地图 #195、任务 #198、上一轮否决验收 #139/#172、Golden UI #197（PR #202）、Golden FP/Audio #199（PR #201）。
> **#205 后续更新**：golden-frontline 布局/烘焙哈希、出生朝向同步与场景表现已由 [golden-scene-polish.md](golden-scene-polish.md) 更新（203 prefab / 343 碰撞盒 / 263 可破坏；新 sourceHash `52e6eac6…`、collision `05686f9c…`、render `f3fedf0d…`；确定性仿真 `shot=3.8s / damage=4.2s / death=11.7s / capture=51.8s / settle=196.2s`，保持 #198 占点节奏；真实栈 E2E 实测 3:16 结算）。下文 #198 的布局/哈希/旧实测数字保留为历史基线，当前以 #205 文档为准。

本票只改服务端预设/规则/Bot、地图数据与客户端地图注册/碰撞加载；**未改 `client/src/ui/**` 组件或 CSS、未改音频资产、未改协议字段/golden、未改持久化 key**。
本分支已 rebase 到包含 #197（Golden UI）与 #199（第一人称 GLB/音频）的最新 `main`，保留双方改动；`docs/dev/golden-gameplay/` 的截图与浏览器证据是在 rebase 前基线 `0ca95f3` 采集，画面为**旧 UI / 旧枪模**，未在本分支重拍（最终整合会按新 UI/枪模/音频重跑 E2E 与截图）。

## 1. 结论

新增可选快速入口预设 **`GAME_ROOM_PRESET=golden`**（map `golden-frontline`，mode `golden`，16 槽、每队 8 Bot、5 分钟 / 120 票、3 秒重生）：

- 玩家进入 `golden-frontline` 后为第一人称、**面向中央据点 A**，出生点距离 A 约 **39.8–45.1m**（A 半径 36m，出生即在争夺圈边缘；#205 修复客户端首包未采纳 `spawnYaw` 导致正对墙的问题，出生落地即朝 A）；Bot 开局直接冲向 A/侧翼，**15 秒内**必然在据点附近交火/占点（浏览器实测 0.87s 首见据点进度/敌人，确定性仿真 3.8s 首次开火、4.2s 首次伤害）。
- 真实浏览器（独立 Compose 栈 + headless Chromium/SwiftShader）走通：登录 → 快速加入金路径房 → 真实 `W`/鼠标左键移动开火 → 18.3s 拿到击杀 → 42.6s 占下 A（结算记为 1 次占点）→ 61s 阵亡 → 67.7s 从重生面板在基地重生 → 181s 短对局自然票尽结算（3:03，击杀 5/死亡 4/得分 750/占点 1），页面/控制台/请求错误 0。
- 旧模式保持不变：`conquest-256`（`saltline-2km`/256 人/30 分钟/500 票/每队 6 Bot）、`debug-400m`（`training-400m`/32 人）、按需 `training` 房、`shared/data/rules.json`（500/1800s/5s）、`training-400m`/`saltline-2km` 烘焙哈希与协议 golden 均未改动。

## 2. 预设、规则与配置

实现：`server/internal/game/pool.go`、`server/internal/game/room.go`、`server/internal/room/config.go`、`server/internal/room/room_bots.go`。

| 项 | 值 | 说明 |
| --- | --- | --- |
| 预设名 | `golden`（`game.RoomPresetGolden`） | `GAME_ROOM_PRESET=golden`；默认仍是 `debug-400m`，`conquest-256` 不变 |
| 地图 / 模式 | `golden-frontline` / `golden` | 新增紧凑地图（见 §3） |
| 槽位 / 满员策略 | `maxPlayers=16`、`queue`、`maxRooms=1`、`initialRooms=1` | 单紧凑战场，满员排队；空房 30s 回收，空房 Bot 不启动时钟 |
| 每队 Bot | `BotsPerTeam=8`（空房 16 Bot；真人加入让位 1 → 15 Bot） | 可被 `GAME_BOTS_PER_TEAM=0` 完全关闭，或 `Room.SetBotFill(0)` 运行时关闭 |
| 初始票数 | `120` | 仅 golden 预设的 `RoomTemplate.Rules` 覆盖 |
| 对局时长 | `300s`（5 分钟） | 实测通常 2–4 分钟票尽结束 |
| 重生冷却 | `3s` | 原 5s 不变（旧模式） |
| 票数流失 | `0.5 票/秒/据点差`、死亡扣 `1` 票 | 与 `rules.json` 默认一致，仅写进模板 overlay |
| 占点速度 | `0.125/s` 单人（8s 占满），多人加成 0.5、上限 2× | 比旧 0.1 略快，便于 2 分钟路径内占点 |
| 平局规则 | `draw` | 未改 |

- **规则覆盖机制**：`RoomTemplate` 新增 `Rules rules.Config` 与 `BotTuning simroom.BotTuning` 字段；`newRoom` 用 `tmpl.Rules.Overlay(globalRulesCfg)` 合并，房间仍再与 `rules.json`/room.Config 规则 overlay。效果：模板只在 golden 预设生效，`GAME_INITIAL_TICKETS`/`GAME_MATCH_DURATION_SECONDS`/`GAME_RESPAWN_DELAY_SECONDS`/`GAME_TIE_RULE` 等全局 env 非零值仍可覆盖模板；旧预设两字段均为零值，行为完全不变。
- **校验**：`RoomPoolConfig.normalize` 校验模板规则可 Normalize、`golden` 模式必须配 `golden-frontline`、紧凑图人数 ≤32、BotTuning 范围；`room.Config.normalize` 校验 BotTuning。
- **本地试玩**：复制 `/tmp/opencode/bbplay.conf` 到自己的 env（不要提交/共享密钥），设置 `GAME_ROOM_PRESET=golden`、独立 `HTTP_PORT`/`HTTPS_PORT`/`WT_UDP_PORT`，并确认没有被 `GAME_ROOM_MAX_PLAYERS=256` 之类旧覆盖项覆盖（golden 预设自带 16 槽；若显式设 `GAME_ROOM_MAX_PLAYERS` 需 ≤32）。示例（项目目录执行）：
  ```bash
  docker compose -p bb-golden --env-file /tmp/opencode/bb-golden.env up -d --build
  # 浏览器打开 https://localhost:<HTTPS_PORT>/ → 登录 → 快速加入
  ```
  Compose 已透传 `GAME_ROOM_PRESET`，无需改 `docker-compose.yml` 或客户端 UI；客户端按握手 `map_id=golden-frontline` 自动加载地图/碰撞。
- `.env.example` 已补充 `golden` 预设说明（默认值仍 `debug-400m`）。

### Bot 行为（普通偏易、更积极）

`simroom.BotTuning` 零值 = 原基线（`solo-bots.md` 不变）。golden 预设：

| 参数 | golden | 基线 | 作用 |
| --- | --- | --- | --- |
| 感知距离 | 80m | 70m | 紧凑图中心快速接敌 |
| 瞄准误差 yaw/pitch | 0.065 / 0.040 rad（约 ±3.7°/±2.3°） | 0.022 / 0.014 | 8v8 人数多时仍“普通偏易”，避免出生即被秒 |
| 反应延迟 | 0.35–0.75s | 0.35–0.75s | 给玩家开火窗口 |
| 点射周期 / 持续 | 0.85–1.30s / 0.28–0.44s | 0.90–1.50 / 0.35–0.60 | 更频繁的可见交火 |
| 冲刺距离阈值 | 15m | 25m | 更快进点 |
| 倒地放弃 | 6s | 8s | 快重生循环，仍大于 4s 救援时长 |
| 目标圈内比例 | 0.35 | 0.35 | 在据点半径 35% 内驻守/争夺 |

Bot 仍走既有权威输入/武器/医疗/占点/票数/重生路径；新增 `BotTuning` 只改数值，未改协议/快照实体字段。初始出生朝向在 `room_loadout.go` 统一改为面向地图中心（`yaw=atan2(x,z)`，与基地重生一致），旧图测试未回归。

## 3. 紧凑高密度战场 `golden-frontline`

- 生成脚本：`tools/map-import/generate-golden-frontline.mjs`（确定性，高度采样与 `server/internal/mapbake` 的 `hills` 一致）；产物：`shared/maps/golden-frontline/source.json` + `baked/collision.json` + `baked/render.json`。
- 地形：`size=1024`（远景山脉/外圈平原/天空/云/雾/320+ 草丛/岩石由既有 scene-dressing 生成），`playableSize=400`，碰撞高度场 `resolution=2`，渲染 `renderResolution=4`；程序化 `hills`（seed 20261230、baseHeight 3、amplitude 4、frequency 0.012），高程范围约 -0.28–6.51m，近景有起伏而非平坦绿板。
- 据点（3 个）：

| 据点 | 名称 | 位置 (x,z) | 半径 | 初始归属 |
| --- | --- | --- | --- | --- |
| A | Crossing | (0, 0) | 36m | neutral |
| B | West Yard | (-95, -55) | 18m | blue |
| C | East Yard | (95, 55) | 18m | red |

  B/C 放在中心轴两侧，迫使 Bot 经侧翼推进，不会沿 x 轴直穿对方出生点。A 半径 36m 覆盖中央多层掩体群。
- 出生区：蓝/红各 8 个出生点，范围 `|x|∈[39,45], |z|≤12`，距 A 中心 **39.8–45.1m**（A 边缘外 ~4–9m）；初始朝向面向地图中心/据点。
- 布置密度：**203 个 prefab 实例 / 343 个静态碰撞盒（263 可破坏）**（#205 更新；#198 原为 178/318/242），复用 `shared/maps/prefabs-2km.json`（仓库/民居/掩体/集装箱/屏障/木箱/瞭望塔/柱子/松树 9 类）：
  - 中央 A：四角掩体（bunker×4）、集装箱×4、路障×4、木箱×4、框架建筑（warehouse×2、house×2）、瞭望塔×2、柱子×2；
  - 出生到 A 通路：路障/木箱/沙袋/集装箱提供分段掩体，出生走廊与视野保持清晰（生成器自动跳过走廊/出生区树木，避免遮挡第一视野）；
  - 两翼 B/C 点与蓝/红院子建筑群（仓库、民居、掩体、集装箱、瞭望塔、树带）；
  - 南北侧屋群/掩体/塔 + 外圈地标废墟与 54 棵树、草丛与岩石；道路网络由既有按据点/出生区 MST 生成（含中心虚线）。
- 哈希门禁（`server/internal/mapbake/bake_test.go` 固定期望，`map-tool verify` 校验）：
  - `sourceHash`: `52e6eac6afc431ab5e09706d9317297c22c8d6100c2a41f1ee83d4e7329cd79c`
  - `collision.contentHash`: `05686f9c44c884eb9622f4643d7cd7c7ee859b6435e8228a82f49b0ae926fe62`
  - `render.contentHash`: `f3fedf0dd399550e4598c57e38e3fd414954d09304f2a1509e53a4782738f2c4`
- 旧地图 `training-400m`/`saltline-2km` 的 source/prefab 库/烘焙包/hash 全部未改；CI 新增 `map-tool verify --source ../shared/maps/golden-frontline/source.json`。
- 客户端接线（非 UI）：`client/src/render/map-registry.ts` 注册 `golden-frontline`（recommendedPlayers 16 / defaultMode golden / official）、`client/src/net/default-world.ts` 增加 `COLLISION_MAP_IDS` 与按需紧凑碰撞加载、`client/scripts/build-client-data.mjs` 生成 `public/maps/golden-frontline/{render.meta.json,collision.meta.json,terrain.bin.gz,source.order.json}`（沿用 #164 紧凑懒加载管线）；`camera-presets.ts` 通用机位逻辑可直接用于 overview/center/spawn/cp-b/cp-c。
- 未做：载具刷点（`vehicleSpawns: []`）、未改协议/快照；本票不新增 UI 或美术/音效资产，rebase 后继承 `main` 已合并的 Golden UI（#197）与 CC0 第一人称枪/手 GLB + 音频（#199）。

## 4. 测试与验证

新增/更新测试：

- Go `server/internal/game/golden_test.go`：
  - `TestGoldenPresetIsCompactAndLeavesLegacyModesUnchanged`：golden 模板/规则/调参；旧 `debug-400m`/`conquest-256` 无规则/Bot 覆盖；`shared/data/rules.json` 仍 500/1800/5。
  - `TestGoldenPresetRoomListingHandshakeAndRules`：空房 16 Bot（8/8，不启动时钟）、房间列表 `map=golden-frontline/mode=golden/maxPlayers=16`、快速加入 ack `golden-frontline`、真人加入让位 1（7/8=15 Bot）、MatchState `durationMs=300000`、初始票 120/120、3 据点。
  - `TestGoldenPresetBotsEngageImmediatelyAndMatchSettles`：按 golden 模板确定性推进：首次开火 3.8s、首次伤害 4.2s、首次死亡 11.7s、首次占点 51.8s（A）、196.2s 票尽结算（红胜），全过程 1 真人 + 15 Bot 实体留存（#205 当前布局）；另断言真人加入后初始 `auth.Yaw = atan2(x,z)` 朝向地图中心。
  - `TestGoldenHumanCapturesCentralPointAndTicketsBleed`：单人站 A 8s 左右占点（≤10s）、蓝方占优后红票流失、占点记分、时长 300s。
- Go `server/internal/mapbake/bake_test.go`：`golden-frontline` 确定性烘焙/固定哈希/提交产物一致；布局不变量（1024/400 尺寸、resolution 2/render 4、3 据点归属、≥200 盒、出生点无碰撞且距 A 36–60m、据点中心无碰撞）。
- Client：`client/src/render/map-registry.test.ts`（3 地图列表 + golden 注册）、`client/src/net/default-world.test.ts`（golden 碰撞包 1024/400/3 据点加载）、`client/src/render/compact-data.test.ts`（golden 紧凑 render/terrain/source.order 懒加载与哈希保留；`loadMapSourceOrderById` 兼容 `source.order.json` 的 `mapId` 字段）、`client/e2e/golden-gameplay.spec.ts`（真实浏览器全路径，见 §5）。
- 已执行命令（rebase 到最新 `main` 后本机复跑）：
  - `cd server && go test ./...` 全部包 ok；`go build ./...` 通过；
  - `go run ./cmd/map-tool verify --source ../shared/maps/golden-frontline/source.json`（+ 旧两张图 verify 通过）；
  - `npm run typecheck` 通过；`npm test -- run` 通过（121 files / 678 tests）；`npm run build` 通过；
  - `npm run perf:budget` 5/5 PASS（dist 约 12.46MiB ≤15，entry 436.0KiB gzip，entry+map/model 864.2KiB gzip）；
  - `npm run perf:render:check` 通过（exit 0，硬件项 environment-skipped）；
  - 新图 256 实体 + 破坏/粒子基准（`render-benchmark.mjs`，rebase 前独立栈）：6 组 reports 全部 `ok=true`，draw max **187/<400**、tris max **290,250/<600,000**，low 档 `withinBudget=true`，high/medium 后处理 p95 为 SwiftShader 软件值（硬件事项跳过）；摘要 `docs/dev/golden-gameplay/render-budget-summary.json`。实机对局视角统计约 68–73 draw / 60k tris（1280×720 SwiftShader 自动 low 档）。
  - E2E（rebase 前基线 `0ca95f3`）：`E2E_BASE_URL=https://localhost:18487 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e --workspace client -- e2e/golden-gameplay.spec.ts --workers=1` → **1 passed (3.3m)**；最新 main 的 Golden UI/GLB/音频整合后需重跑。

## 5. 真实浏览器 2 分钟金路径验收（独立栈，rebase 前基线）

> 基线说明：本节证据采集于 `0ca95f3`（合并 Golden UI #197 / Golden FP+Audio #199 之前），截图里是旧 UI 与旧枪模；rebase 后代码已保留 `main` 的新 UI/GLB/音频并完成构建/单测验证，但不在本分支重拍截图与 E2E，最终整合时重跑并替换本目录证据。

- 栈：Compose project `bb-g198`，端口 HTTP/HTTPS/WT = 18097/18487/14497，env 文件 `/tmp/opencode/bb-g198.conf`（由 `/tmp/opencode/bbplay.conf` 复制，仅改端口/preset/CORS，权限 600，未提交/未输出密钥）；`GAME_ROOM_PRESET=golden`、`GAME_TRAINING_ROOM=1`、`GAME_MAX_SESSIONS_PER_ACCOUNT=64`。未触碰共享 `battlebit` 栈或其他并行栈；测试后 `down -v` 清理。
- 浏览器：`/usr/bin/chromium` headless + ANGLE SwiftShader，1280×720，`https://localhost:18487/`；脚本用真实 UI 登录、点击「快速加入」，真实 `KeyW`/鼠标左键验证，之后用项目既有测试钩子 `__netDebug.setVirtualInput` 让脚本玩家自行跑向 A/瞄准开火（不改服务端状态）。
- 结果（详见 `docs/dev/golden-gameplay/golden-browser-evidence.json`）：

| 步骤 | 实测结果 | 证据 |
| --- | --- | --- |
| 登录 → 快速加入 | 5.7s 入场，`room-2`，`map=golden-frontline`、`mode=golden`、`players=1`、`bots=15`、`maxPlayers=16`；第一人称 `true`；HUD 计时 `4:57`、票 120/120、目标 `A（中立）· 40 m` | `01-lobby.jpg`、`02-spawn-first-person.jpg` |
| 出生距离/朝向 | 出生点距 A **39.76m**（A 半径 36m），初始朝向面向中心/据点 | `golden-browser-evidence.json` `steps.join` |
| 15s 内接触战 | 入场后 **0.87s** 观测到 A 点占领进度 >1%、8 个敌人在 52.6m 内、16 实体；随后 12s 内击杀播报与可见交火 | `03-contact-engagement.jpg` |
| 真实输入 | `KeyW` 1.2s 位移 2.09m；真实左键开火 30→27 发 | `golden-browser-evidence.json` `steps.realInput` |
| 击杀/反馈 | **18.3s** 拿到首次击杀（本局共 5 杀）；HUD 命中/击杀反馈与击杀播报（含爆头） | `04-kill-feedback.jpg` |
| 占点 | **42.6s** 蓝队占领 A 且玩家在圈内；最终结算权威记为占点 1 次 | `05-capture-point.jpg` |
| 死亡/重生 | **61.0s** 阵亡（重生面板/倒计时 2.1s）→ **67.7s** 在基地重生，重生位移 39.6m、生命 100 | `06-death-respawn-panel.jpg`、`06b-respawn-ready.jpg`、`07-respawned.jpg` |
| 短对局结算 | **181.2s（3:03）** 票数耗尽自然结束，结算 UI：红队胜 蓝 0 : 红 61.1，地图/模式 `golden-frontline / golden`，击杀 5/死亡 4/得分 750/占点 1，战绩入库 | `08-match-settlement.jpg` |
| 错误 | pageerror 0、console error 0、失败请求 0 | `golden-browser-evidence.json` `errors`/`failedRequests` |

- 确定性 Go 仿真补充（不依赖浏览器帧率）：golden 房 3.8s 首次 Bot 开火、4.2s 首次伤害、11.7s 首次死亡、50.5s 首次占点、210.5s 票尽结束；旧 `conquest-256`/`debug-400m`/训练房/协议 golden 全部既有测试通过。
- 截图/状态体量：`docs/dev/golden-gameplay/` 共约 760KB（9 张 1280×720 JPEG + `golden-browser-evidence.json` + `render-budget-summary.json`）。

## 6. 未验证项与已知限制

1. **真机 GPU 帧率/后处理 ≤2ms/主观观感与手感/听感**：本机无独立 GPU，验收为 headless Chromium + SwiftShader（自动 low 档，帧率低、脚本玩家移动约 1.5–2m/s；不代表 RTX 3060 真机手感）。真实桌面 Pointer Lock 高刷、HUD/模型/材质/音效主观质量仍待用户本机试玩签收。
2. **场景与证据基线**：地图 prefab 仍是程序化/低模方盒；Golden UI（#197）与 CC0 第一人称枪/手 GLB + 音频（#199）已随最新 `main` 合入本分支，但 `docs/dev/golden-gameplay/` 截图/证据仍是 rebase 前的旧 UI/旧枪模基线，需在最终整合时重拍并复跑 E2E/基准。
3. **Bot 无导航网格/载具/技能**：仍为直线+卡死侧移/跳跃，复杂掩体可能绕行慢；不驾驶载具、不用工事/技能。紧凑图下已验证能进点/交火/占点/重生/结算。
4. **仅单人+Bot 验证**：多真人同房让位/排队/满员切换由既有 Go 测试覆盖，但未做多浏览器真人配合/对抗试玩；256 人满员 30 分钟局与 4C8G 长稳未重跑（沿用既有资料与范围外说明）。
5. **金路径为紧凑样板图**：未重排 2km `saltline-2km` 全图；`conquest-256` 保留 30 分钟/500 票/256 人/6 Bot 作为正式配置与回归对象。`golden-frontline` 无载具点、无 `training` 入口混用；中心 HUD 模式说明沿用通用文案（未改 UI）。
6. **浏览器自动化使用测试钩子**：真实键鼠只覆盖移动与开火，后续占点/击杀/死亡/重生由测试专用 `setVirtualInput` + 真实 Respawn UI 点击完成；服务端仍是权威结算/票数/战绩入库（结算 UI 显示战绩已入库）。
