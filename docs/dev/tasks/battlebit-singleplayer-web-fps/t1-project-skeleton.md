---
task_id: t1-project-skeleton
title: 项目骨架 + GameCore 壳 + fixed timestep
depends_on: []
acceptance:
  - "npm run dev 启动无报错，页面渲染占位画面（Canvas 或占位文字）"
  - "fixed timestep 循环单测通过：注入模拟时钟，1 秒内恰好执行 60 次 tick（60Hz），渲染回调每帧调用一次"
  - "类型化事件总线单测通过：on/emit/off 注册触发解绑行为正确"
  - "GameCore 生命周期单测通过：start/stop 后可重复 start，stop 后不再 tick"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npm run dev"
  - "浏览器打开本地地址，确认页面无控制台报错"
tdd:
  mode: strict
  criteria:
    - id: skeleton-loop
      description: "fixed timestep 用累计器（accumulator）以固定 dt=1/60 驱动逻辑 tick，渲染回调每帧调用；模拟时钟下 1 秒恰好 60 次逻辑 tick"
      test_paths: ["src/**/*.test.ts"]
    - id: skeleton-events
      description: "事件总线支持类型化事件注册、触发、解绑，解绑后不再触发；emit 无监听者不抛错"
      test_paths: ["src/**/*.test.ts"]
    - id: skeleton-lifecycle
      description: "GameCore.start() 启动循环、stop() 停止且可重复 start；stop 后模拟时钟推进不再产生 tick"
      test_paths: ["src/**/*.test.ts"]
---

# T1 项目骨架 + GameCore 壳 + fixed timestep

## 范围

- Vite + React + TypeScript 工程初始化，安装 `three`、`@types/three`（PRD 技术栈：Node.js + Three.js + React）。
- 目录骨架：`src/game/`（逻辑层）、`src/ui/`（界面层）、`src/config/`（地图/武器配置）。
- `GameCore` 壳：生命周期 `start/stop`，持有 fixed timestep 主循环（逻辑 60Hz tick + 渲染每帧）。
- 类型化事件总线 `src/game/events.ts`：供后续任务跨模块解耦通信（击杀/伤害/占点事件）。

## 实现要点（对应技术方案 §10 T1、§5 游戏循环）

- 主循环采用固定时间步长 + 累积器模式：`update(realDt)` 内 `accumulator += realDt`，`while (accumulator >= STEP) { tick(STEP); accumulator -= STEP; }`，`STEP = 1/60`。逻辑推进与渲染帧率解耦（PRD §2 射击手感依赖稳定 tick）。
- 事件总线是唯一被显式要求的地基抽象（T4 武器击杀 → T5 计分 / T6 AI 需要跨模块通信，纯函数调用会造成强耦合）；实现为最简 typed emitter，不做中间件/优先级等扩展。
- 渲染层暂时只挂一个空 Canvas 占位，由 T3 替换为 Three.js 渲染器——本任务**不做**任何场景渲染。
- 配置目录仅建空壳结构，具体地图/武器配置数据由 T2/T4 填充（YAGNI：不预填占位数据）。

## 验收标准

1. `npm run dev` 无报错，页面有占位画面。
2. `npm test -- run` 全部通过，覆盖 fixed timestep、事件总线、GameCore 生命周期三个判定标准。
3. GameCore 可 start/stop/restart，无泄漏重复 tick。
