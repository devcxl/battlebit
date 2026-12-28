# 载具基座与 6 座运输卡车（T30 / Issue #82）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.4（载具）、§3.3（tick 阶段）、§3.5（权威边界）、§6.3（服务端碰撞）、§5.2（GPU instancing 渲染）、§9.1（M3）
- 服务端实现：`server/internal/vehicles`（类型定义/简化地面物理/护甲伤害接口）、`server/internal/room`（`room_vehicles.go`：刷新点生成、上下车/座位裁决、乘员跟随、同步/事件/审计/Digest、伤害接口）、`server/internal/game`（会话处理 `VehicleCommand`）、`server/internal/game/client`（`SendVehicleCommand`）
- 客户端实现：`client/src/protocol/vehicles.ts`、`client/src/net/vehicle-state.ts`、`client/src/net/game-client.ts`、`client/src/net/predictor.ts`、`client/src/render/vehicle-interpolation.ts`、`client/src/render/world-renderer.ts`、`client/src/ui/VehicleHud.tsx`（嵌入 `NetPanel`）
- 协议：`docs/dev/protocol.md`（消息类型 17/18、事件 26–32、标志位 bit6 `Riding`、golden 向量）
- 数据：`shared/maps/*/source.json` 的 `vehicleSpawns`（本票为 `training-400m` 增加 2 个蓝/红卡车点并重烘焙；`saltline-2km` 原有 8 个载具点保持不变）；`shared/models/vehicles/truck.json`（T35/T36 数据驱动模型）

## 1. 载具类型与座位（设计参数）

定义在 `server/internal/vehicles/registry.go`。所有数值（座位偏移、血量、速度/转向、冷却、伤害倍率）均为**可调设计参数**，不是 BattleBit 官方精确值。类型可扩展，`room.Config.Vehicles.Defs` 可覆盖/追加定义（测试用于启用预留类型）。

| 类型 | 座位 | 驾驶员 | 武装槽（预留） | 护甲 | 默认血量 | 冷却 | 本票状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `truck` 运输卡车 | 6 | 座位 0 | 无（无武装） | `L-Armor`（轻载具占位） | 300 | 180s（地图点可覆盖 120/180/240） | **实现并生成** |
| `apc` 装甲车 | 9 | 座位 0 | `25mm_autocannon`（seat 0，`mounted=turret`） | `H-Armor` | 600 | 120s | 预留 T31（定义不生成） |
| `helicopter` 直升机 | 8 | 座位 0 | `m134_left`（seat 2，`door_left`）、`m134_right`（seat 3，`door_right`） | `L-Armor` | 350 | 240s（地图点覆盖） | **T32 已实现并生成**（见 `helicopter.md`） |

座位本地坐标约定与全局一致：`+X` 右、`+Y` 上、`-Z` 前。座位世界坐标由 `vehicles.SeatWorldPos` 按载具 `pos/yaw` 旋转平移得到。卡车 6 座：0 驾驶、1 副驾、2–5 后排；模型来自 `vehicle:truck`。

## 2. 服务器权威简化地面物理

实现：`server/internal/vehicles/physics.go::Step`，在固定 60Hz tick 的 `projectiles_vehicles` 阶段执行（`room.stageVehiclesLocked`）。

