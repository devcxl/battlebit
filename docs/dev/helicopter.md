# 8 座运输直升机（T32 / Issue #84）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.4（载具）、§3.3（tick 阶段）、§3.5（权威边界）、§6.3（服务端碰撞）、§5.2（渲染）、§7.2（L/H-Armor）
- 服务端实现：`server/internal/vehicles`（`registry.go` 类型/座位/M134 参数、`flight.go` 简化飞行物理与瞄准限位、`physics.go` 状态扩展）、`server/internal/room/room_helicopter.go`（M134 运行时、维修站、工程兵维修接口、破坏/坠落处理）、`room_vehicles.go`（刷新/座位/同步/伤害/重生扩展）、`room_combat.go`/`room_destruction.go`（投射物命中载具与爆炸反制）、`server/internal/game`（`VehicleCommand` 新动作自动接入）
- 客户端实现：`client/src/protocol/vehicles.ts`、`client/src/net/vehicle-state.ts`、`client/src/net/game-client.ts`、`client/src/render/vehicle-interpolation.ts`、`client/src/render/world-renderer.ts`、`client/src/render/first-person.ts`、`client/src/render/entities-renderer.ts`、`client/src/combat/effects.ts`、`client/src/audio/event-mapping.ts`、`client/src/ui/VehicleHud.tsx`
- 协议：`docs/dev/protocol.md`（append-only，类型/事件号顺延；golden 新增 3 向量，旧向量逐字节不变）
- 模型：`shared/models/vehicles/helicopter.json`（T35/T36 管线，`vehicle:helicopter` 批次，缺失时回退占位）

## 1. 类型与座位

`helicopter` 在 `vehicles.DefaultDefs()` 中 `Implemented=true`，8 座，`L-Armor`，默认血量 350，默认刷新冷却 240s（地图点可覆盖）。座位本地坐标系 `+X` 右、`+Y` 上、`-Z` 前（与 T30 一致）：

| 座位 | 名称 | 职责 | 武装 |
| --- | --- | --- | --- |
| 0 | `pilot` | 驾驶（唯一接受飞行输入） | — |
| 1 | `copilot` | 乘客/可切驾驶 | — |
| 2 | `door_left` | 左舱门机枪手 | `m134_left` |
| 3 | `door_right` | 右舱门机枪手 | `m134_right` |
| 4–7 | `passenger_1..4` | 乘客 | — |

上下车/换座沿用 T30 通用裁决（8 座满员 `vehicle_full`、占座 `seat_occupied`、非法座位 `invalid_seat`、`SeatAuto` 选最小空座），并追加直升机登机/离机条件（设计参数，`vehicles.Config` 可配）：

- `EnterHeightRange`（默认 3m）：玩家与载具垂直高度差超过则拒绝 `height_mismatch`。
- `BoardMaxAltitude`（默认 1.5m）：直升机离地高度超过该值（飞行中）时禁止上车（`vehicle_airborne`）和主动下车（`vehicle_airborne`）；需先降落。
- 驾驶权：仅座位 0 的输入作用于飞行物理；其他座位输入不影响飞行。机枪手座位输入作用于对应 M134 瞄准/开火/换弹。
- 切座可在地面或飞行中进行（驾驶/乘客/两侧机枪位互换）；切座/进入后乘员位姿立即跟随新座位。
- 死亡/断线/摧毁自动清座并广播 `VehicleExited(text=dead|disconnect|destroyed)`；摧毁时空中乘员被放回载具下方安全地面并按高度造成坠落伤害（`FallDamageThreshold` 3m、`FallDamagePerMeter` 10，事件 `CombatDamage` `param2 bit2` 标记坠落伤害），可致死（`PlayerDied`）。

## 2. 服务器权威简化飞行物理（60Hz `projectiles_vehicles` 阶段）

实现：`server/internal/vehicles/flight.go::stepFlight`，由 `vehicles.Step` 按 `Def.Physics.Flight` 分发；每 tick 在 `Room.stageVehiclesLocked` 执行。纯浮点、无随机、无墙钟，全部参数在 `Def.Physics` 中可配、地图尺寸参数化。

输入映射（对应共享 `ClientInput`）：

| 输入 | 含义 |
| --- | --- |
| `MoveZ`（W/S） | 前/后循环变距：目标俯仰 `throttle * MaxTilt`，前倾产生水平加速度 |
| `MoveX`（A/D） | 偏航（可悬停原地转向）；同时目标滚转为 `-steer * MaxRoll` |
| `ButtonJump`（Space） | 总距上升 |
| `ButtonCrouch`（C/Ctrl） | 总距下降 |
| `ButtonFire`（左键，机枪位） | M134 持续开火（服务器射速/弹药/过热约束） |
| `ButtonReload`（R，机枪位） | M134 换弹 |

