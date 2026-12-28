# Conquest 规则与基础死亡重生（T14 / Issue #66）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.3（tick 阶段）、§6.1（地图/据点/出生区）、§7.5（Conquest 规则）、§7.6（倒地/医疗/重生；本票只做基础死亡重生，完整医疗见 T20）
- 关联 ADR：`docs/adr/2026-12-28-battlebit-multiplayer-authority-and-sync.md`（ADR-4）
- 服务端实现：`server/internal/rules`（配置 + 确定性规则状态机）、`server/internal/room`（`capture_rules` 阶段集成、出生点/重生请求/审计、`MatchState` 下发）
- 客户端实现：`client/src/protocol/match-state.ts`、`client/src/net/game-client.ts`、`client/src/ui/MatchHud.tsx`（`NetPanel` 嵌入）
- 配置数据：`shared/data/rules.json`（所有数值均为**可调设计参数**，不是 BattleBit 官方事实值）
- 协议：`docs/dev/protocol.md`（`MatchState` 类型 10、`RespawnRequest` 类型 11、事件 17/18）

## 1. 配置与设计参数

`shared/data/rules.json` 是服务端规则参数的单一数据源；Go 默认值（`rules.DefaultConfig()`）与文件一致，可用 `GAME_RULES_PATH` / `room.Config.RulesPath` 覆盖文件，单项环境变量或 `room.Config.Rules` 非零字段可再叠加覆盖。所有数值均为**设计参数/可调**。

| 字段 | 默认 | 含义 | 说明 |
| --- | --- | --- | --- |
| `initialTickets` | `500` | 每队初始票数 | 设计参数（官方未公开精确值） |
| `matchDurationSeconds` | `1800` | 时限 30 分钟 | 测试可设短时限（如 `0.3`）；换算 `durationTicks = round(seconds × tickRate)`，最少 1 tick |
| `ticketBleedPerPointPerSecond` | `0.5` | 据点数落后方每秒每据点差掉票 | 设计参数；公式 `bleed = |bluePoints - redPoints| × rate × dt` |
| `deathTicketCost` | `1` | 每次死亡扣票 | T20 完整医疗将接入流血死亡/放弃扣 1、被救起不扣；本票所有死亡（含 `SetPlayerVitals` 调试致死）走同一扣票路径 |
| `captureRatePerSecond` | `0.1` | 单人占点进度速度（0→100% 需 10s） | 设计参数 |
| `extraPlayerCaptureBonus` | `0.5` | 半径内每多 1 名同队玩家增加的倍率 | 线性加成，受上限约束 |
| `maxCaptureSpeedMultiplier` | `2.0` | 多人占点加速上限 | 例如 3 人即封顶 ×2 |
| `respawnDelaySeconds` | `5` | 死亡到可重生的等待时长 | 换算 `ceil(seconds × tickRate)` tick（60Hz 下 300 tick） |
| `disableControlPointSpawn` | `false` | 禁止在己方据点出生 | 只保留基地出生点；基地/据点出生点由地图 `spawnZones` / `controlPoints` 驱动 |
| `tieRule` | `"draw"` | 时间到票数相同时规则 | `draw`：立即平局（Winner=0，原因 `time_limit_tie`）；`overtime`：进入加时，继续掉票/死亡扣票，下一 tick 票数不等时票高者胜（原因 `overtime_tickets`） |

环境变量（`cmd/game`）：`GAME_RULES_PATH`、`GAME_INITIAL_TICKETS`、`GAME_MATCH_DURATION_SECONDS`、`GAME_RESPAWN_DELAY_SECONDS`、`GAME_TIE_RULE`；环境变量/`game.Config.Rules` 覆盖非零字段，布尔字段只能叠加开启 `disableControlPointSpawn`。

## 2. 据点与地图驱动

