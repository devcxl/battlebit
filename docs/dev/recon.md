# 侦察专属装备与标记加成（T26 / Issue #81）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.1（Recon Air Drone/Grappling Hook/标记加成）、§7.2（狙击/DMR 与 L/H-Armor）、§7.4（载具护甲）、§7.7（小队）、§7.8（标记）、§3.4/3.6
- 事实基线：`docs/dev/research/battlebit-facts.md` §2（Recon 仅 Sniper/DMR、Air Drone 可挂爆炸物、MDX-201 反光镜、Grappling Hook；狙击对轻/重载具有极低伤害；Dev Blog #2 提到 Recon 标记更久）
- 配置数据：`shared/data/recon.json`（本票新增）、`shared/data/vehicles-damage.json`（新增 `sniper` 弹药类型，L/H 1.0）、`shared/data/special-equipment.json`（Recon 抓钩权限已存在）
- 服务端：`server/internal/recon`（配置/设计参数校验）、`server/internal/room/room_recon.go`（Air Drone 权威状态机、扫描/自动标记/爆炸/审计/同步/Digest）、`room_combat.go`（玩家投射物捕获敌方载具 + 狙击 L/H 伤害规则）、`room_social.go`（Recon 标记加成）、`room_special.go`（Recon 抓钩复用/共存）、`room.go`/`room_loadout.go`（生命周期/重置/同步）
- 协议：`server/internal/protocol/recon.go`、`client/src/protocol/recon.ts`、`version.go`（消息 33/34）、`messages.go`（事件 75–79）、`social.go`（Marker `bonus` 字段 13）、`shared/protocol/golden.json`
- 客户端：`client/src/recon/config.ts`、`client/src/net/game-client.ts`、`client/src/ui/ReconHud.tsx`/`NetPanel.tsx`、`client/src/render/recon-view.ts`/`world-renderer.ts`、`client/src/render/world-markers.ts`、`client/src/ui/social-model.ts`/`MarkerHud.tsx`、`client/src/audio/event-mapping.ts`
- 测试：`server/internal/recon/config_test.go`、`server/internal/room/room_recon_test.go`、`server/internal/game/recon_test.go`、`client/src/protocol/recon.test.ts`、`client/src/recon/config.test.ts`、`client/src/ui/ReconHud.test.tsx`、`client/src/render/recon-view.test.ts`、`client/src/net/game-client-recon.test.ts`、`client/e2e/recon.spec.ts`
- 文档：`docs/dev/protocol.md` §5.18、`docs/dev/recon.md`

> **设计参数声明**：`shared/data/recon.json` 中 Air Drone 的部署次数/同时上限/冷却/生命周期/血量/速度/升降/转向/高度/距离/碰撞/扫描半径/间隔/目标数/爆炸半径与伤害、Recon 标记加成的 TTL/冷却/上限/距离倍率、狙击对载具的 DMR 伤害与衰减开关均为**可调设计参数**；BattleBit 2.2.5 未公开官方精确数值。事实基线仅限装备归属（Recon 专属 Air Drone/抓钩/狙击与 DMR、Air Drone 可挂爆炸物、狙击对轻/重载具极低伤害、Recon 标记更久方向）。

## 1. 配置（`shared/data/recon.json`）

服务端 `recon.LoadConfigFile` 严格解码（拒绝未知字段/非法值/缺失来源与设计参数标注），`room.Config.ReconPath` 可覆盖或 `room.Config.Recon` 注入；客户端直接 Vite JSON 导入同一文件（`loadReconClientConfig`）。

