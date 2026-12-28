# 破坏的客户端表现、碎块池与废墟视觉（T22 / Issue #74）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §5.4（破坏的客户端表现）、§5.2–5.3、§5.6、§3.4/3.6、§6.4
- 服务端基础：`docs/dev/destruction.md`（T21 / Issue #73）
- 代码：
  - `client/src/destruction/map-data.ts`：渲染包 + source 实例顺序 → 服务端稳定部件索引/实例包围盒/预破碎碎块元数据
  - `client/src/destruction/rubble-rule.ts`：与 `server/internal/destruction` 同源的废墟盒生成规则（读取 `shared/data/destruction.json`）
  - `client/src/destruction/mirror.ts`：权威破坏状态镜像（关键帧全量 + 可靠事件增量合并、幂等、本地废墟推导）
  - `client/src/destruction/debris-pool.ts`：固定容量碎块对象池（单 `InstancedMesh`，本地重力/旋转/落地/淡出动画）
  - `client/src/destruction/rubble-view.ts`：废墟盒可视化（单 `InstancedMesh`，矩阵严格对应协议废墟盒 min/max）
  - `client/src/destruction/destruction-view.ts`：破坏表现控制器（隐藏部件几何、生成碎块、渲染废墟、关键帧恢复、调试 API）
  - `client/src/render/chunk-builder.ts`：合批网格按部件 id 隐藏/恢复（索引原地重写 + `drawRange`，不重建网格）
  - `client/src/net/game-client.ts`：解码 `DestructionState`（类型 12）与 `PartDamaged`/`PartDestroyed`/`StructureCollapsed` 并分发订阅
  - `client/src/render/world-renderer.ts`：破坏表现层生命周期、会话订阅、每帧 `update(dt)`、调试 API 与 10Hz `WorldStore` 统计
  - `client/src/ui/App.tsx`：加载 source 实例顺序；调试面板显示破坏计数（DOM 10Hz 节流）
- 视觉检查记录：`docs/dev/render-check-destruction.md`
- 测试：`client/src/destruction/destruction-view.test.ts`、`client/src/net/game-client-destruction.test.ts`

## 1. 数据来源与部件索引对齐

服务端 `DestructionState.partStates` 位图索引顺序 = 碰撞包 `staticBoxes` 顺序 = `source.instances` 顺序 × 每个 prefab 部件顺序（只含 `collidable !== false`）。渲染包本身不保存全局实例顺序，因此客户端在 `map-registry` 同时加载地图 `source.json` 的实例顺序（旧 400m 5 KB、2km 30 KB），按与服务端相同的 `instances × prefab.parts` 规则推导退化位图索引：

- `buildDestructionMapData(pkg, sourceOrder)` 生成 `parts[]`（`index/id/instanceId/prefabId/partId/material/min/max/destructible/hp/critical/debris...`）与 `instances`（所有可碰撞部件初始世界 AABB，用于废墟规则）；
- 世界盒计算 `worldBox` 与服务端 `mapbake.worldBox` 一致（Y 轴旋转 + 1e-6 舍入）；
- 测试断言 `training-400m` 的客户端部件 id 顺序与 `baked/collision.json` 的 `staticBoxes` 完全一致；`saltline-2km` 261 个部件、155 个实例，`indexAligned = true`。
- 未传入 source 顺序时使用 chunk 去重兜底顺序（仅调试/合成包；正式页面始终传入 source 顺序）。

## 2. 状态镜像与事件合并（`DestructionMirror`）

纯逻辑、不依赖 Three.js，便于单测：

| 输入 | 行为 |
| --- | --- |
| `DestructionState` 关键帧 | 校验长度/状态范围；忽略比最近关键帧更旧的 tick；全量覆盖位图/HP/废墟盒；由状态 `Rubble` 与废墟盒 `instanceId` 重建坍塌实例集合 |
| `PartDamaged` | 按 `text` 部件 id（回退 `param1` 索引）定位；更新状态=受损、HP=`param2`；对已毁/废墟、重复/回退 HP、旧 tick 幂等忽略；不隐藏几何 |
| `PartDestroyed` | 状态=被毁、HP=0；已毁/废墟或旧 tick 幂等忽略；表现层隐藏部件几何并生成碎块 |
| `StructureCollapsed` | 按 `text` 实例 id 定位；已坍塌实例幂等忽略；剩余部件（非 Destroyed/Rubble）转 Rubble、HP=0；使用同源规则本地生成废墟盒；已毁部件保持 Destroyed |
| 迟到增量 | 增量 tick `<=` 最近关键帧 tick 时忽略；同部件回退 tick 忽略 |

`toDestructionState()` 可导出与协议同构的完整状态（调试回放/新加入测试）。

## 3. 部件几何隐藏（不重建网格）

`chunk-builder` 构建时保持现有合批预算不变：

