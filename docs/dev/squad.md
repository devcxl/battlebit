# 小队基础系统（T27 / Issue #78）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.7（小队系统）、§7.6（重生点，T28 接口）、§3.4（常发实体/AOI）、§5.1（React/3D 边界）
- 服务端：`server/internal/squad`（权威成员关系与规则）、`server/internal/room/room_squad.go`（房间集成/状态广播/审计/常发）、`server/internal/protocol/squad_state.go`（协议编解码）、`server/internal/game/session.go`（网关消息分发）
- 客户端：`client/src/protocol/squad-state.ts`、`client/src/net/game-client.ts`、`client/src/net/event-feed.ts`、`client/src/ui/SquadHud.tsx`、`client/src/ui/squad-model.ts`、`client/src/ui/BattleHud.tsx`、`client/src/ui/NetPanel.tsx`
- 测试：`server/internal/squad/squad_test.go`、`server/internal/room/room_squad_test.go`、`server/internal/game/squad_test.go`、`client/src/ui/SquadHud.test.tsx`、`client/src/protocol/protocol.test.ts`、`client/src/net/event-feed.test.ts`、`client/e2e/squad.spec.ts`

## 1. 数据模型与规则

- 每队（蓝/红）下可有多个小队；每队上限 **8 人**（`room.Config.SquadMaxMembers` 默认 8，超过 8 拒绝配置）。
- `squad.Manager` 维护：`squads`（id → `Squad{ID, Team, LeaderID, Members}`）、`memberOf`（玩家 → 小队 id）、队伍内递增序号；成员列表按玩家 id 升序保持确定性。
- 小队 id 确定性生成：蓝队 `blue-1`、`blue-2`…，红队 `red-1`…（按创建顺序递增）。
- **队长身份与兵种无关**（任意兵种可担任；成员 `classId` 取 T17 权威 `Player.ClassID`，如 assault/medic/engineer/support/recon）。
- **创建队长**：创建者默认成为队长。
- **加入**：
  - `create`：未在队时创建新小队并成为队长；已在队拒绝（`already_in_squad`）。
  - `join`：加入指定小队；拒绝不存在（`squad_not_found`）、跨队（`cross_team`）、满员（`squad_full`）、已在队（`already_in_squad`）。
  - `auto`（自动分配）：加入本队创建顺序中第一个未满小队；若都满则新建小队并成为队长；已在队拒绝（`already_in_squad`）。
  - 同一玩家不会重复加入或同时属于两个小队（`memberOf` 单索引）。
- **离开与队长变更**：
  - 非队长离开：从成员列表移除，队长不变。
  - 队长离开且仍有成员：队长**确定性转移**给剩余成员中玩家 id 最小者，产生 `SquadLeaderChanged` 事件。
  - 最后一名成员离开：小队删除（解散），从队伍列表移除，无残留。
  - 未在队时离开被拒（`not_in_squad`）。
- **清理**：玩家断线（`Room.Leave`）、换队（`Room.SetPlayerTeam`）都会自动移出当前小队并按上述规则转移队长/解散，同时强制刷新小队状态；不留成员索引、小队对象或状态残留。
- **预留下游接口（T28/T29）**：`Room.SquadOf(playerID)` 返回小队 id/队伍/队长/成员，`Room.SquadMembers(playerID)` 返回排好序的成员 id，`Room.TeamSquads(team)` 返回队伍小队列表；`Room.SquadStateForPlayer` 返回完整状态。

## 2. 协议（append-only，协议版本仍为 1）

- `MessageType.SquadState = 15`（S→C 可靠，按玩家个性化，默认每 6 tick = 60Hz 下 10Hz 下发；成员变化/被拒强制下一次快照阶段立即下发，与 `MatchState` 同边界）：
  - `tick`(1)、`squadId`(2，空=未在队)、`team`(3)、`leaderId`(4)
  - `members`(5) repeated `SquadMember`：`playerId`(1)、`team`(2)、`leader`(3)、`alive`(4)、`downed`(5，T20 医疗预留，当前 false)、`health`(6)、`posX/Y/Z`(7/8/9)、`yaw`(10)、`classId`(11，T17 五兵种 id)
  - `squads`(6) repeated `SquadSummary`：`id`(1)、`team`(2)、`leaderId`(3)、`memberCount`(4)、`maxMembers`(5)、`full`(6)（本队小队列表，供 HUD 加入/满员显示）
- `MessageType.SquadRequest = 16`（C→S 可靠）：`action`(1：0 自动/1 创建/2 加入/3 离开)、`squadId`(2)。
- 事件（`Event` 类型 4，可靠广播，append-only）：
  - `SquadJoined = 22`：`actorId`=玩家；`text`=小队 id；`param1`=队伍；`param2`=队长 id。
  - `SquadLeft = 23`：`actorId`=玩家；`text`=小队 id；`param1`=剩余队长 id（0 表示无）；`param2`=1 表示小队解散。
  - `SquadLeaderChanged = 24`：`actorId`=新队长；`targetId`=原队长；`text`=小队 id。
  - `SquadRequestDenied = 25`：`actorId`=玩家；`text`=拒绝原因（`already_in_squad`/`squad_not_found`/`squad_full`/`cross_team`/`not_in_squad`/`invalid_action`）；`param1`=请求 action。
- `shared/protocol/golden.json` 追加 `squad_state`、`squad_request` 向量；Go/TS 双端编解码与 golden 测试一致。

