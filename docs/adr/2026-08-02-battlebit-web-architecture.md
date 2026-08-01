# ADR-1：React + Three.js 协同架构

- 状态：Accepted
- 日期：2026-08-02
- 关联：PRD §1（技术栈 Node + Three.js + React）

## 背景

PRD 指定 Web 前端技术栈为 Three.js + React。需确定两者如何分工：谁持有游戏状态、谁驱动渲染、React 的组件树与 60fps 游戏循环如何共存。备选方案包括：R3F（react-three-fiber）声明式 3D、单 Three.js 不用 React、以及"React 只做 UI 壳 + Three.js 只做渲染 + 纯 TS 逻辑层"。

## 决策

采用**三层分离架构**：

1. **GameCore**：纯 TypeScript 游戏逻辑层（世界状态、战斗、AI、据点、规则、碰撞），**不依赖 React 与 Three.js**，以 `step(dt)` 固定步进驱动。
2. **ThreeRenderer**：只读 GameCore 快照进行渲染，不持有游戏逻辑。
3. **React**：只做 UI 壳（HUD/菜单/结算），通过**快照订阅 + 命令式 API** 与引擎通信，游戏状态永不进入 React 状态树。

**否决 React Three Fiber（R3F）。**

## 否决 R3F 的理由

1. **渲染周期冲突**：R3F 将 3D 场景树纳入 React reconcile 生命周期。React 的调度（concurrent、Suspense、批量更新）面向低频 UI 状态设计，与"每帧 60 次、确定性、帧率无关"的游戏循环诉求冲突。高频实体状态一旦进 reconcile 路径，会引入不可控的更新时机与 GC 压力。
2. **确定性被破坏**：本方案要求同种子同输入 ⇒ 同状态序列（用于 headless 回放测试）。React 的异步渲染调度使"step 与场景树更新"的时序不可控，破坏可回放性。
3. **可测试性**：GameCore 需要无 DOM/GL 依赖才能在 Vitest 中裸跑。R3F 把场景树与 React 生命周期耦合，等价于把渲染依赖注入游戏逻辑。
4. **收益为零**：R3F 的价值在声明式组织复杂实体树与便捷的组件化 3D；本项目实体规模小（32 个角色 + 静态世界 + 程序化地图），声明式收益远小于其引入的桥接复杂度。
5. **团队认知成本**：R3F 的并发渲染细节（`useFrame` 时序、drei 生态）对"快 TTK 手感调优"无直接帮助。

## 后果

- **收益**：游戏循环与 UI 渲染完全解耦；HUD 可按事件 + 节流降频更新，不与渲染帧率绑定；GameCore 可 headless 测试与确定性回放；React 组件树保持简单（无每帧重渲染）。
- **代价**：需要手写少量桥接代码——快照提取、事件订阅（`useSyncExternalStore`）、命令 API 封装；高频值（血量）与低频事件（击杀播报）需在 HUD 层分离处理。
- **限制**：React 生态的 3D 组件（drei 的 OrbitControls 等）不可用；相机/输入需手写（本项目 FPS 相机本就需手写，无损失）。

## 备选方案

| 方案 | 结论 | 原因 |
|------|------|------|
| R3F 承载全部 3D | 否决 | 见上文四条理由 |
| 纯 Three.js、不用 React | 否决 | PRD 明确 React；HUD/菜单用 React 收益明确 |
| 单 React 内嵌 Three（无逻辑层） | 否决 | 游戏逻辑与渲染耦合，无法 headless 测试 |

## 备注

若未来引入复杂编辑器工具（3D 场景编辑等声明式需求），可局部引入 R3F，不影响本 ADR 的三层边界。
