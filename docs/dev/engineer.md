# 工程兵反载具工具链（T23 / Issue #75）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.1（工程兵）、§7.2（武器/附件/装甲）、§7.3（弹道）、§7.4（载具反制与 L/H-Armor）、§6.4（破坏）
- 事实基线：`docs/dev/research/battlebit-facts.md` §2（Engineer 独占 RPG-7、维修工具、C4 与反载具雷）；数值缺口全部标注为**可调设计参数**
- 配置数据：`shared/data/engineer.json`（RPG-7 与 HEAT/FRAG/TANDEM 变体、维修工具）、`shared/data/vehicles-damage.json`（通用 L-Armor/H-Armor 伤害表与弹药穿透倍率）
- 服务端：`server/internal/engineer`（配置严格加载/校验、变体衰减、RPG 投射物步进）、`server/internal/vehicles`（`DamageTable` 通用载具伤害接口）、`server/internal/room`（`room_engineer.go` 权威工具/投射物/爆炸/维修/审计/确定性、`room_vehicles.go` 载具伤害接入）、`server/internal/destruction`（`RepairPart`、`Occluded`）、`server/internal/game`（`MessageToolCommand` → `Room.RequestToolCommand`）
- 协议：`server/internal/protocol/engineer.go`、`client/src/protocol/engineer.ts`、`shared/protocol/golden.json`、`docs/dev/protocol.md`（消息 23/24、事件 35–38）
- 客户端：`client/src/combat/engineer.ts`（共享配置、伤害预览、拒绝原因标签）、`client/src/combat/effects.ts`（RPG 爆炸/变体/维修 HUD 与音效事件）、`client/src/audio/event-mapping.ts`、`client/src/net/game-client.ts`（ToolState 解码、ToolCommand 发送、G/V 键）、`client/src/ui/EngineerHud.tsx`（嵌入 `NetPanel`）

## 1. RPG-7 与弹药变体（`shared/data/engineer.json`）

服务端 `engineer.LoadConfig` 使用严格 JSON 解码（拒绝未定义字段）并校验：`formatVersion=1`、`source`/`designParameters` 必填、`rpg7.numericId` 处于协议预留 100–999 区间（200）、`requiredClass=engineer`、变体唯一/顺序完整、默认变体存在、弹药/初速/重力/生命周期/射程/爆炸半径/伤害/衰减曲线合法且有限。

RPG-7 作为**工程兵专属装备槽**（`classes.json` engineer.gadgets 含 `rpg7`，loadout `gadget=rpg7` 方可用）；`fireRate`（发/秒，冷却 = `1/fireRate`）、`reloadTime`、`switchTime`（切换变体冷却）、`spread`、`numericId=200`。

| 变体 | 弹药类型 | 弹匣/备弹 | 初速 m/s | 重力系数 | 生命周期/射程 | 爆炸半径 | 步兵伤害 | 建筑伤害 | 载具基础伤害 | 定位 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `heat`（HEAT，默认） | `rpg_heat` | 1 / 5 | 110 | 0.35 | 4.0s / 600m | 6.0m | 85 | 180 | 160 | 反轻载具/中等破甲，爆炸半径小 |
| `frag`（FRAG） | `rpg_frag` | 1 / 5 | 100 | 0.40 | 4.0s / 550m | 8.5m | 150 | 120 | 55 | 反步兵破片，大范围高步兵伤害、穿甲差 |
| `tandem`（TANDEM） | `rpg_tandem` | 1 / 2 | 135 | 0.30 | 4.5s / 650m | 5.0m | 60 | 160 | 220 | 高穿深反重载具，备弹少 |

- 每变体有归一化距离衰减曲线 `explosionFalloff`（`fraction 0→1`，距离/半径线性插值，超出半径不伤害）：HEAT `1.0/0.55/0.15`、FRAG `1.0/0.7/0.2`、TANDEM `1.0/0.5/0.1`。
- 以上数值全部为可调设计参数（BattleBit 未公开官方精确数值），修改 JSON 即生效，无需改代码；配置校验会拒绝非法值。

