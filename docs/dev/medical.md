# 完整医疗、倒地与重生点（T20 / Issue #72）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.3（tick 阶段）、§5.1（React/UI 边界）、§7.1（兵种装备）、§7.5（票数）、§7.6（倒地、医疗与重生）
- 配置数据：`shared/data/medical.json`（全部为可调设计参数）、`shared/data/classes.json`（绷带数量/Medic 被动/Medic Kit）、`shared/data/rules.json`（票数/5s 重生延迟）
- 服务端：`server/internal/medical`（配置/时间换算）、`server/internal/room/room_medical.go`（状态机/拖拽/治疗/审计/重生点提供器）、`room_combat.go`（HP 归零倒地与倒地输入拒绝）、`room_rules.go`（扣票/重生延迟/出生点选择）、`room_squad.go`（倒地同步）、`server/internal/game/session.go`（`MedicalRequest` 分发）、`game/client/client.go`（headless `SendMedicalRequest`）
- 协议：`server/internal/protocol/medical_state.go`、`client/src/protocol/medical-state.ts`、`shared/protocol/golden.json`
- 客户端：`client/src/ui/MedicalHud.tsx`（独立组件，嵌入 `BattleHud`）、`MatchHud.tsx`（完整重生点类型/原因）、`client/src/net/game-client.ts`、`combat/effects.ts`、`net/event-feed.ts`
- 测试：`server/internal/medical/config_test.go`、`server/internal/room/room_medical_test.go`、`server/internal/game/medical_test.go`、`client/src/ui/MedicalHud.test.tsx`、`client/src/protocol/medical.test.ts`、`client/e2e/medical.spec.ts`（`playwright.medical.config.ts`）

## 1. 配置与设计参数

`shared/data/medical.json` 为单一数据源；Go 默认值 `medical.DefaultConfig()` 与文件一致，可由 `GAME_MEDICAL_PATH` / `room.Config.MedicalPath` 覆盖文件，`room.Config.Medical` 非零字段叠加覆盖；`GAME_MEDICAL_BEACON_DEMO` / `GAME_MEDICAL_VEHICLE_DEMO` 可开启占位出生点（见 §6）。所有数值均为**可调设计参数**（BattleBit 未公开精确官方值）。

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `bleedDurationSeconds` | `30` | 倒地后流血到最终死亡的时间（tick 换算向上取整） |
| `reviveSeconds` | `4` | 基础救起时间（除以救起者 `reviveSpeedMultiplier`，Medic 为 2 倍速） |
| `reviveHealth` | `50` | 被救起后恢复的 HP（不超过最大生命） |
| `reviveRange` | `3.0` | 救起距离（米，水平距离） |
| `bandageSelfHeal` | `40` | Bandage 自疗恢复 HP（不超过最大生命） |
| `bandageSelfSeconds` | `2.0` | 基础自疗时间（除以 `bandageUseSpeedMultiplier`，Medic 为 2 倍速） |
| `bandageCooldownSeconds` | `1.0` | Bandage 自疗/救起完成后的冷却 |
| `dragRange` | `3.0` | 开始拖拽的最大距离 |
| `dragBreakDistance` | `5.0` | 拖拽中超过该距离自动断开 |
| `dragSpeedMultiplier` | `0.55` | 拖拽者移动速度倍率（叠加兵种移速） |
| `medicKitHealPerSecond` | `10` | Medic Kit 持续治疗对附近队友（含自身）每秒回血 |
| `medicKitRange` | `6.0` | 持续治疗范围 |
| `medicKitDurationSeconds` | `15.0` | 持续治疗时长 |
| `medicKitCooldownSeconds` | `15.0` | 持续治疗冷却（激活时开始计时） |
| `medicKitPlaceHealPerSecond` | `15` | 放置治疗包每秒回血 |
| `medicKitPlaceRadius` | `5.0` | 治疗包范围 |
| `medicKitPlaceDurationSeconds` | `30.0` | 治疗包存活时长 |
| `medicKitPlaceCooldownSeconds` | `15.0` | 放置冷却 |
| `medicKitMaxActive` | `2` | 每名玩家同时存在的治疗包上限 |
| `medicKitHealth` | `100` | 治疗包可被破坏的生命值 |
| `squadSpawnCombatBlockSeconds` | `0` | 可选：小队成员最近交战/受伤 N 秒内不可作为重生点（0 关闭） |
| `squadSpawnBlockWhileBusy` | `true` | 小队成员正在拖拽/被拖拽/救起时不可作为重生点 |
| `squadBeaconCooldownSeconds` | `120` | T28 小队信标冷却（放置开始计时；被摧毁时从摧毁 tick 重新计满） |
| `squadBeaconHealth` | `150` | 小队信标可被武器/爆炸摧毁的生命值 |
| `squadBeaconLifetimeSeconds` | `0` | 小队信标自然存活时长（0=直到被摧毁） |
| `squadBeaconPlaceRange` | `3.0` | 队长请求位置相对自身最大水平距离（米） |
| `squadBeaconRadius` / `squadBeaconHeight` | `0.5` / `1.5` | 信标碰撞/子弹命中体积与放置阻挡校验尺寸 |
| `beaconDemo` | `false` | 占位队长信标示例（T28 已接入，仅用于测试占位） |
| `vehicleDemo` | `false` | 占位载具重生点示例（T30 接入前启用） |

