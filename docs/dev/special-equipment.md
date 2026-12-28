# 突击与支援专属装备（T25 / Issue #77）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.1（Assault 弹药包/Riot Shield/Grappling Hook/Sledge Hammer；Support Heavy Ammo Kit/Large Hesco Wall）、§7.2、§6.4、§3.4/3.6
- 事实基线：`docs/dev/research/battlebit-facts.md` §2（Assault 唯一 Riot Shield、Sledge Hammer/Grappling Hook/Small Ammo Kit；Support 唯一 Heavy Ammo Kit / Large Hesco Wall；Recon 亦带 Grappling Hook）
- 配置数据：`shared/data/special-equipment.json`（本票新增）；`shared/data/placeables.json`（Large Hesco Wall 复用 T24 工事配置）
- 服务端实现：`server/internal/special`（配置/设计参数校验）、`server/internal/room/room_special.go`（权威状态机/校验/审计/投掷物与爆炸物补给/AOI 状态同步/Ammo Kit 生命周期）、`server/internal/room/room.go`/`room_combat.go`/`room_destruction.go`/`room_medical.go`/`room_rules.go`（持盾移速/禁武器/正面减伤/清理/重生/重置集成）
- 协议：`server/internal/protocol/special.go`、`client/src/protocol/special.ts`、`server/internal/protocol/version.go`（消息 31/32）、`messages.go`（事件 65–74）、`authority_state.go`（标志位 8/9）、`shared/protocol/golden.json`、`docs/dev/protocol.md`
- 客户端：`client/src/special/config.ts`、`client/src/net/game-client.ts`、`client/src/net/predictor.ts`、`client/src/render/special-view.ts`/`world-renderer.ts`、`client/src/ui/SpecialHud.tsx`/`NetPanel.tsx`、`client/src/audio/event-mapping.ts`
- 测试：`server/internal/special/config_test.go`、`server/internal/room/room_special_test.go`、`server/internal/game/special_test.go`、`server/internal/protocol/golden_test.go`、`client/src/special/config.test.ts`、`client/src/render/special-view.test.ts`、`client/src/ui/SpecialHud.test.tsx`、`client/src/net/game-client-special.test.ts`、`client/src/net/predictor-grapple.test.ts`、`client/src/protocol/golden.test.ts`、`client/e2e/special.spec.ts`

> **设计参数声明**：`shared/data/special-equipment.json` 中除规格明确的装备归属/机制外，所有冷却、减伤比例/正面角度、移速倍率、挥击范围/伤害/部件倍率、抓钩距离/速度/次数、弹药包冷却/范围/时长/次数/补给量均为可调设计参数；BattleBit 2.2.5 未公开官方精确数值。Large Hesco Wall 的 HP/尺寸/数量上限/冷却/修复参数沿用 `shared/data/placeables.json`（T24）。

## 1. 配置（`shared/data/special-equipment.json`）

服务端由 `special.LoadConfigFile` 加载（`room.Config.SpecialEquipmentPath` 可覆盖，默认 `FindConfigPath` 定位仓库/容器 `shared/data/special-equipment.json`；测试可注入 `room.Config.Special`）。客户端直接 Vite JSON 导入同一文件（`loadSpecialClientConfig`）。

