# 战斗系统（T13：投射物、伤害、延迟补偿与客户端表现）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.3、§3.5、§7.2、§7.3
- 关联 ADR：`docs/adr/2026-12-28-battlebit-multiplayer-authority-and-sync.md`（ADR-4）
- 协议：`docs/dev/protocol.md`（输入按钮位、Event 扩展字段/事件类型、快照标志位）
- 服务端实现：`server/internal/combat`（配置/状态机/伤害/投射物/历史缓冲）、`server/internal/room`（tick 阶段集成/审计/事件广播）
- 客户端实现：`client/src/combat/`（事件驱动视觉回显、武器配置、弹孔池）、`client/src/render/combat-effects-view.ts`（Three.js 池化表现层）、`client/src/ui/NetPanel.tsx`（简单 HUD）
- 配置数据：`shared/data/weapons.json`（T13 试作兼容武器 + T18 全 47 把正式武器参数表）、`shared/data/attachments.json`（附件槽位与修饰），数据 schema/来源/附件说明见 `docs/dev/weapons.md`

## 1. 武器配置（设计参数）

`shared/data/weapons.json` 是服务端与客户端共用的单一数据源（客户端通过 Vite JSON 导入，服务端由 `combat.LoadRegistryFile` 读取；可用 `GAME_WEAPONS_PATH` / `room.Config.WeaponsPath` 覆盖）。所有数值均为**可调设计参数**，不是 BattleBit 官方事实值。

| 字段 | 含义 | 试作步枪默认 |
| --- | --- | --- |
| `id` / `numericId` | 字符串 id / 协议与事件中的稳定数字 id | `trial_rifle` / `1` |
| `category` / `slot` / `audioSlot` | 武器类别、槽位、客户端音效槽位 | `ar` / `primary` / `weapon_fire_rifle` |
| `damage` | 基础伤害 | 34 |
| `fireRate` | 每秒发数（服务器射速冷却 = `1/fireRate`） | 10 |
| `magazineSize` / `reserveAmmo` | 弹匣容量 / 备弹 | 30 / 120 |
| `reloadTime` | 换弹时长（秒） | 2.2 |
| `adsTime` | 开镜过渡时长（秒） | 0.2 |
| `switchTime` | 切枪时长（秒） | 0.35 |
| `muzzleVelocity` | 子弹初速（m/s） | 750 |
| `lifetime` / `maxRange` | 生命周期（秒）/ 最大飞行距离（m） | 1.5 / 400 |
| `gravity` | 重力系数（×9.81 m/s²，0 为无下坠；狙击/DMR 后续设 >0） | 0 |
| `spread.hip` / `spread.ads` | 腰射/开镜散布角（弧度，服务器使用房间确定性 RNG） | 0.01 / 0.004 |
| `recoil.pitch` / `recoil.yaw` | 客户端后坐视觉冲量（设计参数） | 0.012 / 0.006 |
| `armorDamageMultiplier` | 护甲伤害倍率 | 1.0 |
| `headshotMultiplier` | 爆头倍率（规格：SMG/非大口径手枪 ×1.2、大口径手枪与其余 ×1.5、狙击 ×1.9；schema 校验强制） | 1.5 |
| `lightArmorDamage` / `heavyArmorDamage` | L-Armor（轻载具）/ H-Armor（APC/坦克）伤害元数据（设计参数） | 0 / 0 |
| `soundSpread` | 枪口音效传播范围倍率（附件修饰，默认 1.0） | 1.0 |
| `falloff` | 分段线性距离衰减曲线 `[{distance, multiplier}]`，超出最后一点取末端倍率 | 0/40m ×1.0 → 120m ×0.6 → 250m ×0.45 |
| `allowedClasses` / `source` / `designParameters` / `notes` | T18 兵种可用（与 classes.json 交叉校验）与来源/设计参数标注 | — |