- **驾驶员输入**：只有驾驶位（`Def.DriverSeat()`，卡车为 0）乘客的当前 `ClientInput` 生效：`throttle = -MoveZ`（W 前进 / S 倒车）、`steer = MoveX`（A/D）、`ButtonJump` 作为手刹/制动；无驾驶员时自动拉手刹，车辆停在原地不溜坡。乘客输入被忽略。
- **纵向动力学**：油门按 `Acceleration` 加速到 `MaxForwardSpeed`/`MaxReverseSpeed`；反向油门与制动按 `BrakeDeceleration` 减速；松油门按 `RollingDeceleration` 滑行停下。
- **坡度**：沿车头方向取 1m 前方地形高度差计算坡度 `grade`，`speed -= 9.81 * SlopeGravityFactor * grade * dt`（上坡减速、下坡加速；手刹时不施加）；车辆 Y 每 tick 贴到 `HalfWidth` 足印四角 + 中心的最大地形高度（`HeightAt` 双线性高度场），保持贴地与坡度稳定。
- **转向**：`yaw += steer * SteerRate * clamp(speed / SteerFullSpeed, -1, 1) * dt`，静止不原地转向，倒车转向方向自然反转。
- **碰撞与边界**：水平位移调用 `mapcollision.World.MoveBox`（逐轴扫掠 AABB + 子步防穿透，`CollisionHalfWidth × CollisionHeight`，`MaxStep` 限制翻越）；撞墙/翻不过的台阶时速度清零并停止。可玩边界取 `World.PlayableSize()/2 - CollisionHalfWidth`，**不硬编码 400m**（单测覆盖 200/600/1024m 地图）。
- **确定性**：纯浮点运算、无随机、无墙钟；车辆状态与乘员关系纳入 `Room.Digest()`，同种子 + 同命令/输入序列回放 Digest 完全一致。
- **无客户端预测**：载具位姿/速度/座位全部服务器裁决，客户端只发输入与可靠命令，渲染插值（见 §6）。
- **低帧率输入保持**：驾驶员最近一次真实输入在 `Vehicles.InputHoldTicks`（默认 8 tick ≈ 133ms）内经保持窗口继续生效，避免客户端帧率偏低/抖动时输入帧间被当作松油门而无法加速；超时后自动清零滑行停下。

物理参数（卡车默认，均为设计参数）：

| 参数 | 默认 | 含义 |
| --- | --- | --- |
| `MaxForwardSpeed` / `MaxReverseSpeed` | 14 / 6 m/s | 最大前进/倒车速度 |
| `Acceleration` | 7 m/s² | 油门加速度 |
| `BrakeDeceleration` | 14 m/s² | 刹车/反向油门减速度 |
| `RollingDeceleration` | 3.5 m/s² | 松油门滑行阻力 |
| `SteerRate` / `SteerFullSpeed` | 1.5 rad/s @ 6 m/s | 满转向角速度与达到满转向的速度 |
| `SlopeGravityFactor` | 0.8 | 坡度重力减速系数 |
| `CollisionHalfWidth` / `CollisionHeight` / `MaxStep` | 1.2m / 2.2m / 0.45m | 碰撞盒与台阶限制 |

## 3. 刷新点、生成与重置

- 载具来自地图碰撞包 `vehicleSpawns`（`mapbake.VehicleSpawn`：`id/team/vehicle/position/yawDeg/cooldownSeconds`），房间 `New` 按 `spawn.id` 排序确定性生成，稳定 uint32 id 从 1 递增；坐标 Y 取地形高度，`yawDeg` 转弧度，默认满血、空座、存活。
- 每个配置点最多 1 辆（即地图配置上限）；只生成 `Implemented=true` 的类型（T30：`truck`；T32 起 `helicopter`，`apc` 点仍跳过等待 T31）。
- `cooldownSeconds` 缺省用 `Vehicles.DefaultCooldownSeconds`（默认 180s，2–3 分钟可配）；销毁后 `RespawnTick = tick + round(cooldown × tickRate)`，到点自动在原点重置（满血、空座、清除占用）并广播 `VehicleSpawned`。
- 房间新建即按地图配置重置；T30 为 `training-400m` 增加 `blue-truck-1` / `red-truck-1`，T32 再增加 `blue-heli-1` / `red-heli-1`（冷却 240s，已重烘焙并更新固定哈希门禁）；`saltline-2km` 保留 2 卡车 + 2 直升机 + 2 预留 APC 刷点（T32 起直升机实际生成）。载具维修站与工程兵维修接口由 T32 扩展（详见 `helicopter.md` §4）。

