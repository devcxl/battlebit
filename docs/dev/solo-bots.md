# 单人可玩：服务端 Bot 自动填充与可玩 AI

关联：wayfinder 地图 #139、任务 #161、决策 #145（新手流程/单人可玩方向）、审计 #141（D1/G1/G2）。

目标：官方 2km 征服房在单人进入时不再是空房，每队有可交火、占点、重生、推进票数的服务端权威 Bot，同时保持正式对局 **30 分钟 / 500 票 / 地图布局不变**，不新增小规模模式，不修改协议。

## 1. 配置项

| 配置 | 位置 | 默认 | 说明 |
| --- | --- | --- | --- |
| `RoomTemplate.BotsPerTeam` | `game.RoomTemplate` / `RoomPoolConfig` | `conquest-256`: **6**；`debug-400m`: 0 | 每队自动填充 Bot 上限（0–64）；每队实际 Bot = `max(0, BotsPerTeam - 该队真人数)`，真人加入对应队伍时 Bot 自动让位，永不超预算 |
| `BotsPerTeam` (`room.Config.BotFillPerTeam`) | `room.Config` | 0 | 仿真层自动填充开关（0 关闭）；`Room.SetBotFill(n)` 可运行时调整，`n=0` 立即移除自动 Bot |
| `GAME_BOTS_PER_TEAM` | `cmd/game` 环境变量 | 空=预设默认 | 覆盖 `RoomTemplate.BotsPerTeam`；`0` 完全关闭自动填充回到纯 PvP |
| `GAME_SIM_BOTS` / `RoomTemplate.Bots` | 既有压测开关 | 0 | 显式无网络模拟 Bot 数量（loadtest/benchmark）；`>0` 时优先于自动填充，房间数/回收语义与之前一致（不随真人加入让位、不回收） |
| `Room.AddBot(team)` / `Room.AddBots(total)` | `internal/room` | - | 测试/压测显式创建 AI Bot，不受自动填充管理 |

- Compose 已透传 `GAME_BOTS_PER_TEAM`（默认留空，使用预设默认值）；`.env.example` 记录该变量。
- 关闭方式：`GAME_ROOM_PRESET=conquest-256 GAME_BOTS_PER_TEAM=0`，或 `RoomPool.Template.BotsPerTeam = 0`，或运行时 `Room.SetBotFill(0)`。
- `/internal/rooms` 与 `/internal/stats` 的 `bots` 字段返回实时 Bot 数；`battlebit_game_bots` 指标继续可用。`players` 仍只统计真实会话。

## 2. Bot 生命周期与让位

- 预设 `conquest-256` 建房时立即生成 6 蓝 + 6 红 Bot（共 12），但**不启动 tick 循环**：空房不会提前消耗 30 分钟对局时钟/票数；首个真人加入时启动 tick，Bot 开始行动。
- 真人加入按“真人数较少的一队（平局蓝方）”分配队伍；该队 Bot 数减 1（移除最高 ID Bot，清理其小队/载具/医疗/C4/巡检等残留，复用 `leaveLocked` 路径）。
- 真人离开后自动补足该队 Bot（最多回到 `BotsPerTeam`）。
- 自动填充 Bot **不会阻止空房回收**：最后一个真人离开后仍按 `EmptyReclaimDelay`（默认 30s）回收房间；显式 `GAME_SIM_BOTS>0` 的压测房仍保持“有 Bot 不回收”的兼容行为。
- Bot 不注册账号参与者（`UserID=0`），不进入 `MatchParticipants` / 战绩入库；Bot 死亡仍按权威规则扣 1 票、占点仍触发据点归属/掉票。

## 3. Bot AI（普通偏易，服务器权威）

实现：`server/internal/room/room_bots.go`。Bot 是普通 `Player` 实体（`bot=true`），所有动作走既有权威路径：