| 段 | 字段 | 默认（设计参数） | 说明 |
| --- | --- | --- | --- |
| `classes` | `air_drone` / `marker_bonus` | `["recon"]` | 仅 Recon 可用 |
| `airDrone` | `id` / `gadgetId` / `numericId` | `air_drone` / `air_drone` / 250 | 装备槽匹配 `classes.json` Recon 默认装备 |
| `airDrone` | `maxDeployments` / `maxActivePerPlayer` | 2 / 1 | 每命携带 2 架、同时最多 1 架活动 |
| `airDrone` | `cooldownSeconds` / `lifetimeSeconds` / `health` | 5s / 30s / 60 | 部署冷却、自动到期、HP 展示 |
| `airDrone` | `speed` / `verticalSpeed` / `turnRateRadPerSec` | 9m/s / 4m/s / 2.2rad/s | 水平/垂直速度与转向速率上限 |
| `airDrone` | `minAltitude` / `maxAltitude` / `maxDistanceFromOwner` | 1.5m / 25m / 90m | 相对地形最小/最大高度、离主水平距离约束 |
| `airDrone` | `collisionRadius` / `collisionHeight` | 0.35m / 0.7m | 服务器碰撞盒 |
| `airDrone` | `scanEnabled` / `scanRadius` / `scanIntervalSeconds` / `scanMaxTargets` | true / 22m / 0.5s / 8 | 扫描脉冲半径/间隔/单次最多报告数 |
| `airDrone` | `autoMark` | true | 扫描到敌人时自动创建/刷新 Recon 加成的队伍敌情标记 |
| `airDrone` | `detonateEnabled` / `detonateRadius` / `detonateDamage` / `detonateVehicleDamage` | true / 6m / 70 / 80 | 手动引爆爆炸半径、步兵/结构伤害、载具伤害（走 T21 衰减/LOS 与载具伤害表 `explosive`） |
| `airDrone` | `detonateOnExpire` | false | 到期是否自动引爆（默认仅移除） |
| `markerBonus` | `ttlMultiplier` / `cooldownMultiplier` | 1.5 / 0.5 | Recon 标记时长 ×1.5（15s→22.5s）、放置冷却 ×0.5（60→30 tick） |
| `markerBonus` | `maxPerPlayer` / `rangeMultiplier` | 6 / 1.5 | 每玩家标记上限 6（普通 4）、最大标记距离 ×1.5（默认 600→900m） |
| `sniperVehicle` | `ammoType` / `useFalloff` | `sniper` / true | 狙击载具伤害走 `vehicles-damage.json` `sniper`（L/H 1.0）并应用武器距离曲线（含狙击远距增伤） |
| `sniperVehicle` | `dmrLightArmorDamage` / `dmrHeavyArmorDamage` | 0 / 0 | DMR 对载具默认无伤害（按配置可调） |

## 2. 服务端权威规则

### 2.1 Air Drone

- 命令：`ReconCommand{action=Deploy/Control/Detonate/Recall}`；网关校验 `ValidateReconCommand`（action 0..3、控制轴有限且 [-1,1]、yaw 有限），非法消息 `InvalidMessage`；业务拒绝由 `Room.RequestReconCommand` 统一审计（`ReconRejectCounts/Log` 有界 256、服务端日志 `recon: rejected ...`、广播 `EventDroneDenied`、`ReconState{accepted=false,reason}`），不断开连接。
- 权限：仅 `classes.air_drone`（Recon）且 `Loadout.Gadget == air_drone`；死亡/倒地 `dead`、乘车 `riding`、冷却 `cooldown`、次数耗尽 `no_uses`、同玩家活动无人机达到 `maxActivePerPlayer` `limit_reached`、部署越界 `out_of_bounds`。
- 部署：在玩家朝向前方 1m、地形上方 `minAltitude` 起飞，扣 1 次使用次数并设置冷却，广播 `EventDroneDeployed`，强制同步 `ReconState`。
- 控制：记录目标 yaw 与三轴输入，逐 tick 在 `projectiles_vehicles` 阶段（`stageReconLocked`）推进：按 `turnRateRadPerSec` 限速转向，按 `speed/verticalSpeed` 位移；地图边界（`PlayableSize`）、离主水平距离、`world.MoveBox` 碰撞与 `[minAltitude, maxAltitude]` 高度约束；非法输入 `invalid_input`，无活动无人机 `no_drone`。
- 扫描：每 `scanIntervalSeconds` 脉冲一次，按距离排序取 `scanMaxTargets` 个半径内敌方存活玩家；写入无人机的 `Detected` 列表并通过 `ReconState` 向拥有者与同队玩家同步（敌方永远不可见），同时向拥有者+同队玩家定向投递 `EventDroneDetected`；`autoMark` 开启时对被探测敌人创建/刷新队伍范围敌情标记（Recon 加成、受每玩家上限约束，不覆盖手动标记）。
- 引爆：`action=Detonate`（`detonateEnabled`）移除无人机并调用爆炸结算（步兵/结构 `detonateDamage`、载具 `detonateVehicleDamage`、半径 `detonateRadius`，复用 T21 距离衰减/LOS 与该阶段载具/工事/信标联动），广播 `EventDroneDetonated` 与 `EventDroneRemoved`。
- 生命周期：到期 `expired`（`detonateOnExpire=true` 时引爆）、主动 `Recall` → `recalled`、拥有者死亡/倒地/乘车 `owner_death`、断线 `disconnect`、重生/重置 `respawn`/`reset`；每次移除广播 `EventDroneRemoved` 并同步状态。
- 状态同步/确定性：`ReconState` 加入/变化强制 + 默认 6 tick=10Hz 周期下发；`Room.Digest()` 纳入无人机与玩家冷却/次数；`ResetDestruction`/`ResetSpecialEquipment` 清空无人机并恢复次数；新加入者下一 tick 获得当前同队无人机与侦测状态。