兵种差异来自 `classes.json`：Medic 20 绷带且 `bandageUseSpeedMultiplier=2.0`、`reviveSpeedMultiplier=2.0`；Assault/Engineer/Support 6、Recon 5。绷带数量 `Player.Bandages/MaxBandages` 由 `applyResolvedStatsLocked` 按兵种重置。

## 2. 状态机（HP 归零 → 倒地/流血 → 最终死亡）

```text
Alive ──(HP→0: 子弹/SetPlayerVitals)──▶ Downed/Bleeding ──(被 Bandage 救起)──▶ Alive(HP=reviveHealth, 不扣票)
                                           │
                                           ├─(流血倒计时到 0: bled_out)──▶ Dead(扣 1 票, 5s 重生冷却)
                                           └─(放弃 GiveUp: give_up)──────▶ Dead(扣 1 票, 5s 重生冷却)
```

- **进入倒地**：`enterDownedLocked` 令 `Downed=true, Health=0, BleedEndTick=tick+ceil(bleedDurationSeconds×TickRate)`，记录击倒者/武器/爆头标志，清除武器换弹/切枪/ADS、医疗动作、拖拽关系，广播 `PlayerDowned`（42）并增加击杀计数（`Stats.Kills` 在击倒时计一次，最终死亡不重复计数）。**不设置 Dead，不扣票**。
- **倒地输入受限**：`Downed` 玩家在移动阶段不能自行移动/跳跃（只更新视角），可被拖拽跟随；战斗阶段按 `alive=false` 执行且审计原因映射为 `downed`（`CombatRejectCounts()["downed"]`、`CombatRejectLog()`），不产生投射物/伤害；不能自疗/救起/拖拽/使用 Medic Kit（`EventMedicalDenied` + 审计）；允许放弃与 `Cancel`；语音/聊天/小队等非战斗输入不受影响（语音帧/聊天链路未改动）。
- **最终死亡**：`finalizeDeathLocked` 设置 `Dead=true, Downed=false, Health=0`、清理拖拽/医疗动作/被救起动作，立即设置 `RespawnReadyTick=tick+respawnDelayTicks`（防止同 tick GiveUp→Respawn 绕过冷却，tick 内规则阶段仍会扣票），广播 `PlayerDied`（`text`=`bled_out`/`give_up`，`actorId`=击倒者，`param1`=武器数字 id，`param2` bit0 爆头）。
- **票数一致性**：`capture_rules` 阶段先运行医疗计时/动作/流血/治疗，再进入原有 T14 死亡检测（`Dead && !DeathProcessed` → 按队扣 `deathTicketCost`，默认 1）。倒地与被救起期间 `Dead=false`，因此**不扣票**；放弃或流血死亡才扣 1 票。`PlayerDied` 事件只在最终死亡时广播。`SetPlayerVitals(id, 0, 0)` 现在进入倒地状态（调试/测试语义），最终死亡需放弃或等待流血。
- **重生延迟**：沿用 `rules.json.respawnDelaySeconds=5`，60Hz 下 300 tick（`ceil`），`MatchState.RespawnRemainingMs` 精确反映剩余毫秒；重生请求在冷却期以 `cooldown` 拒绝并审计。

