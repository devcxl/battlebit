# 小队重生信标（T28 / Issue #79）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.7（小队系统）、§7.6（重生点）、§3.4（常发实体/AOI）、§5.1（React/3D 边界）
- 配置数据：`shared/data/medical.json`（`squadBeacon*` 字段，全部为可调设计参数）；环境变量 `GAME_SQUAD_BEACON_COOLDOWN_SECONDS`、`GAME_SQUAD_BEACON_HEALTH` 可运行时覆盖
- 服务端：`server/internal/room/room_squad_beacon.go`（权威信标状态/放置/伤害/冷却/清理/同步/审计/确定性摘要）、`room_medical.go`（SpawnProvider 复用 `activeBeaconsLocked`）、`room_rules.go`（重生点裁决与敌方/非本小队拒绝审计）、`room_squad.go`（离队/解散清理）、`room_combat.go`/`room_destruction.go`/`room_engineer.go`（子弹/爆炸/RPG 伤害与 LOS）、`server/internal/combat/projectile.go`（信标 AABB 命中）、`server/internal/game/session.go`（`BeaconRequest` 分发）、`server/internal/game/client/client.go`（headless `SendBeaconRequest`）
- 协议：`server/internal/protocol/beacon_state.go`、`client/src/protocol/beacon-state.ts`、`shared/protocol/golden.json`（append-only，协议版本仍为 1）
- 客户端：`client/src/ui/BeaconHud.tsx`（独立组件，嵌入 `BattleHud`）、`client/src/net/game-client.ts`、`client/src/net/event-feed.ts`、`client/src/ui/MatchHud.tsx`（重生点/原因标签）、`client/src/render/world-markers.ts`（信标世界标记/HP 条）、`client/src/render/beacon-view.ts`（Three.js 3D 模型）、`client/src/render/world-renderer.ts`
- 测试：`server/internal/room/room_squad_beacon_test.go`、`server/internal/game/beacon_test.go`、`client/src/ui/BeaconHud.test.tsx`、`client/src/render/beacon-view.test.ts`、`client/src/render/world-markers.test.ts`、`client/src/net/event-feed.test.ts`、`client/src/ui/MatchHud.test.tsx`、`client/src/protocol/protocol.test.ts`/`golden.test.ts`、`client/e2e/beacon.spec.ts`（`playwright.beacon.config.ts`）

## 1. 设计参数

| 字段（medical.json） | 默认 | 含义 |
| --- | --- | --- |
| `squadBeaconCooldownSeconds` | `120` | 冷却时长（2 分钟）；放置成功开始计时，被摧毁时从摧毁 tick 重新计满 |
| `squadBeaconHealth` | `150` | 信标生命值（可被敌方武器/爆炸/RPG 摧毁） |
| `squadBeaconLifetimeSeconds` | `0` | 信标自然存活时长（秒）；0 表示无自然过期，直到被摧毁或小队清理 |
| `squadBeaconPlaceRange` | `3.0` | 请求位置相对队长权威位置的最大水平距离（米） |
| `squadBeaconRadius` | `0.5` | 信标命中/碰撞体积半径（米） |
| `squadBeaconHeight` | `1.5` | 信标命中/碰撞体积高度（米） |

同队（同小队）同时最多存在 **1 个**信标；不做 squad points/积分经济（放置不改变票数或分数）。

## 2. 权威规则

### 2.1 放置条件与审计

`Room.RequestSquadBeacon(playerID, BeaconRequest)` 在房间锁内串行裁决；仅 **小队队长**（T27 `squad.Manager` 的 `LeaderID`，任意兵种均可）可放置：

- `action != 0` → `invalid_action`
- 阵亡 → `dead`；倒地 → `downed`；载具内 → `in_vehicle`
- 不在小队 → `not_in_squad`；不是队长 → `not_leader`
- 小队已有活跃信标 → `beacon_exists`（同队同时 1 个，拒绝且不替换）
- 冷却中 → `cooldown`
- 请求位置（`HasPos=true`，否则使用队长权威位置）非有限值 → `invalid_position`；水平距离超过 `squadBeaconPlaceRange` → `out_of_range`；超出可玩地图边界 → `out_of_bounds`；与静态碰撞盒重叠 → `blocked`
- 合法位置贴地到 `HeightAt(x,z)`，朝向取队长当前 `yaw`，生成确定性 id `<squadId>-<seq>`（如 `blue-1-1`）

