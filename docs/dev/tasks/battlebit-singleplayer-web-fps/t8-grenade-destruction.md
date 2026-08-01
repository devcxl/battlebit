---
task_id: t8-grenade-destruction
title: grenade-destruction
depends_on: [t2-map-and-player, t4-weapon-system]
acceptance:
  - "core/entities/grenade.ts 实现手雷弹道：重力积分 + 地表反弹（阻尼 0.4）+ 静态盒反弹 + 3s 延时爆炸"
  - "爆炸对范围内角色结算伤害（随距离衰减，走 damage 流程）；对可破坏掩体触发破坏"
  - "破坏流程：从 spatial-hash 移除盒体 + 广播 box-destroyed 事件 → navmesh setCellWalkable 同步（T7 接口）"
  - "render/destructible.ts 实现 pre-fractured 切换：完整网格 → 碎块集合 + 0.5s 淡出（§4.1）"
  - "可破坏掩体在 config/world.ts 中标记（destructible: true）并预置碎块定义"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx vitest run src/core/entities/grenade.test.ts"
  - "npx vitest run src/core/physics/spatial-hash.test.ts"
  - "npm run dev 人工 checklist（本任务底部）"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "手雷弹道：投出后按重力下落、撞地反弹速度衰减为 0.4 倍、撞盒反弹、3s（±固定容差）后爆炸"
      test_paths: ["src/core/entities/grenade.test.ts"]
    - id: c2
      description: "爆炸结算：半径内角色伤害随距离衰减（中心全额、边缘最小），半径外无伤；可破坏盒被标记为已破坏"
      test_paths: ["src/core/entities/grenade.test.ts"]
    - id: c3
      description: "破坏同步：破坏后 spatial-hash 查询不再返回该盒；box-destroyed 事件携带盒 id；navmesh walkable 对应 cell 被置为不可走"
      test_paths: ["src/core/physics/spatial-hash.test.ts", "src/core/ai/navmesh.test.ts"]
    - id: c4
      description: "不可破坏盒不受爆炸影响（spatial-hash 与 walkable 均保持）"
      test_paths: ["src/core/entities/grenade.test.ts"]
---

# T8 手雷 + 环境破坏

## 范围

手雷弹道/爆炸 + pre-fractured 可破坏掩体 + 破坏后的碰撞哈希与 walkable 同步。手雷是玩家投掷命令（`GameApi.throwGrenade`），爆炸伤害复用 T4 damage。

产出文件（§3 目录）：

- `src/core/entities/grenade.ts` — 手雷弹道/爆炸/破坏判定
- `src/render/destructible.ts` — pre-fractured 切换渲染
- 修改：`src/config/world.ts`（`StaticBox.destructible` 置位 + 碎块声明）、`core/physics/spatial-hash.ts`（已有 removeBox，确认即可）

## 实现要点

### 1. 手雷弹道（grenade.ts，§6.3）

- `Grenade { pos, vel, fuseTimer }`；`step(dt)`：
  1. 重力积分（g ≈ 9.8 m/s²）；
  2. 与地面（y=0）相交 → 反弹 `vel.y *= -0.4`，水平分量乘滚动摩擦系数（≈0.8），速度过小则静止；
  3. 与静态盒相交 → 沿法向反转对应分量（简化为反弹分量取负 × 0.4）；
  4. `fuseTimer -= dt`，≤ 0 → 爆炸。
- 爆炸：半径 6m（初值，T10 可调）；范围内角色按 `damage.applyDamage(target, dmg, { falloff })`（中心 100、边缘 30，线性衰减）；范围内 `destructible: true` 的盒体触发破坏。
- 投掷动作：`GameApi.throwGrenade(dir, power)`，从玩家位置按 25 m/s 初速（含上抛角 15°）投出；冷却 2s 防连发刷屏。

### 2. 破坏流程（核心同步链）

1. 爆炸命中可破坏盒 → `spatialHash.removeBox(box.id)`（射线/移动立刻不再被挡）；
2. EventBus 广播 `box-destroyed { boxId }`（T7 navmesh 侧已订阅 → 对盒覆盖的 cell 调 `setCellWalkable(x, z, true)`，T6 Bot 下个决策周期自动重算路径）；
3. renderer 监听事件 → 切换碎块并淡出（与 core 状态无耦合，只响应事件）。

- 破坏是**单向不可逆**（首版无重建）；同一盒多次命中幂等（已破坏标记过滤）。

### 3. pre-fractured 渲染（destructible.ts，§4.1）

- 每个可破坏盒预置 `fractures: AABB[]`（碎块 = 原盒切 4-8 个小盒的几何，config 声明，几何数据由 world-builder 生成）。
- 破坏触发：完整网格隐藏 → 碎块网格显示 → 0.5s 内透明度淡出 → 移除。
- 不引入物理破碎（§4.1 明确非实时破碎）；粒子等特效 T9 完善，本任务可先用色块替换表示。

### 4. 配置（config/world.ts）

- 地图中选 4-6 个掩体标记 `destructible: true` 并声明碎块划分；其余保持不可破坏。
- `WorldLayout` 的 StaticBox 增加 `destructible` 与 `fractures` 字段（并入，KISS）。

## 验收标准

- tdd criteria c1-c4 全绿（c3 中对 navmesh 的断言用 T7 已暴露的 `setCellWalkable`/walkable 查询接口；若 T7 未合入主线，本任务用测试桩验证事件契约）。
- 人工 checklist：
  1. G 键扔雷，看到抛物线 + 反弹 + 延时爆炸；
  2. 炸可破坏掩体 → 掩体碎块淡出消失；
  3. 炸后角色可穿过原掩体位置（碰撞哈希已更新）；
  4. 不可破坏盒（混凝土箱）不消失。

## 假设

- 手雷只对"投掷瞬间在范围结算"，不做飞行中持续伤害（KISS）。
- 破坏导致的 walkable 更新即时生效（Bot 重算在 T6 调度下一决策周期自然发生，无需主动通知）。