## 3. Bandage、救起与自疗

- 通过可靠消息 `MedicalRequest`（25，action/targetId）提交，服务端 `Room.RequestMedicalAction` 在房间锁内串行裁决；拒绝写入 `MedicalRejectCounts()` / `MedicalRejectLog()`（最近 256 条：tick/player/action/target/reason）、日志 `medical: rejected ...`、广播 `MedicalDenied`（49）并强制刷新状态，不断开连接。
- **Bandage 自疗**（action=2）：非倒地且存活、绷带 >0、HP < 最大生命、不在冷却/忙碌；持续时间 `bandageSelfSeconds / bandageUseSpeedMultiplier`；完成时消耗 1 绷带、恢复 `min(bandageSelfHeal, missingHP)`，设置冷却并广播 `BandageUsed`（28：actor=target=使用者，`param1`=剩余绷带，`value`=实际恢复量）。重复请求同一动作幂等（不重置进度/不重复扣绷带）；倒地自疗拒绝 `downed`。
- **救起**（action=3，targetId 必填）：施救者与目标同队、施救者存活未倒地、目标处于倒地未死亡、距离 ≤ `reviveRange`、有绷带、不在冷却/忙碌；持续时间 `reviveSeconds / reviveSpeedMultiplier`（Medic 2 倍速）。持续期间每 tick 校验目标仍倒地、同队、距离和自身状态，失效则取消且不消耗绷带。完成时消耗 1 绷带、目标 `Downed=false`、HP=`min(reviveHealth, maxHealth)`、清除目标拖拽/其他施救动作，广播 `PlayerRevived`（27：actor=施救者，target=被救起者，`param1`=施救者剩余绷带，`value`=目标 HP）。重复请求同一目标幂等；多人同时救起时按玩家 id 确定顺序，首个完成者生效并只扣 1 绷带，其余动作被取消且不扣绷带、不会重复触发事件。
- **放弃**（action=4）：仅倒地玩家可用，立即进入最终死亡（`give_up`）。
- **取消**（action=7）：取消当前自疗/救起/持续治疗动作（不返还/不消耗未完成绷带）。
- **审计/拒绝原因**：`dead`、`downed`、`not_downed`、`busy`、`cooldown`、`no_bandages`、`full_health`、`invalid_action`、`invalid_target`、`target_dead`、`target_not_downed`、`out_of_range`、`no_target`、`target_occupied`、`not_medic`、`kit_limit`、`match_finished`。

## 4. 拖拽（F）

- `MedicalActionDragToggle`（action=0）：若自身正在拖拽则释放；否则 `targetId != 0` 指定目标，或 `targetId=0` 按“距离最近，平手取 id 最小”自动选择 `dragRange` 内倒地队友。校验：双方存活/同队、目标处于倒地未死亡、未被其他队友拖拽、距离 ≤ `dragRange`。非法/过远/死亡拒绝并审计（`invalid_target`/`target_dead`/`target_not_downed`/`target_occupied`/`out_of_range`/`no_target`/`downed`/`dead`）。
- `MedicalActionReleaseDrag`（action=1）或再次 Toggle 释放；移动阶段每 tick 校验拖拽双方状态与距离，超过 `dragBreakDistance` 或任一方死亡/倒地/复活自动断开（事件 `DragChanged`（29：`targetId`=被拖拽者，`param1`=1 开始/0 结束，`text`=原因））。
- 拖拽者速度 = 兵种移速倍率 × `dragSpeedMultiplier`；被拖拽者在移动阶段结束后同步到拖拽者权威位置/速度/朝向（服务端权威、确定性），并写入位姿历史。倒地者自身移动输入被忽略。
- 客户端键位 `F` 调用 `sendMedicalRequest(DragToggle, 0)`；`MedicalHud` 显示拖拽提示/拖拽中目标。