### 2.2 Grappling Hook 复用（T25 共存）

- T25 `handleGrappleFireLocked` 校验 Recon 可使用抓钩：Recon 配装 `grappling_hook` 或默认 `air_drone` 均可发射（`classes.grappling_hook` 包含 `["assault","recon"]`），继续复用 T25 的冷却/次数/射线/表面/拉拽/碰撞/释放与 `SpecialState` 逻辑，不重复实现。
- 非 Recon（如 Support）仍拒绝 `invalid_equipment`；冷却/次数/激活中拒绝与 Assault 一致；Air Drone 与抓钩状态互不破坏。

### 2.3 Recon 标记加成（接入 T29）

- `room_social.go` 放置标记时按 `recon.json.markerBonus` 应用：TTL ×1.5、放置冷却 ×0.5、每玩家上限 6、最大距离 ×1.5；标记 `Bonus=true` 随 `MarkerState` 协议字段 13 下发，旧标记/向量默认省略字节不变。
- 可见性/敌方不可见/到期清理/删除权限/审计/冷却拒绝等沿用 T29；敌方永远收不到 Recon 标记及无人机自动标记。
- 客户端 `ReconState` 同步显示加成生效与数值；`MarkerHud` 行显示「侦察加成」；`world-markers` ping 文本追加 `[侦察加成]` 与 `markerBonus`。

### 2.4 狙击/DMR 对轻/重载具 L/H-Armor 规则

- 玩家投射物 `spawnProjectileLocked` 现捕获敌方存活载具 AABB 到 `VehicleTargets`，命中经 `combat.StepProjectile` 的 `vehicle` 分支进入 `applyProjectileHitLocked`（此前仅载具机枪投射物捕获载具）。
- 狙击（`category=sniper`）：按目标载具护甲取武器配置 `lightArmorDamage`（L-Armor：truck/helicopter）或 `heavyArmorDamage`（H-Armor：apc），乘以武器距离曲线 `combat.FalloffMultiplier`（狙击远距增伤，如 M200 1000m ×1.2），爆头不适用载具；以 `ammoType=sniper` 走 `applyVehicleDamageLocked` → `vehicles.DamageTable`（`sniper` L/H 1.0 × 护甲类倍率 L 1.0 / H 0.5），产生 `VehicleDamaged`（text=武器 id）与 `BulletImpact`。
- DMR（`category=dmr`）：使用 `recon.json.sniperVehicle` 的 DMR 伤害覆盖值（默认 0/0），不产生载具扣血。
- 其他武器保持既有 `small_arms` 原始伤害路径（兼容 M134 等现有测试）；RPG/C4/地雷等经 `ApplyVehicleDamageTyped` 使用各自弹药倍率，与狙击差异明显。
- 边界：已毁载具 `applyVehicleDamageLocked` 幂等（返回 Destroyed）、无敌/乘员状态不影响弹道命中逻辑、距离衰减/远距增伤随命中距离 `hit.Distance` 生效。

## 3. 协议（append-only，版本仍为 1）

- `MessageType.ReconState = 33`、`MessageType.ReconCommand = 34`（见 `docs/dev/protocol.md` §5.18）；`EventKind` 75–79；`Marker` 字段 13 `recon_bonus`。
- 新文件：`server/internal/protocol/recon.go`、`client/src/protocol/recon.ts`；golden 追加 10 个向量，既有向量逐字节不变。
- 网关 `Session.handleInbound` 新增 `ReconCommand` 分支；`game.Room`、`game/client.SendReconCommand` 暴露请求入口。

## 4. 客户端

