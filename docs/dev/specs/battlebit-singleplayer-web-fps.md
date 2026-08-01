# 技术方案 — BattleBit 单人复刻（Web FPS）

> 状态：Proposed（待 Review）
> 关联 PRD：docs/prd/battlebit-singleplayer.md
> 关联 ADR：ADR-1（React+Three 协同）、ADR-2（自写碰撞）、ADR-3（自写 NavMesh+A*）
> 技术栈：Node.js + Three.js + React + TypeScript + Vitest（沿用项目 Profile）

## 1. 目标与范围

在浏览器中以第一人称复刻 BattleBit 的"低多边形大战场快 TTK"核心体验，**单人模式**：

- 单张 400m×400m 程序化地图，3-4 个据点（Control Point）
- 敌方 Bot 24 + 我方队友 Bot 8，共 32 人战场
- 3 种武器（步枪/冲锋枪/手枪，2 主 1 副）、ADS、弹匣换弹、手雷、生命+护甲
- 轻量环境破坏（pre-fractured 掩体）
- 占领全部据点或击杀数达标获胜；死亡延迟重生

范围外（首版不做）：联机、载具、枪械改装、职业系统、全场景破坏、多地图。

## 2. 总体架构：三层分离 + 快照/命令协同

核心决策：**GameCore（纯 TS 逻辑）↔ ThreeRenderer（渲染）↔ React（UI 壳）三足鼎立**，只允许单向依赖，详见 ADR-1。

```
┌─────────────────────────────────────────────┐
│ React UI 壳（HUD / 菜单 / 结算 / 设置）       │
│   - 订阅 HUD 快照（useSyncExternalStore）     │
│   - 调用引擎命令 API（move/shoot/reload）     │
└───────────────┬─────────────────┬─────────────┘
       事件/快照 │                 │ 命令调用
┌───────────────▼─────────────────▼─────────────┐
│ GameCore（无 React / 无 Three 依赖）           │
│   世界状态 / 战斗 / AI / 据点 / 规则 / 碰撞     │
│   fixed timestep 步进（step(dt)）               │
└───────────────┬─────────────────┬─────────────┘
       读状态快照│                 │ 渲染命令(网格/材质)
┌───────────────▼─────────────────▼─────────────┐
│ ThreeRenderer（只渲染，无游戏逻辑）             │
│   场景图 / 程序化地图 / 实体可见物 / 特效 / 相机 │
└───────────────────────────────────────────────┘
```

### 2.1 协同机制（React ↔ 引擎）

1. **快照只读**：GameCore 暴露 `getSnapshot()` 与事件总线。渲染器与 UI 均不持有可变游戏状态。
2. **命令式控制**：React 通过 `GameApi`（move、shoot、switchWeapon、throwGrenade、startMatch…）下发指令，引擎在下一个 fixed step 消费。
3. **HUD 降频**：HUD 快照由引擎侧按需推送（血量/弹药变化事件 + 每 100ms 节流轮询），不随每帧渲染。
4. **React 生命周期桥**：`GameEngineProvider`（context）在 mount 时创建引擎实例并启动 rAF 循环，unmount 时销毁。引擎自身生命周期与 React 完全无关，可脱离 React 独立跑（headless 测试依赖此特性）。

### 2.2 状态归属原则

- 高频易变状态（位置、血量、弹药、AI、据点进度）→ 只存在 GameCore。
- 低频 UI 状态（菜单开关、设置项、结算展示）→ 可以放 React state。
- 任何"下一帧要用的游戏数值"一律不进 React 状态树。

## 3. 目录结构草案