`combat.LoadRegistryFile` 严格校验 schema：`officialWeaponCount=47`、9 类计数、id/numericId 唯一连续、字段范围、`source/notes/designParameters` 必填、爆头/重力/衰减规则与默认解锁策略（禁止 unlock/level/currency/inventory 字段）；`classes.Catalog.ValidateWeaponCatalog` 启动期校验 `allowedClasses` 与 `classes.json` 武器池一致。`combat.Config` 同时加载 `attachments.json`（`AttachmentsPath` 可覆盖）并校验附件表。

### 1.1 附件与有效参数（T18）

- `AttachmentRegistry` 定义 7 类槽位（瞄具/枪口/下挂/弹匣/枪托/握把/激光）与附件，每条修饰为 `{stat, op(add|mul), value}`；全部默认解锁。
- `EffectiveWeapon(base, ids)` 校验未知附件/重复槽位/武器不兼容后深拷贝基础武器并按槽位顺序确定性叠加修饰；有效参数用于 `WeaponState` 的射速冷却、弹匣/备弹、换弹、ADS、切枪、散布/后坐，以及投射物初速/生命周期/射程/重力与命中伤害/破坏伤害（`Projectile.Weapon` 携带有效配置）。
- `classes.Catalog.Resolve` 将附件选择字符串（`primary=id,secondary=id`）与兵种/武器池一并校验并规范化；非法附件原因码 `invalid_attachment_selection` / `unknown_attachment` / `duplicate_attachment_slot` / `attachment_not_compatible` 进入握手拒绝、`LoadoutState` 拒绝与房间审计。详见 `docs/dev/weapons.md`。

`defaultLoadout` 定义出生默认槽位（当前试作步枪 + 试作手枪，支持 `ButtonSwitchWeapon` 循环与 `ButtonWeaponSlot1/2` 直选）。

## 2. 权威武器状态机与校验

实现：`server/internal/combat/state.go`、`server/internal/room/room_combat.go`。每 tick 在 `weapons_damage` 阶段对按 id 升序的玩家串行执行 `combat.StepWeapon`；接受的动作生成投射物/事件，拒绝的动作进入审计。

- **开火**：`ButtonFire` 按下沿按冷却校验（默认容差 `FireRateTolerance = 0.005s`，小于 1 个 60Hz tick）；按住为自动射击，冷却归零后按 `fireRate` 连续开火。客户端提前按键会被拒绝 `fire_cooldown`。开火消耗弹匣弹药，空弹匣拒绝 `no_ammo`。
- **换弹**：`ButtonReload` 按下沿；正在换弹拒绝 `reload_in_progress`，满弹匣拒绝 `reload_full_mag`，无备弹拒绝 `reload_no_reserve`，切枪中拒绝 `switch_in_progress`；换弹中开火拒绝 `fire_reloading`。换弹完成按缺失量从备弹补满并发送 `ReloadFinished`。
- **切枪**：`ButtonSwitchWeapon` 循环槽位，`ButtonWeaponSlot1/2` 直选；切枪中再次切枪拒绝 `switch_in_progress`，非法/相同/不存在槽位拒绝 `invalid_slot`，切枪中开火拒绝 `fire_switching`；切枪开始会取消换弹，完成耗时 `switchTime` 后发送 `WeaponSwitched`。
- **ADS**：按住 `ButtonADS` 经过 `adsTime` 后进入开镜状态（散布使用 `spread.ads`，快照/AuthorityState 标志位同步），松开立即退出；换弹中按 ADS 拒绝 `ads_reloading`，切枪中按 ADS 拒绝 `ads_switching`。
- **死亡/存活**：`Dead` 玩家不移动、不能开火/换弹/切枪/ADS，动作按下沿拒绝 `dead`；死亡状态与 `Dead` 标志位随快照下发。T14 起死亡由 `capture_rules` 规则扣 1 票并进入 5s 重生冷却；`Room.RespawnPlayer` 兼容委托 `RequestRespawn(id,"base")`，详见 `docs/dev/rules.md`。
- **审计**：每次拒绝累计 `Stats.CombatRejects`、按原因计数 `Room.CombatRejectCounts()`、滚动明细 `Room.CombatRejectLog()`（最近 256 条：tick/player/weapon/reason），并写服务端日志 `combat: rejected ...`。拒绝不主动断开连接，但不会改变弹药/弹道/玩家状态。