模型行为：

- **前倾/水平移动**：`Pitch` 以 `PitchRate` 平滑趋近 `throttle*MaxTilt`；水平速度目标 = `Pitch/MaxTilt * MaxForwardSpeed`（后倾用 `MaxReverseSpeed`），按 `Acceleration` 加速、`BrakeDeceleration` 反向制动；松杆目标俯仰回 0、速度按 `RollingDeceleration` 阻尼到 0（姿态恢复 + 速度阻尼）。
- **偏航/滚转**：`yaw += steer*SteerRate*dt`；`Roll` 趋近 `-steer*MaxRoll`，松杆按 `RollRate` 自动回平。
- **升降/悬停**：`VerticalSpeed` 按 `VerticalAcceleration` 趋近 `±MaxClimbSpeed/MaxDescentSpeed`；无总距输入时按 `VerticalDamping` 阻尼到 0，自动稳定悬停（不掉高）。地面无上升输入时保持贴地不滑落；触地/触顶/落地时垂直速度清零。
- **碰撞与边界**：水平与垂直位移分别调用 `mapcollision.World.MoveBox`（`maxStep=0`，不自动跨楼/爬坡），墙体/建筑/屋顶/地形阻挡并清零相应速度；屋顶可降落停稳，升力向上撞顶停止；水平边界 `World.PlayableSize()/2 - CollisionHalfWidth`；高度上限为当地地形 `MaxAltitude`（默认 120m AGL）。
- **确定性**：状态（`Pos/Yaw/Speed/VerticalSpeed/Pitch/Roll`）与 M134 弹药/热量/换弹/冷却纳入 `Room.Digest()`；同种子同输入回放 Digest 一致（`TestRoomHelicopterDeterministicReplay`）。
- **无客户端预测**：位姿/速度/座位/武器全部服务器裁决；客户端只插值。

飞行设计参数（默认，均可覆盖）：

| 参数 | 默认 | 含义 |
| --- | --- | --- |
| `MaxForwardSpeed` / `MaxReverseSpeed` | 18 / 8 m/s | 最大水平前/后速度 |
| `Acceleration` / `BrakeDeceleration` / `RollingDeceleration` | 6 / 10 / 3.5 m/s² | 水平加速/反向制动/松杆阻尼 |
| `SteerRate` | 1.4 rad/s | 偏航角速度 |
| `MaxTilt` / `PitchRate` | 0.35 rad / 1.4 rad/s | 最大前倾角与姿态响应 |
| `MaxRoll` / `RollRate` | 0.22 rad / 2.0 rad/s | 最大滚转与回平速率 |
| `VerticalAcceleration` / `VerticalDamping` | 10 / 8 m/s² | 垂直加速与松杆阻尼 |
| `MaxClimbSpeed` / `MaxDescentSpeed` | 6 / 8 m/s | 最大爬升/下降速度 |
| `MaxAltitude` | 120 m | 距当地地形最大高度 |
| `CollisionHalfWidth` / `CollisionHeight` | 1.6m / 2.4m | 3D AABB 碰撞盒 |

## 3. 两侧 M134 舱门机枪

