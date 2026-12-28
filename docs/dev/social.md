# 标记与文字聊天（T29 / Issue #80）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.8（语音与社交玩法规则）、§3.1（传输/可靠流）、§3.4（事件/常发）、§7.7（小队）、§5.1（React/3D 边界）
- 服务端：`server/internal/protocol/social.go`、`server/internal/room/room_social.go`、`server/internal/room/config.go`、`server/internal/game/session.go`、`server/internal/game/room.go`、`server/cmd/game/main.go`
- 客户端：`client/src/protocol/social.ts`、`client/src/net/game-client.ts`、`client/src/render/world-markers.ts`、`client/src/render/world-renderer.ts`、`client/src/ui/social-model.ts`、`client/src/ui/ChatHud.tsx`、`client/src/ui/MarkerHud.tsx`、`client/src/ui/BattleHud.tsx`、`client/src/ui/NetPanel.tsx`
- 测试：`server/internal/room/room_social_test.go`、`server/internal/game/social_test.go`、`client/src/protocol/social.test.ts`、`client/src/ui/ChatHud.test.tsx`、`client/src/ui/MarkerHud.test.tsx`、`client/src/render/world-markers.test.ts`、`client/e2e/social.spec.ts`
- 协议：`docs/dev/protocol.md` §2、§5.2、§5.9；`shared/protocol/golden.json`

## 1. 文字聊天

### 1.1 频道与隔离（服务端权威）

| 频道 | 值 | 可见/接收范围 | 发送条件 |
| --- | --- | --- | --- |
| All（全部） | 0 | 房间内所有真实玩家 | 任意玩家 |
| Team（队伍） | 1 | 仅与发送者同队的玩家 | 任意有队伍玩家 |
| Squad（小队） | 2 | 仅与发送者在同一小队的成员 | 必须已加入小队，否则 `not_in_squad` |

- 客户端只发送 `ChatSend{channel, text}`，**不携带发送者/队伍/小队/时间**；服务端 `Room.RequestChat` 从房间权威状态填充 `ChatMessage`，无法伪造发送者、队伍、小队或向无权限频道旁路。
- 消息按受众个性化投递到可靠流（`ChatMessage` 消息类型 20），不会像全局事件那样广播给无关玩家。
- 发送者本人也在受众内（收到权威回显，客户端不本地伪造消息）；`squadId` 为发送者当时小队 id（未在队为空）。
- 在线投递，不做历史持久化；客户端仅在内存保留本次连接最近 50 条消息（有界）。

### 1.2 校验与拒绝（不踢连接）

- 文本先做 UTF-8 合法性、去首尾空白（`strings.TrimSpace`），然后校验：
  - 非空 → 否则 `empty`；
  - 拒绝控制字符/格式字符（Unicode `Cc`、`Cf`、DEL，含换行/制表符/零宽字符）→ `control_chars`；
  - 长度按 **字符（rune）** 计，上限默认 **200**（`ChatConfig.MaxLength`，可配 1–2000）；超长**直接拒绝**（不截断、不静默裁剪）→ `too_long`；
  - 非法 UTF-8 → `invalid_utf8`；未知频道 → `invalid_channel`；无队伍 → `no_team`；Squad 频道未在队 → `not_in_squad`。
- 拒绝时写入房间审计 `ChatRejectCounts()`（按原因计数，可观测）与 `ChatRejectLog()`（有界最近 256 条：tick/player/channel/reason/length），记录服务端日志 `chat: rejected ...`，并向请求者单发 `EventChatRejected`（含原因和频道），**不断开连接、不修改其他状态**。

### 1.3 限流与洪泛稳定性

- 每玩家每频道独立 token bucket（`Player.chatTokens[3]`），在房间 tick 时间确定性补充（每次 `Step` 不依赖墙钟）：
  - `ChatConfig.RateBurst` 默认 3（每个频道初始突发 3 条）；
  - `ChatConfig.RatePerSecond` 默认 1 条/秒（按 tickRate 换算每 tick 补充）。
