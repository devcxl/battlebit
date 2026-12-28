# 放置物与工事（T24 / Issue #76）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.1（C4 6 / 地雷 4、放置工事与修复）、§7.4（反载具雷反制）、§6.4（工事/掩体与 prefab 同一破坏体系）、§3.4/3.6（AOI/关键帧+可靠事件）、§5.1（React 仅 UI 壳）
- 服务端实现：`server/internal/placeables`（配置/设计参数/通用 RepairTarget 接口）、`server/internal/room/room_placeables.go`（放置/引爆/地雷触发/工事破坏/修复/AOI 关键帧与事件/审计/Digest/重置）、`server/internal/room/room_destruction.go`（爆炸/废墟联动）、`server/internal/room/room_combat.go`（投射物命中工事/地雷碰撞盒）
- 协议：`server/internal/protocol/placeables.go`、`client/src/protocol/placeables.ts`、`shared/protocol/golden.json`、`docs/dev/protocol.md`
- 客户端：`client/src/placeables/`（`config.ts`/`mirror.ts`/`placeables-view.ts`）、`client/src/ui/PlaceablesHud.tsx`、`client/src/net/game-client.ts`、`client/src/render/world-renderer.ts`、`client/src/destruction/destruction-view.ts`/`mirror.ts`
- 配置数据：`shared/data/placeables.json`
- 测试：`server/internal/placeables/placeables_test.go`、`server/internal/room/room_placeables_test.go`、`server/internal/game/placeables_test.go`、`server/internal/protocol/placeables_test.go`、`client/src/placeables/placeables.test.ts`、`placeables-view.test.ts`、`client/src/net/game-client-placeables.test.ts`、`client/src/ui/PlaceablesHud.test.tsx`、`client/e2e/placeables.spec.ts`

> **设计参数声明**：`shared/data/placeables.json` 中除规格明确的 C4 上限 6、地雷上限 4 外，冷却、血量、伤害、爆炸/触发半径、工事尺寸与数量上限、修复速率/范围、废墟高度比例、地面坡度容差等全部是可调设计参数；BattleBit 未公开官方精确值。兵种权限按 `classes.json` 的装备/工具字段语义建模：Engineer 独占 C4/地雷/维修工具，Support 放置 Hesco/沙袋并拥有建造/维修加成。

## 1. 配置（`shared/data/placeables.json`）

服务端由 `placeables.LoadConfigFile` 读取（`room.Config.PlaceablesPath` 可覆盖；默认 `FindConfigPath` 定位仓库/容器 `/app/shared/data/placeables.json`）；`room.Config.Placeables` 提供非零字段覆盖（测试调参）。客户端直接 Vite JSON 导入同一文件（`loadPlaceablesClientConfig`）。