- **输入**：每 tick 通过 `submitInputLocked`（与 `SubmitInput` 相同的校验/令牌桶/排队/seq 检查）提交 `ClientInput`，不绕过移动/碰撞/速率/作弊校验。
- **决策频率**：计划 20Hz（`tickRate/20`），感知 10Hz 且用 32m 空间网格（每感知 tick 构建一次，Bot 只查周围 5×5 格），缓存输入每 tick 提交；无每 tick 全量玩家扫描。
- **移动/占点**：按队伍筛选未占领据点，按距离排序后用 `botID % 候选数` 分散选择目标，走到据点半径 35% 内驻守；目标被占领后切换下一个；全部己方占领时巡逻据点。带冲刺（距离 >25m 且耐力>10）、直走简单绕障（卡住 1s 后侧移+跳跃 1s）。
- **交火**：70m 内最近且有视线（`mapcollision.World.Raycast`）的存活敌人；反应延迟 0.35–0.75s；点射 0.35–0.6s / 周期 0.9–1.5s；瞄准带 ±2.2° 偏航 / ±1.4° 俯仰误差 + 武器原有散布；开镜（ADS）降低散布；交火时朝目标缓慢侧移；命中/受击/倒地/死亡/击杀/换弹全部走既有 `StepWeapon` / 投射物 / 医疗 / 规则路径。
- **弹药/换弹**：空弹匣或备弹充足且余弹≤2 时按 `ButtonReload`；主武器打空且无备弹时切副武器（试作步枪 30 发 + 120 备弹，试作手枪 15 + 60）。
- **倒地/重生**：倒地后等待 8s（大于默认 4s 救援时长，真人医疗兵可完成一次救援）后自动放弃 → 死亡扣票 → 重生冷却结束后经 `requestRespawnLocked` 选择离当前目标最近且未锁定的己方据点 `cp:<id>`（无则 `base`）重生。
- **难度定位**：普通偏易——有反应延迟、点射停顿、明显瞄准误差、不使用载具/工事/道具/技能，主要靠人数和据点争夺制造战斗；单人可以击杀 Bot、占点并推动票数。
- **队长**：Bot 不担任队长（`HasCaptain`/晋升逻辑跳过 Bot），真人加入后自动成为队长。

## 4. 快照/带宽/CPU 预算

- Bot 是快照实体（`EntityState`：位置/朝向/速度/血量/护甲/队伍/标志/动画状态），参与 AOI（128m、16m 滞回），客户端无需新字段、无协议变更/golden 变更；`Anim` 复用既有 8 bit 字段，写入 idle/run/fire/hit/downed/death（#209），delta 仅在变化时传 1 字节。
- **不为 Bot 生成出站帧**：`sortedOutboundPlayersLocked` 仅返回真实会话玩家；快照/权威状态/事件/聊天/个人化状态帧只发给真人；Bot 不写 `destructionPending`/`placeablesPending` 等脏标记，避免每 tick 误编码全量状态；Bot 加入/重生/换弹不广播个人 Loadout 事件。
- 房间列表/统计数据中的 `bots` 单独计数，`players` 保持只算真人；`/internal/stats` 的 `battlebit_game_bots` 继续反映 Bot 数。
- 预算实测（本仓库开发机，单 Room 12 Bot、`saltline-2km` 真实地图，`BenchmarkRoomBotFill12`）：约 **0.02–0.1 ms/tick**（22µs 量级）、约 4KB/tick 分配；12 Bot 的内存占用可忽略。满配 4 个官方房 × 16 Bot 的仿真开销远低于 4C8G 预算；快照开销只随真人监听者 AOI 内实体数增长（Bot 仅在 128m AOI 内时额外占一条实体记录，约数十字节）。
- 显式 `GAME_SIM_BOTS` 压测仍使用同一 AI 与输入提交路径；256 并发/30m/24h 压测预算与持久化/E2E 测试未改动。

## 5. 玩法系统单人触达矩阵（Bot 存在下）