## 5. Medic Kit 与放置治疗包

- 仅 Medic 可用（`ClassID=medic` 或 `classes.json` 的 `kit/medic_kit`）；非 Medic 请求拒绝 `not_medic`。
- **持续治疗**（action=5 开关）：激活后持续 `medicKitDurationSeconds`，对 `medicKitRange` 内存活同队（含自身）玩家按 `medicKitHealPerSecond` 回血，不超过 `MaxHealth`，不治疗倒地/阵亡玩家；激活时开始 `medicKitCooldownSeconds` 冷却；再次请求停止（不返还冷却）。
- **放置治疗包**（action=6）：在 Medic 当前位置生成放置物（ID 递增、队伍/位置、`health=medicKitHealth`、`radius=medicKitPlaceRadius`、`healPerSecond=medicKitPlaceHealPerSecond`、`expireTick=tick+ceil(duration×TickRate)`）；每名玩家同时存在上限 `medicKitMaxActive`，放置后进入 `medicKitPlaceCooldownSeconds` 冷却；超上限拒绝 `kit_limit`。每个 tick 对范围内的存活同队玩家回血（上限 `MaxHealth`），到期自动移除（`MedicKitRemoved` text=`expired`）。`Room.DamagePlacedKit(kitID, damage, actorID)` 支持敌方/后续武器破坏，HP 归零移除（`destroyed`）。
- **同步与清理**：`MedicalState.Kits` 列出所有存活治疗包（id/owner/team/pos/health/maxHealth/remainingMs/radius）；放置/移除广播 `MedicKitPlaced`（31）/`MedicKitRemoved`（32）；治疗生效广播 `MedicalHeal`（30，`targetId`、`actorId`=来源、`param1`=1 持续/2 放置、`value`=本次回血）。玩家离线/重生时清除其名下治疗包（`owner_left`/`respawn`），重生同时清空医疗冷却/动作/拖拽/流血状态并回满绷带。
- **无无限治疗**：持续时长/冷却/范围/HP 上限/治疗包数量上限/存活时长/可破坏/清理共同约束，回血采用每 tick 确定性累积（浮点累积转整数），不会超过最大生命。

## 6. 重生点完整体系与提供器扩展

`Room.spawnOptionsLocked(player)` 依次生成：基地 → 己方据点（未禁用时，敌方进入占领区即 `spawn_locked`）→ 已注册提供器（默认顺序：小队成员(2)、队长信标(3)、载具(4)，随后是 `RegisterSpawnProvider` 追加的自定义提供器，按选项 ID 去重）。每个 `SpawnOption` 含 `ID/Kind/Team/Locked/Available/Reason/Name/Pos/Yaw`。

| Kind | ID 约定 | 来源与可用条件 |
| --- | --- | --- |
| 0 基地 | `base` | 地图 `spawnZones` 确定性选择（`(playerID+respawnCount) % points`），始终可用 |
| 1 据点 | `cp:<pointId>` | 己方归属据点；`spawnLocked` 时 `Available=false, Locked=true, Reason=spawn_locked`；`disableControlPointSpawn` 可关闭 |
| 2 小队成员 | `squad:<playerId>` | 同小队成员（T27 `squad.Manager`）；成员阵亡 `member_dead`、倒地 `member_downed`、正在拖拽/被拖拽/救起（`squadSpawnBlockWhileBusy`）`member_busy`、可选交战限制（`squadSpawnCombatBlockSeconds`，最近造成/承受伤害时刻）`member_in_combat`；位置/朝向取成员权威状态 |
| 3 队长信标 | `beacon:<id>` | `Room.SetSpawnBeacon(SpawnBeacon{ID,Team,SquadID,Pos,Yaw,Health,MaxHealth,Destroyed,ExpireTick})` 注册（T28 复用）；`SquadID` 为空表示队级信标；被摧毁 `beacon_destroyed`、过期 `beacon_expired`；`RemoveSpawnBeacon`/`DamageSpawnBeacon` 可销毁/移除。`beaconDemo=true` 且未注册显式信标时生成 `beacon:demo-blue/red` 占位 |
| 4 载具 | `vehicle:<id>` | `Room.SetVehicleSpawnPoints(team, []VehicleSpawnPoint)` 注册（T30 复用；`Available/Reason` 控制不可用原因如 `vehicle_destroyed`）；`vehicleDemo=true` 且未注册时生成 `vehicle:demo-blue/red` 占位 |
| 自定义 | 提供器返回 | `Room.RegisterSpawnProvider(SpawnProvider{Kind(), Options(SpawnContext)})` 或 `SpawnProviderFunc`；`SpawnContext` 提供只读的玩家/小队/据点/信标/载具/配置快照，供 T28/T30 等复用，禁止在提供器内回调 Room 加锁方法 |