## 3. 状态同步与常发

- 成员状态由服务器权威状态机生成：`alive = !Dead`、`health`、位置/朝向来自房间内权威 `Player`（死亡/重生/移动后随 10Hz `SquadState` 刷新；`downed` 字段预留给 T20 倒地）。
- 小队成员全部加入 AOI 常发集合：房间 `aoi.Config.AlwaysSend` 闭包始终追加 `squad.MemberIDs(listenerID)` 与外部 `Room.SetAlwaysSend` 注入的 id，因此队内成员（即使相距超过 AOI 半径）不会被快照裁剪。
- 客户端 `GameSession` 解码 `SquadState` 保存最近状态并通过 `getDebug().squad` 暴露；拒绝事件保存为 `squadDenied`（本地玩家收到新操作/成功事件时清除），不进入 React 高频状态树。
- 客户端通过 `NetPanel` 的 `useThrottledSessionDebug`（100ms/10Hz）采样渲染 HUD。

## 4. 审计与非法操作

`Room.RequestSquad` 在房间锁内裁决；拒绝时：
- 写入 `respawn` 风格的 `SquadRejectCounts()`（按原因计数）与 `SquadRejectLog()`（最近 256 条，含 tick/player/action/squadId/reason）；
- 输出服务端日志 `squad: rejected ...`；
- 广播 `EventSquadRequestDenied` 并强制下一次状态刷新；
- 不断开连接、不修改玩家状态（无残留）。
非法操作覆盖：加入不存在/跨队/满员、重复创建/加入/自动加入、未在队离开、无效 action。

## 5. 客户端 HUD

`SquadHud`（嵌入 `BattleHud`，Portal 到 `document.body`，`NetPanel` 传入 `sendSquadRequest` 回调）：
- 当前状态：未加入/当前小队 id/队长/队伍；拒绝提示（中文原因，`data-testid="squad-error"`）。
- 操作：未在队显示「创建小队」；在队显示「离开小队」；本队小队列表每行显示 id/队长/人数/`已满`，按钮在满员或已在队时禁用（分别标注「已满」「需先离队」），点击发送 `SquadRequest`。
- 成员列表：玩家 `#id`（本人标注「你」）、队长标识、兵种（按 T17 共享 `classes.json` 显示兵种名，如突击兵/医疗兵）、存活/倒地/死亡、HP、与本地玩家的水平距离、服务器位置坐标。
- 固定 `data-testid`：`squad-hud`、`squad-status`、`squad-create`、`squad-leave`、`squad-list`、`squad-row-<id>`、`squad-join-<id>`、`squad-members`、`squad-member-<playerId>`、`squad-error`。

## 6. 测试

- Go `internal/squad/squad_test.go`：创建/加入/离开、满员与跨队/不存在/重复拒绝、确定性队长转移、空队解散、自动加入顺序、换队/移除清理、原因映射。
- Go `internal/room/room_squad_test.go`：房间内生命周期、状态/事件/死亡与位置同步、容量与审计计数/日志、AOI 常发不裁剪、离队/换队清理无残留、10Hz 状态节流边界、强制刷新。
- Go `internal/game/squad_test.go`：真实网关多客户端（3 客户端）状态一致（队长/成员/死亡状态）、跨队拒绝事件+审计、队长转移、解散与未在队离队拒绝。
- 客户端 vitest：`SquadHud.test.tsx`（状态/成员/操作/满员禁用/拒绝提示/view-model）、`protocol.test.ts`（消息/事件编号与 round-trip）、`event-feed.test.ts`（小队事件播报）、golden 测试。
- 真实网关/浏览器 E2E：`client/e2e/squad.spec.ts` + `client/playwright.squad.config.ts`。

## 7. 浏览器 E2E 运行

```bash
# 真实 Compose 栈（与 playable E2E 相同；对局时长可调大避免中途结算）
cp .env.example /tmp/bb-t27-e2e.env
printf '\nGAME_MATCH_DURATION_SECONDS=300\n' >> /tmp/bb-t27-e2e.env
docker compose --env-file /tmp/bb-t27-e2e.env up -d --build

PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:squad

docker compose --env-file /tmp/bb-t27-e2e.env down -v
```

用例覆盖：浏览器登录 → 加入房间（若初始空房已被回收，先加入后会按需建房）→ 8 个同队 headless 填满一小队 → HUD 显示 `已满` 禁用 → 浏览器非法加入满员小队被服务器拒绝并显示错误 → 浏览器创建小队 → 另一 blue 客户端离队并加入 → HUD 看到成员存活/位置/距离且与 headless 收到的权威状态一致 → 浏览器离开（队长转移、无残留）→ 最后成员离开解散。
本地真实 Compose 实测：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:squad` 通过（1 passed，约 30s）。

## 8. 已知限制/后续

- 兵种已接入 T17：小队成员 `classId` 来自服务器权威 `Player.ClassID`，HUD 以 `classes.json` 显示；T17 的队级队长身份（`IsCaptain`）与 T27 的每小队队长（`leaderId`）并存。完整倒地/流血/救起（T20）尚未合并：`downed=false` 为预留字段。
- 本票不实现队长信标、小队重生点选择、标记与文字聊天（T28/T29）；`Room.SquadOf`/`SquadMembers`/`TeamSquads` 已暴露给这些模块。