拒绝会写入 `Room.BeaconRejectCounts()` / `BeaconRejectLog()`（最近 256 条：tick/player/action/reason）、日志 `beacon: rejected ...`、广播 `EventBeaconDenied`（`param1`=action、`param2`=剩余冷却毫秒）并强制刷新请求者的下一次 `BeaconState`；不断开连接、不产生信标残留。成功率时广播 `EventBeaconPlaced`，置冷却 `now + cooldownTicks` 并强制全员 `BeaconState`。

### 2.2 冷却语义

- 放置成功：`cooldownEnd = tick + Ticks(cooldownSeconds, TickRate)`（默认 10Hz/60Hz 下分别 1200/7200 tick = 120000ms）。
- **被摧毁**：移除活跃信标，并从摧毁 tick **重新计满**冷却（`cooldownEnd = tick + cooldownTicks`）——即被毁后冷却立即生效，不能马上重新放置，需等待完整 2 分钟（可配）。
- 自然过期（lifetime>0）或小队解散移除：不重置冷却（保留原放置冷却剩余）。
- 冷却按 **小队** 记录（`beaconCooldowns[squadID]`），队长转移/成员离队不改变冷却。

### 2.3 可摧毁与伤害联动

- 信标是可被摧毁的独立权威实体（`SquadBeacon{ID,SquadID,Team,OwnerID,Pos,Yaw,Health,MaxHealth,CreatedTick,ExpireTick}`）。
- **子弹**：投射物阶段为所有活跃信标（含敌方/己方）生成 AABB 目标（队伍不同才可命中，友军子弹穿透）；命中按武器距离衰减伤害 `RawDamage` 扣血，并发 `BulletImpact(surface=beacon)` 与 `BeaconDamaged`/`BeaconDestroyed`。
- **爆炸**：`Room.ApplyExplosion` 对活跃信标按 T21 距离衰减曲线 + LOS 遮挡倍率结算伤害；RPG 爆炸 (`explodeRPGLocked`) 同样按变体衰减 + LOS 结算。
- **直接 API**：`Room.DamageSpawnBeacon(id, damage)`（兼容 T20 显式/测试信标）与 `Room.DamageSquadBeacon(id, damage, actorID)` 复用同一伤害/摧毁逻辑。
- HP 归零：从活跃列表移除、广播 `BeaconDestroyed`、重启冷却、`MatchState` 重生点列表即时更新；血量未归零时广播 `BeaconDamaged` 并同步最新 HP。

### 2.4 清理规则

| 事件 | 行为 |
| --- | --- |
| 持有者（放置队长）死亡/倒地 | 信标 **保留**（小队资产，队友仍可重生） |
| 非队长队员离队/断线 | 信标保留，冷却不变 |
| 队长离队/断线且小队仍有成员 | 队长确定性转移给剩余成员；信标 **保留**（归属小队），冷却保留；新队长在信标存在/冷却期间不能放置 |
| 最后一名成员离队/断线/换队（小队解散） | 立即移除该小队信标，广播 `BeaconRemoved(param2=2 squad_disbanded)`，删除该小队冷却记录 |
| 自然过期（`squadBeaconLifetimeSeconds>0`） | 移除信标，广播 `BeaconRemoved(param2=1 expired)`，不重置放置冷却 |
| 换队/离开房间 | 触发 `cleanupSquadOnRemovalLocked` → 按上述离队/解散规则清理，无残留 |

### 2.5 重生点集成（T20）

- `activeBeaconsLocked()` 将活跃小队信标并入 T20 `SpawnProvider` 的 `Beacon` 列表（带 `SquadID`）；`beaconSpawnProvider` 仅向 **同队且同小队** 玩家提供 `beacon:<id>`（Kind=3），敌方与同队其他小队不可见。
- 重生点列表、`MatchState.Spawns`、不可用原因沿用 T20：被摧毁/过期信标不再提供；友方小队成员 `squad:<playerId>` 仍显示存活/倒地/忙碌/交战原因。
- `Room.RequestRespawn` 在通用选项查找前显式审计越权目标：
  - 敌方或非本小队尝试信标 → `beacon_not_owned`（`*SpawnUnavailableError`，审计 + `RespawnDenied`）
  - 非本小队尝试 `squad:<id>` → `not_squad_member`