- 纯静态重复 prefab 继续走 `InstancedMesh`（如 400m 柱子/楼梯）；这类 prefab 没有可破坏部件，不会被破坏事件隐藏。
- 含可破坏部件的 prefab（含重复实例的 house/tree 等）其静态部件（如屋顶/树冠）与可破坏部件分别按 chunk + 材质合批到 `static:*` / `destructible:*` 网格；每个部件记录索引范围 `MergedPartRange`（`partVisuals: Map<partId, {record, range}>`）。
- `setPartVisualHidden(world, partId, hidden)` 仅原地重写该网格索引缓冲（跳过隐藏部件）并 `setDrawRange` + `needsUpdate`；不新建/销毁几何或材质，也不改材质/合批结构；全部隐藏时设置 `mesh.visible = false`。
- `trianglesOf`/`computeFrameStats` 尊重 `drawRange` 与 `visible`，隐藏后视锥统计的三角形/网格数同步下降。
- 隐藏包含非可破坏但可碰撞部件（如 house/warehouse 的 roof），因此坍塌后不会残留漂浮屋顶，视觉与服务器移除碰撞盒一致。

## 4. 碎块对象池（`DebrisPool`）

- 固定容量默认 256；构造时一次性创建：1 个 `BoxGeometry(1,1,1)`、1 个 `MeshStandardMaterial`、1 个 `InstancedMesh`、固定槽位数组（每槽位一个普通对象）与预先创建的 `instanceColor` 缓冲。
- `spawnForPart(part)` 优先使用 prefab `debris[]` 预破碎局部盒（经实例位置+yaw 变换到世界）；无 `debris` 元数据时按部件世界 AABB 切分为 2×2×2 网格兜底（`debrisShape` 当前统一 `box`）。
- 动画纯本地：重力 9.8 m/s²、初速外抛+上抛、随机自转、可选地形落地回弹（注入 `groundHeight` 采样）、1.4s 固定生命周期末 25% 缩放淡出，结束后槽位失活/隐藏；不联网、不读取/修改任何碰撞世界。
- 槽位环形分配：优先未激活槽位，池满后环形覆盖（`reused` 增加，`active` 永不超过 `capacity`）。`update(dt)` 使用复用临时矩阵/向量/颜色对象，逐帧原地写入 `instanceMatrix`/`instanceColor`；更新时按激活槽位压缩写入 `mesh.count`，无激活时 `visible=false`、`count=0`。
- 统计接口 `getStats()`：`capacity/active/peakActive/allocated/reused/spawned/runtimeObjectAllocations/lifetimeSeconds/gravity`。测试覆盖：
  - 超过容量溢出时 `active <= capacity`、槽位复用、峰值不超上限；
  - 大量 `update` 后 `geometry`/`material`/槽位对象引用不变，`runtimeObjectAllocations = 0`；
  - 生命周期结束自动清空。
- 碎块池不持有任何碰撞世界/物理接口引用；`DestructionView` 也不修改客户端 `CollisionWorld`。碰撞权威服务端移除/替换静态盒，碎块始终不参与碰撞。

## 5. 坍塌与废墟一致性（`rubble-rule.ts` / `RubbleRenderer`）

- 废墟规则与 `server/internal/destruction.generateRubbleBoxesLocked` 逐公式同源：`nx=ceil(width/maxFootprintExtent)`、`nz=ceil(depth/maxFootprintExtent)`，z 外层/x 内层切分，高度 `clamp(fullHeight*heightFraction, minHeight, maxHeight)` 且不超过原高，底边取原 AABB `minY`；参数来自 `shared/data/destruction.json`。
- `StructureCollapsed` 增量到达时客户端按同源规则本地推导废墟盒（与服务器一致，无视觉/碰撞漂移），随后服务器强制广播的 `DestructionState` 关键帧携带权威 `rubble[]`，客户端以协议盒值全量覆盖渲染。
- `RubbleRenderer` 使用单个 `InstancedMesh`（单位盒 + 半透明简化瓦砾材质 `rubble`，透明 0.88），每盒矩阵 `position = 盒中心`、`scale = (max-min)`，严格对应协议 `min/max`（GPU 实例矩阵为 Float32，视觉误差 ~1e-5m；数据源 `getRubbleBoxes()` 保留协议 double 值）。
- 测试断言：
  - `saltline-2km` `cp-a-house`（关键承重墙 `wall-west` 被毁坍塌）本地推导废墟盒与 Go 服务端实测输出（2 个盒、`min/max` 数值）一致；
  - 协议关键帧废墟盒经 `RubbleRenderer` 实例矩阵反推的世界 AABB 与协议值一致；
  - 坍塌后剩余部件（含非可破坏 roof）全部隐藏并转 Rubble，已毁部件保持 Destroyed。

## 6. 关键帧恢复、新加入与幂等