```
src/
├── boot/
│   └── main.ts               # 装配 core + renderer + ui，启动 rAF
├── core/                     # GameCore：纯 TS，禁止 import three/react
│   ├── engine/
│   │   ├── game.ts           # 聚合根：match/entities/step(dt) 入口
│   │   ├── clock.ts          # fixed timestep 累加器
│   │   └── snapshot.ts       # 快照类型定义 + HUD 提取
│   ├── physics/
│   │   ├── collision.ts      # 胶囊 vs AABB、逐轴 swept
│   │   ├── raycast.ts        # 射线 vs AABB（子弹/视线）
│   │   └── spatial-hash.ts   # 静态几何空间分区
│   ├── entities/
│   │   ├── player.ts         # 玩家状态与输入命令
│   │   ├── bot.ts            # Bot 聚合：感知/决策/行动
│   │   ├── grenade.ts        # 手雷弹道/爆炸
│   │   └── projectile.ts     # 弹道（预留，首版 hitscan）
│   ├── combat/
│   │   ├── weapons.ts        # 武器配置 + 开火/换弹/切枪
│   │   ├── damage.ts         # 伤害计算（TTK/衰减/护甲）
│   │   └── hitscan.ts        # 命中判定
│   ├── ai/
│   │   ├── fsm.ts            # 有限状态机基座
│   │   ├── states/           # patrol/seek/combat/capture/respawn
│   │   ├── navmesh.ts        # 网格体素化 + A* + 路径抽稀
│   │   ├── scheduler.ts      # Bot 决策轮转调度
│   │   └── perception.ts     # 视野锥 + 距离 + 视线遮挡
│   ├── capture/
│   │   └── control-point.ts  # 据点占领逻辑
│   └── rules/
│       └── match.ts          # 胜负判定/重生/击杀/计分
├── render/
│   ├── renderer.ts           # Three 场景、rAF 渲染钩子
│   ├── world-builder.ts      # 程序化地图（Box/Cylinder → 碰撞盒+网格）
│   ├── entity-visual.ts      # 玩家/Bot 胶囊体+色块可见物
│   ├── camera.ts             # FPS 相机（含 ADS 视场变化）
│   ├── effects.ts            # 命中/爆炸粒子、破坏物消失
│   └── destructible.ts       # pre-fractured 掩体切换逻辑
├── ui/
│   ├── App.tsx               # 根组件 + GameEngineProvider
│   ├── hud/                  # 血量/护甲/弹药/准星/据点进度/击杀
│   └── menus/                # 主菜单/暂停/结算
└── config/
    ├── weapons.ts            # 武器参数数据表（见 §8）
    └── world.ts              # 地图布局/据点位置/可破坏物清单
```

依赖规则（tsconfig/ESLint 层约束）：`core/` 不允许 import `three` 或 `react`；`render/` 与 `ui/` 只 import `core` 的公开类型与 API。

## 4. 渲染方案与性能预算

### 4.1 渲染方案

- **场景构成**：程序化地图（Box/Cylinder 低模组合）+ 角色胶囊体+色块 + 武器 CC0 低模。
- **光照**：单方向光（无实时阴影或仅 1024 单级阴影贴图）+ 少量点光（爆炸/枪口，可停用）。
- **抗锯齿**：FXAA（后处理成本低）。
- **特效**：命中粒子（Points 精灵）、枪口闪光、爆炸平面 sprite、被破坏掩体切换为碎块低模后淡出。全部为轻量一次性对象，对象池复用。
- **掩体破坏**：pre-fractured——每个可破坏掩体预置"完整网格 + 碎块网格集合"，破坏时整体替换并播放 0.5s 淡出，不做实时物理破碎。

### 4.2 性能预算（目标：主流中端设备 60fps @ 1080p）

| 指标 | 预算 |
|------|------|
| Draw calls | < 500 |
| 三角形 | < 300k |
| 角色（32 bots + 玩家） | 每角色 < 2k 面，共享材质合并 draw call |
| 每帧逻辑耗时 | < 4ms（碰撞 + AI 调度 + 命中） |
| 后处理 | ≤ 2ms（FXAA + 可选 Bloom） |
| GC 压力 | 每帧零分配为准则（对象池 + 复用 Vector3 等） |

**降级策略**：`window.devicePixelRatio` 上限 1.5；帧率低于阈值时依次关闭 Bloom → 阴影 → 粒子密度减半。

## 5. 游戏循环：fixed timestep

模拟与渲染解耦，模拟固定 60Hz，渲染跟随 rAF（可变帧率）：

```ts
const STEP = 1 / 60;
let accumulator = 0;
let last = performance.now();

function frame(now: number) {
  const delta = (now - last) / 1000;
  last = now;
  accumulator += Math.min(delta, 0.25);   // 钳制，防止"死亡螺旋"
  while (accumulator >= STEP) {
    game.step(STEP);                       // 纯逻辑步进，无渲染/输入耦合
    accumulator -= STEP;
  }
  renderer.render(game.snapshot());
  requestAnimationFrame(frame);
}
```

- **输入**：命令 API 把原始输入写入 `player.input`，`step` 内统一消费 → 确定性。
- **确定性**：同一随机种子 + 同一输入序列 ⇒ 完全相同的状态序列（碰撞/AI/伤害全部离散计算，见 ADR-2）。这是"headless 回放测试"的基础。
- **渲染插值**（可选增强）：渲染侧对位置做 alpha 插值，消除低帧率下抖动；首版可后置。