- **重生请求裁决** `Room.RequestRespawn(playerID, spawnID)`：对局结束 `match_finished`、非死亡 `not_dead`、冷却 `cooldown`、不存在的出生点 `invalid_spawn`、被锁 `spawn_locked`、提供器不可用返回 `*SpawnUnavailableError{Reason}`（`errors.Is(err, ErrSpawnUnavailable)`，`Reason` 即 `member_downed`/`beacon_destroyed`/`vehicle_unavailable` 等）。拒绝全部计入 `RespawnRejectCounts/Log`、广播 `RespawnDenied`（`text`=原因，`param1`=剩余冷却毫秒）并强制刷新 `MatchState`。
- **重生成功**：按选项位置/朝向（基地确定性算法；其他类型取选项 `Pos/Yaw` 并贴合地形高度）放置玩家；应用待生效配装、恢复满血/护甲/绷带、重置武器/位姿历史、清空倒地/流血/拖拽/医疗动作/冷却/治疗包；`RespawnCount++`、广播 `PlayerSpawned`（`param1`=kind）、`PlayerLoadoutChanged`、`WeaponSwitched` 并刷新 `MatchState`/`MedicalState`/`LoadoutState`/`SquadState`。
- **测试开关**：`beaconDemo`/`vehicleDemo` 默认关闭；测试可在 `room.Config.Medical`/`game.Config.Medical` 中开启，Compose E2E 通过 `GAME_MEDICAL_BEACON_DEMO=true`、`GAME_MEDICAL_VEHICLE_DEMO=true` 开启。

## 7. 协议（append-only，协议版本仍为 1）

- `MessageType.MedicalRequest = 25`（C→S 可靠）：`action`(1 uint32)、`targetId`(2 uint32)。动作码：0 拖拽切换、1 释放拖拽、2 绷带自疗、3 救起、4 放弃、5 Medic Kit 持续治疗开关、6 放置治疗包、7 取消。
- `MessageType.MedicalState = 26`（S→C 可靠个性化，默认 `MedicalStateInterval=6` = 10Hz + 状态变化强制）：`tick`(1)、`playerId`(2)、`downed`(3)、`dead`(4)、`health`(5)、`maxHealth`(6)、`bleedingRemainingMs`(7)、`bandages`(8)、`maxBandages`(9)、`bandageCooldownMs`(10)、`action`(11: 0/1 自疗/2 救起)、`actionTargetId`(12)、`actionProgress`(13 double)、`beingRevivedBy`(14)、`reviveProgress`(15 double)、`draggedBy`(16)、`draggingTargetId`(17)、`medicKitActive`(18)、`medicKitRemainingMs`(19)、`medicKitCooldownMs`(20)、`medicKitPlaceCooldownMs`(21)、`kits`(22 repeated `MedicalKitState`：1 id/2 ownerId/3 team/4..6 pos/7 health/8 maxHealth/9 remainingMs/10 radius)、`canGiveUp`(23)。
- `MatchState` 追加字段：16 `downed` bool、17 `bleedRemainingMs` uint32；`SpawnOption` 追加字段：5 `reason` string、6 `name` string；`SpawnKind` 追加 2 小队成员/3 信标/4 载具。
- `AuthorityState`/`Snapshot` 实体 `Flags` 追加 bit7 `Downed`（`AuthorityFlagDowned=1<<7`；bit6 为 T30 `Riding`）。
- `EventKind` 追加：`PlayerDowned=42`（actor=击倒者，target=倒地者，param1=武器，param2 bit0 爆头，value=伤害）、`PlayerRevived=43`（actor=施救者，target=被救起者，param1=施救者剩余绷带，value=目标 HP）、`BandageUsed=44`（actor=target=使用者，param1=剩余绷带，value=实际恢复量）、`DragChanged=45`（actor=拖拽者，target=被拖拽者，param1=1 开始/0 结束，text=原因）、`MedicalHeal=46`（actor=来源，target=受治疗者，param1=1 持续/2 放置，value=本次回血）、`MedicKitPlaced=47`（actor=放置者，target/param1=治疗包 id，pos*=位置）、`MedicKitRemoved=48`（actor=操作者，target=治疗包 id，text=原因）、`MedicalDenied=49`（actor=请求者，target=目标，text=拒绝原因，param1=action）。
- 事件语义补充：`PlayerDied` 额外携带 `text`=`bled_out`/`give_up`（仍在最终死亡时广播）；`PlayerDowned` 取代原先“HP 归零即 PlayerDied”。
- `shared/protocol/golden.json` 追加 `medical_request`、`medical_state`、`event_player_downed`、`event_player_revived`、`event_medical_denied`、`match_state_medical` 向量；Go/TS golden 测试同步。