## 3. 投射物与命中判定

实现：`server/internal/combat/projectile.go`，在 `projectiles_vehicles` 阶段步进 `Room.projectiles`。

- 开火时生成 `combat.Projectile`：起点为脚底 + `EyeHeight`（默认 1.4m），方向由 `yaw/pitch`（`yaw=0` 朝 `-Z`，正 `pitch` 向上）叠加确定性散布（有效 `spread`）；初速取有效 `muzzleVelocity`，生命周期/射程取有效 `lifetime`/`maxRange`，并携带有效武器配置用于命中伤害/衰减。
- 每个 tick 按 `ProjectileSubstep`（默认 0.01s）积分：`vy -= 9.81 * gravity * h`，然后对子步线段做碰撞检测。`gravity=0` 为直线；>0 产生可配置下坠（狙击/DMR 后续启用）。
- **世界碰撞**：调用 `mapcollision.World.Raycast`（高度场 + 静态盒体空间哈希），命中立即结束并广播 `BulletImpact`（surface：0 世界/1 玩家/2 过期，`text` 记录 terrain/box/player）。命中 `box` 时会调用 T21 破坏系统：按武器 `RawDamage`（含距离衰减、不含爆头）与 `shared/data/destruction.json` 材质/部件倍率扣减部件 HP，产生 `PartDamaged`/`PartDestroyed`/`StructureCollapsed` 可靠事件；部件被毁/坍塌会动态移除碰撞盒体并加入废墟盒体（见 `docs/dev/destruction.md`）。
- **玩家碰撞**：开火瞬间为所有敌方存活玩家捕获目标位姿（经延迟补偿回溯），生成时固定，保证飞行期间判定公平且确定；子弹沿子步线段检测玩家 AABB（半径来自 `MoveConfig.Radius`、高来自 `MoveConfig.Height`），AABB 顶部 `HeadHeight`（默认 0.25m）区域判定为头部，其余为身体。同队/已死亡目标跳过。
- **终止**：命中玩家、命中世界、生命周期耗尽或达到 `maxRange` 后移除；每个 tick 继续广播 `ShotFired`（起始位置/方向/剩余弹药）、`CombatDamage`、`BulletImpact`，击杀时广播 `PlayerDied`。

## 4. 伤害公式

实现：`server/internal/combat/damage.go`。

```text
falloff    = 分段线性插值(weapon.falloff, hitDistance)
finalDamage = round(weapon.damage * falloff * (headshot ? weapon.headshotMultiplier : 1))
armorHit   = round(finalDamage * weapon.armorDamageMultiplier)
absorbed   = min(armor, armorHit)
neutralized = min(finalDamage, round(absorbed / weapon.armorDamageMultiplier))
healthDamage = finalDamage - neutralized
newArmor   = armor - absorbed
newHealth  = max(0, health - healthDamage)
```

- **子弹先扣护甲再扣本体**：护甲吸收对应伤害后才由溢出部分扣血；默认倍率 1.0 时护甲等价于额外吸收池。
- 距离取子弹实际飞行路径长度（`Projectile.Traveled`），爆头由命中点是否处于头部区域决定，`CombatDamage` 的 `param2` bit0 标记爆头，`value` 为最终伤害。
- 伤害/击杀状态写入权威 `Player.Health/Armor/Dead`，随 `Snapshot`/`AuthorityState` 的 `Health/Armor/Flags` 同步（标志位追加 `Dead=1<<2, ADS=1<<3, Reloading=1<<4, Switching=1<<5`）。

## 5. 延迟补偿

实现：`server/internal/combat/history.go`、`room.spawnProjectileLocked`。