- 5 秒重生延迟（`rules.json.respawnDelaySeconds`）、spawn lock、冷却拒绝与票数规则完全沿用 T20；从信标重生 **不消耗** 信标（持续可用直到摧毁/清理），重生位置取信标贴地位置/朝向。
- 无 squad points 经济：放置/重生/摧毁均不修改队伍票数或分数。

### 2.6 同步与确定性

- 每个 tick 在 `capture_rules` 开头运行 `stageSquadBeaconsLocked`（过期/防御性解散清理）。
- `BeaconState`（类型 28）按玩家个性化：全员收到所有活跃信标列表（敌我双方都可看到/摧毁），`cooldownRemainingMs/CooldownTotalMs/CanPlace/HasActiveBeacon/ActiveBeaconID` 按接收者小队与队长身份计算；默认每 6 tick（10Hz）发送，放置/受损/摧毁/移除/拒绝/新加入强制发送。
- 可靠事件 `BeaconPlaced/Damaged/Destroyed/Removed/Denied` 广播所有连接；新加入玩家加入时标记强制发送，首个快照阶段收到完整信标状态，与老客户端一致。
- `Room.Digest()` 纳入小队信标（ID/小队/队伍/位置/朝向/HP/创建与过期 tick）与冷却表，同种子同输入确定性回放一致。

## 3. 协议（append-only，协议版本仍为 1）

- `MessageType.BeaconRequest = 27`（C→S 可靠）：`action`(1 uint32，0=Place)、`hasPos`(2 bool)、`posX/posY/posZ`(3/4/5 double)。
- `MessageType.BeaconState = 28`（S→C 可靠）：`tick`(1)、`cooldownRemainingMs`(2)、`cooldownTotalMs`(3)、`canPlace`(4)、`hasActiveBeacon`(5)、`activeBeaconId`(6 string)、`beacons`(7 repeated `BeaconInfo`)；`BeaconInfo`：`1 id`、`2 squadId`、`3 team`、`4 ownerId`、`5..7 posX/Y/Z`、`8 yaw`、`9 health`、`10 maxHealth`、`11 remainingMs`。
- `EventKind` 追加 `BeaconPlaced=50`、`BeaconDamaged=51`、`BeaconDestroyed=52`、`BeaconRemoved=53`、`BeaconDenied=54`。
- `shared/protocol/golden.json` 追加 `beacon_request`、`beacon_state`、`event_beacon_placed`、`event_beacon_destroyed`、`event_beacon_denied` 向量；Go/TS 双端 golden 测试一致，原有向量不变。

## 4. 客户端表现与交互

- `GameSession`：解码 `BeaconState` 进 `getDebug().beacons`，`BeaconDenied` 保存 `beaconDenied`；`sendBeaconRequest(action)` 发送队长当前本地位置（`hasPos=true`，服务器仍校验范围/边界/碰撞）；键盘 `N` 触发放置，HUD 按钮同样调用。
- `BeaconHud`（独立组件，嵌入 `BattleHud`）：
  - 仅小队队长且满足条件时「放置小队信标 (N)」可用；非队长/未入队显示对应说明并禁用按钮；
  - 冷却倒计时（`beacon-cooldown` 带剩余毫秒数据属性）、已有信标时显示「小队已有信标（同时仅 1 个）」；
  - 显示当前小队信标 HP/位置、全部信标列表（队伍/HP/剩余过期时间）、拒绝原因（中文 label）；
  - 固定 `data-testid`：`beacon-hud`、`beacon-status`、`beacon-cooldown`、`beacon-error`、`beacon-place`、`beacon-active`、`beacon-list`、`beacon-<id>`。
- `MatchHud`：重生点选择显示 `beacon:<id>` / `squad:<id>` 可用状态与原因，新增 `beacon_not_owned`（信标不属于你的小队）、`not_squad_member`（不是你的小队成员）标签；敌方无法使用。
- 世界视觉：
  - `world-markers.ts` 追加 `beacon` 类型标记（所有客户端可见，位置 y+2.2、队伍/HP/剩余过期/距离与 HP 条，纹理更新签名含 HP）；
  - `beacon-view.ts` Three.js 模型层：按阵营配色、按 HP 比例调节 emissive 亮度，随 `BeaconState` 每帧同步位置/朝向，摧毁/移除后立即销毁网格；
  - `world-renderer.ts` 在每帧同步 `getBeaconState()` 到标记与模型层。
- `EventFeed`：播报信标放置/受损/摧毁/移除（过期/小队解散）与放置拒绝原因。

## 5. 测试与 E2E