## 8. 客户端 HUD 与交互

- `client/src/protocol/medical-state.ts`：`MedicalRequest`/`MedicalState` 编解码与动作/状态常量，`MessageType` 25/26、`EventKind` 42–49、`SpawnKind` 2–4、`AuthorityFlags.Riding=1<<6`/`Downed=1<<7`。
- `GameSession`：解码 `MedicalState` 进 `getDebug().medical`；提供 `sendMedicalRequest(action,targetId)`；键位 `F` 拖拽/释放、`H` 绷带自疗、`G` 持续治疗开关、`P` 放置治疗包、`X` 放弃；倒地/阵亡时本地输入（移动/开火/换弹等）归零并禁止本地开火视觉，仅发送医疗/社区消息；语音/聊天链路不受影响。
- `MedicalHud`（独立组件，嵌入 `BattleHud`）：倒地/流血倒计时、输入受限提示、被拖拽/被救起进度条、放弃按钮；绷带数量/上限/冷却/自疗按钮与进度；拖拽提示/拖拽中目标；Medic Kit 持续治疗状态/冷却/倒计时、放置治疗包按钮、存活治疗包列表；固定 `data-testid`（`medical-hud`、`medical-status`、`medical-downed`、`medical-bleed`、`medical-input-restricted`、`medical-dragged-by`、`medical-being-revived`、`medical-revive-progress`、`medical-give-up`、`medical-bandages`、`medical-bandage-self`、`medical-bandage-cooldown`、`medical-action-progress`、`medical-drag-hint`、`medical-dragging`、`medical-medic-kit`、`medical-kit-state`、`medical-kit-toggle`、`medical-kit-place`、`medical-kit-list`、`medical-kit-<id>` 等）。
- `BattleHud`：倒地时存活状态显示“倒地”、隐藏准星、绷带显示当前/上限；`NetPanel` 传入医疗回调并显示医疗调试行；`MatchHud` 支持小队成员/信标/载具出生点标签与不可用原因（`重生锁定`/`队友已倒地`/`队友已阵亡`/`队友正忙`/`队友正在交战`/`信标已被摧毁`/`载具不可用`等），倒计时沿用服务器 `respawnRemainingMs`。
- `CombatEffects`/`EventFeed`：处理 `PlayerDowned`/`PlayerRevived`/`BandageUsed`/`DragChanged`/`MedicKitPlaced`/`MedicKitRemoved`/`MedicalDenied`，更新本地倒地/生命状态与 HUD 播报。
- 现有 HUD/战斗/渲染/音频/语音/小队/配装/服务器列表/登录逻辑保持不变，医疗 UI 为独立组件以降低并行开发冲突。

## 9. 测试与验证

