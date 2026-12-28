# 五兵种核心职业与配装池（T17 / Issue #69）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.1 兵种与装备、§7.2 武器池、§7.6 绷带/护甲/医疗基础、§8.1 档案兵种偏好
- 事实基线：`docs/dev/research/battlebit-facts.md` §2（5 兵种/武器类别/绷带/护甲特点）
- 配置数据：`shared/data/classes.json`（兵种定义/武器池/护甲/装备/被动，可扩展字段）、`shared/data/weapons.json`（T18 全 47 把武器完整参数表 + 2 把 T13 兼容试作武器）、`shared/data/attachments.json`（附件槽位/修饰模型）
- 服务端：`server/internal/classes`（配置加载与配装校验）、`server/internal/room/room_loadout.go`（选择/应用/审计/队长）、`server/internal/combat`（护甲减伤/被动时序）、`server/internal/game/session.go`（握手与 `LoadoutRequest` / `LoadoutState`）
- 客户端：`client/src/classes/loadout.ts`（与共享 JSON 一致的本地校验/持久化）、`client/src/ui/LoadoutPanel.tsx`（独立配装 UI）、`client/src/ui/hud-model.ts`/`BattleHud.tsx`（兵种/队长标识）、`client/src/net/game-client.ts`/`gateway.ts`、`client/src/render/world-renderer.ts`
- 协议：`docs/dev/protocol.md`（Handshake 7..11 追加字段、消息类型 13/14、事件 21、错误码 9）

## 1. 五兵种与设计参数

`shared/data/classes.json` 是服务端与客户端共用的单一数据源（Go `classes.LoadCatalogFile` / 客户端 Vite JSON 导入）。`captain` 段明确队长是身份字段而非兵种，**不存在 Squad Leader 兵种**；任何兵种都可以担任队长。

| 兵种 | 武器池类别（映射至 9 大类别） | 绷带 | 生命 | 移速 | 默认护甲 | 护甲选项（最大甲/减伤） | 默认主武器 / 副武器 / 装备 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Assault | ar / dmr / smg / pdw / carbine | 6 | 100 | 1.00 | heavy | light 25/4%、medium 35/8%、heavy 50/12% | m4a1 / m9 / sledge_hammer |
| Medic | ar / smg / pdw / carbine | **20** | 100 | 1.00 | standard | light 20/3%、standard 30/7%、heavy 45/12% | mp7 / m9 / medic_kit |
| Engineer | ar / smg / pdw / carbine / dmr | 6 | 100 | 0.98 | standard | none 0/0%、light 20/3%、standard 30/7%、heavy 45/12% | scorpion_evo / m9 / repair_tool |
| Support | **仅 lsg / lmg** | 6 | 125 | 0.92 | heavy | standard 30/7%、heavy 50/14%、exo 70/20% | m249 / m9 / heavy_ammo_kit |
| Recon | **仅 sniper / dmr** | 5 | 90 | 1.03 | light | light 15/3%、medium 25/6%、ranger 35/10% | m200 / m9 / air_drone |

事实基线（2.2.5 Wiki Classes/Gadgets/Bandage）：5 个可选兵种；Assault/Medic/Engineer/Support/Recon 的武器池类别与 Medic 20 绷带（其他 5–6 个）；副武器手枪全兵种通用；Assault 默认 Heavy 甲且唯一可用 Riot Shield、Medic 唯一 Medic Kit、Engineer 独占 RPG-7/维修工具/C4/地雷、Support 仅 LSG/LMG 与重型弹药包/大型 Hesco、Recon 仅 Sniper/DMR + 轻甲/Air Drone。**设计参数（非官方精确值）**：生命值（Support 125、Recon 90 取自 3.0 计划重做方向，2.2.5 官方未公开）、护甲值与 `damageReduction`、移速倍率、Assault 的换弹/ADS/切枪倍率、Medic 双倍使用/救起、Engineer 维修/爆炸抗性、Support 建造/压制抗性、Recon 标记时长等，均标注在 `classes.json` 的 `designNotes` 与 `comment`，可随 T18 及后续票校准。