## 4. 上下车、座位与乘员跟随

房间公开入口 `Room.RequestVehicleCommand(playerID, protocol.VehicleCommand)`（可靠命令，网关收到后裁决，拒绝不断开连接）：

| 动作 | 裁决与效果 |
| --- | --- |
| `Enter`（0） | 玩家存活、未乘车、载具存在且存活、玩家到载具中心水平距离 ≤ `Vehicles.EnterRange`（默认 5m）；`seat=SeatAuto(0xFFFFFFFF)` 选最小空闲座位（优先驾驶 0），否则校验座位号与占用。成功占座，广播 `VehicleEntered`，强制下发 `VehiclesState`。 |
| `Exit`（1） | 必须正在乘车；清空座位，把玩家放到载具侧方/后方安全落点（无碰撞盒优先，贴地形高度），广播 `VehicleExited`（`text=exit`），强制下发状态。 |
| `SwitchSeat`（2） | 必须正在当前载具内；`vehicleId=0` 或等于当前载具；目标座位合法、非当前座位、空闲（`SeatAuto` 取下一空闲座）。更新占座，广播 `VehicleSeatChanged`，强制下发状态。 |

- **拒绝与审计**：拒绝原因包括 `dead`、`already_riding`、`invalid_vehicle`、`destroyed`、`too_far`、`height_mismatch`、`vehicle_airborne`、`invalid_seat`、`seat_occupied`、`vehicle_full`、`not_in_vehicle`、`same_seat`、`no_free_seat`、`invalid_action`，以及 T32 M134 原因 `not_gunner`、`gun_cooldown`、`gun_overheated`、`gun_no_ammo`、`gun_reloading`、`reload_full_mag`、`reload_no_reserve`。每次拒绝累计 `Room.VehicleRejectCounts()`、写入最近 256 条 `Room.VehicleRejectLog()`、服务端日志 `vehicle: rejected ...`，并向房间可靠广播 `EventVehicleDenied`（`actorId` 玩家、`targetId` 载具、`text` 原因、`param1` 座位、`param2` 动作）。
- **乘员位置跟随**：进入/切座/每 tick 物理后，服务器将乘员的权威位置设置为座位世界坐标、速度设为载具速度向量、朝向设为载具 yaw、pitch 取玩家输入（±89° 限制），并记录位姿历史（延迟补偿可用）。玩家快照/AuthorityState 携带 `Riding` 标志位；服务端移动阶段跳过乘车玩家的步行移动与碰撞，玩家位置完全由载具决定。
- **死亡/断线/摧毁**：玩家死亡立即清座并广播 `VehicleExited(text=dead)`；断线 `Leave` 清座（`text=disconnect`）；载具被摧毁清空全部座位并广播 `VehicleExited(text=destroyed)`。重生清空乘车字段。

## 5. 协议同步（append-only，协议版本仍为 1）

详见 `docs/dev/protocol.md`。新增消息使用未占用类型号，代码封装在独立文件 `protocol/vehicles.go` / `client/src/protocol/vehicles.ts`：