| 段 | 字段 | 默认（设计参数） | 说明 |
| --- | --- | --- | --- |
| `classes` | `c4` / `mine` / `fortification` / `repair` | engineer / engineer / support / engineer+support | 兵种权限列表；与 `classes.json` 装备/工具语义一致 |
| 顶层 | `keyframeIntervalTicks` | `300` | 放置物全量关键帧周期（5s@60Hz） |
| `c4` | `maxPerPlayer` / `maxPerTeam` | **6**（规格）/ 24 | 同时存在上限（按拥有者活跃 C4 计数；超限拒绝并审计） |
| `c4` | `cooldownSeconds` / `detonateCooldownSeconds` | 0.5 / 0.5 | 放置冷却 / 远程引爆冷却 |
| `c4` | `stickRange` / `minDistance` / `allowedSurfaces` | 3.5m / 0.25m / `box`,`terrain` | 从玩家眼睛沿准星射线粘附表面，命中点须在范围内 |
| `c4` | `health` / `material` | 20 / metal | 可被爆炸波及摧毁；使用 destruction 材质伤害表 |
| `c4` | `explosionRadius` / `explosionDamage` / `vehicleDamage` | 9m / 300 / 320 | 爆炸伤害部件（LOS/衰减）与载具（L/H 装甲） |
| `c4` | `clearOnOwnerDeath` | `true` | 拥有者死亡/重生/断线时清除全部 C4（规格要求） |
| `mine` | `id` / `maxPerPlayer` / `maxPerTeam` | `landmine` / **4**（规格）/ 16 | 反载具雷数量上限与团队上限 |
| `mine` | `cooldownSeconds` / `placeDistance` / `minDistance` | 1.0s / 1.8m / 0.5m | 放置在玩家正前方地面 |
| `mine` | `health` / `material` | 60 / metal | 可被射击/爆炸摧毁（受击走 destruction 材质表） |
| `mine` | `triggerRadius` / `triggerOnVehiclesOnly` | 3.0m / `true` | 仅存活载具进入水平触发半径（垂直差 ≤2m）触发 |
| `mine` | `explosionRadius` / `explosionDamage` / `vehicleDamage` | 7m / 220 / 800 | 对步兵/部件走通用爆炸；对载具经 T30 `ApplyVehicleDamage`（L-Armor ×1.0 / H-Armor ×0.5） |
| `mine` | `clearOnOwnerDeath` | `false` | 设计选择：地雷在拥有者死亡/重生后保留，断线/新局重置清理；C4 清除而地雷保留 |
| `repair` | `startCooldownSeconds` / `progressIntervalTicks` | 0.25s / 6 | 修复开始冷却；修复进度事件节流间隔（10Hz@60Hz） |
| `placement` | `maxGroundHeightDiff` / `minSeparation` | 0.8m / 0.4m | 地面高差容差与放置最小间隔 |
| `rubble` | `heightFraction` / `minHeight` / `maxHeight` | 0.35 / 0.35m / 1.2m | 工事被毁废墟盒高度规则（服务端/客户端同源） |
| `fortifications[]` | `kind` | `large_hesco_wall` / `sandbag` | Hesco 墙（600HP, 3.0×1.0×2.2m, 每玩家 4/每队 12, 冷却 3s, 修复 60HP/s）与沙袋（350HP, 2.4×0.9×1.1m, 每玩家 4/每队 16, 冷却 2s, 修复 50HP/s） |
| `fortifications[]` | `material` / `placeDistance` / `minPlaceDistance` / `repairRange` / `repairable` | concrete / 2.8–3.2m / 1.2–1.5m / 4m / true | 与 T21 destruction 材质表、爆炸 LOS 与碰撞世界联动 |

## 2. C4 规则

- **放置**（`PlaceablesCommand{action=Place, kind="c4"}`）：
  - 服务器权威计算：从玩家脚底 + `EyeHeight` 沿权威 `yaw/pitch` 射线（`mapcollision.World.Raycast`）命中表面；要求命中距离在 `[minDistance, stickRange]` 且表面类型在 `allowedSurfaces`（`box`/`terrain`）；记录命中点与表面法线（盒体取最近面法线，地形取 +Y）。
  - 校验死亡/乘载具/兵种权限/冷却/每玩家上限 6/每团队上限；全部拒绝写入 `Room.PlaceableRejectCounts()/PlaceableRejectLog()`（最近 256 条）+ 服务端日志 + 可靠广播 `EventPlaceableDenied`；不改变连接错误码。
  - 成功广播 `EventPlaceablePlaced` 并强制全量 `PlaceablesState`。
- **远程引爆**（`action=Detonate`）：
  - `targetId=0` 引爆该玩家全部活跃 C4；`targetId!=0` 校验目标存在、类型为 C4、拥有者匹配（非拥有者 `not_owner` 拒绝）、兵种权限、引爆冷却；无目标 `no_target`。
  - 一次引爆多个 C4 时先批量移除并广播全部 `EventPlaceableDetonated`，再逐个结算爆炸（避免先爆的 C4 在兄弟 C4 入队前将其摧毁），保证多枚 C4 伤害叠加；每个 C4 调用 T21 `applyExplosionLocked`（复用 destruction 爆炸距离衰减 + LOS 遮挡 + 玩家护甲优先伤害 + 部件破坏事件/坍塌/废墟），再对半径内存活载具按相同衰减调用 T30 `ApplyVehicleDamage`（`vehicleDamage` 经 L/H 装甲倍率）；爆炸同时按 destruction 材质表摧毁范围内的其它放置物（链式，不递归引爆）。
- **死亡清除**：玩家死亡（子弹/爆炸/规则检测/`SetPlayerVitals`）、重生、断线时调用 `clearOwnerC4Locked` 移除全部 C4，广播 `EventPlaceableCleared`（`text=owner_death`/`respawn`/`disconnect`）并强制状态关键帧。
- **状态一致**：放置物进入 `PlaceablesState` 全量关键帧（新加入下一 tick、周期 300 tick、变化强制）+ 可靠事件增量；`Leave` 清理待发状态；`ResetDestruction`/`ResetPlaceables` 清空全部放置物、碰撞盒与废墟盒并强制新关键帧。