## 6. 物理碰撞方案（自写，见 ADR-2）

**不做刚体引擎**，只实现 PRD 需要的三类碰撞：

1. **角色移动阻挡**：角色 = 胶囊体（高 1.7m、半径 0.35m，近似为 AABB 扫掠）。固定步长内**逐轴分离**（X→Z→Y）做 swept AABB 测试：每轴移动后检测与静态盒的重叠并回退，天然避免斜角穿越与隧道。碰撞面滑动通过把速度分解到剩余分量实现。
2. **子弹命中**：hitscan 射线 vs 静态盒集合，命中记录（部位忽略，首版单一命中盒）。静态几何用**空间哈希**（cell 2m）加速，400m 地图下每射线平均 < 8 次盒测试。
3. **手雷弹道**：球体 + 重力，对地表做反弹（阻尼 0.4）/ 滚动摩擦，对盒做相交反弹；延时爆炸（3s）后对范围内角色与可破坏掩体结算。

地图约束（设计规避）：以台阶/平台/盒体为主，不做斜坡攀爬与复杂地形碰撞——这是自写方案的边界，写入 world 构建规范。

## 7. AI 系统：状态机 + NavMesh + 调度

### 7.1 Bot 状态机（每个敌方 Bot 一个实例）

```
        ┌───→ PATROL ──→ SEEK ──→ COMBAT ──┐
        │      ↑ │         ↑ │       │      │
        │      │ └─────────┘ │       ▼      │
RESPAWN ← DEAD ←─────────────┘   CAPTURE ←─┘
   ↑                              │  (附近无敌人且据点未满)
   └────────────── 重生延迟后 ─────┘
```

- **PATROL**：沿 NavMesh 随机目标点移动，间隔 5-8s 换点。
- **SEEK**：感知到玩家（距离 + 视锥 + 视线）后，移动到最近掩体/射击位，保持交战距离。
- **COMBAT**：停止或小步移动，向玩家开火（命中散布按武器配置），被击中后 20% 概率闪避移动。
- **CAPTURE**：空闲且感知不到玩家时，走向最近未满据点并增加占领进度。
- **DEAD/RESPAWN**：死亡入重生队列，延迟 3s 后在敌方出生点/未占用据点重生，重置为 PATROL。
- **队友 Bot**：同基座裁剪——只有 PATROL/CAPTURE（跟随占点），不开火。

### 7.2 感知（无全图透视）

`perception.ts` 每决策周期执行：距离 < 索敌距离（60m）→ 视野锥（±60°）→ 射线视线（对玩家与掩体盒）通过 → 进入 SEEK/COMBAT。

### 7.3 NavMesh（自写网格 A*，见 ADR-3）

- 地图体素化：1m 网格 → walkable 位图（Box 与地面判定），BFS flood fill 从出生点标记可达区。
- A* 8 邻域 + 对角修正 + 路径抽稀 + 视线捷径（连续两点间无遮挡则直达）。
- **可破坏掩体**：破坏后在碰撞哈希与 walkable 位图同步标记，Bot 下一决策周期重算路径（成本见 §7.4）。

### 7.4 调度（性能核心）

24 敌 + 8 友共 32 个 Bot，**不全量每帧决策**：

- **决策层**：轮转调度，每帧只更新 6 个 Bot 的完整决策（FSM 转移 + 感知 + 寻路），每 Bot 约 5-10Hz；目标点与路径在决策时计算。
- **行动层**：每帧对所有 Bot 沿当前路径插值移动（廉价数学）。
- **成本核算**：A* 最坏 16 万 cell，但路径计算被频率 + 增量更新限制在 < 1ms/帧。

## 8. 武器战斗参数化

统一 `WeaponConfig` 接口，全部数值进 `src/config/weapons.ts`（纯数据，可单测）：

```ts
interface WeaponConfig {
  id: string;
  damage: number;            // 单发伤害
  falloff: { far: number; multiplier: number };  // 距离衰减
  fireRate: number;          // 发/秒
  magSize: number;
  reserveAmmo: number;
  reloadTime: number;        // 秒
  spread: { hip: number; ads: number };   // 弧度
  recoil: { pitch: number; yaw: number; recover: number };
  adsSpeed: number;          // 开镜耗时（ms）
  moveSpeedMultiplier: { hip: number; ads: number };
}
```

| 武器 | damage | fireRate | magSize | reload | 定位 |
|------|--------|----------|---------|--------|------|
| 步枪（主） | 34 | 10/s | 30 | 2.2s | 均衡，TTK ≈ 0.3s |
| 冲锋枪（主） | 24 | 15/s | 32 | 1.8s | 近战爆发，TTK ≈ 0.27s |
| 手枪（副） | 30 | 6/s | 15 | 1.2s | 应急 |

