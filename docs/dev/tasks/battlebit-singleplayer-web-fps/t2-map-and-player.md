---
task_id: t2-map-and-player
title: map-and-player
depends_on: [t1-project-skeleton]
acceptance:
  - "config/world.ts 声明 400m×400m 地图布局（地面 + 静态盒体列表 + 据点坐标 + 出生点），纯数据、可单测"
  - "core/physics/spatial-hash.ts 从布局构建 cell=2m 静态几何哈希，查询正确"
  - "core/physics/collision.ts 提供胶囊体（高 1.7m、半径 0.35m）逐轴 swept AABB 碰撞，斜向撞墙滑动、高速不穿墙"
  - "core/physics/raycast.ts 提供射线 vs 静态盒命中（子弹/视线共用），配合空间哈希平均 < 8 次盒测试"
  - "core/entities/player.ts 支持 WASD 输入命令 + 逐轴碰撞移动，headless 可测"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx vitest run src/core/physics/collision.test.ts"
  - "npx vitest run src/core/physics/spatial-hash.test.ts"
  - "npx vitest run src/core/physics/raycast.test.ts"
  - "npx vitest run src/core/entities/player.test.ts"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "斜向撞墙时速度分解到剩余分量，角色沿墙滑动而非卡死"
      test_paths: ["src/core/physics/collision.test.ts"]
    - id: c2
      description: "高速移动（单步位移 > 盒体尺寸）不穿墙，逐轴 swept 回退生效"
      test_paths: ["src/core/physics/collision.test.ts"]
    - id: c3
      description: "空间哈希查询返回所有相交 cell 的候选盒，与线性扫描结果一致"
      test_paths: ["src/core/physics/spatial-hash.test.ts"]
    - id: c4
      description: "射线命中最近的静态盒并返回 t/法向；对 400m 地图随机采样 1000 条射线，平均盒测试 < 8 次"
      test_paths: ["src/core/physics/raycast.test.ts"]
---

# T2 地图构建 + 玩家移动/碰撞

## 范围

本任务交付地图的**碰撞侧数据**与**玩家移动**，全部在 `core/` 内纯 TS 实现（禁止 import three/react）。渲染可视化在 T3，本任务不产生任何 GL 依赖。

产出文件（对齐技术方案 §3 目录）：

- `src/config/world.ts` — 地图布局纯数据（单一数据源，T3 world-builder 与 T7 navmesh 复用）
- `src/core/physics/collision.ts` — 胶囊体 vs AABB、逐轴 swept（技术方案 §6.1）
- `src/core/physics/spatial-hash.ts` — 静态几何空间分区（§6.2）
- `src/core/physics/raycast.ts` — 射线 vs 静态盒（§6.2，子弹/视线共用）
- `src/core/entities/player.ts` — 玩家状态、输入命令、移动步进

## 实现要点

### 1. 地图布局数据（config/world.ts）

```ts
interface StaticBox {
  id: string;
  aabb: AABB;              // min/max，y 轴含高度
  destructible: boolean;   // T8 可破坏，首版置 false 占位
}
interface WorldLayout {
  size: number;            // 400（米）
  ground: AABB;            // y=0 覆盖全图的地面盒
  boxes: StaticBox[];      // 掩体/建筑/台阶，盒体为主
  controlPoints: Vec3[];   // 3-4 个据点坐标（T5 消费）
  spawnPoints: { team: 'blue' | 'red'; pos: Vec3 }[];  // 出生点（T5/T6 消费）
}
```

- 地图约束（§6 设计规避）：**只做台阶/平台/盒体，无斜坡**；所有静态几何均可用 AABB 表达。
- 布局用手写常量（程序化规则生成留 T3 可视化阶段），KISS：首版 20-40 个盒体即可覆盖测试与原型需求。
- 模块内导出 `WORLD_LAYOUT` 单例；`AABB`/`Vec3` 用 `core/engine/math.ts` 的最小结构体（T1 骨架提供，如缺失在本任务补 `Vec3`/`AABB` 纯函数：含 intersectRay 等，无对象分配）。

### 2. 空间哈希（spatial-hash.ts）

- cell = 2m，400m 地图 → 200×200 grid。
- `build(layout)` → 把每个盒体登记进覆盖的所有 cell；`query(aabb)` / `queryRay(ray)` 返回候选盒 id 列表（去重）。
- 提供 `removeBox(id)`（T8 破坏掩体时调用）与 `addBox(box)`，保持数据可变。

### 3. 胶囊体碰撞（collision.ts）

- 胶囊体参数固定：高 1.7m、半径 0.35m（§6.1），近似为 AABB 扫掠（x/z 方向半径 0.35，y 方向整体高度）。
- `moveCapsule(world, start, vel, dt, radius, height) → Vec3`：
  1. 按 X→Z→Y 逐轴分离（§6.1）；
  2. 每轴先做 swept AABB（该轴位移 + 其余轴静态扩张），检测与静态盒重叠则回退到接触面并清零该轴速度分量；
  3. 斜向撞墙时剩余速度分解到未阻挡轴 → 自然滑动；
  4. 不与动态实体（Bot/玩家互撞）交互，首版仅静态阻挡。
- 高速隧道防护：swept 测试天然覆盖单步位移大于盒体尺寸的情况（验收 c2）。
- 确定性：全部离散整数级浮点运算，无随机。

### 4. 射线（raycast.ts）

- `raycast(world, origin, dir, maxDist) → { hit: boolean; t: number; boxId?: string }`，对空间哈希候选盒做 slab 相交，取最近 t。
- 无命中返回 `hit: false`。命中盒法向供后续子弹特效（T4）/ 感知（T6）使用。

### 5. 玩家移动（player.ts）

- `Player` 状态：`pos`、`velocity`、`hp: 100`、`armor: 100`（数值占位，T4 接入伤害）、`input: { forward: -1|0|1; strafe: -1|0|1 }`、`yaw/pitch`。
- `applyInput(cmd)`：T3 键盘桥写入；`step(dt, world)`：由输入方向 + 相机朝向计算期望速度（基础移速常量 4.0 m/s，T4 接入武器移速倍率），调 `moveCapsule`。
- 不与 UI/渲染耦合：headless 可直接驱动 `applyInput` + `step` 断言位置。

## 验收标准

- 验收 c1-c4 对应 tdd criteria 全绿（Vitest）。
- 确定性：同输入序列 ⇒ 同位置序列（可在测试中连跑两遍比对）。
- 本任务不要求可见画面；浏览器验证延后到 T3。

## 假设

- 基础移速 4.0 m/s（技术方案未定值，T4 通过 moveSpeedMultiplier 再校准）。
- 玩家与 Bot 互相不碰撞（首版），仅与静态盒碰撞。