| 段 | 字段 | 默认（设计参数） | 说明 |
| --- | --- | --- | --- |
| `classes` | `riot_shield` | `["assault"]` | Assault 独占防暴盾 |
| `classes` | `sledge_hammer` / `pickaxe` | `["assault"]` | 同一 `sledge_hammer` 装备槽的两种工具形态 |
| `classes` | `grappling_hook` | `["assault", "recon"]` | 与 `classes.json` gadgets/tools 一致 |
| `classes` | `small_ammo_kit` / `heavy_ammo_kit` | assault / support | 与 `classes.json` 一致 |
| `defaultGrenades` / `defaultExplosives` | | 2 / 1 | 生命初始投掷物/爆炸物计数（Support 另有 `extraGrenade +1` 被动） |
| `riotShield` | `frontDamageReduction` / `frontHalfAngleDeg` | 0.65 / 60° | 以玩家权威 yaw 为正面方向，来源与朝向水平夹角 ≤60° 时伤害 ×0.35（护甲减伤后仍生效于最终伤害倍率） |
| `riotShield` | `moveSpeedMultiplier` / `sprintAllowed` / `weaponsDisabled` | 0.65 / false / true | 持盾移动惩罚、禁用冲刺、禁用开火/换弹/切枪/ADS（持盾时自动取消换弹/切枪/ADS） |
| `riotShield` | `switchCooldownSeconds` | 0.75s | 举盾/收盾切换冷却（冷却中拒绝并审计） |
| `tools[]` | `swingCooldownSeconds` | 大锤 0.9s / 镐 0.55s | 挥击冷却 |
| `tools[]` | `range` / `playerDamage` | 大锤 2.6m/18；镐 2.2m/12 | 对玩家伤害低于枪械，按护甲优先扣除；正面持盾目标可减伤 |
| `tools[]` | `partDamage` / `fortDamage` | 大锤 90/80；镐 55/40 | 对 T21 prefab 部件走 `destruction.ApplyDamage`（材质表 × 部件类型倍率），对 T24 工事走 `applyDamageToPlaceableLocked` |
| `tools[]` | `playerHalfAngleDeg` | 大锤 35° / 镐 30° | 玩家近战命中扇区 |
| `tools[]` | `allowedPartTypes` / `partTypeMultipliers` | 见 JSON | 部件类型限制与倍率（大锤 wall×1.5、木箱×1.2 等；镐精确敲击、单次伤害更低） |
| `grapplingHook` | `maxDistance` / `minDistance` | 28m / 1.5m | 服务器权威射线投射最大/最小距离 |
| `grapplingHook` | `pullSpeed` / `stopDistance` / `maxPullSeconds` | 12m/s / 1.6m / 3.5s | 拉拽速度、到达停止距离、最长拉拽时间（超时自动释放） |
| `grapplingHook` | `cooldownSeconds` / `maxUses` | 2.0s / 3 次 | 每次发射/释放冷却与每命使用次数（重生恢复） |
| `grapplingHook` | `allowedSurfaces` | `["box","terrain"]` | 锚点表面类型；地形不可破坏不影响锚定 |
| `ammoKits[]` | `small_ammo_kit` / `heavy_ammo_kit` | assault / support | 弹药包配置与兵种匹配 |
| `ammoKits[]` | `maxActivePerPlayer` / `maxDeployments` / `maxCharges` | 1 / 2 / 4（小）| 同时存在上限、每命部署次数、单包补给予脉冲次数（重型为 6） |
| `ammoKits[]` | `cooldownSeconds` / `durationSeconds` | 8s/12s（小）、10s/15s（重） | 部署冷却、存在时间（超时移除） |
| `ammoKits[]` | `radius` / `pulseIntervalSeconds` | 4m/1s（小）、5m/1s（重） | 友军范围脉冲补给 |
| `ammoKits[]` | `ammoFraction` / `throwablesAmount` / `explosivesAmount` / `bandagesAmount` | 0.5 / 0(重 2) / 0(重 1) / 1(重 0) | 每次脉冲按最大备弹比例补主副武器备弹，同时补投掷物/爆炸物/绷带；重型额外为 Engineer RPG-7 各变体补充备弹 |
| `ammoKits[]` | `clearOnOwnerDeath` | true | 拥有者倒地/阵亡/重生/断线时清除其弹药包并移除其部署权限次数外的残留 |
| `support.largeHescoWall` | `fortificationKind` / `requiredClass` | `large_hesco_wall` / `support` | 指向 T24 `placeables.json` 工事定义 |

## 2. 服务端权威规则与校验

### 2.1 Riot Shield