- **独立弹药/状态**：左右枪各自独立 `Ammo/Reserve/Heat/Overheated/Reloading/ReloadCooldown`，不共享；仅对应机枪位（seat 2/3）占座且存活、载具存活时可操作。乘员在载具内不触发射手个人武器（`stageCombatLocked` 跳过乘车玩家）。
- **瞄准限位**：机枪默认朝舱门外侧（左 `+π/2`、右 `-π/2` 相对载具 yaw），绝对瞄准 yaw 由输入 yaw 相对外侧中心夹在 `AimArc`（默认 200°）内，pitch 夹在 `[PitchMin, PitchMax]`（-65°~45°）；服务器将机枪手权威朝向同步为夹限后的瞄准方向（快照/第一人称相机据此渲染）。`vehicles.ClampAimYaw/ClampAimPitch` 单测覆盖。
- **开火路径**：两种入口共用同一裁决函数 `fireGunAttemptLocked`：
  1. 高频输入：`ButtonFire` 按住自动按射速开火（低帧率输入在 `InputHoldTicks` 内保持）；
  2. 可靠请求：`VehicleCommand{Action=GunFire(3), vehicleId, seat}` 单发开火（明确请求，冷却等失败总是审计）。
  - 校验顺序与拒绝原因：`destroyed`、`dead`、`not_gunner`、`gun_reloading`、`gun_overheated`、`gun_cooldown`、`gun_no_ammo`、`gun_failed`；拒绝累计 `Room.VehicleRejectCounts()/Log()` 并广播 `EventVehicleDenied`（输入路径仅在按键上升沿审计，避免按住过热刷审计）。
  - 成功：消耗 1 发弹药，设置射速冷却 `1/FireRate`，增加热量（达 `MaxHeat` 进入 `overheated` 锁定直到冷却至 `OverheatRecover`），消耗确定性 RNG 两次生成散布，生成 `combat.Projectile`（`Weapon` 由枪配置构造，含伤害/初速/寿命/射程/重力/衰减/护甲/爆头倍率），捕获敌方玩家延迟补偿位姿与敌方载具 AABB；广播 `EventVehicleGunFired`（actor=机枪手、target=载具、text=槽名、param1=座位、param2=剩余弹药、value=初速、pos/dir=枪口与方向）。
  - 命中玩家：沿用 `combat.ApplyDamageWithReduction`（距离衰减/护甲/爆头）并产生 `CombatDamage`/`BulletImpact`/击杀事件；命中敌方载具：按统一 `ApplyVehicleDamage`（L/H-Armor）扣血，产生 `BulletImpact(param1=3,text=vehicle)` 与载具伤害事件。
- **换弹**：`ButtonReload` 上升沿或 `VehicleCommand{Action=GunReload(4)}`；校验 `gun_reloading`、`reload_full_mag`、`reload_no_reserve`；换弹期间禁止开火（`gun_reloading`）；完成后从备弹补满弹链并广播 `EventVehicleGunReloadStarted/Finished`。`ButtonCrouch`/`ButtonJump` 等其余输入不影响机枪。
- **HUD**：`VehiclesState` 携带每枪 `VehicleWeaponState`（座位/槽名/弹链/备弹/热量/过热/换弹中）；客户端 `VehicleHud` 显示当前机枪位弹药/备弹/热量/过热/换弹状态与操作提示。

M134 设计参数（`vehicles.GunConfig`，左右默认相同但独立运行）：

| 参数 | 默认 | 含义 |
| --- | --- | --- |
| `Damage` | 22 | 单发基础伤害 |
| `FireRate` | 20 发/s | 1200 RPM 射速冷却 |
| `MagazineSize` / `ReserveAmmo` | 400 / 800 | 弹链 / 备弹 |
| `ReloadTime` | 4.0 s | 换弹时长 |
| `MuzzleVelocity` / `Lifetime` / `MaxRange` | 850 m/s / 1.2s / 500m | 弹道参数 |
| `Spread` | 0.012 rad | 服务器确定性散布 |
| `Falloff` | 0→1.0, 120m→0.8, 300m→0.55 | 距离衰减 |
| `HeadshotMultiplier` / `ArmorDamageMultiplier` | 1.2 / 1.0 | 命中玩家倍率 |
| `HeatPerShot` / `MaxHeat` / `CoolRate` / `OverheatRecover` | 0.012 / 1.0 / 0.45/s / 0.35 | 过热与冷却 |
| `AimArc` / `PitchMin` / `PitchMax` | 200° / -65° / 45° | 舱门射界与俯仰限制 |
| `NumericID` | 900 | 事件/伤害中的 M134 数字 id |

## 4. 刷新、维修站与反制

