# 武器与附件数据表、服务器参数化（T18 / Issue #70）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.2 武器/附件与数值、§7.3 弹道与伤害、§4.3 combat、§3.5 权威裁决
- 事实基线：`docs/dev/research/battlebit-facts.md` §3（47 把武器 9 类、伤害/爆头/护甲/衰减规则、代表武器公开面板数值）
- 配置数据：
  - `shared/data/weapons.json`（49 条：47 把正式武器 numericId 100–146 + T13 兼容 `trial_rifle`/`trial_pistol`）
  - `shared/data/attachments.json`（7 类槽位、25 个附件，全部默认解锁）
  - `shared/data/weapons.schema.json` / `attachments.schema.json`（文档型 JSON Schema；运行时以 Go 严格解码 + 语义校验为准）
- 服务端：`server/internal/combat`（`config.go`/`attachments.go`/`state.go`/`damage.go`/`projectile.go`）、`server/internal/classes`（配装 + 武器池/附件合法组合校验）、`server/internal/room`（有效参数应用到射击/伤害/换弹/ADS/切枪/投射物）
- 客户端：`client/src/combat/weapons.ts`、`client/src/combat/attachments.ts`（共享表读取、合法附件筛选、本地校验/有效参数预览，服务器权威）、`client/src/classes/loadout.ts`、`client/src/ui/LoadoutPanel.tsx`
- 协议：`docs/dev/protocol.md`（Handshake 字段 12、`LoadoutRequest` 字段 6、`LoadoutState` 字段 16 追加附件选择字符串）

## 1. 武器数据表 schema（`shared/data/weapons.json`）

顶层字段：

| 字段 | 说明 |
| --- | --- |
| `formatVersion` | 1 |
| `comment` | 数据表说明与来源概览 |
| `officialWeaponCount` | 固定 47（正式武器条目数，不含 2 把 T13 兼容试作武器） |
| `unlocks` | `{enabled:false, allDefaultUnlocked:true, note}`；严禁等级/货币/库存/解锁字段（严格解码遇到未定义字段如 `unlockLevel` 直接拒绝） |
| `defaultLoadout` | legacy 默认槽位（保持 `trial_rifle`/`trial_pistol` 兼容 T13） |
| `weapons` | 武器数组：47 把正式武器 + 2 把试作武器 |

单把武器字段（全部参数化，无硬编码）：

| 字段 | 类型 | 说明 / 来源 |
| --- | --- | --- |
| `id` / `numericId` / `name` | string / uint32 / string | 稳定 id、协议数字 id（正式 100–146）、显示名 |
| `category` | enum | `ar` / `carbine` / `pdw` / `smg` / `lsg` / `lmg` / `dmr` / `sniper` / `pistol`（9 大类别，计数 13/2/3/6/2/2/5/7/7） |
| `slot` / `audioSlot` | string | 主/副槽位（pistol=secondary，其余=primary）；类别对应音效槽 `weapon_fire_*` |
| `damage` | number | 基础单发伤害（Wiki/公开面板初表；缺失项设计参数） |
| `fireRate` | number | 每秒发数（服务器射速冷却 = `1/fireRate`；RPM = `fireRate * 60`） |
| `magazineSize` / `reserveAmmo` | int | 弹匣容量 / 备弹 |
| `reloadTime` / `adsTime` / `switchTime` | number | 换弹 / 开镜过渡 / 切枪时长（秒） |
| `muzzleVelocity` | number | 子弹初速（m/s） |
| `lifetime` / `maxRange` | number | 投射物生命周期（秒）/ 最大射程（m） |
| `gravity` | number | 重力系数（×9.81 m/s²）；狙击/DMR > 0 启用下坠，其它武器为 0（无下坠，仍可配） |
| `spread.hip` / `spread.ads` | number | 腰射/开镜散布角（弧度，服务器确定性 RNG 叠加） |
| `recoil.pitch` / `recoil.yaw` | number | 后坐冲量（视觉/表现参数，附件可修饰） |
| `armorDamageMultiplier` | number | 护甲伤害倍率（子弹先扣护甲再扣本体，沿用 T13 公式） |
| `headshotMultiplier` | number | 爆头倍率：SMG 与非大口径手枪 ×1.2；大口径手枪（`largeCaliber=true`：Desert Eagle/Rsh12/Unica）×1.5；狙击 ×1.9；其余 ×1.5 |
| `lightArmorDamage` / `heavyArmorDamage` | number | 对轻载具（L-Armor：直升机/ATV/船/运输车）与重载具（H-Armor：APC/坦克）伤害元数据；狙击/大口径手枪按事实基线给低值，其余 0 |
| `soundSpread` | number | 枪口音效传播范围倍率（默认 1.0，附件如消音器可降低） |
| `largeCaliber` | bool? | 仅大口径手枪为 true，用于爆头倍率规则校验 |
| `falloff` | array | 分段线性距离衰减曲线 `[{distance, multiplier}]`，距离升序；DMR 几乎无衰减（≥0.8），狙击远距增伤（末端 >1.0） |
| `allowedClasses` | string[] | 兵种可用列表；由类别经 `classes.json` 武器池推导，`classes.Catalog.ValidateWeaponCatalog` 启动期交叉校验；手枪全 5 兵种可用 |
| `source` / `notes` | string | 来源与缺失/冲突项说明（引用 `battlebit-facts.md` 与 Wiki/公开面板） |
| `designParameters` | string[] | 标注该条中属于可调设计参数（非官方确认）的字段 |