- `SpecialCommand{action=ShieldSet, active=true/false}`：校验玩家存活/非倒地/非乘载具、兵种与 `gadget == riot_shield`（否则 `invalid_equipment`）、切换冷却（`cooldown`）、与抓钩互斥（`busy`）。相同状态幂等接受。
- 激活后权威状态 `Player.ShieldActive=true`，取消换弹/切枪/ADS；`StageMovement` 移速乘以 `moveSpeedMultiplier` 且剥离 `ButtonSprint`；`StageCombat` 剥离开火/换弹/切枪/槽位/ADS 按键，武器弹药不变。
- 受击方向：`shieldDamageScaleLocked` 使用受害者权威 `yaw` 与攻击者/爆心位置计算正面夹角；子弹经 `combat.ApplyDamageWithReductionScaled` 缩放最终伤害，近战与爆炸同样校验；格挡时写 `EventShieldBlocked`。护甲减伤/护甲池逻辑保持原样（`scale=1` 时与旧公式完全一致）。
- 切换/激活/格挡事件与 `SpecialState` 同步；`AuthorityState/Snapshot` 追加 `Shield` 标志位 bit8。
- 倒地/阵亡/乘载具/重生/房间重置自动收盾。

### 2.2 Sledge Hammer / Pickaxe

- `SpecialCommand{action=MeleeSwing, variant="sledge_hammer"|"pickaxe"}`：校验兵种/`gadget == sledge_hammer`（`invalid_equipment`）、未持盾（`shield_active`）、挥击冷却（`cooldown`）、存活/非倒地/非乘载具。
- 服务器用权威 `yaw/pitch` 从眼睛位置射线（`mapcollision.World.Raycast`，射程 `range`）判定：
  - 命中 `box` 且为 T21 prefab 部件：校验 `part.Destructible` 与 `tool.AllowsPartType(part.PartType)`，伤害 = `partDamage × partTypeMultiplier`，调用 `destruction.ApplyDamage` 并转换 `PartDamaged/PartDestroyed/StructureCollapsed` 事件（含坍塌/废墟联动 T22）；
  - 命中 `placeable/<id>`：调用 T24 `applyDamageToPlaceableLocked`（材质表、受损/摧毁/废墟事件）；修复仍由 T24 `RepairStart`/`RepairStop` 与 RepairTarget 提供；
  - 命中 `rubble/`/不可破坏/类型不允许：不产生破坏，仅挥击事件；
  - 存活敌方玩家在扇区/射程内且无墙遮挡：低额 `playerDamage` 走护甲优先伤害，可触发 `enterDownedLocked`；不与同队为敌。
- 广播 `EventMeleeSwing`（tool、结果码 0 空/1 部件/2 工事/3 玩家/4 地形、目标参数、距离、命中点/方向）与命中时 `EventMeleeHit`（目标类型/伤害）；`SpecialState` 同步挥击冷却与工具 id。

### 2.3 Grappling Hook

- `SpecialCommand{action=GrappleFire}`：校验兵种/`gadget == grappling_hook`、未持盾、不在抓钩中、冷却、剩余次数（`no_uses`）；射线自眼睛沿权威朝向，命中距离须在 `[minDistance, maxDistance]` 且表面类型在 `allowedSurfaces`（否则 `no_target`/`too_close`/`invalid_surface`）。成功记录锚点、扣 1 次、写 `EventGrappleFired`。
- 拉拽在 `StageMovement` 中由服务器驱动：每 tick 朝锚点按 `pullSpeed` 移动并用 `mapcollision.World.MoveBox` 做胶囊碰撞/地图边界约束/最大步高，速度写入权威 `Move.Vel`；到达 `stopDistance` → `arrived`，超时 `maxPullSeconds` → `timeout`，碰撞停滞 → `blocked`，手动 `GrappleRelease` → `released`，倒地/阵亡/乘载具 → `downed`/`forced`；释放时清零残余速度、在 MaxStep 内贴地防止穿墙/落地穿模。
- 客户端不接受位置输入：所有位移由服务器权威 tick 产生并随 `Snapshot`/`AuthorityState` 同步；`AuthorityState` 追加 `Grapple` 标志位 bit9，客户端 `MovementPredictor` 在抓钩期间停止本地移动重放并跟随权威位置（仍更新视角），释放后恢复预测，保证不穿墙。
- 非法请求（超距/无目标/冷却/次数耗尽/错误装备/未激活释放）全部写入 `SpecialRejectCounts/Log`、日志与 `EventSpecialDenied`，不改变连接错误码。

