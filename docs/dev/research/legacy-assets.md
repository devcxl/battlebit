# Research：现有单人版代码资产盘点与联机复用评估

- 票号：#43（地图 #39 子票）
- 基线：`main` @ `9b45a41`（feat: 接入 CC0 角色资源并修复前向坐标 (#38)）
- 日期：2026-12-28
- 方法：只读代码分析，逐文件核对；未执行测试（本报告不做运行验证，测试结论来自源码静态阅读）
- 标注约定：**[事实]** 可由文件/行号直接验证；**[判断]** 基于事实的复用建议或风险推断；**[估算]** 未实测的工作量估计

---

## 1. 结论摘要

1. **现状体量**：`src/` 共 69 个文件（60 个 `.ts/.tsx`，24 个源码内 `*.test.ts`，`tests/regression/` 2 个测试文件），约 5400 行 TS/TSX/CSS；`src/assets/models/` 5 个 GLB 共约 3.0 MB。单人版已具备完整可玩链路（物理、战斗、AI、占点、规则、渲染、UI）。[事实：文件统计与 `find`/`wc`]
2. **可复用性分层**：
   - **渲染与 UI 层复用价值最高**：Three.js 渲染器、程序化地图构建、GLB 资产加载、第一人称武器、HUD/菜单几乎可直接迁入 `client/`，只需替换数据来源（从本地 GameCore 改为网络快照）和扩展 HUD 字段。
   - **GameCore 算法可复用为“规格/参考实现”**：数学、碰撞、射线、命中、伤害、武器状态机、导航网格都是纯 TS，思路可平移到 Go 服务端；但代码本身**不能直接进 Go**，且存在若干会破坏 256 人联机语义的硬编码与简化（见 §3 风险）。
   - **装配层 `src/boot/main.tsx` 不可直接迁移**：548 行单文件同时承担对象图装配、输入、战斗结算、手雷、AI、重生、胜负、渲染同步、HUD 刷新；联机客户端必须拆掉其中所有权威逻辑，只保留渲染/输入/预测壳。
3. **联机化关键边界**：
   - 地图 #39 已定“保留现有单人模式为离线训练场，共用渲染/UI；TS GameCore 不承担联机权威逻辑”。据此，现有 `src/core/` 应整体保留为 `client/` 内的**离线模式**，与联机客户端代码路径隔离；**不要**把 TS GameCore 改造成联机权威层，也**不要**尝试把 32 Bot 的 AI/调度/导航迁到 Go（联机版是 128v128 真人，训练场才需要 Bot）。
   - 真正需要跨端统一（`shared/`）的是：**地图布局数据、武器数值、协议消息与坐标/朝向约定**。
4. **资产/配置迁移成本低**：5 个 GLB 与 `ASSET_MANIFEST.json` 校验和一致，均为 CC0-1.0；`config/weapons.ts`、`config/world.ts` 为数据表，适合抽成语言中立数据。主要工作是更新清单路径、把 `config/world.ts` 对 `core/engine/math` 的类型依赖解除。
5. **粗略工作量**（仅项目结构迁移 + 保留离线训练场 + 服务端重写基线，见 §7）：约 **34–58 人日**（单人，7–12 周），其中结构/资产迁移只占 3–6 人日，大头是联机客户端装配替换（8–12 人日）与 Go 服务端仿真重写（12–20 人日）。**[估算]**

---

## 2. 目录与依赖总览

```
src/
├── boot/main.tsx                 # 548 行，运行时总装配（非纯 boot）
├── core/                         # 纯 TS，无 react/three 运行时依赖 [事实：grep]
│   ├── engine/  clock, events, game, math, view-direction
│   ├── physics/ collision, raycast, spatial-hash
│   ├── combat/  damage, feedback, hitscan, weapons
│   ├── entities/ player, bot, grenade
│   ├── ai/      fsm, navmesh, perception, scheduler
│   ├── capture/ control-point
│   └── rules/   match
├── config/       weapons.ts, world.ts
├── render/       renderer, world-builder, asset-library, entity-visual, first-person-weapon, camera
├── ui/           App.tsx, GameEngineProvider.tsx, input-bridge.ts, hud/Hud.tsx, menus/Menus.tsx, app.css
└── assets/       models（5 GLB）+ licenses（CC0-1.0.txt、ASSET_MANIFEST.json）
```

依赖方向核查（[事实]）：
- `core/` 只 import `core/` 与 `config/`，无 `three`/`react` 引用；唯一浏览器耦合是 `core/engine/game.ts:36,43` 的 `requestAnimationFrame/cancelAnimationFrame` 与 `clock.ts:21` 的 `performance.now`（都可注入/替换）。
- `config/world.ts:6` 反向 import `../core/engine/math`，说明配置层与核心层类型耦合。
- `render/` 只 import `core/physics/collision`（`entity-visual.ts:18` 取角色尺寸）与 `config/world`（`world-builder.ts:20`），其余只读自身入参。
- `boot/main.tsx` 同时 import 全部 core/config/render/ui，是唯一装配点。

---

## 3. GameCore 各模块复用评估

| 模块 | 文件 / 关键行 | 现状 [事实] | 联机复用结论 [判断] |
| --- | --- | --- | --- |
| 主循环 | `core/engine/game.ts:12-61` | 仅含 `FixedTimestepClock` + `EventBus` + rAF 循环 + `onTick/onRender`；文件头注释称“聚合 world/entities/combat/ai/capture/match”，实际**没有**聚合，装配全部在 `boot/main.tsx:36-525` | 离线模式可保留；联机客户端不能复用此 rAF 驱动权威逻辑，需改为网络 tick/快照驱动 |
| 固定步长时钟 | `core/engine/clock.ts:10-59` | `FIXED_STEP=1/60`、`MAX_FRAME_DELTA=0.25`、可注入 `ClockDriver`，纯逻辑可测 | 逻辑可移植到 Go 的 tick 循环；离线客户端保留 |
| 事件总线 | `core/engine/events.ts:8-32` | 最小字符串事件 map，无中间件/优先级 | 离线模式可用；联机事件应走协议事件增量，不要混用 |
| 数学基元 | `core/engine/math.ts:3-102` | Vec3/AABB、`aabbRayIntersect`（slab，`math.ts:67-102`）、重叠/包含判断 | 算法直接平移到 Go；建议作为 shared 规格测试向量来源 |
| 视线方向约定 | `core/engine/view-direction.ts:7-14` | 相机局部前向 `-Z`：`yaw=0,pitch=0 → (0,0,-1)`；玩家移动用此约定（`player.ts:93-98`） | **高风险约定**：与 Bot 的 yaw 约定不一致（见下条），协议必须统一定义并写测试 |
| 朝向约定冲突 | `player.ts:93-98` vs `bot.ts:175,197` 与 `ai/perception.ts:28-32`、`render/entity-visual.ts:53` | [事实] 玩家 `yaw=0` 面向 `-Z`（`viewDirection` 得 `x=-sin`、`z=-cos`）；Bot `perception` 前向为 `(sin yaw, cos yaw)`，`act` 用 `atan2(dx,dz)` 得 `yaw=0` 面向 `+Z`；角色 GLB 另加 `rotation.y=Math.PI` 抵消 | 联机协议若沿用现有 yaw，客户端与服务端必有一端朝向错乱；建议协议统一为“yaw 弧度、0 朝 -Z（Three 相机约定）”或四元数，并在 shared 中固化 |
| 胶囊碰撞 | `core/physics/collision.ts:10-98` | 胶囊近似 AABB，逐轴 X→Z→Y 回退（`stepOnce:56-83`），单子步 `radius*0.8` 防穿墙；静态盒查询 | 服务端需重写为 Go；逻辑简单（~100 行）可 1:1 对照移植；注意 ADR-2 声明不支持台阶，但地图含楼梯盒体（`config/world.ts:73-75`），实际按离散阻挡处理 |
| 空间哈希 | `core/physics/spatial-hash.ts:15-119` | cell=2m；坐标映射硬编码 `+200` 偏移（`104-109`），key 打包 `ix*10000+iy*100+iz`（`114`），隐含地图范围 [-200,200]×[-200,200] 与有限 Y；`removeBox` 全网格线性扫描（`29-35`） | 新 128v128 地图尺寸/高度若超出会 key 冲突或越界；Go 端必须参数化 origin/尺寸 |
| 射线检测 | `core/physics/raycast.ts:24-58` | 候选盒 + slab 求最近命中，返回 `boxId/t/point` | 可移植；与 `hitscan.fireShot` 内重复实现同一循环（`hitscan.ts:76-98`），建议统一 |
| 伤害计算 | `core/combat/damage.ts:8-42` | 距离衰减、满甲 25%/破甲 12.5% 减伤、理想 TTK；纯函数有测试 | 数值与公式作为 shared/服务端基准；**注意重复实现**：`player.ts:138-156` 自行重写了护甲公式而非调用 `calcDamage`，服务端必须单一来源 |
| 武器状态机 | `core/combat/weapons.ts:10-102` | 开火冷却、全自动、换弹、切枪、ADS spread/移速倍率；`switchWeapon` 直接 `new WeaponController`（`82-85`）导致切回时弹匣/备弹被重置；`adsTimer` 字段未使用（`18`） | 联机下武器状态由服务端权威持有，此处只可作为**客户端预测/表现**参考；服务端需补弹匣持久化、切枪时间、开镜状态同步 |
| Hitscan | `core/combat/hitscan.ts:24-118` | LCG `createRng`（`24-30`）；`fireShot` 散布切平面偏移 + 静态盒射线；`findNearestEntityHit` 线性遍历实体（`103-118`） | RNG 确定性思路可参考；256 人场景线性遍历需改空间索引或稀疏实体列表；服务端应使用服务端种子，不能信客户端 `Math.random`（`main.tsx:185`） |
| 战斗反馈 | `core/combat/feedback.ts:10-36` | 命中标记/击杀提示的过期时间，依赖外部传入 `now` | 纯表现状态，建议迁到客户端 UI 层，不进 shared/服务端 |
| 据点占领 | `core/capture/control-point.ts:27-56` | 仅按 XZ 距离判定；单方在场时按 20/40 每秒推进；**无进度回退逻辑**：已有归属进度为 100 时，敌方进入后 `progress += 20*dt` 立即 ≥100 并在首个 tick 翻转归属（`42-54`） | 与测试名称“已有归属时敌方推进先回退再反转”（`control-point.test.ts:40-49`）不符，测试用 10 次 dt=1 硬推，掩盖了缺陷；服务端重写必须定义“先回退到 0 再反转”的正式规则 |
| 对局规则 | `core/rules/match.ts:17-116` | 胜负（全据点/击杀上限 100）；`onKill` 用 `Date.now()+Math.random()` 生成重生条目 id（`63`）破坏确定性；重生队列只存 team 与 `readyAt`（`9-13,62-66`），`getReadyRespawns` 只返回 team（`70-77`）；击杀归属依赖调用方传 `killer` | 不可直接用于联机：非确定 id、重生与具体实体解绑（`main.tsx:496-503` 用同队任意死亡 Bot 顶替）、无局内时间上限（上限硬编码在 `main.tsx:29` 的 600s）；服务端需重建 Match/Room 规则 |
| 玩家实体 | `core/entities/player.ts:33-169` | 移动/冲刺/耐力/跳跃/重力（`80-136`）；输入只有 `forward/strafe`（`28-31`），视角 `look` 本地改 yaw/pitch；`takeDamage` 死亡回调硬编码 `onDeath?.('red')`（`154`） | 客户端预测可复用移动模型，但需抽成与服务端共享的移动参数；服务端必须以输入命令重算，不能收客户端位置；`onDeath` 击杀者需参数化 |
| Bot 实体 | `core/entities/bot.ts:16-230` | 五态 FSM（patrol/seek/combat/capture/respawn，`57-121`）；感知只看 `targetPlayerPos`（`124-153`）；`fireAtPlayer` 只返回是否开火，实际伤害在 `main.tsx:451-475` 用**玩家当前武器伤害×0.5** 结算（`main.tsx:472`）；`takeDamage` 硬编码击杀者 blue（`210`） | 只服务离线训练场；联机版不需要（或后续独立训练场 Bot）；若保留训练场，需修上述简化 |
| 手雷 | `core/entities/grenade.ts:17-91` | 抛物线+地面/盒反弹+3s 引信+球形伤害（`64-73`）；爆炸可破坏半径 6 由调用方处理（`75-82`） | 联机服务端需重写投掷物权威模拟；公式可参考；注意对玩家/每个 Bot 逐次调用 `explode` 是点对点伤害，无遮挡判定 |
| FSM 基座 | `core/ai/fsm.ts:13-42` | 注册 + `canExitTo` 守卫 + enter/update/exit | 离线模式保留；Go 端若实现 Bot 再考虑移植 |
| 感知 | `core/ai/perception.ts:14-50` | 距离 60m/±60° 视锥/视线；**LoS 简化**：射线候选盒有任意一个就返回 false（`38-46`），不做 slab 求交，可能被不在射线上的候选盒误挡 | 训练场可接受但建议改为 `raycast` 最近距离比较；联机真人感知不涉及 |
| AI 调度 | `core/ai/scheduler.ts:12-30` | 每帧最多 6 个 Bot 决策，其余只行动 | 训练场保留 |
| 导航网格 | `core/ai/navmesh.ts:8-269` | 硬编码 `MAP_SIZE=400`、1m 网格（`8-9`）；`build` 遍历全网格×全盒（`24-46`，O(16万×N)）；flood fill；A* 开放集线性扫描取最小（`137-147`）；具备 `setCellWalkable`/`clearBlockedBox` 增量接口（`79-99`） | 训练场保留；**注意** `main.tsx:157-169` 破坏掩体时调用的是全量 `navmesh.build()+floodFill`，而非已有的 `clearBlockedBox`；大地图/多处破坏下会卡顿；A* 线性扫描在 128v128 服务端若用需改堆优化（联机版无 Bot 则不需要） |

---

## 4. Renderer 与 UI 复用评估

### 4.1 Renderer

| 文件 / 行 | 现状 [事实] | 复用结论 [判断] |
| --- | --- | --- |
| `render/renderer.ts:20-95` | 场景/雾/方向光/半球光/PCF 阴影/ACES；`updateLightingFocus` 让 2048 阴影跟随玩家 10m 取整（`70-79`）；resize/dispose | **可直接迁移到 client/**；256 人时 2048 阴影只覆盖 80m 范围，多人同屏可考虑降级 |
| `render/world-builder.ts:29-212` | 从 `WORLD_LAYOUT` 全局常量构建（`49`），盒体网格+边线、道路、据点标记；`destroyBox` 隐藏网格并按 `fractures` 生成碎块动画（`134-166`）；`updateEffects` 推进（`169-185`） | 可迁移；联机下破坏需由服务端事件驱动调用 `destroyBox`，且破坏状态来自快照而非本地 `WORLD_LAYOUT` 查找（`142`）；多地图时需构造时注入布局而非 import 常量 |
| `render/asset-library.ts:17-93` | Promise.all 加载 5 个 GLB（`25-31`），失败返回 undefined 走兜底（`66-84`），带共享资源释放（`39-64`） | 可迁移；`src/assets/...?url` 引用需随目录调整；1.3–1.5MB 角色 GLB 无压缩，256 人同屏需实例化/合批/减面优化（当前为每 Bot 克隆并独立 `AnimationMixer`，`entity-visual.ts:48-71`） |
| `render/entity-visual.ts:37-127` | 玩家/Bot 胶囊兜底与 GLB 克隆（SkeletonUtils）；idle/run 交叉淡入（`56-85`）；共享骨骼动画每实例一个 mixer | 可迁移；256 人独立 mixer 成本高，需 LOD/远处降级胶囊；玩家自身胶囊在 `main.tsx:116` 被隐藏 |
| `render/first-person-weapon.ts:26-142` | 程序化低模枪（接收机/枪管/准星/弹匣/握把/枪口闪光）；可替换为 GLB（`87-105`）；ADS/摆动（`114-121`） | **可直接迁移**；目前仅第一人称表现，与逻辑解耦良好 |
| `render/camera.ts:9-40` | PerspectiveCamera FOV 80，`syncFromPlayer` 设眼睛高度 +1.7（`30-34`）；ADS 通过 `setFov` | 可迁移；联机预测/插值位置接入即可 |
| `boot/main.tsx:93-151,404-525` | 渲染物创建与每 tick 位置同步（`506-519`）、资源异步加载后重建 Bot 可见物（`142-151`）、`renderer.updateLightingFocus`、`camera.syncFromPlayer` 与配对/清理全部耦合在 main | 必须拆分为 client 的渲染系统与“视图快照适配器”；其中渲染同步逻辑可复用，但数据源要换成网络快照 + 插值 |

### 4.2 UI / 输入

| 文件 / 行 | 现状 [事实] | 复用结论 [判断] |
| --- | --- | --- |
| `ui/App.tsx:15-57` | 按 `matchState` 切 MainMenu/Hud/Pause/End；`GameView` 自己订阅一次快照，`Hud` 内部又订阅一次（`Hud.tsx:14-19`） | 可迁移；联机需增加连接/房间/兵种等界面状态；建议统一订阅避免重复渲染 |
| `ui/GameEngineProvider.tsx:9-64` | `GameAPI` 命令接口 + `HudSnapshot`（单人字段：hp/armor/stamina/ammo/kills/deaths/points/winner） | 接口方向可参考作适配器，但字段需扩展（局内比分、队友/敌人信息、网络延迟等）；`HudSnapshot.points` 目前只有 id/owner/progress，无据点名称/位置 |
| `ui/hud/Hud.tsx:10-111` | 内联样式 HUD：血/甲/耐力、弹药、准星、命中×、击杀播报、锁定提示、击杀/死亡、据点进度 | 可迁移；静态中文文案与内联样式可接受，联机需血条/比分板/网络状态等新组件 |
| `ui/menus/Menus.tsx:8-86` | 主菜单（注意标题仍为“BattleBit 单人复刻”，`15`）、结算、暂停+灵敏度/反转 Y | 可迁移并改写；联机需要登录/服务器列表/兵种选择等，应由后续票设计 |
| `ui/input-bridge.ts:29-175` | 监听键盘/鼠标/PointerLock；`update()` 直接把输入写进 `Player`（`77-96`）、`look` 直接改 `player.yaw/pitch`（`158-165`）；单发命令回调（`CombatCommands`）；失焦自动暂停 | **不可直接用于联机**：输入输出目标写死为 `Player` 实例，联机应产出 `InputCommand`（含序号/时间戳）发服务端并驱动本地预测；PointerLock/键位映射/设置持久化逻辑可复用 |
| `ui/app.css:1-43` | 布局：canvas z-index 0、`#root` z-index 1 透明层；保留 `.app-placeholder`/`#game-canvas` 旧样式（无引用？） | 可迁移，可顺手清理 |

### 4.3 装配层 `boot/main.tsx`（重点拆分对象）

[事实] 单文件 548 行，混杂了：
- 世界/碰撞/导航/据点/对局/Bot 初始化（`36-87`）
- 渲染与资产加载（`93-151`）
- 本地权威战斗结算：玩家射击 `resolvePlayerShot`（`183-212`）、破坏掩体同步哈希+导航+渲染（`157-181`）、手雷伤害/破坏（`422-445`）、Bot 对玩家射线命中（`447-475`）
- 命令 API 与 React 挂载（`235-339`）
- 玩家重生用 `setTimeout` + `performance.now`（`341-387`），暂停时挂起/恢复
- 每 tick 总 step（`390-523`）
- 输入设置 localStorage（`531-546`）

[判断] 联机客户端应把这一段拆成：`client/src/app/bootstrap`（装配）+ `client/src/render/view-sync`（快照→可见物）+ `client/src/ui/hud-adapter`（快照→HudSnapshot）+ `client/src/net/prediction`（输入/预测/校正）+ `client/src/offline/`（保留现有本地 GameCore 模式）。现有 `resolvePlayerShot`、`destroyBox`、Bot 交战逻辑属于权威规则，**不应**进入联机客户端；服务端 Go 对应实现。

---

## 5. 资产与配置盘点

### 5.1 美术资产（CC0）

[事实] `src/assets/licenses/ASSET_MANIFEST.json` 共 5 条记录，均为 Quaternius 打包（via Poly Pizza），`license: CC0-1.0`，许可证原文在 `src/assets/licenses/CC0-1.0.txt`；接入规范见 `docs/dev/guides/cc0-asset-policy.md`（仅 CC0/公共领域、必须本地化、清单记录 SHA-256、加载失败兜底、贴图≤1024px）。

| 资产 | 路径 | 大小 [事实] | SHA-256 与清单一致 [事实，本地 `sha256sum` 核对] |
| --- | --- | --- | --- |
| 角色（敌方） | `src/assets/models/characters/enemy-swat.glb` | 1,560,900 B | 一致（`a835107b…`） |
| 角色（友方） | `src/assets/models/characters/ally-worker.glb` | 1,344,928 B | 一致（`9c28614f…`） |
| 步枪 | `src/assets/models/weapons/rifle.glb` | 74,028 B | 一致（`5cdb7810…`） |
| 冲锋枪 | `src/assets/models/weapons/smg.glb` | 70,976 B | 一致（`69df22d1…`） |
| 手枪 | `src/assets/models/weapons/pistol.glb` | 60,144 B | 一致（`267c2dc0…`） |

[判断]
- 迁移到 `client/src/assets/`（或 `client/public/assets/`）时**必须同步更新** `ASSET_MANIFEST.json` 中的 `path` 字段，并保持 SHA 记录；`asset-library.ts:11-15` 的 `?url` 导入也要跟着改。
- 角色模型每份 1.3–1.5 MB，总计约 3.0 MB；256 人战场按当前“每 Bot 克隆 GLB + 独立 AnimationMixer”方式不可扩展（`entity-visual.ts:48-85`），联机客户端需要远处 LOD/胶囊降级、共享骨架或实例化，属于客户端性能工作，不影响迁移正确性。
- 武器只有步枪/冲锋枪/手枪 3 个模型；地图 #39 的“代表性武器库、陆空载具”需新增 CC0/程序化资源并走同一清单政策，本票不覆盖。

### 5.2 配置

| 文件 | 现状 [事实] | 迁移建议 [判断] |
| --- | --- | --- |
| `config/weapons.ts:6-62` | `WeaponConfig` 接口 + `WEAPONS`（rifle/smg/pistol：伤害 34/24/30、射速 10/15/6、弹匣 30/32/15、换弹 2.2/1.8/1.2、hip/ads spread、adsSpeed ms、移速倍率） | 抽为语言中立数据（如 `shared/weapons.json` 或 Go+TS 双生成），客户端渲染表现与 Go 权威战斗共用同一份数值；注意 `adsSpeed` 目前仅客户端 `main.tsx:400-402` 用，服务端若引入 ADS 状态需对齐 |
| `config/world.ts:8-101` | 400×400 地图，地面 AABB、约 20 个静态盒（中心掩体 2、四向建筑/墙 8、可破坏箱 4、楼梯 3、A 点柱 4），3 个据点（`85-89`），8 个出生点（`91-100`，蓝/红各 4），可破坏盒带 8 块 `fractures`（`31-38,60-69`） | 地图数据改为 `shared/maps/training-400m.json`（含地图尺寸、盒体、可破坏碎块、据点、出生点、队伍上限）；`world.ts:6` 对 `core/engine/math` 的 import 改为纯结构类型或 JSON 加载后校验；训练场继续用此图，新 128v128 图同构；Go 服务端与客户端共同读取同一 JSON（或构建时生成 Go/TS 常量），避免地图不同源 |

---

## 6. 保留为离线训练场需要处理的边界

[事实] 地图 #39 已明确：“保留现有单人模式为离线训练场，共用渲染/UI；TS GameCore 不承担联机权威逻辑。”[判断] 具体边界如下：

1. **代码隔离**：现有 `src/core/`（含 AI、Bot、调度、导航）整体作为离线模式保留，放到 `client/src/offline/core/`（或 `client/src/legacy/core/`），仅被离线入口使用；联机入口禁止 import 它，防止两套状态源混用。`docs/adr/2026-08-02-battlebit-web-architecture.md` 的三层分离与 `docs/dev/specs/` 的 GameCore 仍是离线模式内部约束。
2. **共用部分**：`render/`、`ui/` 组件、`assets/`、输入设置持久化、地图 `shared/maps/` 与武器 `shared/weapons` 数据两端共用。渲染层需要从“直接读 GameCore 对象”改为“读统一视图接口”，让离线适配器（从 GameCore 生成）与联机适配器（从网络快照生成）都能驱动同一套渲染器/可见物管理。
3. **HUD 适配**：`GameAPI`/`HudSnapshot`（`ui/GameEngineProvider.tsx:9-42`）在联机模式需要更多字段（连接状态、比分、人数、延迟等），离线模式可继续提供现有字段；建议保留 `GameAPI` 作为模式适配接口并扩展可选字段，而不是让 UI 直接依赖网络模块。
4. **输入抽象**：`InputBridge`（`ui/input-bridge.ts:36-40`）目前构造时注入 `Player` 与 `CombatCommands` 并直接改 `player.look`。需要拆出“原始输入采集（键鼠/PointerLock/设置）→ 模式适配”：离线写入 `Player`，联机生成带序号输入命令供预测与上行。PointerLock 失焦暂停、灵敏度/反转 Y 设置可原样复用。
5. **装配拆分**：删除/迁移 `boot/main.tsx` 的联机不可复用部分（本地权威结算、setTimeout 重生、Bot 更新）；离线模式保留一个精简版 `offline-main`，通过同一 `GameAPI` 挂载 `App`。
6. **已知缺陷需在“共用/训练场”前处理或登记**（[事实] 均见 §3）：
   - 玩家与 Bot 朝向约定不一致（`view-direction.ts` vs `bot.ts`/`perception.ts`），联机协议统一前不要扩散；
   - 据点占领无回退/中立化，敌方瞬间翻转（`control-point.ts:42-54`），对应测试名不副实（`control-point.test.ts:40-49`）；
   - `Match.onKill` 使用 `Date.now()/Math.random()`（`match.ts:63`），与确定性回放目标冲突；
   - 重生队列按队伍而非实体匹配（`match.ts:62-77`、`main.tsx:496-503`）；
   - 击杀归属硬编码：玩家死亡固定 red（`player.ts:154`）、Bot 死亡固定 blue（`bot.ts:210`）、Bot 对玩家伤害借用玩家当前武器伤害（`main.tsx:472`）；
   - 单人模式无“切枪保留弹匣余量”（`weapons.ts:82-85`）；
   - 破坏掩体触发全量重建导航（`main.tsx:162-167`），已有增量接口未用；
   - `ui/menus/Menus.tsx:15` 标题与离线/联机双模式命名需要调整。
7. **确定性可复用的真实范围**：`hitscan` 的 RNG、`damage`、`clock` 实现确定性；但 `main.tsx` 使用 `Math.random()`（`185`）、`Date.now()`（`363`）、`matchTime` 与 `setTimeout` 混用，整个单人运行并不满足技术方案 §5 宣称的“同种子同输入 ⇒ 同状态序列”。训练场若要求回放一致性，需要把这些随机源改为注入式。
8. **不进 shared 的内容**：TS GameCore 的 Bot/AI/导航/调度、`CombatFeedback`、单人专用 `Match` 结构、Three/React 代码。共享只保留数据与协议层。

---

## 7. 迁移到 `server/ + client/ + shared/` 的目录建议与粗略工作量

### 7.1 建议目录

```text
server/                         # Go 权威服务端（新写，不从 TS 直接搬运）
├── cmd/server/
├── internal/
│   ├── room/                   # Room 生命周期、60Hz tick、20Hz 快照
│   ├── sim/                    # 权威仿真：移动/碰撞/射线/武器/据点/规则/载具等
│   │   ├── world/  physics/  combat/  capture/  rules/
│   ├── net/                    # WebTransport + WebSocket 二进制回退、兴趣裁剪
│   ├── auth/  store/           # OAuth2/本地账号、MySQL（后续票）
│   └── sharedmap/              # 读取 shared 地图/武器数据（或生成代码）
├── go.mod

client/                         # 前端（Vite + React + Three.js）
├── index.html
├── src/
│   ├── boot/                   # 模式选择与装配（联机/离线训练场）
│   ├── net/                    # 连接、快照缓冲、插值、预测与校正
│   ├── render/                 # 迁自 src/render（改注入布局/快照）
│   ├── ui/                     # 迁自 src/ui（扩展 Hud/菜单/连接态）
│   ├── offline/                # 保留现有单人模式
│   │   └── core/               # 迁自 src/core（GameCore、AI、Bot、NavMesh 等）
│   ├── config/                 # 仅客户端表现/键位配置
│   └── assets/                 # 迁自 src/assets（更新 MANIFEST 路径）
├── package.json
├── vite.config.ts
└── tsconfig.json

shared/                         # 语言中立数据与协议定义（Go 与 TS 都可消费）
├── maps/
│   └── training-400m.json      # 由 src/config/world.ts 抽出
├── data/
│   └── weapons.json            # 由 src/config/weapons.ts 抽出（联机版再扩充）
├── protocol/                   # 消息定义（IDL/schema + 生成 Go/TS 类型）
└── README.md                   # 版本、生成命令、坐标/朝向约定
```

[判断] `shared/` 的关键约束：Go 不能直接 import TS，TS 也不宜直接依赖 Go 生成物以外的代码；建议 `shared/` 只放 **JSON 数据 + 协议 schema/IDL + 生成脚本**，约定坐标/角度单位、tick 频率、地图版本号。协议方案（如 protobuf/custom binary）由后续网络骨架票决定，本票不锁定。

### 7.2 迁移映射表

| 现有资产 | 目标位置 | 处理方式 |
| --- | --- | --- |
| `src/render/*`（6 文件） | `client/src/render/` | 直接迁移 + 小改：`world-builder` 不再硬编码 `WORLD_LAYOUT` 全局，改为注入布局；`entity-visual` 尺寸常量从 shared 数据/客户端常量取；`asset-library` 路径随资产移动更新 |
| `src/ui/*`（5 文件 + css） | `client/src/ui/` | 直接迁移 + 适配：扩展 `GameAPI`/`HudSnapshot`；`input-bridge` 输出抽象输入，不直接写 `Player` |
| `src/assets/*`（5 GLB + license/manifest） | `client/src/assets/` | 原样迁移，更新 `ASSET_MANIFEST.json` 的 `path` 与 `asset-library.ts` 引用 |
| `src/config/world.ts` | `shared/maps/training-400m.json` | 转为 JSON（去 TS 类型依赖），客户端加载器 + Go 加载器各自读取并校验 |
| `src/config/weapons.ts` | `shared/data/weapons.json`（+ client 类型） | 数据外置，离线与联机表现共用；Go 服务端读取同一份 |
| `src/core/*`（除 `CombatFeedback`） | `client/src/offline/core/` | 整体保留为离线训练场；不迁移到 Go；修复 §6.6 缺陷或将已知缺陷登记后择机处理 |
| `src/core/combat/feedback.ts` | `client/src/ui/` 或离线表现层 | 表现状态迁出 core |
| `src/boot/main.tsx` | 拆分 | 离线装配→`client/src/boot/offline`；渲染/菜单/输入逻辑分别进 render/ui；联机装配新写 |
| `src/core/*` 算法/数值 | `server/internal/sim/` 重写参考 + 跨语言测试向量 | 以现有单测数值（TTK、伤害、碰撞、A* 等）作为 Go 侧校准用例；不复制代码 |
| `tests/regression/*`、`src/**/*.test.ts` | `client/` 旧测试保留；新增 `server/` Go 测试与 `shared/` 校验 | 回归测试随 client 迁移；联机协议/仿真需独立测试 |
| `docs/*` | 保留，更新路径引用 | ADR/PRD 中的 `src/` 路径后续同步 |
| 根 `package.json`/`vite.config.ts`/`tsconfig.json`/`index.html` | `client/` | 前端构建配置移入 client；根目录留给 monorepo 与 `server/` 配置 |

### 7.3 粗略工作量 [估算]

假设：单人维护、已有代码可大量复制粘贴迁移、Go 服务端仅搭到“单人脚步/射击/据点/快照可跑”的迁移基线（不含登录、MySQL、载具、语音、完整 128v128 内容），估算误差 ±30%。

| 工作项 | 估时（人日） | 说明 |
| --- | --- | --- |
| Monorepo 骨架与 CI（server/client/shared 三目录、npm 与 Go 构建/测试、路径调整） | 1–2 | 移动现有 Vite/TS 配置到 `client/`，保留 `docs/` |
| 资产与配置迁移（GLB/manifest/license/weapons/world JSON、加载器、路径修正） | 2–4 | 低风险机械工作 + shared 数据校验 |
| 离线训练场保留（`core` 迁移、`main.tsx` 拆分为离线装配 + 渲染/UI 适配层、`GameAPI` 模式化） | 4–7 | 主要成本在拆 548 行 main 与输入/渲染接口解耦；不修全部已知缺陷 |
| 已知缺陷最小修复（朝向约定统一、据点回退、重生队列按实体、确定性随机源） | 2–4 | 若训练场要求可回放/与新规则一致则做；否则可延后登记 |
| 客户端联机壳（网络连接、快照缓冲/插值、输入命令上行、本地预测与校正、生成设施替换可见物同步） | 8–12 | 新代码，依赖协议与网络骨架票；256 人性能优化另计 |
| 协议与 shared 类型/测试（IDL、Go/TS 生成、版本与兼容策略、地图/武器校验） | 3–5 | 具体传输/序列化方案待网络票确定 |
| Go 服务端仿真基线（用 TS 公式/单测作规格重写移动、碰撞、射线、武器、手雷、据点、对局、快照） | 12–20 | 最大块，全新实现；不含 AI（联机不需要），载具/完整武器库另计 |
| 迁移验收（离线训练场可玩回归、客户端渲染/UI 冒烟、服务端单测与跨语言数值对拍） | 2–4 | 现有 146 个用例可作为离线回归基线 |
| **合计** | **约 34–58 人日** | 约 7–12 周单人；不含登录/MySQL/WebTransport 压测/载具/语音/新地图内容 |

[判断] 优先级建议：先做 `shared/` 数据抽取 + `client/` 迁移与离线训练场可用（保住现有单人体验），再并行推进网络骨架与 Go 仿真；不要把“把 TS GameCore 翻译成 Go”当成复用目标，而应把 TS 单测数值当作 Go 侧对照规范。风险最高的是朝向/坐标约定、据点规则语义、以及 `main.tsx` 中隐含的权威规则（射击/手雷/破坏/重生），这三处必须在新协议与 Go 服务端设计前定稿。

---

## 8. 待验证 / 未决事项

1. 未运行 `npm test -- run` 与 `tsc`（本票只读代码分析）；现有测试是否全绿需在实现前确认。
2. 目标浏览器/部署环境对 WebTransport 与 GLB 加载的支持策略未定（地图 #39 已定 WebTransport 优先 + WebSocket 回退）。
3. 联机协议序列化方案（protobuf/custom binary/JSON）与 `shared/` 代码生成方式待网络骨架票决策。
4. 训练场与联机版是否要共享同一套“移动/武器”表现参数，以及离线 GameCore 是否要求确定性回放，需在实施规格中确认。
5. 角色 GLB 在 256 人同屏下的性能预算（LOD/合批/动画降级）未实测，本报告只标记风险。