- 桶空拒绝 `rate_limited`（审计 + 定向 `EventChatRejected`，不消耗 token、不影响其他频道桶）。
- 稳定性边界：消息处理为常数时间且有界；拒绝审计环形 256；接收方队列在 `Step` 的 AOI/快照阶段统一 flush 清空；网关另有每连接 240 突发/120 条/秒与 4096B 帧上限，超限断开。Go 测试覆盖 600 条洪泛消息下审计有界、无消息泄漏、主输入通道/权威状态仍正常；网关测试覆盖限流后连接仍存活且主 tick 继续推进。

## 2. 世界标记（标记/标点）

### 2.1 规则

- 任意存活玩家（队长与队员均可，无兵种限制）可放置/删除标记；阵亡时放置被拒 `dead`。
- 标记类型（可扩展，新增只追加编号）：`1 敌情 / 2 地点 / 3 进攻 / 4 防守`。
- 数据：世界坐标 `posX/Y/Z`（米）、朝向 `yaw`、发送者 `ownerId`、队伍 `team`、小队 `squadId`、类型/范围、创建 tick、过期 tick；服务端生成单调 id。
- 可见范围（两种 scope）：
  - `Team`（0，默认）：同队所有玩家可见（队长与队员标记均全队可见）；
  - `Squad`（1）：仅发送者当前小队的成员可见；未加入小队时放置被拒 `not_in_squad`；非小队成员看不到。
  - 敌队玩家永远看不到（`MarkerState` 由服务器按接收者队伍/小队个性化裁剪，不发送给敌方）。
- 生命周期与上限：
  - **TTL**：默认 15s（`MarkerConfig.TTLSeconds`，按 tickRate 换算为 tick，`expireTick = createdTick + ttlTicks`），到期在 tick 中清理并触发状态同步；
  - **冷却**：每玩家放置冷却默认 60 tick（1s，`CooldownTicks`，可为 1 近似关闭）；
  - **每玩家上限**：默认 4（`MaxPerPlayer`），超过时**覆盖最旧的自有标记**；
  - **房间总上限**：默认 128（`MaxActive`），超限拒绝 `marker_limit`（稳定性边界）；
  - **位置校验**：坐标/朝向有限（拒绝 NaN/Inf），x/z 在地图可玩范围内、y 在合理范围 [-100, 1000]，距玩家不超过 `MaxRange`（默认 600m，0 关闭范围校验）→ 否则 `invalid_position` / `out_of_range`；
  - **删除**：仅标记拥有者可删除（`not_owner`）；不存在/已过期 `not_found`；删除不受冷却限制；
  - **清理**：玩家断线（`Leave`）、换队（`SetPlayerTeam`）移除其全部标记；离开小队/被移出小队移除其 Squad scope 标记（Team scope 保留）；过期标记自动清理。
- 拒绝时写入 `MarkerRejectCounts()`/`MarkerRejectLog()`（有界 256 条），日志 `marker: rejected ...`，向请求者单发 `EventMarkerRejected`，不断开连接。

### 2.2 协议与同步

- 协议消息（append-only）：`ChatSend`（19）、`ChatMessage`（20）、`MarkerRequest`（21）、`MarkerState`（22），事件 `ChatRejected`（33）、`MarkerRejected`（34）；字段见 `docs/dev/protocol.md` §5.9。`shared/protocol/golden.json` 追加 `chat_send`、`chat_message`、`marker_request_place`、`marker_request_delete`、`marker_state` 向量，Go/TS 双端编解码与 golden 测试一致。
- `MarkerState` 是全量个性化快照（`tick` + 该玩家可见且未过期的标记，按 id 升序）：
  - 玩家加入（`joinLocked` 强制）→ 下一个 tick 下发；
  - 标记放置/删除/覆盖/过期/清理（`markerDirty`）→ 下一个 tick 向所有真实玩家下发各可见性状态；
  - 周期刷新默认每 60 tick（1s，`StateInterval`）下发，保证客户端倒计时/过期与服务端同步。
- 客户端 `GameSession` 解码并保存最近 `MarkerState`（及 `ChatMessage` 有界日志、拒绝原因），通过 `getDebug()` 以 10Hz 暴露给 React；不进高频 React 状态树。