### 2.4 Heavy Ammo Kit / Small Ammo Kit

- `SpecialCommand{action=AmmoKitPlace, variant=null|kind}`：校验种类/兵种/`gadget == kit.gadgetId`、冷却、每命部署次数（`no_uses`）、同时存在上限（`limit_reached`）、放置点在地图边界内且地面高差 ≤0.8m（`out_of_bounds`/`uneven_ground`）。成功创建 `ammoKitEntry`（ID 单调、位置/半径/次数/到期 tick），扣部署次数与冷却，广播 `EventAmmoKitPlaced`，强制 `SpecialState` 关键帧。
- `stageSpecialLocked` 在 `projectiles_vehicles` 阶段推进：到期移除 `expired`；按 `pulseIntervalSeconds` 对半径内**同队存活非倒地友军**补主/副武器备弹（按最大备弹 × `ammoFraction`，不超过上限）、投掷物（`Grenades`）、爆炸物（`Explosives`，并补 Engineer RPG-7 各变体备弹）、绷带；只有实际有补给时才消耗该包一次 `charge` 并广播 `EventAmmoKitResupplied`（actor=拥有者、target=受益者、text=kind、param1=补弹、param2=投掷物、value=爆炸物）；次数耗尽 `exhausted` 移除。
- 拥有者倒地/阵亡/重生/断线清理其弹药包（`owner_death`/`respawn`/`disconnect`），并收盾/释放抓钩；新加入与周期 `SpecialState` 携带全量活跃弹药包列表；`ResetSpecialEquipment`/`ResetDestruction` 清空并重置所有状态。

### 2.5 Support：Large Hesco Wall 复用 T24

- `shared/data/placeables.json` 的 `large_hesco_wall`（600HP、3.0×1.0×2.2m、Support 专属、每玩家 4 / 每队 12、冷却 3s、修复 60HP/s）与 `classes.json` Support gadgets/tools 已由 T24 接入。本票验证其放置权限/上限/冷却、T21 `ApplyDamageToPlaceable`/工事破坏废墟盒、T24 `RepairTarget` 修复进度/完成、Destroyed 不可修复及 `DestructionState.placeableRubble` 联动（`TestRoomLargeHescoWallLimitsDestructionRepairReuse`、E2E place 主路径），无需改动工事体系。
- LMG 支援特性沿用 T18 武器表与 T17 Support 被动（`extraGrenade +1`、`buildSpeedMultiplier 1.5`、移速 0.92、生命 125 等），本票额外将 `extraGrenade` 反映到默认投掷物计数。

## 3. 协议（append-only，版本仍为 1）

详见 `docs/dev/protocol.md`。新增独立文件 `protocol/special.go` / `client/src/protocol/special.ts`，既有向量字节不变，新增：

