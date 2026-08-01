---
task_id: t6-ai-state-machine
title: ai-state-machine
depends_on: [t4-weapon-system, t7-navmesh-pathfinding]
acceptance:
  - "core/ai/fsm.ts 提供最小状态机基座（状态注册 + 转移守卫 + enter/update/exit）"
  - "5 个状态实现 patrol/seek/combat/capture/respawn，转移图对齐技术方案 §7.1"
  - "core/ai/perception.ts：距离 60m → 视野锥 ±60° → 视线遮挡，三关全过才算感知到（无全图透视）"
  - "core/ai/scheduler.ts 决策轮转：每帧最多 6 个 Bot 完整决策，其余沿路径插值移动（§7.4）"
  - "GameCore 生成 24 敌 + 8 友 Bot；队友裁剪为 patrol/capture 且不开火"
  - "Bot 用 T4 武器系统向玩家开火，伤害走 damage 流程"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx vitest run src/core/ai/fsm.test.ts"
  - "npx vitest run src/core/ai/states/behavior.test.ts"
  - "npx vitest run src/core/ai/perception.test.ts"
  - "npx vitest run src/core/ai/scheduler.test.ts"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "状态机转移表：PATROL→SEEK（感知到玩家）、SEEK→COMBAT、COMBAT→PATROL（丢失目标）、任意状态→RESPAWN（死亡）"
      test_paths: ["src/core/ai/fsm.test.ts", "src/core/ai/states/behavior.test.ts"]
    - id: c2
      description: "感知否定用例：背对玩家（视锥外）不可见；隔墙/隔盒体不可见；超 60m 不可见"
      test_paths: ["src/core/ai/perception.test.ts"]
    - id: c3
      description: "调度器：32 Bot 每帧最多 6 次完整决策；行动层所有 Bot 沿路径移动；决策频率 5-10Hz 内"
      test_paths: ["src/core/ai/scheduler.test.ts"]
    - id: c4
      description: "Bot 开火闭环：COMBAT 状态按武器配置向玩家方向 hitscan，命中伤害生效，玩家死亡后 Bot 转 RESPAWN"
      test_paths: ["src/core/ai/states/combat.test.ts", "src/core/entities/bot.test.ts"]
---

# T6 AI 状态机 + 感知 + 调度

## 范围

完整 Bot 系统：状态机（patrol/seek/combat/capture/respawn）、感知（视锥 + 视线遮挡）、24 敌 8 友生成、决策调度器。依赖 T7 的 `navmesh.pathTo()` 做移动（本任务不实现寻路本身）。

产出文件（§3 目录）：

- `src/core/ai/fsm.ts` — 状态机基座
- `src/core/ai/states/{patrol,seek,combat,capture,respawn}.ts`
- `src/core/ai/perception.ts` — 距离/视锥/视线（复用 T2 raycast）
- `src/core/ai/scheduler.ts` — 轮转调度
- `src/core/entities/bot.ts` — Bot 聚合（持有 fsm + 感知 + 武器引用）

## 实现要点

### 1. 状态机基座（fsm.ts）

- 最小实现：`createStateMachine(defs)`，defs 含状态名 → `{ enter(ctx), update(ctx, dt), exit(ctx), canExitTo: string[] }`。
- 转移由 `transition(name)` 触发 + `canExitTo` 守卫；死亡事件强制转移 `RESPAWN`（守卫覆盖所有状态）。
- 不做事件队列/层级状态机（YAGNI）。

### 2. 五个状态（states/）

转移图（§7.1）：

- **PATROL**：从 navmesh 取随机可达点（种子化随机），5-8s 换点；感知到玩家 → SEEK。
- **SEEK**：导航到最近射击位/与玩家保持 30-50m 交战距离；进入射程且视线通畅 → COMBAT；丢失目标超过 3s → PATROL。
- **COMBAT**：停止或小步横移，按武器 fireRate 向玩家方向 `fireShot`（散布用 Bot 自己的随机流）；被击中 20% 概率闪避移动（横移 1s）；玩家死亡/丢失 → PATROL；感知到更近的敌方单位照常交战。
- **CAPTURE**：空闲且未感知玩家时，寻路到最近未满/未占据点并驻留（调用 T5 control-point 的 unit 判定——Bot 作为 unit 传入）。
- **RESPAWN**：死亡入队（T5 重生队列负责计时），复活后重置为 PATROL 并清空感知缓存。
- **队友 Bot**：同一基座，状态裁剪为 PATROL/CAPTURE，`fsm.canExitTo` 排除 combat/seek，不开火（§7.1）。

### 3. 感知（perception.ts）

`canSee(ctx) → boolean`，每决策周期执行：

1. 距离 < 60m（索敌距离，§7.2）；
2. 玩家在 ±60° 视野锥内（Bot 朝向 vs 玩家方向点积）；
3. `raycast(origin, dir, 60m)` 最近命中必须是玩家（而非掩体盒）——视线遮挡用 T2 raycast。

感知结果缓存到 Bot 状态，下一次完整决策前不重算（配合调度器频率）。

### 4. 调度（scheduler.ts，§7.4）

- `tick(bots, dt)`：`decisionIndex` 轮转，每帧为 `bots[decisionIndex .. decisionIndex+5]`（6 个）执行完整决策（感知 + FSM update + 寻路），其余 Bot 只沿当前路径移动（插值，廉价数学）。
- 目标点与路径**在决策时计算一次**，行动层只做 `moveAlongPath`。
- 32 Bot 全量行动 + 6 个决策的预算必须满足 §4.2 "每帧逻辑耗时 < 4ms"（T10 量化验证）。

### 5. Bot 实体（bot.ts）

- `Bot { id, team, pos, hp/armor, fsm, weaponId, rng, path }`；武器直接用 `config/weapons.ts` 的步枪参数（全员同配，KISS），开火复用 T4 hitscan + damage。
- `game.ts` 在 `startMatch(seed)` 生成：24 红方（出生点/据点为 PATROL 起点）+ 8 蓝方（队友，PATROL/CAPTURE）。
- 确定性与种子流：每个 Bot 独立 `createSeededRng(seed ^ index)`。

## 验收标准

- tdd criteria c1-c4 全绿。
- 人工观察（可选，T9 HUD 完成后更好）：Bot 会巡逻、发现玩家后接近并开火、玩家死亡后 Bot 停止并回巡逻、Bot 会去占点。

## 假设

- Bot 全员步枪（不切枪/不换弹调度简化：打空进入短换弹，复用 T4 状态机）。
- 队友 Bot 不参与 combat（§7.1 裁剪）；胜负判定仍按 T5 规则（红队 Bot 也算敌方单位）。
