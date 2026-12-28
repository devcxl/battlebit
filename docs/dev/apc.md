# 9 座装甲车与反载具闭环（T31 / Issue #83）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.4（装甲车 9 座、驾驶 25mm 自动炮、不做两栖、刷新/维修/反制/碾压）、§7.1/§7.2（L/H-Armor）、§6.3
- 服务端实现：`server/internal/vehicles`（registry/config/伤害表配置）、`server/internal/room/room_apc.go`（25mm 爆炸弹、碾压、水域阻止、确定性）、`room_vehicles.go`/`room_helicopter.go`（座位/武器/刷新/维修/服务端权威裁决扩展）、`room_combat.go`（炮弹命中转爆炸结算）、`room_destruction.go`（按弹药类型选择载具装甲伤害表的爆炸核心）
- 客户端实现：`client/src/protocol/vehicles.ts`、`client/src/ui/VehicleHud.tsx`、`client/src/net/vehicle-state.ts`、`client/src/combat/effects.ts`、`client/src/audio/event-mapping.ts`
- 协议：append-only（`VehicleWeaponState` 字段 8–10、事件 60 `VehicleShellExploded`，旧 golden 不变）；docs/dev/protocol.md §5.12
- 地图：`training-400m` 增加 `blue-apc-1`/`red-apc-1`（冷却 120s，yaw 分别朝向地图中心），`saltline-2km` 原有 4 个 APC 点现在实际生成

## 1. 类型、座位与物理

`vehicles.DefaultDefs()["apc"]`：`Implemented=true`，9 座，`H-Armor`，600 HP，默认刷新冷却 120s（地图 `vehicleSpawns[].cooldownSeconds` 可覆盖），模型 `vehicle:apc`（T35/T36 数据驱动 `shared/models/vehicles/apc.json`）。

| 座位 | 名称 | 职责 |
| --- | --- | --- |
| 0 | `driver` | 驾驶 + 操作 25mm 自动炮（唯一驾驶输入与炮手位） |
| 1 | `commander` | 乘客/车长位 |
| 2–8 | `passenger_1..7` | 乘客（共 9 座） |

- 驾驶沿用 T30 简化地面物理（W/S 油门/倒车、A/D 转向、Space 手刹），参数化差异：最大前进 12 m/s、加速度 5.5 m/s²、转向 1.1 rad/s、碰撞盒 1.5×2.6m；贴地、坡度、扫掠碰撞、地图边界均参数化（`vehicles.Physics`）。
- **不做两栖**：`Physics.Amphibious=false`（卡车/装甲车）；`vehicles.Config.WaterLevel > 0` 时（当前地图无水域，默认 0 关闭）非两栖载具位于水位以下时每 tick 阻止位移并清零速度/姿态（不可进入水域）。
- 上下车/换座/满员/非法拒绝/死亡/断线/摧毁清理/乘员位姿跟随完全复用 T30 通用裁决（9 座满员 `vehicle_full`、占座 `seat_occupied`、非法座位 `invalid_seat`）；仅驾驶位输入生效。

## 2. 25mm 自动炮（服务器权威）

定义在 `vehicles.default25mmGun()`（全部为可调设计参数）：

| 参数 | 默认 | 含义 |
| --- | --- | --- |
| `Damage`/`FireRate` | 55 / 2.5 发/s | 基础伤害与射速（冷却 0.4s） |
| `MagazineSize`/`ReserveAmmo`/`ReloadTime` | 50 / 150 / 5.0s | 弹匣/备弹/换弹 |
| `MuzzleVelocity`/`Gravity`/`Lifetime`/`MaxRange` | 650 m/s / 1.0 / 3s / 1200m | 炮弹道（初速、重力、寿命、射程） |
| `Spread` | 0.009 rad | 确定性 RNG 散布 |
| `ExplosionRadius`/`ExplosionDamage` | 5m / 140 | 命中爆炸（步兵/建筑，LOS+距离衰减+护甲优先） |
| `VehicleDamage`/`VehicleAmmoType` | 140 / `autocannon_25mm` | 载具爆炸伤害（经 L/H-Armor 伤害表） |
| `HeatPerShot`/`MaxHeat`/`CoolRate`/`OverheatRecover` | 0.025 / 1.0 / 0.35/s / 0.3 | 过热与冷却（可配置，0 可禁用） |
| `AimArc`/`PitchMin`/`PitchMax` | 0（360° 炮塔）/ -15° / 45° | 炮塔射界/俯仰限制 |
| `NumericID` | 901 | 事件/伤害武器数字 id |