- `MessageType.SpecialCommand = 32`（C→S 可靠，Protobuf）：`action`(0 ShieldSet/1 MeleeSwing/2 GrappleFire/3 GrappleRelease/4 AmmoKitPlace)、`variant`(工具/弹药包)、`active`(盾状态)、`target_id`(保留)。`ValidateSpecialCommand` 拒绝未知 action；网关解码失败返回 `InvalidMessage`，业务拒绝仍审计不断开。
- `MessageType.SpecialState = 31`（S→C 可靠，按玩家个性化，周期 6 tick=10Hz + 变更/加入强制）：`accepted/reason/classId/gadget/shieldActive/shieldCooldown/swingCooldown/swingTool/grappleActive/grappleAnchor*/grappleCooldown/grappleUses/grappleMaxUses/ammoKitKind/ammoKitUses/ammoKitMaxUses/ammoKitCooldown`、`repeated AmmoKitState{id,kind,ownerId,team,pos*,radius,charges,maxCharges,remainingMs}`、`grenades/maxGrenades/explosives/maxExplosives/ammoReserve`。
- `AuthorityState/Snapshot Flags` 追加 bit8 `Shield`、bit9 `Grapple`。
- `EventKind` 追加 65–74：`ShieldState`（param1 active、text activated/deactivated、value cooldown）、`ShieldBlocked`（actor 攻击者/target 持盾者、param1 武器数字 id、text front/explosion、value 原伤害)、`MeleeSwing`（text 工具 id、param1 结果码、param2 目标参数、value 距离、pos 命中点、dir 方向）、`MeleeHit`（target 玩家/工事 id 或部件索引、text player/part/placeable、param1 工具数字 id、value 伤害）、`GrappleFired`（param1=1 固定、value 距离、pos 锚点、dir 方向）、`GrappleReleased`（text 原因、pos 玩家位置）、`AmmoKitPlaced`（target=包 id、text kind、param1 charges、param2 team、value radius、pos）、`AmmoKitResupplied`（actor 拥有者、target 受益者、text kind、param1 弹药、param2 投掷物、value 爆炸物、pos）、`AmmoKitRemoved`（target=包 id、text 原因、pos）、`SpecialDenied`（text 原因、param1 action、target）。
- `shared/protocol/golden.json` 追加 `special_command_*`、`special_state`、`event_shield_state`、`event_melee_swing`、`event_grapple_fired`、`event_ammo_kit_resupplied`、`event_special_denied`；Go/TS 双端 golden 校验。

## 4. 客户端

- **配置/输入**：`special/config.ts` 读取共享配置，提供兵种权限判定、工具/弹药包查询与拒绝原因中文标签；`GameSession` 处理 `SpecialState`/特殊事件，维护 `specialNotice`，暴露 `getDebug().special/specialNotice`，提供 `setShieldActive/swingMeleeTool/fireGrapple/releaseGrapple/placeAmmoKit`（发送 `SpecialCommand`）；事件同时进入既有 `EventFeed` 与音效路由（盾切换/格挡、挥击/命中、抓钩、弹药包放置/补给/移除、拒绝映射到既有 `weapon_switch`/`bullet_impact_world`/`part_damaged`/`future_deployable_place`/`ui_confirm`/`ui_error` 槽位并沿用限流/空间化）。
- **预测兼容**：`MovementPredictor` 识别 `AuthorityFlags.Grapple`，抓钩拉拽期间不本地预测移动、清空待确认输入并跟随服务器权威位置，释放后恢复正常本地预测与和解；持盾时本地开火视觉回显被抑制。
- **HUD**：`SpecialHud`（嵌入 `NetPanel`）显示当前兵种/装备、投掷物/爆炸物/备弹、防暴盾状态/切换冷却/正面减伤与移速惩罚、挥击工具与冷却、抓钩状态/锚点/次数/冷却、弹药包类型/部署次数/冷却/活跃包剩余次数与时间、请求拒绝原因与事件通知；按钮触发举盾/收盾、挥锤/挥镐、发射/松开抓钩、放置弹药包（按兵种/装备/冷却/次数禁用）。
- **视觉**：`render/special-view.ts` 由 `WorldRenderer` 挂载，订阅 `onSpecialState`/`onSpecialEvent`：按权威 `SpecialState.ammoKits` 渲染弹药包占位盒并脉冲/旋转；为持盾玩家渲染胸前盾牌占位块；按 `GrappleFired/Released` 渲染从玩家到锚点的绳索；按 `MeleeSwing` 生成短时挥击线；`reset()` 清理网格；`__worldDebug` 追加 `getSpecialEquip/applySpecialState/applySpecialEvent/resetSpecialEquip`。所有模型均为程序化占位，后续可替换为 JSON 模型。
- **新加入/重连/重置**：`SpecialState` 周期性 + 加入强制键帧携带全量活跃弹药包与自身盾/抓钩/冷却/次数；`GameSession.connect()` 清空 special 状态；房间 `Leave/重生/ResetDestruction/ResetSpecialEquipment` 清理对应状态。

## 5. 测试与验证