Go 单测（`room_squad_beacon_test.go`）覆盖：
- 仅队长可放置（任意兵种队长，如医疗兵），非队长/无小队/阵亡/倒地拒绝并审计 + `BeaconDenied` 事件；
- 位置校验：invalid_action/out_of_range/out_of_bounds/blocked/invalid_position、贴地与朝向、同队第二信标 `beacon_exists`；
- 默认冷却 120s（120000ms）、自定义冷却、同队唯一、队伍不同小队各自 1 个、被摧毁重新计满冷却、冷却结束可重新放置、无票数/squad points 经济变化；
- 全员同步（队友/敌方/新加入）信标状态与 HP/销毁/冷却；事件 `BeaconPlaced/Damaged/Destroyed`；
- 清理规则：持有者死亡保留、队长离队转移保留、最后成员解散移除（含事件原因码）、断线解散/队长转移、自然过期（lifetime）移除；
- 可摧毁：敌方子弹（真实投射物命中 AABB）、爆炸（距离衰减 + T21 LOS）、RPG 爆炸、远距离爆炸不伤害、友军子弹穿透；
- 重生点集成：队员可见信标/队员重生点，敌方/同队其他小队不可见且请求被拒审计（`beacon_not_owned`/`not_squad_member`），队员在信标/队员位置重生、重生冷却保持、信标重生后保留；
- 确定性与 `Digest()` 区分不同信标状态。

Go 网关集成（`server/internal/game/beacon_test.go`）：真实 WebSocket 3 客户端（队长/队员/敌人）——非队长被拒、队长放置全员收到 `BeaconState`、敌人尝试信标重生被拒审计、队员在信标重生、敌人用真实输入射击摧毁信标（三端收到 `BeaconDestroyed` + 状态移除 + 冷却）、冷却期放置被拒、冷却结束重新放置、后加入客户端收到当前信标状态。

客户端 vitest：`BeaconHud.test.tsx`（队长/非队长/未入队/冷却/已有信标/拒绝原因/列表/嵌入 BattleHud）、`beacon-view.test.ts`（模型创建/位置/伤害/销毁/多队伍）、`world-markers.test.ts`（信标标记/HP/剩余/精灵创建移除/debug 计数）、`event-feed.test.ts`、`MatchHud.test.tsx`（信标/队员重生点与越权原因）、`protocol.test.ts`/`golden.test.ts`。

浏览器 E2E（`client/e2e/beacon.spec.ts` + `playwright.beacon.config.ts`）：真实 Compose 栈 + Chromium 浏览器（队长）+ headless 队员/敌人：
1. 浏览器登录 → 加入房间 → 创建小队 → HUD「放置小队信标」可用 → 点击放置，HUD/所有客户端收到信标；
2. 敌人移动到附近击倒队员 → 队员放弃 → 重生点列表出现可用信标 → 队员在信标位置重生（信标保留）；
3. 队员与队长离开信标位置 → 敌人射击摧毁信标 → 全员收到 `BeaconDestroyed` 且状态移除；
4. HUD 显示冷却中且按钮禁用 → 冷却结束（E2E 用 5s 配置）后按钮恢复 → 点击放置新信标（新 id）。

运行（示例：短冷却/重生延迟便于 E2E；真实默认 120s 由单测覆盖）：

```bash
cp .env.example /tmp/bb-t28-e2e.env
cat >> /tmp/bb-t28-e2e.env <<'EOF2'
GAME_MATCH_DURATION_SECONDS=300
GAME_RESPAWN_DELAY_SECONDS=1
GAME_SQUAD_BEACON_COOLDOWN_SECONDS=5
EOF2
docker compose --env-file /tmp/bb-t28-e2e.env up -d --build
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:beacon
docker compose --env-file /tmp/bb-t28-e2e.env down -v
```

本地真实 Compose + Chromium 实测：`E2E_BASE_URL=https://localhost:38443 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:beacon` 通过（1 passed，约 1.9 分钟；自定义端口 38443 时需同步设置 `CORS_ALLOWED_ORIGINS`/`OAUTH_PUBLIC_URL`/`OAUTH_REDIRECT_URIS` 包含该端口）。

全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 6. 已知限制/后续

- 信标不做升级/血量补给/squad points 经济；同时 1 个/小队。
- 敌方可见并可摧毁信标；友军子弹穿透信标。
- 自然存活时长默认关闭（`squadBeaconLifetimeSeconds=0`），可通过配置开启并已有过期清理测试。