### 1.1 对步兵/建筑/载具伤害矩阵

对敌方步兵：`damage = round(variant.playerDamage × falloff(dist/radius) × LOS)`，LOS 遮挡系数复用 T21 的 `destruction.losBlockedMultiplier`（默认 0.35），先扣护甲再扣生命（沿用 T21 爆炸公式），`CombatDamage`/`PlayerDied` 的 `param2` bit1=爆炸、bit8+ 记录变体索引，`param1=200`。

对建筑部件：调用 `destruction.State.Explosion(center, {Radius: explosionRadius, Damage: structureDamage})`（T21 `ApplyExplosion` 同路径：材质表倍率、最近点距离、T21 爆炸衰减曲线与 LOS 遮挡、`PartDamaged`/`PartDestroyed`/`StructureCollapsed`、坍塌废墟碰撞更新）。

对载具：通用 `vehicles.DamageTable` 按 `装甲类型 × 弹药穿透倍率` 计算：
`final = round(variant.vehicleDamage × ammoType[armorClass] × armorClass.damageMultiplier)`。

`shared/data/vehicles-damage.json`（设计参数）：
- 装甲倍率：`L-Armor` 1.0、`H-Armor` 0.5（保留 T30 默认基线）。
- 弹药倍率：`default`/`small_arms` L 1.0 / H 1.0；`rpg_heat` L 1.0 / H 1.6；`rpg_frag` L 0.6 / H 0.3；`rpg_tandem` L 1.0 / H 2.4。

测试矩阵（中心距离、无 LOS 遮挡）：

| 变体 | 步兵伤害 | 建筑伤害 | L-Armor（卡车等） | H-Armor（APC 等） |
| --- | --- | --- | --- | --- |
| HEAT | 85 | 180 | 160 | 128 |
| FRAG | 150 | 120 | 33 | 8 |
| TANDEM | 60 | 160 | 220 | 264 |

- FRAG 对步兵最强；HEAT 对轻载具强于重载具；TANDEM 对重载具最强（264）且备弹较少。
- 载具被摧毁复用 T30 逻辑：清空乘员并广播 `VehicleExited(text=destroyed)`、`VehicleDestroyed`、进入 `RespawnTick` 冷却；对已摧毁载具的伤害幂等返回 `Destroyed=true`。

### 1.2 服务器权威投射物与发射

- 输入：工程兵装备 `rpg7` 时 `ButtonUseGadget`（bit9 按下沿）发射当前变体，`ButtonReload` 装填（由工程兵工具逻辑消费，不触发主武器换弹）；`MessageToolCommand{action=0}` 切换变体（`variant`）。切换/发射/装填均受冷却校验（切换设置 `FireTimer=switchTime`，发射设置 `FireTimer=1/fireRate`，装填耗时 `reloadTime`）。
- 投射物 `engineer.Projectile`：从玩家眼高沿 `yaw/pitch` 方向以变体初速生成，每 tick 以 `ProjectileSubstep` 固定子步积分重力（`gravity × 9.81 m/s²`）；碰撞检测地图射线（`mapcollision.World.Raycast`）、敌方玩家 AABB 与全部存活载具 AABB，命中或生命周期/射程耗尽即爆炸。客户端不预测弹道，仅视觉回显。
- 发射广播 `ShotFired`（`param1=200`、`param2=剩余装填`、`value=初速`、`pos/dir`），爆炸广播 `RPGExploded`（事件 35，`text=变体`、`param2=变体索引`、`value=半径`、`pos=爆心`）。
- 变体切换成功广播 `AmmoVariantChanged` 并标记 `ToolState` 脏（下一 tick 下发 `ToolState`）；装填复用 `ReloadStarted`/`ReloadFinished`。

### 1.3 非法输入拒绝与审计

