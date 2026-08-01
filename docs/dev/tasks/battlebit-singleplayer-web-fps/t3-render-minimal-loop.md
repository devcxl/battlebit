---
task_id: t3-render-minimal-loop
title: render-minimal-loop
depends_on: [t2-map-and-player]
acceptance:
  - "boot/main.ts 装配 GameCore + renderer + 输入桥，fixed timestep 60Hz + rAF 循环（§5）"
  - "render/world-builder.ts 从 config/world.ts 生成 400m 地图可见网格（Box/Cylinder），与碰撞数据同源"
  - "render/camera.ts 提供 FPS 相机（yaw/pitch + PointerLock），每帧从快照同步玩家位置"
  - "浏览器内可见地图且 WASD + 鼠标视角可移动（人工 checklist）"
  - "render 层只读 GameCore 快照，不持有可变游戏状态（§2 单向依赖）"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npm run dev 后人工 playtest checklist（本任务底部）"
  - "npx vitest run src/boot/main.test.ts（若有）"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "fixed timestep 累加器：30/60/120fps 输入下产生相同数量的 step，且 dt 恒为 1/60"
      test_paths: ["src/core/engine/clock.test.ts"]
    - id: c2
      description: "world-builder 生成的网格 AABB 集合与 config/world.ts 布局一致（同源校验）"
      test_paths: ["src/render/world-builder.test.ts"]
    - id: c3
      description: "camera 从快照同步位置与视角：快照更新后相机参数随之更新，且不回写"
      test_paths: ["src/render/camera.test.ts"]
---

# T3 渲染最小闭环

## 范围

打通"逻辑 → 渲染"最小链路：Three.js 渲染器 + 程序化地图可视化 + FPS 相机 + 输入桥接。本任务之后，浏览器内可以看见地图并用 WASD 走动。

产出文件（§3 目录）：

- `src/boot/main.ts` — 装配 core + renderer + 输入，启动 rAF
- `src/render/renderer.ts` — Three 场景、渲染钩子、FXAA
- `src/render/world-builder.ts` — 程序化地图（消费 config/world.ts）
- `src/render/camera.ts` — FPS 相机（含 PointerLock）
- `src/render/entity-visual.ts` — 玩家胶囊体 + 色块可见物（BattleBit 视觉风格）
- `src/ui/input-bridge.ts` — 键盘 WASD + 鼠标视角 → `GameApi`（只依赖 core 公开 API）

## 实现要点

### 1. 渲染器（renderer.ts）

- 只做"读快照 → 画"：`render(snapshot)` 内同步可视实体位置，**不持有游戏逻辑**（§2 三层架构）。
- 场景构成（§4.1）：地图网格 + 玩家胶囊体 + 单方向光（无实时阴影或仅 1024 单级阴影贴图，取无阴影最简）。FXAA 后处理。
- rAF 循环（§5）：`accumulator += min(delta, 0.25)`，`while` 消费 step，模拟与渲染解耦。相机渲染插值首版跳过（§11 假设）。

### 2. world-builder（world-builder.ts）

- 消费 `config/world.ts` 的 `WORLD_LAYOUT`：地面大平面（Box）+ 每个 StaticBox → 对应 Box 网格，共享材质（为 T10 draw call 预算打底）。
- 盒体 id 写入 `mesh.userData`，供后续命中特效/破坏切换（T4/T8）定位。
- 网格几何与碰撞盒**同源**（同一布局数据），杜绝"看得见撞不到"。

### 3. FPS 相机（camera.ts）

- 从快照读玩家 `pos/yaw/pitch` 定位；`renderer.domElement.requestPointerLock()` 绑定鼠标移动 → `GameApi.look(yawDelta, pitchDelta)`（写入 player 视角，core 侧更新，渲染只读回）。
- 提供 `setFov(fov)` 接口（T4 ADS 视场变化用）。

### 4. 输入桥（input-bridge.ts）

- keydown/keyup → `GameApi.move({ forward, strafe })`；mousemove → `GameApi.look`；P/Esc 暂停键事件先接好（行为 T9 完成）。

### 5. 引擎装配（boot/main.ts）

- 创建 `GameEngine`（T1 聚合根）→ `GameEngineProvider` 等价逻辑（T9 再迁入 React context）→ 启动 rAF 循环 → `startMatch(seed)`（T5 完整实现，本任务先用最小初始化）。

## 验收标准

- tdd criteria c1-c3 全绿。
- 人工 playtest checklist：
  1. 打开 `npm run dev`，页面出现 400m 地图且可见盒体布局；
  2. WASD 可移动，撞盒体被阻挡且可沿墙滑动；
  3. 鼠标拖拽视角可环视，点击页面后 PointerLock 生效；
  4. 玩家胶囊体（色块人）可见并跟随移动；
  5. 帧率稳定（此阶段负载极低，60fps 应无压力）。

## 假设

- Three.js 已由 T1 引入（package.json）；渲染器不做阴影首版（§4.1 允许）。
- 玩家视角 yaw/pitch 存于 core player 状态（T2 已占位），相机仅读取。