- **刷新/上限**：沿用 T30 地图 `vehicleSpawns`（每配置点最多 1 辆即地图上限，按 `spawn.id` 确定性生成、稳定 id）。`saltline-2km` 原有 `blue-heli-1`/`red-heli-1`（冷却 240s）现已实际生成；为在默认 `debug-400m` 调试房和 E2E 中可用，`training-400m` 增加 `blue-heli-1`/`red-heli-1`（冷却 240s，`source.json`/烘焙产物/固定哈希门禁同步更新）。房间重建/重置恢复满血、空座、满弹链；摧毁后按地图/默认冷却设置 `RespawnTick`，到点自动在原刷点重生并广播 `VehicleSpawned`，同时重置血量、飞行状态、机枪弹药/热量/换弹与维修累计。
- **维修站**：由地图 `spawnZones`（队伍出生区 AABB + `RepairStationMargin` 默认 20m）导出基地维修区。载具存活、位于己方维修区、离地高度 ≤ `RepairMaxAltitude`（默认 4m，需降落/低空）、且距最近一次受伤 ≥ `RepairDelaySeconds`（默认 3s）时每 tick 修复/补给：血量按 `RepairRate`（默认 50 HP/s）恢复至满；M134 备弹按 `ResupplyRate`（默认 120 发/s）补满，满备弹后补弹链；变化时强制下发 `VehiclesState`。
- **工程兵维修接口**：`Room.ApplyVehicleRepair(vehicleID, actorID, rawAmount, source)` 为通用接口（未来 T23 维修工具直接调用），对存活载具按量修复并夹到最大血量；若 `actorID` 当前兵种为 `engineer` 自动应用 `1.5x` 维修被动（设计参数），返回 `VehicleRepairResult{VehicleID,Health,MaxHealth,Repaired,Source}`。
- **反制/摧毁**：`Room.ApplyVehicleDamage(vehicleID, attackerID, raw, source)` 沿用 T30 护甲伤害接口（`L-Armor` ×1.0，后续 T23 RPG/C4/地雷直接调用）；`Room.ApplyExplosion(center, params, actorID)` 现对半径内存活载具使用同一爆炸距离衰减/LOS 遮挡结算伤害（`source="explosion"`），可被 RPG/反载具爆炸摧毁；M134 投射物也可命中敌方载具造成伤害。摧毁事件序列、乘员退出、空中坠落伤害与冷却重生见 §1/§2。

## 5. 协议同步（append-only，协议版本 1）

详见 `docs/dev/protocol.md` §5.10/5.11。所有新增字段零值省略，旧 golden 向量逐字节不变：

- `VehicleState` 追加：`14 verticalSpeed double`、`15 pitch double`、`16 roll double`、`17 weapons repeated VehicleWeaponState`；`VehicleWeaponState`：`1 seat uint32`、`2 slot string`、`3 ammo uint32`、`4 reserve uint32`、`5 heat double`、`6 overheated bool`、`7 reloading bool`。
- `VehicleCommand.Action` 追加：`3=GunFire`、`4=GunReload`（`vehicleId=0` 表示当前载具、`seat` 为机枪座位）。`ValidateVehicleCommand` 上限同步为 4。
- `EventKind` 追加：`VehicleGunFired=39`（actor=机枪手、target=载具、text=槽名、param1=座位、param2=剩余弹药、value=初速、pos/dir）、`VehicleGunReloadStarted=40`（param1=座位、param2=当前弹药、value=换弹时长）、`VehicleGunReloadFinished=41`（param1=座位、param2=换弹后弹药、value=剩余备弹）。
- 新增拒绝原因（走既有 `EventVehicleDenied` + 审计）：`height_mismatch`、`vehicle_airborne`、`not_gunner`、`gun_cooldown`、`gun_overheated`、`gun_no_ammo`、`gun_reloading`、`reload_full_mag`、`reload_no_reserve`。
- Golden 新增 `vehicles_state_helicopter`、`vehicle_command_gun_fire`、`event_vehicle_gun_fired`；既有向量编码字节不变。

## 6. 客户端渲染、飞行视角与输入

- **状态与插值**：`VehicleInterpolator` 在服务器 10Hz `VehiclesState` 帧间插值 3D 位置、yaw（最短弧）、speed、`verticalSpeed`、`pitch`、`roll`，丢包时按水平速度 + 垂直速度有界外推，大间隔保持旧位姿防跳变；`alive=false` 隐藏。数据驱动渲染继续走 `EntitiesRenderer` 的 `vehicle:helicopter`（T35/T36 烘焙模型），实例矩阵应用飞行 pitch/roll。
- **飞行视角/相机**：本地乘员位姿仍由服务器权威座位位置/朝向驱动并通过快照插值平滑；第一人称乘车时使用快照插值后的座位位姿 + 座姿眼高 0.95m，并从插值后的载具状态取 `roll`（`applyFirstPersonPose` 支持 roll）形成直升机飞行视角；驾驶/乘客/机枪位视角均随权威位姿平滑跟随，不预测、不瞬移；机枪手朝向为服务器夹限后的瞄准方向。
- **输入**：`W/S` 前倾/后倾、`A/D` 偏航、`Space` 上升、`C/Ctrl` 下降、鼠标控制俯仰/机枪瞄准、左键开火（机枪位自动持续，服务器裁决）、`R` 换弹、`E` 上下车、`Q` 切座、`1–8` 直选 8 个座位；`VehicleHud` 显示 8 座按钮、直升机高度/垂直速度、当前机枪位 M134 弹药/备弹/热量/过热/换弹与操作提示。
- **事件/视觉/音频**：`VehicleGunFired` 驱动客户端曳光/枪口闪光（`CombatEffects`，不预测弹道、不改玩家 HUD 弹药）；音频映射 `VehicleGunFired→vehicle_weapon`、`VehicleGunReloadStarted→weapon_reload`；T38 预留槽位 `vehicle_engine_heli`/`vehicle_weapon` 复用现有路由。HUD 弹药来自服务器 `VehiclesState`。