`Room.RequestToolCommand` 及输入路径统一拒绝并审计（`Room.ToolRejectCounts()` / `ToolRejectLog()` 最近 256 条、服务端日志 `tool: rejected ...`、广播 `EventToolDenied(text=原因)`、`ToolState{accepted=false,reason}`），不会断开连接：
- 兵种/装备：非 Engineer 或未装备对应工具（如 assault 选 RPG、rpg7 请求维修、repair_tool 选变体）→ `invalid_equipment`；未知变体 → `invalid_ammo`；非法 action/kind → `invalid_action`；死亡 → `dead`。
- 弹药/冷却：冷却中切换/发射 → `cooldown`；装填中切换/发射 → `reloading`；无装填弹药发射 → `no_ammo`；满弹匣装填 → `reload_full`；无备弹 → `no_reserve`。
- 维修：超出范围 → `too_far`；敌方载具 → `enemy_target`；无效/已毁目标 → `invalid_target`；满血/完好部件 → `full_health`；维修间隔未到 → `cooldown`。

## 2. 维修工具（`shared/data/engineer.json.repairTool`）

- 数据：`id=repair_tool`、`requiredClass=engineer`、`range=5.5m`、`ratePerSecond=60`、`intervalSeconds=0.25`、`targets=[vehicle, structure]`（均为设计参数）。
- 权威入口：`MessageToolCommand{action=1(Repair), targetKind, targetId/targetText}`，或装备 `repair_tool` 时按住 `ButtonUseGadget` 自动维修范围内最近的友方受损载具。
- 每次成功维修量 = `round(ratePerSecond × intervalSeconds × 工程师 repairSpeedMultiplier(1.5))` = `round(60×0.25×1.5) = 23 HP`；受 `intervalSeconds` 对应 tick 间隔冷却限制，累计不超过目标上限。
- 合法性：目标必须存活/可用、同队（载具）、在范围内、未满状态；结构目标为 T21 可破坏部件且处于受损状态（完好/被毁/废墟拒绝），通过 `destruction.State.RepairPart` 恢复 HP，回满后状态恢复 `PartIntact`。
- 通用 `RepairTarget` 接口（`room_engineer.go`）：`RepairKind/RepairID/RepairTeam/RepairCenter/RepairHealth/RepairAlive/ApplyRepair`；本票已适配载具（`vehicleRepairTarget`）与建筑部件（`structureRepairTarget`），T24 工事/可部署物可按同一接口接入。
- 成功广播 `EventRepairState`（`targetId`、`text=<kind>:<id>`、`param1=当前HP`、`param2=最大HP`、`value=本次修复量`）并下发 `ToolState{repairing=true,targetId,targetHealth,targetMaxHealth}`；载具维修强制下发 `VehiclesState`。

## 3. 通用载具 L-Armor/H-Armor 伤害接口

`server/internal/vehicles` 新增参数化 `DamageTable`（`damage_table.go`，从 `shared/data/vehicles-damage.json` 严格加载；文件缺失回退 `DefaultDamageTable` 兼容 T30）：
```go
type DamageInput struct { RawDamage float64; ArmorClass ArmorClass; AmmoType string }
func (t *DamageTable) ApplyDamage(in DamageInput) int
func (t *DamageTable) Multiplier(armor ArmorClass, ammoType string) float64
```
- `Room.ApplyVehicleDamage(vehicleID, attackerID, rawDamage, source)` 保持 T30 签名，等价于 `ammoType="default"`（L ×1.0 / H ×0.5 不变）。
- 新通用入口 `Room.ApplyVehicleDamageTyped(vehicleID, attackerID, rawDamage, ammoType, source)` 供 RPG/C4/反载具雷/其他武器/载具武器后续接入；内部 `applyVehicleDamageLocked` 统一处理血量、`VehicleDamaged`、摧毁/乘员退出/重生冷却/幂等。
- 兼容性：T30 既有载具测试、H-Armor 0.5 基线、`ApplyArmor` 辅助函数保持不变。

## 4. 客户端表现与 HUD

