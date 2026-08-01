---
task_id: t5-capture-scoring-match
title: capture-scoring-match
depends_on: [t2-map-and-player, t4-weapon-system]
acceptance:
  - "core/capture/control-point.ts 实现通用单位（unit）范围判定占领：范围内人数增减进度，双方在场争夺抵消"
  - "core/rules/match.ts 实现胜负判定（占领全部据点 或 击杀数达标）、计分、死亡延迟重生、击杀归属统计"
  - "headless 可完整打完一局：玩家+测试 Bot 占点/击杀 → 触发胜负 → 结算状态可读取"
  - "重生：死亡后 3s 延迟，在出生点/未占用据点随机复活"
  - "据点进度/胜负/击杀事件通过 EventBus 广播（T9 HUD 消费）"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx vitest run src/core/capture/control-point.test.ts"
  - "npx vitest run src/core/rules/match.test.ts"
  - "npx vitest run src/core/engine/game.test.ts"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "据点占领：单方 1 单位驻留 5s 进度从 0→100；进度全满即归属该方；敌方进入后进度冻结/抵消"
      test_paths: ["src/core/capture/control-point.test.ts"]
    - id: c2
      description: "胜负判定：占领全部据点立即获胜；击杀数达阈值（如 25）立即获胜；结算状态含胜负方与统计"
      test_paths: ["src/core/rules/match.test.ts"]
    - id: c3
      description: "死亡延迟重生：死亡入队 → 3s 后重生到出生点/空闲据点，状态重置（alive=true、hp/armor 回满）"
      test_paths: ["src/core/rules/match.test.ts"]
    - id: c4
      description: "整局冒烟：固定种子 + 脚本化输入跑完整局，可到达胜负结算，无异常（确定性回放的最小雏形）"
      test_paths: ["src/core/engine/game.test.ts"]
---

# T5 据点占领 + 计分/胜负/重生

## 范围

对局规则层：据点占领（通用 unit 判定，玩家与 Bot 均适用）、计分/胜负、死亡延迟重生、击杀统计。本任务后 headless 可完整打完一局并读取结算。

产出文件（§3 目录）：

- `src/core/capture/control-point.ts` — 据点实体与占领逻辑
- `src/core/rules/match.ts` — 计分/胜负/重生队列/击杀归属

## 实现要点

### 1. 据点占领（control-point.ts）

- `ControlPoint { id, pos, radius, owner: 'blue'|'red'|null, progress: 0-100 }`，坐标来自 `config/world.ts` 的 `controlPoints`（3-4 个）。
- **通用 unit 判定**：定义最小实体接口 `UnitLike { team; pos; alive }`（Player 与 T6 Bot 都满足），`update(units, dt)`：
  - 范围内按队计数（圆形半径判定，复用 T2 数学）；
  - 单方在场 → 进度向该方推进（速率：1 单位 ≈ 20/s，多单位不加速，简化）；
  - 双方在场 → 进度冻结（争夺，不做抵消衰减，KISS）；
  - 进度 100 → `owner` 切换为推进方，广播 `point-captured` 事件。
- 无单位在范围内 → 进度保持（不回退，首版简化；是否回退留 T10 打磨）。

### 2. 对局规则（match.ts）

- `MatchState { killLimit: 25, blueScore, redScore, winner: null|'blue'|'red', respawnQueue: { entityId, readyAt }[], kills: Map<entityId, number> }`。
- `step(dt)`：
  1. 消费 `entity-died` 事件 → 击杀归属（记录击杀者）→ 入重生队列（readyAt = now + 3s）；
  2. 到期重生：复活到出生点（按队）或未占用据点（随机，种子化）；
  3. 胜负判定（§2 胜利条件）：任一队占领全部据点 → 立即获胜；击杀数 ≥ killLimit → 该队获胜；
  4. 广播 `match-ended` 事件（含 winner 与统计，T9 结算界面消费）。
- 玩家死亡与 Bot 死亡统一走队列；T6 接入 24 敌 8 友后即成为真实战场。

### 3. 事件总线

- T1 骨架提供 EventBus，若缺失则在 `core/engine/game.ts` 内补最小 `on/emit`（typed events：`entity-died`、`point-captured`、`match-ended`、`kill-log`）。
- 事件不承载快照外的新状态变更，HUD 数据仍以 `getSnapshot()` 为准（§2.1）。

### 4. GameCore 聚合

- `game.ts` 扩展：持有 `match` 与 `controlPoints`，`step(dt)` 依次驱动 player → control points → match。`startMatch(seed)` 重置全部状态（T9 重开按钮复用）。

## 验收标准

- tdd criteria c1-c4 全绿。
- c4 的整局冒烟即"headless 打完一局"验收：用测试桩单位模拟占领与击杀，必须能触达胜负并断言结算字段。

## 假设

- killLimit = 25（技术方案未定具体值，PRD 只要求"击杀数达标"；T10 可校准）。
- 多单位驻点不加速占领（首版简化）；无单位时进度不回退。
