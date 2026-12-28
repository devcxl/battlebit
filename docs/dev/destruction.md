# 破坏系统（T21 / Issue #73）

> 客户端表现（T22 / Issue #74：碎块池、部件几何隐藏、坍塌废墟可视化、关键帧恢复、视觉检查）见 `docs/dev/destruction-client.md` 与 `docs/dev/render-check-destruction.md`。

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §6.4（大面积破坏）、§6.2–6.3、§3.4/§3.6
- 关联 ADR：`docs/adr/2026-12-28-battlebit-map-destruction-pipeline.md`（ADR-7）
- 服务端实现：`server/internal/destruction`（配置/部件状态/伤害表/爆炸 LOS/坍塌/废墟/Digest）、`server/internal/room`（Room 集成、投射物命中集成、事件/关键帧同步、重置）、`server/internal/mapcollision`（动态盒体移除/替换）、`server/internal/mapbake`（prefab 元数据烘焙）
- 协议：`server/internal/protocol/destruction_state.go`、`client/src/protocol/destruction-state.ts`、`shared/protocol/golden.json`、`docs/dev/protocol.md`
- 配置：`shared/data/destruction.json`；prefab 数据：`shared/maps/prefabs.json`、`shared/maps/prefabs-2km.json`

> **设计参数声明**：`shared/data/destruction.json` 中的坍塌阈值、材质伤害倍率/抗性、爆炸衰减曲线、LOS 遮挡倍率、废墟尺寸等全部是可调设计参数；BattleBit 未公开官方精确数值，本实现不做事实复刻。

## 1. Prefab 部件级破坏数据

`prefab` 部件（`PrefabPart`）在原有 `id/material/localBox/collidable/destructible/hp/debris` 基础上追加可选字段（append-only，旧 source 缺省时烘焙按安全默认值处理）：

| 字段 | 含义 | 缺省 |
| --- | --- | --- |
| `type` | 部件类型：`wall`/`window`/`door`/`stairs`/`column`/`roof`/`cover`/`crate`/`trunk` 等 | 空（烘焙保留为空） |
| `critical` | 是否关键承重件（该部件被毁即触发所在实例坍塌） | `false` |
| `weight` | 结构重量，用于加权“受损部件比例”（默认按数量时权重均为 1） | `1` |
| `damageMultiplier` | 该部件受到的伤害倍率（叠加在材质伤害表之上） | `1` |
| `debrisShape` | 预破碎碎块形状占位（当前统一 `box`，碎块数量/位置由 `debris[]` 本地盒表达，客户端 T22 消费） | 有 `debris` 时为 `box` |

烘焙产物同步扩展：

- 服务端碰撞包 `collision.json` 的 `staticBoxes[]` 增加 `partType`、`critical`、`weight`、`damageMultiplier`、`debrisShape`、`debrisCount`；稳定部件 id 保持 `"<instanceId>/<partId>"`，索引顺序即碰撞包 `staticBoxes` 顺序（也是破坏位图索引）。
- 客户端渲染包 `render.json` 的 `prefabs[]` 内嵌完整部件定义（含上述字段与 `debris[]` 本地盒）；`client/src/render/world-package.ts` 已解析并透传新字段。
- 两张图已按新 prefab 元数据重新烘焙，哈希门禁已更新（`server/internal/mapbake/bake_test.go`、`docs/dev/new-map.md`）；`window`/`door` 类型已受支持，现网 prefab 使用 `wall/roof/column/trunk/...`，`house-12x5x10` 与 `warehouse-24x8x16` 的 `wall-west` 标记为 `critical`。

## 2. 破坏配置（`shared/data/destruction.json`）

服务端由 `destruction.LoadConfigFile` 读取；`room.Config.DestructionPath` / `GAME_DESTRUCTION_PATH` 可覆盖文件路径，`room.Config.Destruction` 提供非零字段覆盖（测试/调参）。

| 字段 | 默认（设计参数） | 说明 |
| --- | --- | --- |
| `collapseThreshold` | `0.6` | 受损部件比例阈值（默认 60% 可配） |
| `minPartsForRatioCollapse` | `2` | 少于该可破坏部件数的实例（树木/箱子等单件）不走比例坍塌，避免首个伤害即坍塌 |
| `criticalPartCollapse` | `true` | 关键承重件被毁是否触发坍塌 |
| `weightedRatio` | `true` | 比例按部件 `weight` 加权（全部权重 1 时等价数量比） |
| `keyframeIntervalTicks` | `300` | 全量 `DestructionState` 周期关键帧间隔（5s@60Hz） |
| `materials.<name>.projectileMultiplier` | concrete 1.0 / wood 1.5 / metal 0.7 / foliage 1.5 / default 1.0 | 子弹类伤害材质倍率 |
| `materials.<name>.explosionMultiplier` | concrete 1.0 / wood 1.4 / metal 0.9 / foliage 1.5 | 爆炸类伤害材质倍率 |
| `materials.<name>.flatResistance` | `0` | 每次命中扣除的固定 HP 抗性（乘算后扣除，非零伤害至少 1） |
| `explosion.defaultRadius` / `defaultDamage` | `8m` / `150` | `ExplosionParams` 未指定时的默认值 |
| `explosion.falloffCurve[]` | `0→1.0, 0.5→0.55, 1.0→0.15` | 归一化距离 `dist/radius` 的分段线性衰减曲线 |
| `explosion.losBlockedMultiplier` | `0.35` | 爆炸 LOS 被静态盒体遮挡时的伤害倍率（二元遮挡衰减） |
| `rubble.heightFraction` / `minHeight` / `maxHeight` | `0.3` / `0.6m` / `1.6m` | 废墟盒高度 = 原实例包围盒高度 × 比例，再夹到 `[minHeight, maxHeight]` 且不超过原高 |
| `rubble.maxFootprintExtent` | `12m` | 废墟盒 XZ 最大边长；更大的实例按均匀网格切分为多个简化盒 |