**数值来源与标注**：

- 已确认事实基线（`docs/dev/research/battlebit-facts.md` §3）：M4A1（伤害 30 / 700rpm / 初速 700 / 弹匣 30 / 换弹 3.79s / ADS 0.24s）、AK74 伤害 32、MP7 伤害 25、M200（伤害 70 / 初速 1400 / 弹匣 7 / 换弹 3.73s / ADS 0.34s / L-Armor 15 / H-Armor 5）、Desert Eagle 伤害 72；爆头倍率、DMR/狙击衰减规则、护甲先扣、默认解锁按规格与事实基线实现。
- 其余 47 把武器的逐项数值以 Wiki/公开面板类别初表为骨架，缺失/冲突项均为**可调设计参数**，在每条 `source`/`notes`/`designParameters` 中标注，不冒充官方精确值；后续平衡按 `docs/dev/research/battlebit-facts.md` §11 流程校准。
- 全部 47 把武器默认解锁，无等级/货币/库存字段；按 `classes.json` 武器池限制（Assault/Medic/Engineer/Support/Recon 按类别，手枪全兵种通用）。

### 1.1 Schema 校验器

- **Go 权威校验**：`combat.LoadRegistry` 使用严格 JSON 解码（`DisallowUnknownFields`，拒绝任何未定义/解锁字段）并校验：`formatVersion`、解锁策略、正式条目数 = 47、类别数量映射、唯一 id/numericId（正式 100–146 连续）、字段范围（伤害/射速/弹药/时长/散布/后坐/护甲/音效/衰减点合法）、`source/notes/designParameters/allowedClasses` 必填、`slot/audioSlot` 与类别匹配、爆头倍率规则、狙击/DMR 重力与衰减特性、非狙击/DMR 无下坠。
- **类别-兵种交叉校验**：`classes.Catalog.ValidateWeaponCatalog` 在 Room 启动时验证每把武器 `allowedClasses` 与 `classes.json` 武器池推导一致、每把主武器至少被一个兵种可用、各兵种默认武器合法；不一致直接启动失败。
- **客户端校验**：`client/src/combat/attachments.ts` 与 `client/src/classes/loadout.ts` 使用同一份共享 JSON 做本地合法性校验与有效参数预览；`client/src/combat/attachments.test.ts` 校验 47 条、9 类、无解锁字段、爆头/重力规则与客户端/服务端一致性。服务器始终为权威。

## 2. 附件槽位与修饰模型（`shared/data/attachments.json`）

槽位（7 类）：`optic`（瞄具）、`muzzle`（枪口）、`underbarrel`（下挂）、`magazine`（弹匣）、`stock`（枪托）、`grip`（握把）、`laser`（激光）。每个槽位每把武器最多装 1 个附件；武器可安装与否由附件的 `compatibleCategories` / `compatibleWeapons` 决定（OR 语义，全量附件默认解锁）。