- 每个玩家维护有界位姿历史环（容量 `ceil(60Hz * MaxRewindMs) + 3`，默认 200ms 即 15 个样本）；`movement_collision` 阶段后记录本 tick 脚底位置。
- 开火时取射手 RTT：优先 `Room.SetPlayerRTT` 注入值，否则 `combat.Config.DefaultRTTMs`；`rewindTicks = round(min(rttMs, MaxRewindMs)/1000 * TickRate)`（默认上限 200ms = 12 tick），对每个敌方目标在历史中按 `tick - rewindTicks` 线性插值取回溯位姿，写入本次子弹的目标位姿集合；随后子弹沿弹道步进判定。
- 人工 RTT 公平性测试（`server/internal/room/combat_test.go::TestRoomLagCompensationFairness`）：目标以 4.5m/s 横移，瞄准 200ms 历史位姿；RTT=200ms 命中，RTT=0 对照因目标已移动 0.9m 而 miss。`RewindTicks` 与 `PoseHistory.AtTick` 另有 `internal/combat` 单测。

## 6. 服务端事件与协议

协议为同版本 append-only，详见 `docs/dev/protocol.md` 与 `shared/protocol/golden.json`：

- `ClientInput.Buttons` 追加 bit10 `ButtonWeaponSlot1`、bit11 `ButtonWeaponSlot2`；原 104-bit 输入帧布局不变，旧 golden 输入兼容。
- `Event` Protobuf 追加字段 9..14：`posX/posY/posZ`（枪口/命中点）、`dirX/dirY/dirZ`（弹道方向，用于客户端曳光视觉）。
- `EventKind` 追加：`CombatDamage=14`（`actorId` 射手、`targetId` 受害者、`param1` 武器数字 id、`param2` bit0 爆头、`value` 伤害、`posX/Y/Z` 命中点）、`BulletImpact=15`（`param1` surface 0/1/2、`param2` bit0 爆头、`value` 距离、`text` surface 名称）、`ReloadFinished=16`（`param1` 武器、`param2` 弹匣弹药、`value` 备弹）。
- 既有事件语义补充：`ShotFired` 携带 `param1` 武器、`param2` 剩余弹匣、`value` 初速及 `pos/dir`；`ReloadStarted`/`WeaponSwitched` 携带武器数字 id 与当前弹药；`PlayerDied` 携带击杀者/武器/爆头标志/伤害。
- 所有事件当前在 `aoi_snapshot` 阶段以可靠通道广播给房间内全部玩家（后续 AOI/事件裁剪可继续复用）。战斗拒绝不新增连接错误码；仅记录房间审计与日志。
- 事件与输入 golden 向量新增 `input_combat_actions`、`event_bullet_impact`，其余既有事件向量重新生成加入零值位置字段，编码字节保持不变（proto3 默认值省略）。

## 7. 客户端视觉回显（不预测弹道）

实现：`client/src/combat/effects.ts`、`client/src/render/combat-effects-view.ts`、`client/src/net/game-client.ts`、`client/src/ui/NetPanel.tsx`。

- **仅视觉**：客户端不模拟子弹、不做命中/伤害预测。本地鼠标左键开火输入即时触发后坐冲量、枪口闪光与直线曳光视觉；弹药/换弹/切枪/ADS/命中/击杀/死亡全部来自服务器事件与快照。只有服务器 `CombatDamage`/`BulletImpact` 才产生命中标记/弹孔/击杀。
- **CombatEffects**（可注入 fake 音频/时钟）：
  - `onLocalFire`：后坐（按武器 `recoil` 配置交替 yaw）、枪口闪光计时、视觉曳光、`weapon_fire_*` 音效；不改弹药/生命/命中标记/弹孔。
  - `onServerEvent`：`ShotFired` 增加曳光并更新本地弹药/远端枪口与空间音效；`BulletImpact`（surface=0 世界）写入弹孔池；`CombatDamage` 触发 HUD 命中标记（爆头区分）与 `hit_marker`/`damage_taken` 音效；`PlayerDied` 更新击杀/死亡与存活状态；`ReloadStarted/Finished`、`WeaponSwitched`、`PlayerSpawned` 更新 HUD 武器/弹药/换弹/切枪状态。
  - `syncSnapshot`/`syncLocalEntity` 从快照同步本地生命/护甲/存活/ADS/换弹/切枪标志。
  - `update(dt)` 衰减后坐/枪口/命中/受伤计时并清理过期曳光。