## 3. 反载具雷规则

- 放置：在玩家正前方 `placeDistance` 贴地形放置；校验死亡/载具内/权限/冷却/每玩家上限 4/每团队上限、地图可玩边界、地面高差容差、静态/动态碰撞盒不重叠（`QueryBoxes` 为空）与放置物最小间隔；拒绝原因 `too_close`/`out_of_bounds`/`uneven_ground`/`obstructed`/`overlap` 等均审计。
- 碰撞盒：低矮动态盒 `placeable/<id>`（0.6×0.18×0.6m，低于 MaxStep，玩家可跨过；子弹/射线可命中），`mapcollision.World.AddBox` 加入后立即可被投射物/爆炸/移动查询。
- 触发：每个 tick 在 `projectiles_vehicles` 阶段末尾 `stagePlaceablesLocked` 检查存活载具（载具更新位姿后），水平距离 ≤ `triggerRadius` 且垂直差 ≤2m 即触发：广播 `EventPlaceableTriggered` + `EventPlaceableDetonated(cause=1, vehicleId=...)`，执行对玩家/部件/载具的爆炸伤害；地雷自身先移除避免自遮挡。
- 摧毁：可被武器命中（`applyProjectileHitLocked` 识别 `placeable/` 碰撞盒 → `ApplyDamageToPlaceable`，使用 destruction `EffectiveMaterialDamage` 子弹材质倍率）或爆炸波及摧毁；受击广播 `EventPlaceableDamaged`（剩余 HP），HP 归零广播 `EventPlaceableDestroyed` 并移除（被摧毁不触发爆炸，作为设计选择）。
- 拥有者死亡/重生后保留（`clearOnOwnerDeath=false`），断线/重置清理；团队/个人上限按活跃地雷计数。

## 4. 工事（Hesco / 沙袋）

- **放置校验**：兵种权限（Support）、每玩家/每团队数量上限、冷却、死亡/乘载具；位置由玩家前方 `placeDistance` 计算，校验：
  - 地图边界（包围盒四角/中心均在可玩区内）；
  - 地面支撑（中心与四角高度差 ≤ `maxGroundHeightDiff`）；
  - 不与静态盒体/动态工事/废墟重叠（`QueryBoxes` 空 + 放置物 AABB 检查）；
  - 朝向取权威 yaw，碰撞盒为旋转后外接 AABB。
- **权威状态**：`ID/Kind/OwnerID/Team/Pos/Normal/Yaw/Health/MaxHealth/State(0 活跃/1 已毁)/Repairing/BoxID/RubbleBox`；碰撞盒 `placeable/<id>` 加入 `mapcollision.World`（阻挡玩家/载具/子弹/爆炸 LOS）。
- **破坏联动**：
  - 子弹命中 `placeable/<id>` → destruction 材质表伤害；`Room.ApplyExplosion`/C4/地雷爆炸统一对工事做 destruction LOS 衰减（忽略自身碰撞盒）与材质伤害；
  - HP 归零：移除碰撞盒，生成同源简化废墟盒 `rubble/placeable/<id>` 加入碰撞世界；`DestructionState` 追加字段 6 `placeableRubble` 携带该盒；广播 `EventPlaceableDestroyed` 且强制 destruction 关键帧；工事状态保留为 `Destroyed`（客户端隐藏网格、新加入可恢复）。
  - 客户端 `PlaceablesView` 收到销毁事件/关键帧时按同源公式（`derivePlaceableRubbleBox`）推导废墟盒，增量加入 T22 `DestructionMirror`/`RubbleRenderer`，与 T22 废墟表现与权威废墟盒一致；后续 destruction 关键帧以权威 `placeableRubble` 全量覆盖。