| 系统 | 单人如何触达 | Bot 行为/限制 | 验证 |
| --- | --- | --- | --- |
| 占点 / 票数 | 进入据点半径等待占领；据点差触发对方掉票；Bot 也会占点/反占 | Bot 走完整 `rules.Step` presence/占点/掉票路径 | `TestSoloHumanWithBotsCanCaptureAndAdvanceTickets`、`TestBotCapturesPointRespawnsAndBleedsTickets` |
| 命中 / 倒地 / 击杀 / 死亡扣票 | 对 Bot 开火产生 `ShotFired`/`CombatDamage`/`BulletImpact`/`PlayerDowned`/`PlayerDied`，击杀获得 `Kills/Score` | Bot 对真人/其他 Bot 同样开火，受击/倒地/死亡走既有受击/医疗/规则路径 | `TestBotCombatFiresDamagesDownsAndReloads`、`TestHumanKillCreditAndSettlementWithBots` |
| 换弹 / 切枪 | Bot 与真人共用武器状态机 | Bot 自动换弹/切副武器并广播事件 | `TestBotCombatFiresDamagesDownsAndReloads` |
| 重生 | 真人死亡后 5s 冷却在基地/己方据点重生 | Bot 死亡后自动在最近己方据点/基地重生 | `TestBotCapturesPointRespawnsAndBleedsTickets` |
| 结算 / 战绩入库 | 票尽/时限触发 `MatchEnded` 与 `MatchReport` | Bot 不计入 `Participants`，仅真人账号入库 | `TestHumanKillCreditAndSettlementWithBots`、`TestSoloBotsMatchSettlesAndReportExcludesBots` |
| 医疗 | 真人可给自己/队友打绷带、救人、拖拽、放医疗包；Bot 可被真人救援/治疗（8s 放弃窗口 > 4s 救援） | Bot 不主动救人/打绷带/放医疗包；倒地 8s 后自动放弃 | 既有 `room_medical_test.go` + Bot 共用 `sortedRealPlayersLocked` 路径 |
| 小队 / 信标 | 真人可创建/加入小队、标点、队长放信标、小队重生 | Bot 不入队、不放信标、不使用小队重生点 | 既有 `room_squad_test.go` / `room_squad_beacon_test.go` |
| 载具 | 真人可上车/驾驶/下车/被载具武器击中 | Bot 徒步，不上车；可被载具碰撞/爆炸伤害（走既有 `sortedRealPlayersLocked` 路径） | 既有 `room_vehicles_test.go` / `apc_test.go` |
| 破坏 / 工事 / C4 / 地雷 | 真人破坏建筑、放工事/C4/地雷；Bot 子弹命中世界盒体同样走破坏伤害 | Bot 不主动放工事/爆破、不瞄准建筑 | 既有 `room_destruction_test.go` / `room_placeables_test.go` |
| 工程 / 特殊装备 / 侦察 / 语音 / 聊天 / 标记 | 真人全部可用；聊天/标记/事件可靠投递 | Bot 仅用基础步枪/手枪，不发言、不标点、不用技能/无人机/护盾/抓钩等 | 既有对应测试 |

## 6. 测试与验证

- `server/internal/room/room_bots_test.go`：Bot 自动填充数量/让位/关闭、单人+Bot 占点推进票数、Bot 占点/重生/掉票、Bot 开火/伤害/倒地/换弹、真人击杀 Bot 记分与结算、出站帧只发真人、tick 预算、`BenchmarkRoomBotFill12`。
- `server/internal/game/solo_bots_test.go`：`conquest-256` 预设 6/队自动填充、空房不计时、真人加入让位与房间列表、`BotsPerTeam=0` 关闭、真实 WebSocket 对局结算与 MatchReport 只含真人、空房回收。
- `server/internal/game/pool_validation_test.go`：预设默认值与 `BotsPerTeam` 范围校验。
- 全量：`cd server && go test ./... && go build ./...`；前端 `npm run typecheck && npm test -- run && npm run build`。

## 7. 未验证项 / 已知限制

- 未在本工作树运行真实浏览器手工试玩（2km 房单人跑图占点/交火手感、Bot 模型渲染表现需按 `web-game-playtest` 在 Compose 栈复测；自动化 Go/网关/房间测试已覆盖权威行为与结算/入库）。
- 未重跑 4C8G 真实 256 人并发 + 4 房压测；只做了单房 12 Bot 基准与既有 loadtest smoke。
- Bot 寻路是直线 + 卡死侧移/跳跃，不是完整导航网格；复杂建筑群内可能绕路慢，但有目标点驻守/重生兜底；后续可加路点导航。
- Bot 不参与载具驾驶、工事/爆破、兵种技能、医疗施救、小队/语音；它们仍作为可被真人互动的普通权威实体存在。
- 协议/golden 未改动（无新增字段）；与并行任务 #160 若改协议仍按各自变更合并即可。

## 8. 金路径快速预设（#198，文档见 `docs/dev/golden-gameplay.md`）

- `GAME_ROOM_PRESET=golden` 使用紧凑地图 `golden-frontline`（16 槽、每队 8 Bot、5 分钟/120 票/3 秒重生），通过 `RoomTemplate.BotTuning`（`internal/room/config.go`）调成“更积极但普通偏易”（80m 感知、较宽瞄准误差、更频繁点射、6s 放弃），零值仍为本文 §3 基线行为；旧 `conquest-256` 仍 6/队、30 分钟/500 票，未改 `shared/data/rules.json` 与协议。
- `RoomTemplate.Rules` 只对 golden 预设叠加短对局参数，全局 `GAME_INITIAL_TICKETS`/`GAME_MATCH_DURATION_SECONDS`/`GAME_RESPAWN_DELAY_SECONDS` 仍可覆盖；`GAME_BOTS_PER_TEAM=0` 或 `Room.SetBotFill(0)` 仍可关闭 Bot。