- **弹孔对象池**：`DecalPool` 固定容量（默认 32，可配），环形复用槽位，永不增长；`getState()` 暴露 `decalCapacity/decalActive/decalSpawned/decalReuses` 供测试/调试。
- **Three.js 表现层**：`CombatEffectsView` 预创建固定数量的弹孔平面网格、曳光 `Line` 与枪口闪光网格（`group` 可直接挂到场景），每帧 `update(dt)` 同步状态；T12 第一人称武器/相机层可读取 `getRecoilOffset()` 与 `group`，不修改世界渲染合批。
- **HUD**：`NetPanel` 显示武器/弹药（含换弹/切枪/开镜状态）、生命/护甲/存活、命中反馈（命中/爆头/击杀/受伤）、击杀/死亡数；键鼠：左键开火、右键开镜、`R` 换弹、`Q` 切换、`1/2` 切枪。
- **音频**：通过 `window.__battlebitAudio.play(slot, { position?, volume? })` 复用 T37 音频引擎（`weapon_fire_rifle`/`weapon_fire_pistol`/`weapon_reload`/`hit_marker`/`damage_taken`）；失败静默降级。

## 8. 测试与验证

- Go `internal/combat/combat_test.go`：配置加载/距离衰减插值、伤害（护甲先扣/溢出/爆头/致死）、射速冷却/弹药/换弹/ADS 时长/切枪/非法槽位/死亡拒绝、投射物初速/生命周期/重力下坠/抬枪/最大射程/世界碰撞/头身命中、位姿历史与回溯 tick 计算。
- Go `internal/combat/weapons_schema_test.go` / `attachments_test.go`：T18 47 武器 schema 校验与非法变异拒绝、附件 schema/有效修饰数值/非法组合拒绝。
- Go `internal/room/combat_test.go`：投射物命中护甲/爆头/击杀/死亡审计、配置化伤害与墙阻挡、射速/弹药/换弹/ADS/切枪拒绝计数与审计日志、200ms RTT 移动目标延迟补偿命中与无回溯 miss 对照、战斗确定性回放（Digest 一致/不同输入不同）。
- Go `internal/room/room_weapons_test.go`：47 把武器合法兵种可用、附件有效伤害/射速冷却/换弹/ADS/初速/弹匣备弹在服务器实际生效、非法附件加入与请求拒绝审计、待生效附件重生应用。
- Go `internal/game/combat_test.go`：真实 WebSocket 与 WebTransport 两条传输下两客户端加入同一房间，服务器裁决射击/命中/击杀并广播事件；快速非法开火被计数审计且连接保持；`ShotFired` 携带视觉位置/方向。
- 客户端 vitest：`client/src/combat/effects.test.ts`（本地开火仅视觉/不预测弹道、事件驱动开火/命中/击杀/弹药/存活、弹孔池上限与环形复用、曳光上限与过期）、`client/src/render/combat-effects-view.test.ts`（固定 Three 对象池/复用/后坐偏移）。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 9. 后续接口（T14/T15 等）

- 死亡状态已写入快照 `Health=0` 与 `Flags` 的 Dead 位；T14 已接入规则化死亡扣票、5s 重生冷却、出生点选择与 `MatchState`/`RespawnRequest` 协议（见 `docs/dev/rules.md`）。T20 完整医疗后续接入流血死亡/放弃扣 1 票、被救起不扣票，复用同一死亡检测入口。
- T18 已完成：47 把武器完整数据表 + schema 校验、附件槽位与修饰模型、服务器有效参数计算与投影/伤害应用、非法附件组合拒绝与审计（见 `docs/dev/weapons.md`）；载具 L/H-Armor 字段已预留待载具伤害系统接入。
- 事件/投射物目前广播全部玩家，后续可按 AOI/事件范围裁剪；Room 审计计数可通过 `Stats`/`Room.CombatRejectCounts()` 暴露到 stats 端点。