装备池字段（`gadgets`、`kit`、`tools`、`specialEquipment`）与被动字段已为后续票预留：T20 完整医疗（绷带使用/救起、Medic Kit）、T23/T24/T25/T26 工具/工事/反载具/特殊装备/载具；本票实现校验与当前可落地效果（绷带数量、护甲、生命、移速、Assault 换弹/ADS/切枪、护甲减伤），未接入效果仅存数据字段。

## 2. 武器表与附件（T36 / T18）

`shared/data/weapons.json` 保留 T13 的 `trial_rifle`（numericId 1）/`trial_pistol`（2）以保证旧测试与 legacy 加入路径兼容，并完整实现 T36 模型清单中的 47 把正式武器（id 与 `client/src/models/mappings.ts`、`server/internal/modelgen/inventory.go` 一致，numericId 100–146）。类别按 9 类划分（ar 13 / carbine 2 / pdw 3 / smg 6 / lsg 2 / lmg 2 / dmr 5 / sniper 7 / pistol 7），每条包含伤害/射速/弹药/换弹/ADS/切枪/初速/射程/重力/散布/后坐/护甲与爆头倍率/衰减曲线/来源与设计参数标注，全部默认解锁无等级/货币/库存；`defaultLoadout` 仍为 `trial_rifle`/`trial_pistol`。每把武器的 `allowedClasses` 由类别经 `classes.json` 武器池推导，`classes.Catalog.ValidateWeaponCatalog` 在 Room 启动时交叉校验。附件数据与服务器参数化见 `docs/dev/weapons.md`。

## 3. 配装校验（服务端权威）

`classes.Catalog.Resolve(loadout, weaponRegistry)` 填充缺省值并校验，拒绝返回 `classes.ValidationError{Reason, Message}`：

| 原因码 | 含义 |
| --- | --- |
| `invalid_class` | 未知/空兵种（含 `squad_leader`） |
| `unknown_weapon` | 主/副武器 id 不存在 |
| `invalid_slot` | 主武器不是 primary 槽（如把 pistol 选为主武器）或副武器不是 pistol |
| `weapon_not_allowed` | 主武器类别/允许列表不在该兵种武器池内（如 Medic + m249、Support + m4a1、Recon + mp7） |
| `invalid_gadget` | 装备不在该兵种 gadgets 池（如 Medic + rpg7） |
| `invalid_armor` | 护甲不在该兵种 armorOptions（如 Recon + exo） |
| `invalid_attachment_selection` | 附件字符串格式错误/未知武器槽位/注册表缺失/有效参数越界 |
| `unknown_attachment` | 附件 id 不存在 |
| `duplicate_attachment_slot` | 同一武器同一附件槽位重复选择 |
| `attachment_not_compatible` | 附件不兼容该武器类别/武器 id |

副武器所有兵种通用但必须是 `slot=secondary` 且 `category=pistol`；缺省主/副武器/装备/护甲自动取兵种默认值。`Loadout.Attachments`（`primary=id,secondary=id`）经同一校验入口解析并对主/副武器分别校验附件槽位/兼容性/重复槽位，规范化后保存在配装中；有效武器参数（基础 + 附件修饰）由 `Resolved.EffectivePrimary/EffectiveSecondary` 提供。校验失败在加入握手时返回 `HandshakeAck{errorCode=InvalidLoadout, message="invalid loadout: ..."}` 且不占会话/房间槽位；运行中 `LoadoutRequest` 失败不断开连接，写入房间审计（`LoadoutRejectCounts()` / `LoadoutRejectLog()` 最近 256 条、日志 `loadout: rejected ...`）并返回 `LoadoutState{accepted=false, reason=...}`。客户端 `LoadoutPanel` 只展示兵种合法选项并本地做同规则校验（`validateLoadout`），持久化到 `localStorage`（`battlebit.loadout.v1`）；非法本地数据会回退并显示错误。

## 4. 服务器应用与生命周期