附件字段：`id`、`name`、`slot`、`compatibleCategories`、`compatibleWeapons?`、`modifiers[]`、`audioSlot?`、`source`、`notes`。`modifiers[]` 每条为：

```json
{ "stat": "recoilPitch", "op": "mul", "value": 0.82 }
```

- `op` 支持 `add`（加法）与 `mul`（乘法，值必须 > 0），按附件声明顺序应用；服务器先按槽位定义顺序（optic→muzzle→underbarrel→magazine→stock→grip→laser）排序选中附件，再按顺序叠加，结果与客户端提交顺序无关且确定性。
- 支持 `stat`：`damage`、`fireRate`、`magazineSize`、`reserveAmmo`、`reloadTime`、`adsTime`、`switchTime`、`muzzleVelocity`、`lifetime`、`maxRange`、`gravity`、`spreadHip`、`spreadADS`、`recoilPitch`、`recoilYaw`、`armorDamageMultiplier`、`headshotMultiplier`、`lightArmorDamage`、`heavyArmorDamage`、`soundSpread`；`audioSlot` 字段可替换开火音效槽（消音器数据同时以 `soundSpread` 建模传播范围）。
- 当前附件示例：瞄具（Red Dot/Holo/ACOG/4x/Sniper Scope，调整 ADS 时间与 ADS 散布）、枪口（Suppressor 降低初速/射程/音效传播；Compensator/Muzzle Brake/Flash Hider 调整后坐/散布；Heavy Barrel 提高伤害但降低射速/ADS）、下挂（Vertical/Angled Grip、Bipod）、弹匣（Extended/Quick/Drum/Light，调整容量/备弹/换弹/切枪/ADS）、枪托（Tactical/Light/Heavy）、握把（Stubby/Ergonomic/Marksman）、激光（Laser Sight/Tactical Laser，收紧腰射/ADS 散布）。

`combat.LoadAttachmentRegistry` 严格解码并校验：槽位唯一、附件唯一、槽位存在、兼容类别合法、修饰 `stat/op/value` 合法、`source/notes` 必填、`unlocks` 全默认解锁；`ValidateAgainst(weapons)` 校验 `compatibleWeapons` 引用存在。

## 3. 服务器权威参数化与合法组合校验

- **有效参数计算**：`AttachmentRegistry.EffectiveWeapon(base, ids)` 深拷贝基础武器并应用选中的附件修饰，得到有效 `Weapon`（伤害/射速/弹匣/备弹/换弹/ADS/切枪/初速/射程/重力/散布/后坐/护甲/音效等），并重新走 `validateWeapon` 范围校验；基础表永不被修改。
- **状态机与战斗应用**：`combat.WeaponState` 每个槽位保存 `Effective *Weapon` 与附件列表；`ActiveWeapon`/`StepWeapon` 实际使用有效参数：
  - 射速冷却 `1 / effective.FireRate`，弹匣容量/备弹、换弹时长（再除以兵种换弹被动）、ADS 过渡（再除以兵种 ADS 被动）、切枪时长（兵种切枪被动）、散布 `spread.hip/ads`、后坐均取有效值。
  - 开火生成投射物时 `NewProjectile` 携带有效 `Weapon`，投射物速度/生命周期/射程/重力来自有效配置；命中伤害 `ApplyDamageWithReduction` 与破坏系统 `RawDamage` 使用投射物携带的有效武器（含附件伤害/护甲/爆头/衰减/`soundSpread` 等）。
  - 加入/运行中配装生效/重生时由 `Room.applyResolvedStatsLocked` 使用 `classes.Resolved.EffectivePrimary/Secondary` 构建初始弹药与武器状态。
- **合法组合校验**：`classes.Catalog.Resolve(loadout, weapons, attachments)`（握手/请求/重生统一入口）在兵种武器池校验之后解析 `Loadout.Attachments`（格式 `primary=id,primary=id2,secondary=id`），对每个槽位校验并规范化；拒绝原因码（同时用于握手 `InvalidLoadout`、运行中 `LoadoutState.reason` 与房间审计 `LoadoutRejectCounts/Log`）：