- **TTK 校准**：快 TTK（BattleBit 风格），对 100 血量目标步枪 TTK ≈ 0.3s（3 发）。护甲减伤 25%（破损后减半）。数值以 TTK 单测锁死。
- **开火模式**：全自动按住连发；弹匣打空自动换弹（可取消/可被打断）；换弹节奏 = 固定时长 + 弹匣动画。
- **命中**：首版 hitscan（射线+散布锥），不实现弹道下坠/弹速。

## 9. 测试策略

| 层 | 手段 | 验证点 |
|----|------|--------|
| 单元（核心） | Vitest（`npm test -- run`），`src/**/*.test.ts` | 伤害/TTK、武器参数、换弹状态机、据点占领增减、胜负判定 |
| 单元（AI） | 状态机转移表驱动测试 | PATROL→SEEK→COMBAT、死亡→重生、感知否定用例（背对/遮挡） |
| 单元（碰撞） | 边界用例 | 斜向撞墙滑动、高速穿墙、贴墙射击、手雷反弹 |
| 单元（NavMesh） | 固定地图数据 | A* 正确性、掩体破坏后重算、不可达区排除 |
| **确定性回放** | headless 跑整局（mock renderer） | 同种子同输入 ⇒ 同结果；作为回归门禁 |
| 集成 | 整局模拟冒烟 | 32 Bot 在场 10 分钟无异常、胜负可触发 |
| 渲染 | 人工 playtest checklist | 帧率达标、相机手感、ADS 视场切换 |
| E2E（可选） | Playwright 冒烟 | 页面加载进主菜单 → 开局 → HUD 出现 |

关键护栏：**所有战斗/AI/规则逻辑都必须在 `core/` 内无 DOM/GL 依赖**，否则无法 headless 测试。

## 10. DAG 拆解方向

每个任务为垂直切片，单人 2-4 小时，可独立验收：

```
T1 项目骨架 + GameCore 壳 + fixed timestep + 空世界步进
   └─ 验收：确定性步进单测通过
T2 地图构建（world-builder + 碰撞盒数据） + 玩家移动/碰撞
   └─ 依赖 T1；验收：胶囊体碰撞用例全绿
T3 渲染最小闭环（renderer + camera + world-builder 可视化）
   └─ 依赖 T1, T2；验收：浏览器可见地图且 WASD 移动
T4 武器系统（hitscan 开火/换弹/切枪/伤害）
   └─ 依赖 T3；验收：TTK 单测 + 手动打靶
T5 据点占领 + 计分/胜负/重生/击杀统计
   └─ 依赖 T4；验收：headless 可打完一局并结算
T6 AI 状态机 + 感知（静态目标交战，暂不寻路）
   └─ 依赖 T3；验收：状态机转移表测试 + Bot 会向玩家开火
T7 NavMesh + A* 寻路（Bot 全图移动/追玩家/占点）
   └─ 依赖 T6；验收：寻路单测 + Bot 从出生点到达据点
T8 手雷 + 环境破坏（pre-fractured + 影响碰撞与 walkable）
   └─ 依赖 T5, T7；验收：手雷炸碎掩体、Bot 重算路径
T9 HUD 全量 + 主菜单/暂停/结算界面
   └─ 依赖 T5；验收：Playwright 冒烟 + 人工 checklist
T10 性能调优 + 整局确定性回放回归 + playtest 打磨
   └─ 依赖 T8, T9；验收：60fps 预算达标 + 回归门禁通过
```

并行约束：T2/T3 可并行（T3 需 T2 的地图数据接口）；T4/T6 可并行；其余严格串行。建议执行顺序按 T1 → T2 → (T3, T6) → T4 → T5 → T7 → T8 → T9 → T10。

## 11. 假设与不确定项

| 项 | 假设 | 风险 |
|----|------|------|
| 地图形态 | 以盒体/平台为主，避开斜坡攀爬 | 中；如需斜坡则碰撞方案需扩展 |
| 渲染插值 | 首版跳过，接受低帧率下轻微抖动 | 低 |
| 弹道 | 首版 hitscan，无弹速/下坠 | 低；接口已预留 projectile |
| 3D 资源 | CC0 低模武器素材可得 | 中；兜底为纯程序化模型 |
| 浏览器目标 | 仅桌面 Chrome/Edge/Firefox 最新版 | 低 |