- **操作与输入**：驾驶位（seat 0）鼠标 yaw/pitch 作为炮塔瞄准（`gunAim`；`AimArc=0` 全向旋转，俯仰夹限），服务器每 tick 将炮手权威朝向同步为夹限后的瞄准方向，并通过 `VehicleWeaponState.aimYaw/aimPitch` 复制；左键（`ButtonFire` 按住）按射速自动开火，`R`（`ButtonReload`）或可靠 `VehicleCommand{Action=GunFire(3)/GunReload(4), seat=0}` 单发/换弹。
- **裁决与审计**：复用 T32 枪械裁决 `fireGunAttemptLocked`/`startReloadGunLocked`，拒绝原因 `destroyed`/`dead`/`not_gunner`/`gun_reloading`/`gun_overheated`/`gun_cooldown`/`gun_no_ammo`/`reload_full_mag`/`reload_no_reserve`/`invalid_action` 均计入 `VehicleRejectCounts/Log` 并广播 `EventVehicleDenied`；按键按住仅上升沿审计冷却，避免刷日志。
- **弹道与命中**：服务器生成 `combat.Projectile`（无客户端预测），命中点/过期后若为爆炸弹调用 `applyExplosionCoreTypedLocked`：建筑部件走 T21 `destruction.Explosion`（材质/LOS）、玩家走爆炸衰减+LOS+护甲优先、载具走 L/H-Armor 伤害表（`autocannon_25mm`: L-Armor ×1.0、H-Armor ×0.35，再乘护甲类倍率 H ×0.5 => 140×0.175=25）；爆炸后广播 `EventVehicleShellExploded`（pos=命中点、value=半径），并复用 `VehicleDamaged/VehicleDestroyed/PartDamaged/CombatDamage` 事件。
- 炮塔枪口位于车体中线（避免驾驶位偏置造成远距离偏移）；M134 无爆炸参数（`ExplosionRadius=0`）保持原有直击弹道行为。

## 3. 反载具闭环与碾压

- **RPG-7 HEAT/FRAG/TANDEM**：T23 `explodeRPGLocked` 已按 `v.AmmoType` 调用 `applyVehicleDamageLocked`；APC 使用 `H-Armor`，伤害表（`shared/data/vehicles-damage.json`）：HEAT 160→128、TANDEM 220→264、FRAG 55→8。
- **C4 / 反载具雷**：T24 引爆走 `applyExplosionCoreTypedLocked(..., "explosive")`；800 爆炸伤害对 H-Armor 实际 400（C4 320→160），可多次/组合摧毁 APC；摧毁后清空全部座位并广播 `VehicleExited(text=destroyed)`、`VehicleDestroyed`，设置 `RespawnTick` 进入冷却。
- **碾压步兵**：`room_apc.go::stageVehicleCrushLocked` 在车辆物理后每 tick 对前方/侧向矩形足印（半宽 `CollisionHalfWidth+CrushPadding+playerRadius`、半长 `CrushHalfLength+playerRadius`、高度差限制）内的非乘车存活敌方步兵（`CrushFriendlyFire=false` 默认不伤友军）造成确定性碾压伤害：`CrushBaseDamage + (|speed|-CrushMinSpeed)*CrushSpeedDamage`（默认最低速度 3 m/s，基础 80，每 m/s +15），护甲优先扣除，HUD/事件 `CombatDamage` 的 `param2 bit3(8)` 标记碾压；同一受害者冷却 `CrushCooldownSeconds`（默认 1s），生命归零进入倒地/死亡流程（`enterDownedLocked`）。
- **刷新/上限/维修**：沿用地图 `vehicleSpawns`（每配置点 1 辆即地图上限，`spawn.id` 确定性生成）；冷却默认 120s/地图配置（2–3 分钟可配）；摧毁后到点原位满血/空座/满弹重生并广播 `VehicleSpawned`。基地维修站（己方 `spawnZones` + margin 20m）在受伤延迟 3s 后以 50 HP/s 修复并以 120 发/s 补给 25mm 弹药（满备弹后补弹匣）；`Room.ApplyVehicleRepair` 支持工程兵维修工具（工程兵 1.5×，夹到满血）。房间/地图重置恢复初始状态。

## 4. 协议与客户端