- **加入时**：`Handshake` 字段 7..11（classId/primary/secondary/gadget/armor）经网关映射为 `classes.Loadout`，Room 池分配时校验并 `Room.JoinWithLoadout` 立即应用；空字段走旧 `Room.Join()` legacy 路径（trial 武器、armor 0），不破坏既有加入流程/测试。
- **运行中**：`LoadoutRequest`（消息 13）存入 `Player.PendingLoadout`，`LoadoutState`（消息 14）报告 `applied=false`（下次重生生效）；非法请求仅审计与返回拒绝状态。
- **重生时**：`RequestRespawn` 成功路径在 `resetLoadoutStatsForRespawnLocked` 应用待生效配装（或当前显式配装），恢复 `Health=MaxHealth`、`Armor=MaxArmor`、绷带满额、武器按配装槽位（primary+secondary，弹药重置）、被动倍率；设置 `Applied=true` 并广播 `PlayerLoadoutChanged`（事件 21）。legacy 路径保持 `Health=100/Armor=0/trial 武器`。
- **生效内容**：
  - 武器池限制：加入/更改时按类别/允许武器校验；实际武器槽位来自配装。
  - 绷带：`Player.Bandages/MaxBandages`（Medic 20，其他 5–6），随 `LoadoutState` 下发；完整消耗/治疗在 T20 接入。
  - 护甲：`ArmorClass/Armor/MaxArmor/ArmorReduction`；子弹先扣护甲池（沿用 combat 模型），`ApplyDamageWithReduction` 先将伤害乘以 `1-damageReduction`（clamp ≤0.9；0 与旧公式完全一致）。
  - 生命/移速：`MaxHealth` 用于出生/重生；`StepMovement` 用 `MoveSpeedMultiplier` 缩放步行/冲刺速度。
  - 被动：Assault `reloadSpeedMultiplier=1.25`、`adsSpeedMultiplier=1.2`、`switchSpeedMultiplier=1.25` 通过 `combat.WeaponState.SetPassiveModifiers` 实际缩短换弹/ADS/切枪；其他被动字段预留（T20/T23–T26）。
- **角色区分**：广播 `PlayerLoadoutChanged`（actorId/兵种 id/主副武器数字 id/当前护甲）；客户端记录玩家→兵种映射，`WorldRenderer` 在渲染前给快照实体补 `classId`，`EntitiesRenderer` 按 T36 `character:<class>` 模型分层渲染（无模型时回退占位），并使用兵种配色/UI 标识。

## 5. 队长身份

队长是队伍状态中的身份而非兵种：

- Room 每队维护 `Player.IsCaptain`（单队最多 1 人）；首位加入该队的真实玩家自动成为队长，队长离开后自动提升同队最低 id 玩家。
- `Room.SetCaptain(playerID)` 可指派任意兵种玩家为队长（预留 T27 小队接入）；`Room.CaptainForTeam(team)` / `Room.IsCaptain(id)` 查询；`LoadoutState.IsCaptain` 随个性化消息下发。
- 不存在 Squad Leader 兵种；`classes.json` 不包含该 id，校验会拒绝。HUD 在兵种标识旁显示「队长」徽标，NetPanel 显示队长/队员状态。

## 6. 协议（append-only，版本仍为 1）

- `Handshake` 追加字段 7..11：`class_id`、`primary`、`secondary`、`gadget`、`armor`（默认值省略，旧 golden 字节不变；新增 `handshake_loadout` 向量）；T18 追加字段 12 `attachments`（字符串，默认值省略；新增 `handshake_loadout_attachments` 向量）。
- `MessageType.LoadoutRequest = 13`：字段 1..5（classId/primary/secondary/gadget/armor）+ T18 字段 6 `attachments`，C→S 可靠。
- `MessageType.LoadoutState = 14`：字段 1 accepted、2 reason、3..7 classId/primary/secondary/gadget/armor、8 bandages、9 max_armor、10 max_health、11 move_speed_multiplier、12 damage_reduction、13 is_captain、14 player_id、15 applied + T18 字段 16 `attachments` + T19 字段 17 `effectiveStats`（有效武器参数 JSON）；S→C 可靠个性化，加入/请求/响应/重生时下发。
- `ErrorCode.InvalidLoadout = 9`：握手配装非法拒绝码。
- `EventKind.PlayerLoadoutChanged = 21`：`actorId`=玩家，`text`=兵种 id，`param1`=主武器数字 id，`param2`=副武器数字 id，`value`=当前护甲值。
- `shared/protocol/golden.json` 追加 `handshake_loadout`、`loadout_request`、`loadout_state`、`event_player_loadout_changed` 向量；Go/TS golden 测试同步。