- 配置/输入：`client/src/recon/config.ts` 读取共享配置；`GameSession` 处理 `ReconState`/无人机事件，维护 `recon/reconNotice` 与订阅（`onReconState/onReconEvent`），提供 `deployDrone/controlDrone/detonateDrone/recallDrone/requestReconCommand`。
- HUD：`ReconHud`（嵌入 `NetPanel`）显示兵种/装备、无人机状态（部署/飞行/HP/剩余时间/位置/冷却/次数）、部署/引爆/召回与六向控制按钮、扫描半径与探测敌人列表、同队无人机数、Recon 标记加成数值与拒绝通知；按兵种/装备/冷却/次数/活动状态禁用按钮。
- 视觉：`render/recon-view.ts` 由 `WorldRenderer` 挂载，订阅 `onReconState/onReconEvent`：按权威 `ReconState.drones` 渲染无人机占位盒与扫描半径环（脉动/浮动），按 `DroneDetonated` 生成短时爆炸膨胀闪光；`__worldDebug.getReconView()` 暴露调试计数；`reset()` 清理。
- 音频：`mapServerEventToSounds` 将 `DroneDeployed→ui_confirm`、`DroneDetected→future_marker_ping`（仅本地侦察兵）、`DroneDetonated→explosion`、`DroneRemoved→weapon_switch`、`DroneDenied→ui_error` 映射到既有槽位。
- 标记加成 UI：`social-model`/`MarkerHud` 显示 `bonus`「侦察加成」；`world-markers` 文本带 `[侦察加成]`；`ReconHud` 展示加成倍率/上限与开关状态。
- 狙击命中反馈：复用 T13/T23 既有 `ShotFired/BulletImpact/VehicleDamaged/VehicleDestroyed` 事件与音效/特效链路，`VehicleDamaged.text` 为武器 id。

## 5. 测试与验证

- Go `internal/recon/config_test.go`：共享配置加载/权限/默认值/来源与设计参数标注/非法值拒绝。
- Go `internal/room/room_recon_test.go`：权限/部署事件与状态/冷却/同时上限/次数耗尽/非法输入 NaN 与越界审计/无人机控制位移/高度与离主距离约束/召回/到期/重置；扫描探测/队伍报送/敌方不可见/自动标记加成/TTL/拥有者倒地清理；引爆对敌步兵与载具伤害/移除；Recon 与 Assault 标记 TTL/冷却/上限/范围/ Bonus 差异；Recon 抓钩复用（air_drone 与 grappling_hook 配装）及 Support 拒绝；狙击 M200/L96/SSG69 × 卡车/直升机/APC 伤害矩阵与事件、DMR 0 伤害、RPG 差异；确定性 Digest 回放。
- Go `internal/game/recon_test.go`：真实 WebSocket 与 WebTransport 双传输网关：Assault 无人机请求拒绝与审计不断线；Recon 部署/控制/扫描自动标记/Recon 标记加成对队友可见/引爆/召回拒绝审计；真实输入发射狙击子弹命中敌方载具扣血。
- Go/TS golden：新增 recon 命令/状态/标记加成/无人机事件向量，旧向量字节不变；双端 round-trip。
- 客户端 vitest：协议 round-trip 与编号、配置加载/权限/原因、`ReconHud` 按钮/状态/加成/禁用、`ReconView` 网格/扫描环/爆炸/清理、`GameSession` 状态事件与命令发送。
- 浏览器 E2E：`client/e2e/recon.spec.ts` + `client/playwright.recon.config.ts`
  ```bash
  PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:recon
  ```
  真实 Compose 栈：浏览器登录选择 Recon + Air Drone 加入 → HUD 加成显示/部署/控制/扫描半径/引爆 → MarkerHud 显示侦察加成标记 → headless Recon 部署/控制上升/召回。真实 Compose 栈运行前需确保 game 服务新房间/地图未被上一局破坏（或重启 game 服务）。
- 全量门禁：`cd server && go test ./... && go build ./...`；根 `npm run typecheck && npm test -- run && npm run build`。

## 6. 未验证项与限制

- 无人机为简化服务器权威实体（无真实空气动力学/旋翼物理、无被击毁/耐久损失逻辑，仅展示 HP；`detonateOnExpire` 可选）；无人机与扫描环/爆炸为程序化占位视觉，未接专用模型/音效资产（音效复用既有槽位）。
- 无人机/侦测状态当前按队伍个性化广播给房间内所有真实玩家（不按 AOI 裁剪），敌方不可见；E2E 依赖真实 Compose 栈，本地未启动 Compose 时以 Go 网关集成 + vitest 覆盖。
- 狙击对载具伤害数值为设计参数（`weapons.json` 的 light/heavyArmorDamage + `recon.json` 规则 + `vehicles-damage.json` 倍率），非官方精确值；DMR 默认 0 伤害。
- 自动标记受每玩家上限与房间总上限约束，不覆盖手动标记；未实现敌方对无人机的反制/击毁（规格标注可选）。