- 据点、初始归属、位置、半径**全部从地图碰撞包 `controlPoints` 动态读取**，不硬编码数量或地图尺寸：`training-400m` 3 个据点（缺省 `neutral`），`saltline-2km` 5 个据点（A `blue`、E `red`、B/C/D `neutral`）。
- 出生区来自 `spawnZones`（蓝/红各自出生点列表）；基地出生点从各自出生区点列表中按 `(playerID + respawnCount) % len(points)` 确定性选择，不依赖墙钟或随机抖动；朝向面朝地图中心（`yaw = atan2(x, z)`，与相机约定一致）。
- 己方据点出生点：出生位置为据点中心（高度取地形高度 `HeightAt`），朝向面朝地图中心。

## 3. 占点规则（先回退再反转）

每个据点维护 `owner`（0 中立 / 1 蓝 / 2 红）、`progress`（0..1）、`progressTeam`（当前进度所属队伍，0 表示无进度）与 `spawnLocked`。每 tick 在 `capture_rules` 阶段按当时存活真实玩家（不含占位实体/死亡玩家）做水平距离判定（`dx² + dz² <= radius²`）：

1. **双方都在半径内**：争夺中，进度冻结（不增不减），但 spawn lock 仍按规则计算。
2. **仅一方在半径内**（数量为 `count`）：
   - `mult = min(maxCaptureSpeedMultiplier, 1 + (count - 1) × extraPlayerCaptureBonus)`，`delta = captureRatePerSecond × mult × dt`（确定性，无随机）。
   - 若 `progressTeam != 0` 且不同于当前队伍：**先回退进度** `progress -= delta`；回退到 0 时清空 `progressTeam`（该 tick 不再反向加进度），下一 tick 才从 0 开始反向占领。这就是「先回退到 0 再反转」。
   - 否则若当前无进度且据点已属本队：保持满进度（不产生进度条）；否则开始/继续本队占领 `progress += delta`。
   - `progress` 达到 1：切换 `owner` 为本队、清空进度与 `progressTeam`，广播 `CaptureProgress` 事件（`ActorID/Param1`=新归属队伍，`Text`=据点 id，`Value=100`）。
3. **无人**：进度冻结（不被动回退）。

## 4. Spawn Lock（重生锁定）

- 规格：**敌方进入据点占领区即触发该据点 spawn lock**，离开后立即解除。
- 实现：每 tick 在占点更新后重算——对已有归属（蓝/红）的据点，若半径内存在任意**存活**敌方玩家则 `spawnLocked=true`；无敌人则 `false`；中立据点不触发。
- 影响：己方据点处于 spawn lock 时 `cp:<ID>` 出生点仍在 `MatchState.Spawns` 中列出，但 `available=false, locked=true`；服务端 `RequestRespawn` 以 `spawn_locked` 拒绝并审计，客户端按钮禁用并标注「重生锁定」。
- 基地出生点不会被 spawn lock 锁定。

## 5. 票数、掉票、时限与胜负

每 tick 顺序（`capture_rules`）：

1. 占点/反转与 spawn lock。
2. 死亡扣票：本 tick 新检测到死亡的玩家按队伍扣 `deathTicketCost`（T13 的 `PlayerDied` 与 `SetPlayerVitals` 致死都会在下一次规则阶段被检测，每名玩家每次死亡只扣一次；重生后再次死亡重新计数）。
3. 掉票：`diff = blueOwnedPoints - redOwnedPoints`；`diff > 0` 时红队（落后方）掉 `diff × ticketBleedPerPointPerSecond × dt`，`diff < 0` 时蓝队掉同公式；票数下限 0。
4. 结束判定：
   - 任一队票数 ≤ 0：立即结束，胜者为另一方，原因 `tickets_depleted`（双方同时 ≤ 0 为平局）；票尽优先于时限判定。
   - 达到时限：票高者胜，原因 `time_limit`；票数相同按 `tieRule`：`draw` → 平局 `time_limit_tie`（`Winner=0`）；`overtime` → 设置 `overtime=true` 继续运行，之后任一 tick 票数不等时票高者胜，原因 `overtime_tickets`。
   - 结束后不再更新票数/占点/重生；`MatchResult()` 返回 `status/winner/reason/blueTickets/redTickets/elapsedSeconds/durationSeconds/overtime/ticks` 结算数据，供 T16 战绩持久化消费。