## 7. 测试与验证

- Go `internal/vehicles/flight_test.go`：起飞/自动悬停/上升下降/落地稳定、前倾加速/松杆姿态恢复与速度阻尼/最大速度/倒车、偏航与自动回平、高度上限、墙/屋顶碰撞、200/600/1024m 边界参数化、确定性回放与参数化（爬升/高度/速度）、瞄准夹限与武装配置。
- Go `internal/room/room_helicopter_test.go`：8 座进出/切座/满员/高度不匹配/空中上下车拒绝审计、驾驶员飞行与乘客无效/乘员跟随、机枪位瞄准夹限；两侧 M134 独立弹药、射速冷却审计、过热/冷却、弹链/备弹/换弹/换弹拒绝、输入按住开火、命中敌方载具（L-Armor）与敌方玩家伤害、非机枪手/非乘员拒绝审计；刷新冷却/重生重置、维修站治疗与补给、维修延迟/范围、工程兵维修接口、爆炸与直接伤害摧毁、空中摧毁坠落伤害/乘员退出、确定性 Digest。`room_vehicles_test.go` 更新地图生成与房间重置断言。
- Go `internal/game/helicopter_test.go`：真实 WebSocket 与 WebTransport 双传输下两客户端加入默认 400m 房（`training-400m` 蓝/红直升机刷点）、读取含 8 座与 M134 状态的 `VehiclesState`、上车（驾驶+左机枪）、headless 输入起飞→机枪手输入开火（弹药/事件/状态同步）→降落→退出。
- Go/TS golden：`vehicles_state_helicopter`、`vehicle_command_gun_fire`、`event_vehicle_gun_fired` 双端 round-trip 与逐字节一致。
- 客户端 vitest：`protocol/vehicle.test.ts`（飞行字段/M134 武器状态/动作与事件号）、`render/vehicle-interpolation.test.ts`（垂直速度/pitch/roll 插值与有界外推）、`render/vehicle-render.test.ts`（`vehicle:helicopter` 数据模型批次）、`net/vehicle-state.test.ts`（直升机摘要/M134 本地枪态/座位标签）、`ui/VehicleHud.test.tsx`（高度/垂直速度/M134 弹药/热量/过热/换弹/舱门标签）、`combat/effects.test.ts`（M134 服务端开火曳光不改 HUD 弹药）、`audio/event-mapping.test.ts`（M134 开火/换弹音效映射）、`render/first-person.test.ts`（飞行 roll 相机）。
- 浏览器 E2E：`client/e2e/helicopter.spec.ts` + `client/playwright.helicopter.config.ts`
  ```bash
  PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:helicopter
  ```
  覆盖真实 Compose 栈：登录加入房间→浏览器真实移动找到直升机并驾驶入座（HUD 8 座）→两名 headless 客户端入房（一名 filler、一名蓝队机枪手移动入座 2 号位）→pilot 输入 Space 起飞→机枪手输入左舱门瞄准/开火（弹药与 `VehicleGunFired` 事件）→pilot 输入 C 降落触地→录制浏览器端垂直位姿采样验证连续无瞬移（最大单步位移有界）→双人下车且连接保持。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 8. 设计参数与限制

- 所有飞行/机枪/维修/坠落数值均为**可调设计参数**，不是官方精确值；通过 `vehicles.Def`/`room.Config.Vehicles` 覆盖或修改 `registry.go` 默认值即可调参。
- 这是简化街机飞行模型（无真实刚体/旋翼升力/惯性耦合/翻滚），保持确定性、低带宽、易操控与自动稳定；乘客/驾驶/机枪位共享同一权威位姿。
- 不做运输直升机以外的更多机型（APC/坦克等由 T31 后续实现）；RPG/C4/地雷等具体反载具武器由 T23 调用现有 `ApplyVehicleDamage`/`ApplyExplosion` 接口接入。