## 3. 客户端 UI 与 Three.js 世界标记

- `GameSession` 新增：`sendChat(channel,text)`、`placeMarker(type,scope)`（按本地预测位置与朝向前方 12m 推算目标点）、`deleteMarker(id)`、`sendMarkerRequest(...)`；处理 `ChatMessage`/`MarkerState`/`ChatRejected`/`MarkerRejected`，`debug.chatMessages/chatRejected/markers/markerRejected` 经 `useThrottledSessionDebug` 10Hz 采样。
- `ChatHud`（嵌入 `BattleHud`，Portal 到 body）：
  - All/Team/Squad 频道切换（`chat-channel-all/team/squad`）、输入框（`chat-input`，Enter 发送）、消息列表（`chat-messages`，显示频道标签/发送者/时间/正文，自动滚动）、发送按钮（`chat-send`）；
  - 错误/限流提示（`chat-error`）：本地空消息提示，以及服务器 `ChatRejected` 原因中文化（`rate_limited`/`too_long`/`control_chars`/`not_in_squad` 等）。
- `MarkerHud`（嵌入 `BattleHud`）：
  - 类型选择（`marker-type-1..4`）、范围选择（`marker-scope-team/squad`，未加入小队时小队按钮禁用）、放置按钮（`marker-place`）；
  - 快捷标记：默认按键 `Z`（`KeyZ`），可点「改键」重新绑定并持久化到 `localStorage`（`bb_marker_shortcut`）；鼠标中键亦可快捷放置；输入框/面板内输入不触发；
  - 标记列表（`marker-list`/`marker-row-<id>`）：类型、拥有者（自己显示「你」）、范围、距离、剩余倒计时（由服务器 tick 与 expireTick 计算 `⌈(expireTick-tick)/60⌉s`）、自有标记显示删除按钮（`marker-delete-<id>`）；
  - 服务器拒绝提示（`marker-error`，如冷却/距离/上限/只能删除自己的标记）。
- Three.js 层（`world-markers.ts` / `world-renderer.ts`）：
  - `computeWorldMarkers` 新增 `markerState` 输入，生成 `kind: 'ping'` 标记（key `ping:<id>`）：类型/拥有者文本、范围+剩余秒数副文本、队伍色、世界位置（y+1.2m）、距离、`markerType/markerScope/expireTick/remainingSeconds`；客户端也本地过滤 `expireTick <= state.tick` 的过期标记；
  - `WorldMarkersView` 为 ping 创建/复用/刷新/移除 Sprite（签名含剩余秒数），`__worldDebug.getMarkerDebug()` 新增 `pings` 计数与 entries（kind=`ping`），供 E2E 断言；位置/生命周期每帧直接从会话状态读取，不写 React 状态。

## 4. 配置参数（均为可调设计参数，非官方事实）

| 参数 | 字段 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| 聊天最大长度 | `Chat.MaxLength` | `GAME_CHAT_MAX_LENGTH` | 200 字符 | 按 rune 计，超长拒绝 |
| 聊天突发 | `Chat.RateBurst` | `GAME_CHAT_RATE_BURST` | 3 | 每玩家每频道 token 桶容量 |
| 聊天恢复速率 | `Chat.RatePerSecond` | `GAME_CHAT_RATE_PER_SEC` | 1/s | 每玩家每频道 tick 时间补充 |
| 标记 TTL | `Marker.TTLSeconds` | `GAME_MARKER_TTL_SECONDS` | 15s | 到期自动清理并同步 |
| 标记冷却 | `Marker.CooldownTicks` | `GAME_MARKER_COOLDOWN_TICKS` | 60 tick (1s) | 每玩家放置最小间隔 |
| 每玩家标记上限 | `Marker.MaxPerPlayer` | `GAME_MARKER_MAX_PER_PLAYER` | 4 | 超出覆盖最旧自有标记 |
| 房间标记总上限 | `Marker.MaxActive` | `GAME_MARKER_MAX_ACTIVE` | 128 | 超限拒绝 `marker_limit` |
| 标记最大距离 | `Marker.MaxRange` | `GAME_MARKER_MAX_RANGE` | 600m | 距玩家范围校验（0 关闭，配置层 0 取默认） |
| 标记状态周期 | `Marker.StateInterval` | `GAME_MARKER_STATE_INTERVAL` | 60 tick (1Hz) | 周期个性化 `MarkerState` |
| 聊天历史 | 客户端有界 | — | 50 条 | 仅内存，不持久化 |