结算广播：`MatchEnded` 事件（`ActorID`=胜方队伍 0/1/2，`Text`=原因，`Param1/Param2`=四舍五入后的蓝/红票数，`Value`=已进行秒数）；同时下发最终 `MatchState`。

## 6. 死亡与重生（T20 起接入完整医疗与多类重生点）

- **死亡与倒地**：T14 的“HP 归零即 Dead”已由 T20 完整医疗迁移：HP 归零进入 `Downed/Bleeding`（不扣票、可被 Bandage 救起）；流血倒计时结束或放弃（GiveUp）才进入 `Dead` 并扣 `deathTicketCost`（默认 1），被救起不扣票。`capture_rules` 阶段先运行医疗计时/动作/流血/治疗，再检测 `Dead && !DeathProcessed` 记录 `RespawnReadyTick = tick + ceil(respawnDelaySeconds × tickRate)` 并扣票（最终死亡时也立即设置冷却起点，防止同 tick 放弃+重生绕过延迟）。详见 `docs/dev/medical.md`。
- **重生请求**：客户端发送 `RespawnRequest{spawnId}`。合法 id 由 `Room.spawnOptionsLocked(player)` 统一生成：`base`、`cp:<据点 id>`、`squad:<玩家 id>`（T27 小队成员）、`beacon:<信标 id>`（T28 接口/占位 demo）、`vehicle:<载具 id>`（T30 接口/占位 demo）及 `Room.RegisterSpawnProvider` 注册的自定义提供器；空串视为 `base`。服务端 `Room.RequestRespawn` 在房间锁内裁决：
  - 非法情况全部拒绝并记录审计（`RespawnRejectCounts()` 按原因计数、`RespawnRejectLog()` 最近 256 条、服务端日志 `respawn: rejected ...`、`EventRespawnDenied` 事件 `Text`=原因 `Param1`=剩余冷却毫秒）：`match_finished`、`not_dead`、`cooldown`、`invalid_spawn`、`spawn_locked`，以及提供器不可用原因（`member_dead`/`member_downed`/`member_busy`/`member_in_combat`/`beacon_destroyed`/`beacon_expired`/`vehicle_unavailable` 等，`errors.Is(err, ErrSpawnUnavailable)`）。拒绝不改变玩家状态、不断开连接。
  - 成功：应用待生效配装、恢复满血/护甲/绷带、重置武器弹药与医疗/倒地/拖拽/冷却/治疗包状态、选中出生点位置与朝向、清空移动/速度/历史、`RespawnCount++`、清除死亡标记；广播 `PlayerSpawned`（`ActorID`=玩家，`Text`=出生点 id，`Param1`=kind 0 基地/1 据点/2 小队成员/3 信标/4 载具）、`WeaponSwitched`、`PlayerLoadoutChanged` 并刷新 `MatchState`/`MedicalState`/`SquadState`。
- `Room.RespawnPlayer(id)` 保留为兼容入口，等价于 `RequestRespawn(id, "base")`（同样受冷却/对局状态约束）。
- 倒地/流血/救起/绷带/Medic Kit/拖拽/重生点配置与审计详见 `docs/dev/medical.md`；`SetPlayerVitals(id, 0, 0)` 现在进入倒地状态，最终死亡用 `RequestMedicalAction(id, MedicalActionGiveUp, 0)` 或等待流血。

## 7. 协议与同步（append-only，协议版本仍为 1）