- `VehicleWeaponState` 追加字段 8 `cooldown`、9 `aimYaw`（相对车体）、10 `aimPitch`（零值省略）；既有 golden 向量逐字节不变；新增 `vehicles_state_apc`、`event_vehicle_shell_exploded` golden。
- 事件 60 `VehicleShellExploded`：`CombatEffects` 转成爆炸视觉（半径来自 value），音频映射到 `explosion`；`VehicleGunFired` 仍驱动 25mm 曳光/枪口闪光与 `vehicle_weapon` 音效。
- HUD（`VehicleHud`）：装甲车座位 1/9（含“驾驶/25mm炮手”“车长位”标签）、速度/血量/乘客；驾驶位显示 `25mm 自动炮 弹药/备弹/热量/冷却/过热/换弹/炮塔 yaw°/pitch°` 与操作提示；准星沿用 `BattleHud` 屏幕中心准星。
- 渲染/插值：继续使用 `VehicleInterpolator` 10Hz 平滑插值 + 第一人称座位位姿跟随（座位眼高 0.95m，无客户端预测弹道）；`vehicle:apc` 数据驱动模型已有。

## 5. 测试与验证

- Go `internal/vehicles/vehicles_test.go`：APC 定义（9 座/H-Armor/Implemented/25mm 炮参数/炮塔限位/非两栖）、物理与伤害表。
- Go `internal/room/room_apc_test.go`：9 座满员/非法/占座/切座/驾驶权与乘客无效；25mm 开火/散布/冷却/过热/弹药/换弹/拒绝审计、爆炸对步兵（衰减/LOS/伤害）、结构部件 `PartDamaged/Destroyed`、载具 L/H 装甲伤害对比；RPG 变体矩阵、爆炸/C4/雷式爆炸反制摧毁/乘员退出/冷却重生；碾压步兵（速度阈值/事件标记/倒地）；基地维修站治疗与 25mm 补给、工程兵 1.5× 维修；水域阻止非两栖；确定性 Digest 回放。
- Go `internal/game/apc_test.go`：真实 WebSocket + WebTransport 双传输 headless 流程——加入默认 400m 房读取 APC 9 座/25mm 状态、驾驶输入、GunFire 扣弹/事件/状态复制、RPG 摧毁占座红 APC 的 `VehicleDestroyed/VehicleExited` 与 `VehiclesState alive=false`。
- Go/TS golden：`vehicles_state_apc`、`event_vehicle_shell_exploded` 双端一致；旧向量未变。
- 客户端 vitest：`protocol/vehicle.test.ts`（新字段/事件 60 round-trip）、`ui/VehicleHud.test.tsx`（25mm 弹药/冷却/炮塔/标签）、`combat/effects.test.ts`（炮弹爆炸视觉不改 HUD 弹药）、`audio/event-mapping.test.ts`（爆炸音效映射）、`net/vehicle-state.test.ts`（装甲车标签）、`render/debug-overlay.test.ts`（训练图 6 载具点）。
- 浏览器 E2E：`client/e2e/apc.spec.ts` + `client/playwright.apc.config.ts`
  ```bash
  PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost npm run test:e2e:apc
  ```
  覆盖真实 Compose 栈：浏览器登录→步行上车→9 座/25mm HUD→驶离基地维修区→按住开火（服务器权威弹药/冷却复制）；红队工程兵 headless 客户端加入同房→步行至红 APC→放置反载具雷触发（`VehicleDamaged`）→放置 C4 并引爆摧毁 AP C（`VehicleDestroyed`、`VehiclesState alive=false`、浏览器侧同步与 HUD 通知）。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 6. 设计参数与限制

- 25mm 炮数值、爆炸半径/伤害、过热、碾压伤害/阈值/冷却、维修速率、装甲伤害表均为可调设计参数，不是官方精确值；通过 `vehicles.DefaultDefs()` / `vehicles.Config` / `shared/data/vehicles-damage.json` 调整。
- 装甲车使用简化街机地面物理（无悬挂/精细斜坡翻车模拟）；不做两栖（设计中无水上浮行/游泳）。
- 当前两张地图无水域体积，`WaterLevel` 默认 0（关闭）；水域阻止逻辑与测试已就绪，后续地图引入水位即可启用。
- 碾压沿用游戏倒地→死亡流程（生命归零进入 downed，可被救起/流血死亡），不是独立瞬间处决。