- `client/src/combat/engineer.ts` 读取同一份 `engineer.json`/`vehicles-damage.json`，提供变体/维修参数、变体中文标签、拒绝原因标签与 `previewVehicleDamage`（与服务器矩阵一致，仅预览，服务器权威）。
- `CombatEffects` 新增：`ShotFired(200)` 更新 RPG 弹药；`RPGExploded` 生成有界爆炸视觉记录（默认上限 16）并播放 `explosion` 音效；`AmmoVariantChanged` 更新变体/装填/备弹并播放切枪音效；`RepairState` 更新维修目标/进度与高亮；`ToolDenied` 显示本地化拒绝提示；`syncToolState` 镜像 `ToolState`。
- `GameSession` 解码 `ToolState`、发送 `ToolCommand`（`selectRPGVariant`/`requestRepairVehicle`/`requestRepairStructure`/`cycleRPGVariant`）；键位 `G` 按住 `UseGadget`（发射 RPG / 持续维修）、`R` 装填 RPG、`V` 循环 RPG 变体；调试信息暴露 `tool`。
- `EngineerHud`（嵌入 `NetPanel`）：RPG 变体按钮/装填/备弹/冷却、维修工具范围/速率/目标进度与附近可维修载具按钮、拒绝原因提示。
- 音频 `mapServerEventToSounds`：RPG 发射映射重武器发射音、`RPGExploded`→`explosion`、`AmmoVariantChanged`→`weapon_switch`、`ToolDenied`→`ui_error`；未新增 manifest 音频资源。

## 5. 测试与验证

- Go `internal/engineer/engineer_test.go`：配置加载/三变体/维修参数、未知字段与非法值拒绝、衰减/伤害曲线、投射物重力/碰撞/过期。
- Go `internal/vehicles/damage_table_test.go`：L/H 装甲 × 弹药矩阵（含 RPG 变体）、默认 ammo 兼容、容器/NaN/未知识别、配置非法值拒绝。
- Go `internal/room/room_engineer_test.go`：
  - 三种变体对步兵/轻载具/重载具/建筑伤害矩阵与事件；
  - RPG 投射物飞行/命中载具爆炸/冷却与装填/弹药消耗；
  - 工具命令非法装备/弹药/冷却/死亡拒绝与审计、ToolState 拒绝原因；
  - 维修工具范围/冷却/满血/敌方/无效/结构部件/已毁/死亡拒绝与修复量/上限、按住维修；`RepairTarget` 接口；
  - 通用载具伤害接口 H 矩阵、摧毁/乘员退出/清理/幂等；
  - RPG 爆炸 LOS 衰减与 T21 链接、重力下坠、确定性回放 Digest（RPG 与维修）。
- Go `internal/game/engineer_test.go`：真实网关 WebSocket 下工程师选变体/发射/命中爆炸伤害（FRAG 击杀）/事件与 ToolState/非法装备拒绝不断线；维修工具修复载具事件/ToolState/血量。
- Go/TS golden：新增 `tool_command_select_variant`、`tool_command_repair`、`tool_state`、`tool_state_repair`、`event_rpg_exploded`、`event_ammo_variant_changed`、`event_repair_state`、`event_tool_denied` 向量；既有向量逐字节不变。
- 客户端 vitest：`combat/engineer.test.ts`、`protocol/engineer.test.ts`、`combat/engineer-effects.test.ts`、`ui/EngineerHud.test.tsx`、`audio/engineer-audio.test.ts`。
- 门禁：`cd server && go test ./... && go build ./...`；根 `npm run typecheck && npm test -- run && npm run build`。

## 6. 未纳入本票与扩展点

- T24 工事/可部署物：实现 `RepairTarget` 并接入维修工具目标解析即可；C4/反载具雷伤害直接调用 `ApplyVehicleDamageTyped` + `ApplyDamageToPart` + `ApplyExplosion`。
- T31/T32 载具武装（25mm 自动炮/M134）可复用 `vehicles.DamageTable` 与 `ApplyVehicleDamageTyped`；维修站可复用 `vehicleRepairTarget` 逻辑。
- 官方精确 RPG 伤害/爆炸/维修数值与弹药数量未知，均为设计参数；后续仅需调整 `shared/data/engineer.json` / `vehicles-damage.json` 并通过校验。
- 未做真实浏览器 E2E（本票以 Go 网关集成 + vitest 覆盖协议/事件/配置/HUD；compose 浏览器 E2E 可后续补充）。