- **修复**（Engineer/Support）：
  - `PlaceablesCommand{action=RepairStart, targetId=0|fortId}`：`targetId=0` 自动选范围内最近的受损工事；校验兵种权限（repair）、死亡/乘载具、开始冷却、目标存在/活跃/可修复/未满血、水平距离 ≤ `repairRange`；`RepairStop` 停止。
  - 修复持续在 tick 阶段推进：速率 = 工事 `repairRate` × 兵种加成（Engineer `repairSpeedMultiplier=1.5` 或 Support `buildSpeedMultiplier=1.5` 取最大）；范围/死亡/载具/权限失效自动中止；HP 为整数累积，按 `progressIntervalTicks` 节流广播 `EventPlaceableRepairProgress`（HP/MaxHP/比例），完成广播 `EventPlaceableRepairCompleted`；开始广播 `EventPlaceableRepairStarted`；状态关键帧含 `Repairing`。
  - 通用接口：`placeables.RepairTarget` 定义 `RepairID/Kind/Health/Range/Rate/Repairable/ApplyRepair`，工事实体实现该接口，供 T23 维修工具/载具维修后续复用与扩展（本票未合并 T23 时独立存在，不阻塞兼容）。

## 5. 协议（append-only，协议版本仍为 1）

详见 `docs/dev/protocol.md`。新增代码独立文件 `protocol/placeables.go` / `client/src/protocol/placeables.ts`，只追加编号/字段：

- `MessageType.PlaceablesState = 19`（S→C 可靠，Protobuf）：`tick` + repeated `PlaceableState{id,kind,ownerId,team,posX/Y/Z,normalX/Y/Z,yaw,health,maxHealth,state,repairing}`。发送时机：新加入下一 tick、周期关键帧（300 tick）、放置/引爆/摧毁/清除/重置强制广播全部真人玩家。广播范围与 destruction 一致（可靠全房间；AOI 网格不因放置物变化；渲染层按需展示）。
- `MessageType.PlaceablesCommand = 20`（C→S 可靠，Protobuf）：`action(0 Place/1 Detonate/2 RepairStart/3 RepairStop)`、`kind`、`targetId`。
- `DestructionState` 追加字段 6：`repeated RubbleBox placeable_rubble`（旧帧省略字段，既有 golden 字节不变）。
- `EventKind` 追加：`PlaceablePlaced=33`（actor=拥有者、target=放置物 id、text=kind、param1=team、param2=maxHP、value=yaw、pos*=位置、dir*=法线）、`PlaceableDetonated=34`（actor=引爆者/拥有者、target=id、text=kind、param1=cause 0 远程/1 触发、param2=vehicleId、value=radius、pos*=爆心）、`PlaceableTriggered=35`（param1=vehicleId）、`PlaceableDestroyed=36`（actor=来源、target=id、value=伤害）、`PlaceableDamaged=37`（param1=剩余 HP、value=伤害）、`PlaceableRepairStarted=38`（param1=HP、param2=maxHP、value=rate）、`PlaceableRepairProgress=39`（param1=HP、param2=maxHP、value=ratio）、`PlaceableRepairCompleted=40`、`PlaceableCleared=41`（text=原因）、`PlaceableDenied=42`（text=原因、param1=action）。
- `shared/protocol/golden.json` 追加 `placeables_state`、`placeables_command`、`event_placeable_placed`、`event_placeable_denied`、`destruction_state_placeable_rubble`；既有向量字节保持不变，Go/TS 双端校验。

## 6. 客户端

- **数据/镜像**：`placeables/config.ts` 读取共享配置与同源废墟盒公式；`placeables/mirror.ts` 纯逻辑镜像（关键帧全量覆盖 + 可靠事件增量：放置/受损/摧毁/引爆/清除/修复进度/拒绝，按 tick 幂等/忽略迟到事件）。
- **渲染**：`PlaceablesView` 使用简单数据驱动几何（C4 小盒+红色自发光、地雷低盘、Hesco/沙袋按配置尺寸/颜色盒），朝向 yaw/粘附法线；受损/修复中工事脉冲高亮；销毁隐藏网格并把同源废墟盒交给 `DestructionView.addRubbleBoxes`（T22 镜像/`RubbleRenderer` 渲染，与服务端 `placeableRubble` 对齐）；`WorldRenderer` 挂载会话订阅、每帧 `update(dt)`、重置与 `__worldDebug` 调试接口（`getPlaceables`/`getPlaceablesState`/`applyPlaceablesKeyframe`/`applyPlaceableEvent`/`resetPlaceables`）。
- **交互与 HUD**：`PlaceablesHud`（嵌入 `NetPanel`）显示兵种权限、C4/地雷/工事已放置/上限、当前选择、修复中目标、通知与放置物列表（HP/摧毁/修复中）；按钮支持选择+放置、引爆 C4、开始/停止修复；键盘 `G` 放置当前选择、`C` 引爆 C4、`F` 修复切换（停止/开始最近受损工事）；`GameSession` 处理 `PlaceablesState`/事件并合并状态、更新提示、发送命令；`getDebug()` 暴露 `placeables`/`placeableNotice`/`placeableSelection`/`placeableRepairingTargetId`。
- **音效**：`audio/event-mapping.ts` 为放置/爆炸（引爆/触发）/摧毁/受损/修复进度/拒绝映射到既有音效槽位（复用 T38 路由与限流，后续可细化专用槽位）。
- **新加入/重连**：`PlaceablesState` 关键帧与 `DestructionState`（含 `placeableRubble`）使新加入客户端直接恢复活跃/已毁工事与废墟；`reset()` 清空网格与镜像。