- Go `internal/special/config_test.go`：共享配置加载/类权限/工具倍率与部件类型限制/弹药包补给参数/非法值拒绝/来源与设计参数标注。
- Go `internal/room/room_special_test.go`：
  - Riot Shield：正面减伤与 `ShieldBlocked` 事件、背面不减伤、错误兵种拒绝与审计、持盾禁用武器（弹药/FireTimer 不变）、移速惩罚与禁用冲刺、切换冷却与收盾、SpecialState 同步；
  - Sledge/Pickaxe：prefab 部件破坏（大锤摧毁、镐单次仅受损、类型限制）、冷却拒绝、对玩家低伤害、对 T24 工事破坏、事件；
  - Grappling Hook：错误兵种/天空无目标/地面过近拒绝、附着锚点/使用次数/冷却、拉拽位移与碰撞不穿墙、安全落地、手动释放/未激活拒绝/次数耗尽、超距拒绝、权威 SpecialState；
  - Ammo Kit：兵种/种类校验、放置事件与状态、友军范围补给（备弹/投掷物/爆炸物）、敌人不补给、次数扣减、冷却与同时上限拒绝、新加入关键帧包含活跃包、拥有者阵亡清除、重置清理；
  - Large Hesco Wall：非 Support 拒绝、每玩家 4 上限与审计、损毁/废墟盒与 T22 联动、T24 修复完成、已毁不可修复；
  - 确定性 Digest：相同种子/命令脚本产生一致 `Room.Digest()`。
- Go `internal/game/special_test.go`：真实 WebSocket/WebTransport 网关：Assault 举盾事件+SpecialState、错误装备挥击拒绝+审计且连接保持、Support 放置重型弹药包事件/状态/双方玩家状态同步。
- Go `internal/protocol/golden_test.go` + TS `protocol/golden.test.ts`：SpecialCommand/SpecialState/新事件双向 golden 编解码与旧向量字节不变。
- 客户端 vitest：`special/config.test.ts`、`render/special-view.test.ts`、`ui/SpecialHud.test.tsx`、`net/game-client-special.test.ts`、`net/predictor-grapple.test.ts`。
- 浏览器 E2E：`client/e2e/special.spec.ts` + `client/playwright.special.config.ts`
  ```bash
  PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:special
  ```
  浏览器登录选择 Assault + Riot Shield 加入房间 → HUD 举盾/收盾与状态同步 → headless Assault 持 Sledge 走到 crate-1 挥锤摧毁 prefab 部件（浏览器 `__worldDebug.getDestruction().destroyed` 增加）→ headless Assault 持 Grappling Hook 锚定地形并拉拽位移 → headless Support 放置 Heavy Ammo Kit（事件+SpecialState ammoKits）→ headless Support 放置 Large Hesco Wall（复用 T24 `PlaceablePlaced`/`PlaceablesState`）。真实 Compose 栈运行前需确保 game 服务新房间/地图未被上一局破坏（或重启 game 服务）。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 6. 未验证项与限制

- 防暴盾耐久未实现（规格标"耐久可选"）；盾牌/挥锤/抓钩/弹药包/大型工事均为程序化占位视觉，未接专用原版模型/音效资产（音效复用既有槽位）。
- 抓钩为简化拉拽（直线朝锚点 + `MoveBox` 碰撞/最大步高/贴地释放），未实现真实摆荡刚体/绳索约束；释放时不清除水平惯性以外的额外动量（实际清零保护落地）。
- Heavy/Small Ammo Kit 的"爆炸物/投掷物"目前由权威玩家计数 `Grenades/Explosives` 表达（项目尚无手雷/投掷物武器系统）；Engineer RPG-7 各变体备弹同步补充。后续手雷系统可直接消耗这些计数。
- 弹药包、工事全量状态当前广播/个性化给房间全部真人玩家，未按 AOI 裁剪；Tile/E2E 依赖真实 Compose 栈，本地未启动 Compose 时仅 Go/TS 单测与网关集成覆盖。
- E2E 中抓钩路径使用开局地形瞄准（真实地图障碍物位置可能影响主路径）；如需更稳定，可改为先走到固定墙体/靶点再瞄准。