- 新加入/重连：`GameSession` 首个关键帧（`DestructionState`）到达时 `DestructionView.applyKeyframe` 全量同步：逐部件隐藏/显示、按协议 `rubble[]` 重建废墟、清空碎块池。新加入客户端仅凭关键帧即可恢复与增量路径一致的部件状态/HP/废墟表现（测试对比增量客户端与新加入客户端逐部件状态、隐藏标记、废墟盒/渲染矩阵）。
- 周期关键帧（默认 5s）同样全量校准；关键帧会清空当前碎块动画（本地动画瞬态不参与权威状态）。
- 坍塌事件与后续关键帧、重复关键帧、重复/迟到增量事件均幂等；旧 tick 关键帧忽略。
- 新局/重连/`resetDestruction()`：恢复初始 HP/完好状态、所有部件几何可见、清空废墟与碎块池。
- 与 React 边界：破坏状态仅在渲染层更新；`WorldRenderer.publishState()` 将汇总统计写入 `WorldStore`（10Hz 节流），调试面板显示 `data-testid="stat-destruction"`（完好/受损/被毁/废墟部件/废墟盒/坍塌/碎块活跃与复用），高频破坏状态不进入 React 状态树。

## 7. 调试 API（仅测试/调试；实际状态以服务器事件为准）

`window.__worldDebug` 新增：

| 方法 | 说明 |
| --- | --- |
| `getDestruction()` | 镜像计数、碎块池统计、废墟盒数量、渲染 draw/tri 统计、对齐信息 |
| `getDestructionPart(partId)` | 单部件状态/HP/逻辑隐藏/实际视觉隐藏 |
| `getDestructionRubbleBoxes()` | 当前废墟盒（协议同构，double 值） |
| `getDestructionState()` | 导出当前完整关键帧（与服务端 `DestructionState` 同构） |
| `applyDestructionKeyframe(state)` | 注入/回放权威关键帧（新加入恢复测试） |
| `applyDestructionEvent(event)` | 回放解码后的协议事件对象 |
| `debugDestroyPart(partId)` / `debugDamagePart(partId, remainingHP, damage?)` / `debugCollapseInstance(instanceId, reason?, ratio?)` | 本地构造与服务器事件格式一致的事件并回放（不联网） |
| `resetDestruction()` | 恢复初始破坏状态并清空碎块池/废墟 |
| `setCamera(position, target)` | 视觉检查定位相机 |

真实联机路径由 `GameSession.onDestructionState` / `onDestructionEvent` 接收服务器可靠帧并驱动同一 `DestructionView`；调试方法仅用于离线视觉检查与自动化测试。

## 8. 测试与性能

- vitest：
  - 协议 `DestructionState`/事件编解码往返 + 镜像合并/幂等/迟到忽略；
  - `GameSession` 假 WebSocket 接收类型 12 关键帧与 `PartDamaged`/`PartDestroyed`/`StructureCollapsed` 事件分发（非破坏事件不误分发）；
  - 部件按 id 隐藏/恢复（`drawRange` 三角形下降/恢复、非可破坏 roof 隐藏）、碎块池复用/容量上限/生命周期/对象引用不变/无运行期分配；
  - 坍塌废墟盒与 Go 服务端数值一致、渲染矩阵与协议盒一致、新加入全量恢复一致、重置；
  - 破坏表现叠加后的视锥统计仍在预算内（draw calls <400、可见三角形 <600k）。
- 浏览器实测（SwiftShader headless Chromium，详见 `docs/dev/render-check-destruction.md`）：
  - `training-400m`：中心掩体破坏后部件隐藏、8 碎块 96 三角形/1 draw；碎块 1.4s 后归零；`crate-1` 复用槽位（`reused=8`、`spawned=16`、`allocated=8`、`runtimeObjectAllocations=0`）；总 draw calls 15–16、可见三角形 56,552–56,648，预算达标。
  - `saltline-2km` `cp-a-house`：`wall-west` 被毁触发坍塌（5 部件转废墟、2 废墟盒），碎块峰值 21（252 三角形/1 draw），废墟 2 盒（24 三角形/1 draw）；坍塌前后总 draw calls 48–49 / 可见三角形 68,100–68,352，预算达标；关键帧恢复后 `partStates/partHP/rubble` 与坍塌后状态逐字节一致，碎块活跃为 0。

## 9. 未验证项与限制

- 浏览器端到端连接真实 gateway 的破坏事件流未在 CI 自动化（需完整 JWT/API/game 栈）；由 Go 网关/Room 真实会话测试 + 客户端 `GameSession` 假 WebSocket 测试 + 浏览器调试回放分别覆盖。
- 碎块物理为轻量表现（重力/旋转/可选地面回弹），不是刚体物理；碎块不参与任何碰撞/伤害判定。
- 废墟可视化为简化半透明盒，不做碎块堆积几何；其位置/尺寸严格对齐同源碰撞盒。
- 旧 400m 训练图只有单部件可破坏物（中心掩体 + 4 木箱，`minPartsForRatioCollapse=2` 不触发坍塌），因此坍塌→废墟的浏览器视觉检查使用现有 `saltline-2km` `cp-a-house`（未改动地图 source/prefab/烘焙产物与哈希门禁）。
- 周期性关键帧会重置正在播放的本地碎块动画（按“关键帧全量恢复并重置碎块池”的约定）；不影响权威部件/废墟状态。
- GPU 实例矩阵精度为 Float32，废墟渲染 AABB 与协议 double 值存在约 1e-5m 级浮点误差；协议数据与单元测试断言保持一致。