- `MessageType.MatchState = 10`（S→C 可靠，按玩家个性化；T20 追加字段 16 `downed`/17 `bleedRemainingMs`，`SpawnOption` 追加 5 `reason`/6 `name`）：`status(1 进行中/2 已结束)`、`blueTickets/redTickets`、`timeRemainingMs/elapsedMs/durationMs`、`winner/reason`、`points[]`（id/name/owner/progress/progressTeam/spawnLocked/posXYZ/radius）、`spawns[]`（id/kind/available/locked，接收者队伍可用出生点）、`dead/respawnRemainingMs/canRespawn/team/tick`。默认每 6 tick（60Hz 下 10Hz）下发一次；结算、重生成功/拒绝等状态变化强制下一次快照阶段立即下发。
- `MessageType.RespawnRequest = 11`（C→S 可靠）：`spawnId`；网关解码后调用 `room.RequestRespawn`，非法请求不触发连接错误码。
- `EventKind.MatchEnded = 17`、`EventKind.RespawnDenied = 18`（追加编号）；既有 `EventCaptureProgress = 10` 用于据点归属切换通知。
- `shared/protocol/golden.json` 追加 `match_state`、`respawn_request` 向量；Go/TS 双端编解码与 golden 测试同步。

## 8. 客户端 HUD

- `client/src/net/game-client.ts` 解码 `MatchState` 保存最近状态，`getDebug().match` 暴露给 UI，`requestRespawn(spawnId)` 通过可靠通道发送 `RespawnRequest`。
- `client/src/ui/MatchHud.tsx` 为独立组件（嵌入 `NetPanel`，`App.tsx` 无改动）：显示蓝/红票数、倒计时、据点归属/进度/占领队伍/重生锁定、对局结果与原因；本地阵亡时显示死亡状态、重生倒计时（服务器 `respawnRemainingMs`）与出生点按钮（锁定/不可用禁用），点击发送重生请求。世界渲染、登录、服务器列表、NetPanel 战斗 HUD、音频、语音面板均保留。

## 9. Headless / 集成

- `server/internal/game/client.Client.SendRespawnRequest(ctx, protocol.RespawnRequest)` 发送重生请求。
- `server/internal/loadtest` 支持 `AutoRespawn`：收到 `MatchState` 且 `dead && canRespawn` 时自动选择第一个可用出生点发送请求；统计 `respawnsSent`，并记录 `MatchEnded` / `MatchState` 结算结果到 `ClientReport.matchEnded/matchWinner/matchReason`。
- 集成测试 `server/internal/game/conquest_test.go`：真实网关 + 短时限/小票数配置驱动对局直到结算——`TestGatewayConquestRespawnAndTicketSettlement`（死亡扣票→冷却拒绝事件/审计→重生成功→再次死亡→票尽判红胜→`MatchEnded` 广播→结算后重生拒绝）；`TestGatewayConquestTimeLimitDraw`（短时限平局规则 + 结算事件）。

## 10. 测试覆盖与验证

- Go `internal/rules/rules_test.go`：默认配置与 `shared/data/rules.json` 一致性/覆盖校验、先回退后反转、多人加速封顶/争夺冻结/半径外无效、spawn lock 进入锁定/离开解除/同队不锁/中立不锁、死亡扣票+掉票+票尽立即结束+结束后冻结、时限票高者胜、票同平局（默认 draw）与加时规则。
- Go `internal/room/room_rules_test.go`：地图据点驱动占点反转、spawn lock 与重生请求（冷却/锁定/无效点/非死亡拒绝计数与日志、事件、出生点确定性、据点出生位置）、时限平局与 `MatchEnded`/`MatchState` 广播、票尽胜者广播与结算后拒绝。
- Go `internal/protocol` + TS golden：`match_state`/`respawn_request` 编解码 round-trip 与共享 golden 逐字节一致；`client/src/protocol/protocol.test.ts` 断言追加消息/事件编号。
- 客户端 vitest：`client/src/ui/MatchHud.test.tsx`（票数/计时/据点进度与锁定、死亡倒计时与出生点选择、结算结果与平局）。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。