### 伤害公式

```text
materialMult = kind==Projectile ? material.projectileMultiplier : material.explosionMultiplier
damage = max(1, round(raw * materialMult * part.damageMultiplier - material.flatResistance))
newHP = max(0, hp - damage)
```

默认 `room.Config.Destruction` 会加载仓库内 `shared/data/destruction.json`；找不到文件时退回 `DefaultConfig()`（同上默认值）。配置校验拒绝非法阈值/负倍数/非升序衰减曲线等。

## 3. 服务器权威破坏状态与规则

实现：`server/internal/destruction/state.go`、`server/internal/room/room_destruction.go`。

- **部件状态**：每个可碰撞部件对应稳定索引与状态 `0 完好 / 1 受损 / 2 被毁 / 3 废墟`，另有当前 HP。状态由 `destruction.State` 持有，随 Room 生命周期存在。
- **受击**：`Room.ApplyDamageToPart(partID, raw, kind, actorID)` 是通用接口（子弹/近战/工具/后续 C4 等复用）；每个 tick 的 `projectiles_vehicles` 阶段中，投射物命中世界盒体时按 `combat.RawDamage(weapon, distance, false)` 调用同一逻辑。非可破坏、已毁、已废墟部件忽略重复伤害。
- **爆炸**：`Room.ApplyExplosion(center, params, actorID)` 对半径内可破坏部件按最近点距离、衰减曲线与 LOS 遮挡结算；对存活玩家同样按距离衰减 + LOS 遮挡（遮挡倍率同配置）结算护甲优先伤害并产生 `CombatDamage`（`param2` bit1=爆炸）/死亡事件。确定性：按部件索引升序遍历。
- **LOS 判定**：从爆心向目标点（部件用最近点，玩家用躯干中点）做 `mapcollision.World.Raycast`，命中在目标之前的其它盒体即视为遮挡；命中目标自身盒体不算遮挡。地形不参与遮挡。
- **坍塌触发**（对每个 prefab 实例独立评估）：
  1. 关键承重件被毁且 `criticalPartCollapse=true` → 坍塌（原因 2）；
  2. 可破坏部件数 ≥ `minPartsForRatioCollapse` 且 受损（受损+被毁）权重占比 ≥ `collapseThreshold` → 坍塌（原因 1）。
- **坍塌处理**：该实例尚未被毁的部件（含受损/完好/不可破坏部件如屋顶）状态转为废墟并移出碰撞世界；按原实例碰撞包围盒生成简化废墟静态盒体，id 形如 `rubble/<instanceId>/<n>`，材质 `rubble`、不可破坏；记录坍塌事件。
- **单件被毁**：如树木/木箱/单件掩体等（可破坏部件数 < `minPartsForRatioCollapse`），被毁后仅移除对应盒体，不生成废墟。

### 废墟碰撞盒规则

- 取实例初始所有可碰撞部件的世界 AABB：`width=X 跨度`、`depth=Z 跨度`、`fullHeight=Y 跨度`。
- `nx=ceil(width/maxFootprintExtent)`、`nz=ceil(depth/maxFootprintExtent)`（至少 1），把 XZ 均分为 `nx × nz` 个盒体，id 序号按 z 外层、x 内层递增。
- 高度 `h = min(fullHeight, clamp(fullHeight*heightFraction, minHeight, maxHeight))`，盒体底边取原 AABB `minY`。
- 废墟盒体加入 `mapcollision.World` 后，射线查询、子弹、玩家移动/投射物碰撞立即反映。

## 4. 地图碰撞动态更新（`server/internal/mapcollision`）

`World` 新增线程安全的盒体变更 API，变更后重建确定性空间哈希/ID 索引：

- `ReplaceBoxes(BoxChange{RemoveIDs, Add})`：一次性移除被毁部件盒体并追加废墟盒体（先整体校验，失败不修改世界）；
- `RemoveBox(id)` / `AddBox(box)`：单盒增删（重复/非法盒体拒绝）。