- `MessageType.VehiclesState = 17`（S→C 可靠，Protobuf）：`tick` + repeated `VehicleState{id,type,team,posX/Y/Z,yaw,speed,health,maxHealth,alive,seats[{seat,playerId}],seatCount}`；T32 追加字段 14 `verticalSpeed`、15 `pitch`、16 `roll`、17 repeated `weapons`（M134 状态）。默认每 6 tick（10Hz）+ 加入/命令/伤害/摧毁/重生时强制立即下发；包含全部载具（含已摧毁 `alive=false`）。
- `MessageType.VehicleCommand = 18`（C→S 可靠，Protobuf）：`action`（T30：0=Enter/1=Exit/2=SwitchSeat；T32 追加 3=GunFire/4=GunReload）、`vehicleId`、`seat`（`SeatAuto=0xFFFFFFFF`）。
- `EventKind` 追加：`VehicleEntered=26`（actor=玩家、target=载具、text=类型、param1=座位）、`VehicleExited=27`（text=原因 `exit/dead/disconnect/destroyed`）、`VehicleSeatChanged=28`（param1=原座位、param2=新座位）、`VehicleDamaged=29`（actor=攻击者、target=载具、text=来源、value/param1=最终伤害）、`VehicleDestroyed=30`（param1=最大血量、value=原始伤害）、`VehicleDenied=31`（text=原因）、`VehicleSpawned=32`（target=载具、text=刷点 id、param1=座位数、param2=队伍）；T32 追加 `VehicleGunFired=39`、`VehicleGunReloadStarted=40`、`VehicleGunReloadFinished=41`（详见 `helicopter.md`）。
- `AuthorityState.Flags` / `EntityState.Flags` 追加 bit6 `Riding=1<<6`（不改既有位布局）。
- `shared/protocol/golden.json` 追加 `vehicles_state`、`vehicle_command`、`event_vehicle_entered`（T30）与 `vehicles_state_helicopter`、`vehicle_command_gun_fire`、`event_vehicle_gun_fired`（T32）向量；既有向量逐字节不变。

## 6. 客户端渲染、相机与交互

- **状态接收**：`GameSession` 解码 `VehiclesState` 保存并触发 `onVehicles` 订阅；`getDebug()` 增加 `vehicles`、`localVehicle`、`nearVehicle`、`vehicleNotice`。
- **插值渲染（无预测）**：`client/src/render/vehicle-interpolation.ts::VehicleInterpolator` 按服务器 tick 在两帧 `VehiclesState` 间插值位置/速度/朝向（最短弧），100ms 缓冲吸收抖动，超出最新帧按速度有界外推（默认 ≤150ms），大间隔保持旧位姿防跳变；`alive=false` 不渲染。`WorldRenderer` 将采样结果转为带 `ENTITY_ANIM_VEHICLE`/`vehicleType` 的渲染实体，交给 `EntitiesRenderer` 的 `vehicle:<type>` 数据驱动批次（truck 使用 T35/T36 烘焙模型 `shared/models/vehicles/truck.json`；缺失时回退占位）。
- **第一人称/相机**：乘车时本地玩家预测被禁用（`MovementPredictor` 检测 `AuthorityFlags.Riding`，不应用/重放本地移动输入，仅平滑跟随服务器座位位姿）。第一人称相机直接使用快照插值后的本地乘员位姿（座位位置 + 座姿眼高 0.95m、载具朝向/服务器 pitch，T32 追加载具插值 roll 飞行视角），平滑跟随载具权威位姿；下车后恢复原步行预测与眼高。
- **输入与 HUD**：`VehicleHud`（嵌入 `NetPanel`，`App.tsx` 无改动）显示载具类型/id、座位 `当前/总数`、驾驶/乘客、速度、血量、乘客列表与座位按钮；T32 为直升机追加高度/垂直速度、M134 弹药/备弹/热量/过热/换弹与舱门座位标签/提示；靠近时显示 `按 E 上车` 提示与按钮，拒绝/结果通知显示在 HUD。操作：`E` 进出最近载具、`Q` 循环切座、`1–8` 直选座位（乘车时不再触发武器切枪/切槽；`W/S/A/D` 控制油门/转向、`Space` 手刹/上升、`C/Ctrl` 下降、机枪位左键开火/R 换弹）。虚拟输入 `Button.Interact`/`Button.SwitchWeapon`/`Button.WeaponSlot1/2` 同样触发上下车/切座（供自动化/headless 使用）。
- 既有战斗/HUD/武器/音频/渲染功能保留。

## 7. 载具伤害接口（预留 T31 完整反载具闭环）