## 7. 测试与验证

- Go `internal/placeables`：配置加载/权限/上限/形态校验/Overlay。
- Go `internal/room/room_placeables_test.go`：C4 上限 6/冷却/兵种权限/非拥有者引爆拒绝/远程引爆/死亡清除/新加入全量关键帧/爆炸对 prefab 部件 LOS 伤害；地雷上限 4/触发载具/摧毁/载具 L/H 装甲伤害（H 减半）；工事实例放置校验（兵种/边界/重叠/阻挡/冷却/审计）/投掷物命中伤害/爆炸摧毁与废墟盒（世界碰撞 + DestructionState.placeableRubble）/修复进度与完成/停止/范围与权限拒绝/破坏后不可修复/新加入恢复/重置清理/确定性 Digest 回放。
- Go `internal/game/placeables_test.go`：真实 WebSocket 与 WebTransport 网关集成：工程师放置 C4→引爆→状态/事件双客户端同步；Support 非法放置 C4 被拒且连接保持；Support 放置沙袋→受伤→工程师修复→停止；状态关键帧广播。
- Go `internal/protocol`：PlaceablesState/Command 编解码/golden/非法帧与命令校验；DestructionState 字段 6 兼容。
- TS `protocol/golden.test.ts` + `client/src/placeables/placeables.test.ts`/`placeables-view.test.ts`/`net/game-client-placeables.test.ts`/`ui/PlaceablesHud.test.tsx`：共享配置/废墟公式、镜像事件合并幂等/迟到忽略、视图网格/修复脉冲/销毁隐藏/废墟回调、GameSession 帧/事件/通知/命令编码、HUD 权限/上限/按钮/通知。
- 浏览器 E2E：`client/e2e/placeables.spec.ts` + `client/playwright.placeables.config.ts`
  ```bash
  PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:placeables
  ```
  真实 Compose 栈（每次重复运行前需重启 game 服务或等待新房间，避免复用上一局已破坏的 crate-1 与工事状态）：浏览器登录→LoadoutPanel 选择 Engineer→加入房间→步行到可破坏木箱→放置 C4→撤到安全距离→远程引爆（木箱被毁、`__worldDebug.getDestruction().destroyed` 增加）→headless Support 进入同房间步行并放置沙袋→浏览器用两枚 C4 摧毁沙袋（客户端镜像状态=Destroyed、工事废墟盒进入 T22 `rubbleBoxes`）→Support 移动后再放置沙袋→浏览器一枚 C4 炸至受损→走近用 Engineer 修复工具修复至满血（HUD 修复中/完成）→Support 非法放置 C4 收到 `PlaceableDenied` 且两端连接保持。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 8. 未验证项与限制

- E2E 依赖真实 Compose 栈（API/MySQL/game/Caddy）与 headless Chromium；如本地未启动 Compose 或缺少 Chromium，仅 Go/TS 单测与网关集成覆盖。
- 工事破坏瀑布/碎块动画复用 T22 碎块池仅由 T22 事件驱动；工事自身销毁在客户端隐藏网格并生成同源废墟盒（不做独立预破碎网格，属于简化占位表现）。
- 地雷对载具的护甲倍率复用 T30 `ApplyVehicleDamage`（L ×1.0 / H ×0.5 为已有设计参数）；后续 T31 反载具备战/爆炸专用参数可扩展配置而不改协议。
- 放置物全量状态与事件当前可靠广播给房间全部真人玩家（与 T21 破坏一致），未按 AOI 距离裁剪；AOI 网格不因放置物变化，后续可按事件范围裁剪优化带宽。
- 工事废墟盒参与服务端碰撞（`mapcollision` 动态盒体），碎块不参与碰撞；与 T22 同源规则保证视觉对齐。