- Go `internal/medical/config_test.go`：默认配置与 `shared/data/medical.json` 一致性、overlay、tick 换算、非法参数拒绝。
- Go `internal/room/room_medical_test.go`：
  - 倒地→流血死亡→扣 1 票与 5s 重生延迟（49 tick 仍冷却、第 50 tick 可重生）；
  - 被救起不扣票 vs 放弃/流血死亡扣票；
  - 绷带数量差异（Medic 20 vs 其他 5–6）、自疗 +40、上限封顶、冷却、无绷带、满血拒绝、Medic 2 倍速自疗/救起；
  - 倒地输入限制与审计（不能移动/开火 `downed` 拒绝，不能自疗/救起/拖拽/医疗包，允许放弃）；
  - 拖拽距离/同队/倒地/死亡/占用校验、自动选最近目标、速度限制、位置同步跟随、释放与超距自动断开；
  - 重复/并发救起幂等与单次消耗无复制/无限治疗漏洞；
  - Medic Kit 持续治疗/范围/上限/冷却/过期与放置治疗包数量上限/范围/过期/破坏/重生清理；
  - 重生点提供器：基地/据点 spawn lock/小队成员（倒地/忙碌/交战限制）/信标（demo 与显式、摧毁、过期）/载具/自定义 provider 注册；不可用原因拒绝审计；
  - 完整链路（倒地→拖拽→救起→自疗→Medic Kit/治疗包）确定性与 `Room.Digest()` 一致性、非法操作审计。
- Go `internal/game/medical_test.go`：真实 WebSocket 网关 + headless 客户端完整链路（倒地→拖拽→救起→自疗→Medic Kit/治疗包→放弃扣票→5s 冷却→完整重生点选择→信标重生与状态重置），并覆盖 `MedicalState`/`MatchState`/事件下发。
- 客户端 vitest：`client/src/protocol/medical.test.ts`（medical 编解码/编号/golden 同步）、`client/src/ui/MedicalHud.test.tsx`（倒地 HUD/拖拽/救起进度/绷带/Medic Kit/完整重生点标签与原因/BattleHud 集成）。
- 浏览器 E2E：`client/e2e/medical.spec.ts` + `client/playwright.medical.config.ts`（真实 Compose 栈 + Chromium + 2 个 headless 客户端；覆盖倒地→拖拽跟随→救起（HUD 进度/不扣票）→自疗 +40→Medic Kit/治疗包→再次倒地放弃扣票→重生点 UI 含基地/小队成员/信标/载具与 5s 倒计时→信标重生状态重置）。运行：

```bash
cp .env.example /tmp/bb-t20-e2e.env
cat >> /tmp/bb-t20-e2e.env <<'EOF2'
GAME_MATCH_DURATION_SECONDS=300
GAME_MEDICAL_BEACON_DEMO=true
GAME_MEDICAL_VEHICLE_DEMO=true
EOF2
docker compose --env-file /tmp/bb-t20-e2e.env up -d --build
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:medical
docker compose --env-file /tmp/bb-t20-e2e.env down -v
```

- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 10. 已知限制与后续接口

- T28 队长信标：已通过 `room_squad_beacon.go` 接入完整队长信标（放置/冷却/唯一性/可摧毁/小队清理/重生点/同步/UI/渲染）；`Room.SetSpawnBeacon` / `DamageSpawnBeacon` / `RemoveSpawnBeacon` 仍保留用于显式/测试信标，`SpawnProvider` 扩展点保持向后兼容。详见 `docs/dev/squad-beacon.md`。
- T30 载具：`Room.SetVehicleSpawnPoints` 与 `SpawnProvider` 供载具系统提供“载具内”重生点；当前 demo 仅占位。
- 治疗包破坏当前提供 `Room.DamagePlacedKit` API（敌方武器/爆炸接入留待后续工具/爆炸票）；治疗包同步已包含在 `MedicalState.Kits` 与放置/移除事件中。
- 语音/文字聊天沿用既有 T30/T37 语音链路，倒地不会屏蔽语音帧或聊天；客户端 `MedicalHud` 不拦截语音 PTT 键位。