- `vehicles.ApplyArmor(rawDamage, class)`：`L-Armor` ×1.0、`H-Armor` ×0.5（设计参数占位）；`truck` 为 `L-Armor`，`apc` 为 `H-Armor`。
- `Room.ApplyVehicleDamage(vehicleID, attackerID, rawDamage, source) (VehicleDamageResult, bool)`：应用护甲减伤、更新血量、广播 `VehicleDamaged`；血量归零标记摧毁、清空并广播 `VehicleExited(text=destroyed)`、`VehicleDestroyed`、设置 `RespawnTick` 进入冷却；返回 `FinalDamage/Health/Destroyed/ArmorClass/OccupantIDs/RespawnTick`。对已摧毁载具为幂等（返回 `Destroyed=true`）。
- T32 已将爆炸（`Room.ApplyExplosion`）与载具机枪投射物命中接入该接口，并提供 `Room.ApplyVehicleRepair` 工程兵维修接口与基地维修站；T31/T23 可继续直接复用 `ApplyVehicleDamage`/`ApplyExplosion` 接入 RPG/C4/地雷等反载具武器。

## 8. 测试与验证

- Go `internal/vehicles/vehicles_test.go`：三类型定义/座位/武装槽/护甲预留、加速/刹车/倒车/转向、坡度减速与贴地/停车稳定、撞墙防穿透、200/600/1024m 边界参数化、确定性回放、座位变换与护甲伤害。
- Go `internal/room/room_vehicles_test.go`：地图 `vehicleSpawns` 生成/跳过预留类型/自定义 Defs 扩展/房间重置、上下车/驾驶/切座/乘员跟随/驾驶员控制与乘客无效、满员/占座/非法/距离/死亡等拒绝审计与事件、`VehiclesState` 周期/强制同步与事件、伤害/摧毁/下车/冷却重生、H-Armor、确定性 Digest 与 600m 地图边界、断线清座。
- Go `internal/game/vehicle_test.go`：真实 WebSocket 与 WebTransport 两条传输下两客户端加入房间、读取 `VehiclesState`、进入/驾驶/切座/占用拒绝/退出/重复退出拒绝不断线、伤害摧毁与乘员退出/状态同步。
- Go `internal/protocol` + TS golden：`vehicles_state`/`vehicle_command`/`event_vehicle_entered` golden 逐字节一致与 round-trip。
- 客户端 vitest：`protocol/vehicle.test.ts`、`render/vehicle-interpolation.test.ts`（平滑插值/无瞬移/最短弧/有界外推/销毁隐藏/大间隔保持）、`render/vehicle-render.test.ts`（`vehicle:truck` 数据模型批次）、`net/vehicle-state.test.ts`（座位/乘客/最近载具/空闲切座）、`net/vehicle-predictor.test.ts`（乘车禁用预测并平滑跟随）、`ui/VehicleHud.test.tsx`（座位/速度/血量/乘客显示、提示与按钮/拒绝通知）。
- 浏览器 E2E：`client/e2e/vehicles.spec.ts` + `client/playwright.vehicles.config.ts`
  ```bash
  PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:vehicles
  ```
  覆盖真实 Compose 栈：登录→加入房间→真实移动找到卡车→按 `E` 上车→HUD 座位/驾驶状态→输入驾驶（权威位姿变化）→按钮切座/Q 循环切座→另一 headless WS 客户端进入另一辆卡车驾驶/切座/下车且浏览器侧观察到座位同步→按 `E` 下车→非法重复下车被拒且连接保持。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 9. 后续扩展（T31）

- T32 已完成 8 座直升机/简化飞行物理/两侧 M134/刷新/维修站/反制接口，详见 `docs/dev/helicopter.md`。
- `apc` 9 座/H-Armor/25mm 自动炮定义与刷点仍预留待 T31；可复用现有载具基座、伤害/爆炸接口与维修站。载具内重生、碾压步兵、RPG/C4/地雷武器本体在后续票实现。