所有查询（`Raycast`、`MoveBox`、`QueryBoxes`、`Box`、`Boxes`）读取当前盒体集合；破坏后穿透/阻挡立即生效，测试覆盖射线与玩家 AABB 移动。

## 5. 同步协议（append-only）

详见 `docs/dev/protocol.md`。同协议版本 1 追加：

- **消息类型 12 `DestructionState`**（Protobuf，S→C，可靠流）：全量关键帧。
  - 字段：`1 tick`、`2 part_count`、`3 part_states`（每部件 2bit LSB-first 打包，`0 intact/1 damaged/2 destroyed/3 rubble`）、`4 part_hp`（每部件小端 uint32）、`5 repeated rubble`（`id/instanceId/minX..maxZ`）。
  - 发送时机：新玩家加入后的下一个 tick、`SnapshotAck` 请求关键帧、周期关键帧（`keyframeIntervalTicks`，默认 300 tick）、以及发生坍塌时强制广播全量（携带废墟盒体）。
- **事件类型**（可靠广播）：
  - `PartDamaged = 19`：`tick`、`actorId` 伤害来源、`text` 部件 id、`param1` 部件索引、`param2` 剩余 HP、`value` 本次伤害、`pos*` 部件中心；
  - `PartDestroyed = 9`（复用既有编号）：`tick`、`actorId`、`text` 部件 id、`param1` 部件索引、`value` 本次伤害、`pos*`；
  - `StructureCollapsed = 20`：`tick`、`actorId`、`text` 实例 id、`param1` 原因（1 阈值 / 2 关键承重件）、`param2` 生成废墟盒数量、`value` 坍塌时受损比例。
- **T24 工事废墟**：`DestructionState` 追加字段 6 `placeableRubble` 携带被摧毁工事的简化废墟盒（`rubble/placeable/<id>`）；`Room.ApplyExplosion` 同时按 destruction 材质表/LOS 衰减结算 C4、反载具雷与工事，工事被毁时生成同源废墟盒并加入碰撞世界；客户端 `DestructionMirror`/`RubbleRenderer` 增量渲染工事废墟，详见 `docs/dev/placeables.md`。
- **一致性**：可靠事件递增同步 HP/毁坏/坍塌；关键帧携带全量位图+HP+废墟盒体，新加入/重连客户端先收到关键帧后可无损恢复；事件与关键帧均带 `tick`，与服务端模拟 tick 一致；AOI 网格（64m 单元/128m 半径）不因破坏变化。
- **Golden**：`shared/protocol/golden.json` 追加 `destruction_state`、`event_part_damaged`、`event_part_destroyed`、`event_structure_collapsed` 向量，Go/TS 双端校验。

## 6. Room/网关集成

- `room.Config` 新增 `DestructionPath` / `Destruction`；`game.Config` 新增 `DestructionPath` / `Destruction`，环境变量 `GAME_DESTRUCTION_PATH` 可覆盖；Room 池创建每个房间时各自加载碰撞包与破坏状态。
- `Room.Join` 将新玩家标记为待发破坏关键帧；`AckSnapshot(keyframeRequest)` 同时触发破坏关键帧；`Room.Leave` 清理待发状态。
- `Room.Digest()` 纳入 `destruction.State.Digest()`（部件状态/HP、坍塌实例、废墟盒体），确定性回放测试同种子同输入（含破坏/坍塌）得到一致摘要，不同破坏历史摘要不同。
- **重启/新局重置**：`Room.ResetDestruction()` 恢复初始部件状态与碰撞盒体并强制下轮全量关键帧；空房回收后新建 Room/World 天然为全新破坏状态（测试覆盖同一烘焙地图新建房间 `crate-1` 完好）。训练场等旧图同样适用。

## 7. 测试覆盖

- `internal/destruction`：部件 HP/材质伤害表（含 `damageMultiplier`、`flatResistance`、爆炸列）、爆炸距离衰减曲线、LOS 遮挡衰减（部件与玩家点）、坍塌阈值（默认 60% 与可配 40%）、关键承重件规则/开关、单件不比例坍塌、废墟盒生成与分块/高度夹限、动态碰撞射线/移动、`Reset` 与确定性摘要；配置加载/覆盖/非法值校验。
- `internal/mapcollision`：动态 `RemoveBox/AddBox/ReplaceBoxes` 后射线与移动通过/阻挡、失败操作原子性。
- `internal/room`：子弹命中部件扣 HP→被毁→碰撞更新（射线/移动穿过）；增量事件（tick/部件 id/HP）与新加入 B 收到全量关键帧与 A 经损坏恢复后关键帧一致；坍塌废墟关键帧/AOI 不变/新加入恢复；爆炸对玩家与部件 LOS 伤害差异；含破坏的多 tick 确定性回放与 Digest 差异；`ResetDestruction` 与新建 Room 重置。
- `internal/protocol`：`DestructionState` 编解码/golden/非法输入拒绝；Go/TS 共享 golden。
- `internal/mapbake`：新 prefab 元数据烘焙到碰撞/渲染包与哈希门禁；两张图 `map-tool verify` 通过。