| 原因码 | 含义 |
| --- | --- |
| `invalid_attachment_selection` | 附件字符串格式错误/未知武器槽位/附件注册表不可用/有效参数越界 |
| `unknown_attachment` | 附件 id 不存在 |
| `duplicate_attachment_slot` | 同一武器同一附件槽位重复选择（含重复同一附件） |
| `attachment_not_compatible` | 附件不兼容该武器类别/武器 id（含副武器手枪装握把/枪托/下挂） |

- **协议与客户端**：`Loadout.Attachments` 在握手（Handshake 字段 12）、`LoadoutRequest`（字段 6）与 `LoadoutState`（字段 16）以 append-only 字符串字段传输；服务器返回规范化字符串（按 `primary=`/`secondary=` 与附件 id 字典序排序）。T19 起 `LoadoutState` 字段 17 `effectiveStats` 下发服务器计算的有效武器参数 JSON（`combat.MarshalEffectiveStats`），客户端 `LoadoutPanel` 优先展示该服务器权威数值并对比本地预览差异。客户端 `LoadoutPanel` 仅允许为该兵种合法武器选择兼容附件，本地校验并保存到 `localStorage`，提交后以服务器 `LoadoutState` 为准（`accepted=false` + `reason` 展示拒绝原因）。完整 UI 流程/一致性/E2E 见 `docs/dev/loadout-ui.md`。

## 4. 测试与验证

- Go `internal/combat/weapons_schema_test.go`：47 条/9 类计数、id/numericId 连续唯一、事实基线代表武器、爆头/重力/衰减规则、来源标注、解锁字段拒绝、非法 schema 变异用例。
- Go `internal/combat/attachments_test.go`：槽位/附件目录校验、附件修饰数值断言（伤害/射速/弹匣/备弹/换弹/ADS/后坐/散布/初速/射程/音效/audioSlot、加/乘法与基础表不可变）、未知/重复槽位/不兼容/格式错误拒绝、非法附件 schema。
- Go `internal/classes/weapons_test.go`：`ValidateWeaponCatalog` 交叉校验与不一致拒绝、47 把正式武器在合法兵种下无需解锁可选且非法兵种组合拒绝、附件合法解析与规范化、各类附件非法组合原因码。
- Go `internal/room/room_weapons_test.go`：47 把武器合法兵种加入、附件有效参数与游戏内生效（开火伤害/射速冷却/换弹时长含 Assault 被动/ADS 帧数/消音初速/弹匣备弹）、非法加入/运行时请求拒绝与审计、待生效附件重生应用。
- Go `internal/game/weapons_test.go`：真实网关握手非法附件拒绝无泄漏、合法附件 `LoadoutState` 附件字段与有效弹匣生效、运行中非法附件拒绝+审计。
- Go/TS golden：`shared/protocol/golden.json` 新增 `handshake_loadout_attachments`、`loadout_request_attachments`、`loadout_state_attachments` 向量；原有向量编码字节不变。
- 客户端 vitest：`client/src/combat/attachments.test.ts`（47 条/9 类/无解锁字段/爆头与重力规则、槽位与兼容过滤、附件校验拒绝、客户端有效参数与服务器一致、配装校验）、`client/src/ui/LoadoutPanel.test.tsx`（按武器过滤附件下拉、保存规范化附件、有效参数展示）、`client/src/protocol/protocol.test.ts`（附件字段往返）。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 5. 设计参数与后续

- 所有未在 `battlebit-facts.md` 确认的数值（绝大多数武器的逐项数值、附件修饰值、后坐/散布/ADS/换弹/初速/衰减曲线、音效传播倍率、狙击远距增伤阈值）均为可调设计参数；官方精确阈值未知，后续平衡只需修改 `shared/data/weapons.json` / `attachments.json` 并通过 schema 校验，不改代码。
- 后续可扩展：更多附件槽位/附件条目（保持默认解锁与纯数据驱动）、枪械平衡热更新、按附件影响的客户端音效槽细化；载具 L/H-Armor 伤害字段已预留，待载具伤害系统（T26）接入实际扣血。