## 7. 客户端

- `LoadoutPanel`（独立组件，登录后在 NetPanel 内渲染，进入服务器前与入房后/重生前可用）：五兵种按钮（配色标识）、主武器仅列该兵种合法池、副武器仅手枪、装备/护甲按兵种选项、全部 47 把正式武器浏览（9 类筛选/搜索、默认解锁、非法兵种池禁用原因）、7 槽位全部附件按武器兼容性展示与装备/卸下、显示绷带/护甲/生命/移速/武器池类别/被动/工具及服务器权威有效参数（详见 `docs/dev/loadout-ui.md`）；本地校验失败显示 `loadout-error` 并不可保存非法组合；合法改动即时保存 localStorage 并通过 `onChange` 通知 NetPanel 的 `GameSession.sendLoadout`。
- 客户端 `GameSession` 握手携带本地配装；处理 `LoadoutState`/`PlayerLoadoutChanged`，`getDebug().loadout` 供 UI 10Hz 节流读取；`NetPanel` 显示兵种/绷带/护甲/队长/生效状态与服务器拒绝原因；`BattleHud` 显示兵种徽标、队长标识、绷带数量与按 `maxHealth/maxArmor` 缩放的血甲条；`ServersPanel` 的网关握手同样携带配装。
- 兵种偏好本地保存（`localStorage`）；未改 `/api/me` 档案 API（`preferredClass` 字段保持现状，后续可接入）。

## 8. 测试与验证

- Go `internal/classes/classes_test.go`：五兵种事实基线/默认配装解析、合法自定义配装、非法兵种/未知武器/武器池外/槽位错误/装备错误/护甲错误原因码、护甲/生命/移速/绷带/被动数据差异。
- Go `internal/combat/classes_test.go`：`ApplyDamageWithReduction`（含护甲先扣与 clamp）、Assault 换弹/切枪/ADS 被动时序。
- Go `internal/room/room_classes_test.go`：五兵种 `JoinWithLoadout` 应用绷带/护甲/生命/移速/武器/被动、非法加入拒绝、`RequestLoadout` 校验与审计、死亡重生后生效、兵种移速差异、队长自动指派与任意兵种 `SetCaptain`/离开提升。
- Go `internal/game/classes_test.go`：真实 WebSocket 网关握手非法配装拒绝（`InvalidLoadout`、无泄漏）、合法 Medic 握手生效、非法运行中请求拒绝+审计、切换 Support 待生效并在重生后应用（含 `LoadoutState` 下发）。
- Go/TS golden：新增配装相关向量与编解码；TS `client/src/protocol/protocol.test.ts` 覆盖握手/请求/状态/编号。
- 客户端 vitest：`client/src/classes/loadout.test.ts`（五兵种数据/合法非法校验/持久化与无效回退）、`client/src/ui/LoadoutPanel.test.tsx`（兵种切换、武器池过滤、装备/护甲选择、统计显示、非法本地数据错误提示）、`client/src/ui/LoadoutHud.test.tsx`（HUD 兵种/队长/绷带/阈值缩放/待生效）。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 9. 后续接口

- T18（已完成）：47 把武器完整数据表 + schema 校验、附件槽位/修饰模型、服务器有效参数计算与非法组合拒绝；`classes.json` 仍按类别限制。详见 `docs/dev/weapons.md`。
- T20（已实现，见 `docs/dev/medical.md`）：使用 `Bandages/MaxBandages`、Medic Kit、`bandageUseSpeedMultiplier`/`reviveSpeedMultiplier` 实现医疗、倒地、拖拽、救起、自疗、Medic Kit 与完整重生点。
- T23/T24/T25/T26：按 `gadgets`/`kit`/`tools`/`specialEquipment` 与被动扩展工具、工事、反载具、特殊装备与载具；Room 的 `PendingLoadout`/`SetCaptain` 接口可直接复用。
- T27：小队系统可将 `Room.SetCaptain`/`IsCaptain`/`CaptainForTeam` 接入 8 人小队与小队类型，队长身份保持任意兵种。