## 5. 测试与验证

```bash
# 服务端全量
cd server && go test ./... && go build ./...

# 客户端单测 / 类型 / 构建
npm run typecheck && npm test -- run && npm run build

# 真实 Compose 浏览器 E2E（Chromium）
cp .env.example /tmp/opencode/bb-t29-e2e.env
printf '\nGAME_MATCH_DURATION_SECONDS=300\n' >> /tmp/opencode/bb-t29-e2e.env
docker compose --env-file /tmp/opencode/bb-t29-e2e.env up -d --build
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:social
docker compose --env-file /tmp/opencode/bb-t29-e2e.env down -v
```

覆盖范围：

- Go `room_social_test.go`：三频道隔离（All 全员/Team 仅同队/Squad 仅小队，跨队与非小队旁路拒绝）、发送者/频道/队伍/小队/时间戳权威字段、空/控制字符/零宽/非法 UTF-8/超长（200 接受、201 拒绝）/无效频道拒绝与定向拒绝事件+审计、每频道独立令牌桶限流与补充、600 条洪泛下审计有界且主输入通道正常；标记放置/删除/可见范围（队伍/小队/敌方不可见）、非队长成员可放置、TTL 过期与状态同步、冷却、每玩家覆盖上限、房间总上限、位置/NaN/越界/距离/阵亡/非法类型与范围拒绝与审计、离队仅清理小队标记、换队/断线全量清理。
- Go `game/social_test.go`：真实 WebSocket 网关多客户端（蓝蓝红）聊天隔离/拒绝/限流后连接存活、标记同步与敌方不可见、非法标记拒绝、社交流量后主 tick 正常。
- 客户端 vitest：协议 social round-trip 与 append-only 编号/事件编号、golden 向量；`ChatHud` 频道切换/发送/消息展示/本地与服务器错误；`MarkerHud` 类型/范围/快捷按键/改键/禁用小队/列表倒计时/删除/拒绝提示；`world-markers` ping 模型/过期过滤/Three Sprite 增删更新与 debug pings。
- Playwright E2E（`client/e2e/social.spec.ts`，配置 `playwright.social.config.ts`）：真实 Compose 登录→加入→创建小队→同队/敌方 headless →浏览器 HUD 标点（队伍/小队范围）→Three.js ping 出现与 `__worldDebug` 断言→队友/同队/敌方可见性→非队长 headless 标点同步→HUD 删除同步→All/Team/Squad 三频道聊天收发与隔离→超长/限流错误提示→洪泛后连接与主 tick 正常。

### 本地实测结果（2026-12-28，本分支）

- `cd server && go test ./... && go build ./...`：全部通过。
- `npm run typecheck && npm test -- run && npm run build`：通过（58 个测试文件 / 335 个用例，含本票与 main 新增）。
- 真实 Compose + Chromium 159：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:social` 通过（1 passed，约 1.1 分钟）。

## 6. 已知限制/后续

- 昵称尚未随协议广播（与 T15/T27 一致），聊天/标记 UI 暂以 `玩家#id` 展示，待玩家昵称同步接入。
- 聊天不持久化历史，离线/重连后消息为空；不做屏蔽词/举报（规格 §1.2 非目标）。
- 标记暂不支持地图射线/视线遮挡校验（以地图边界 + 距离 + 有限值校验位置）；倒地状态由 T20 接入后可再细化（当前仅存活/阵亡两态）。
- 小队标记在玩家离开小队/换队/断线时清理；小队解散时保留其他成员的队伍标记（符合可见范围设计）。
