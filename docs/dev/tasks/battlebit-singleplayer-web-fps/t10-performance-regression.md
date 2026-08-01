---
task_id: t10-performance-regression
title: performance-regression
depends_on: [t6-ai-state-machine, t8-grenade-destruction, t9-hud-menu]
acceptance:
  - "性能预算达标（§4.2）：draw calls < 500、三角形 < 300k、每帧逻辑耗时 < 4ms、60fps @ 1080p（主流中端设备）"
  - "降级策略实现（§4.2）：devicePixelRatio 上限 1.5；帧率低于阈值依次关闭 Bloom → 阴影 → 粒子密度减半"
  - "整局确定性回放回归：headless（mock renderer）同种子 + 同输入序列 ⇒ 两次运行状态哈希完全一致，作为 CI 回归门禁"
  - "PRD §8 六项验收逐条走查通过，产出走查记录"
  - "GC 压力：游戏循环热路径零分配（对象池 + 复用 Vector3/AABB），经代码审查 + 抽查验证"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx vitest run tests/regression/replay.test.ts"
  - "npm test -- run && npx vitest run src/core/ai/scheduler.test.ts src/core/entities/grenade.test.ts（性能相关用例）"
  - "npm run dev 人工走查（PRD §8 checklist 见正文）"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "确定性回放：固定种子 + 脚本化输入序列（移动/开火/扔雷）跑完整局，两次运行的状态哈希一致；改种子/改输入则哈希不同"
      test_paths: ["tests/regression/replay.test.ts"]
    - id: c2
      description: "热路径零分配：step 单帧运行中新增对象数受控（用分配计数桩或 code-review 断言复用 Vector3/AABB）"
      test_paths: ["tests/regression/allocation.test.ts"]
    - id: c3
      description: "逻辑耗时预算：全量 32 Bot + 玩家 + 手雷场景下，step(dt) 平均 < 4ms（粗测基准，非 CI 硬门禁）"
      test_paths: ["tests/regression/perf-budget.test.ts"]
    - id: c4
      description: "降级策略逻辑：帧率监控器在低帧率下按序触发降级开关（bloom→shadow→particles），恢复后不自动升级"
      test_paths: ["src/render/quality-controller.test.ts"]
---

# T10 性能调优 + 回归门禁 + 验收走查

## 范围

收尾任务：性能调优（draw call 合并、GC 治理、降级策略）、整局确定性回放回归（CI 门禁）、PRD §8 六项验收走查。本任务是质量闸门，不做新功能。

产出文件：

- `tests/regression/replay.test.ts` — 确定性回放回归（核心门禁）
- `tests/regression/allocation.test.ts`、`tests/regression/perf-budget.test.ts`
- `src/render/quality-controller.ts` — 降级策略（DPR 上限 + 帧率阈值降级）
- `docs/dev/checklists/prd-acceptance.md` — PRD §8 走查记录（走查结果与证据链接）

## 实现要点

### 1. 性能优化（§4.2 预算）

按优先级逐一核对并修复：

1. **draw calls**：静态地图盒体全部共享材质并尽可能 `merge`（world-builder 改一次）；32 个 Bot 胶囊体共享材质 + 色块 → 可合并为每帧一次 buffer 更新或 InstancedMesh；目标 < 500。
2. **三角形**：< 300k（低模盒体/胶囊体天然满足，走查确认即可）。
3. **每帧逻辑耗时 < 4ms**：重点看 T6 调度（决策 ≤ 6/帧）、A*（T7 已限频）、碰撞查询（spatial hash）。用 `perf-budget.test.ts` 粗测，超标则优化热点（优先：A* 堆 → 二叉堆；感知射线批量）。
4. **GC**：热路径（step、raycast、粒子）零分配——复查 T2 collision/raycast 是否复用传入的 `out` 对象；粒子/特效用对象池（§4.1）。
5. 后处理 ≤ 2ms：FXAA 已启用，Bloom 默认关闭（预算富余再开，作为降级链第一项）。

### 2. 降级策略（quality-controller.ts，§4.2）

- `window.devicePixelRatio` 上限 1.5（renderer 初始化强制）。
- 帧率监控：rolling 平均帧率 < 45fps 持续 2s → 按序关闭 Bloom → 阴影 → 粒子密度减半；每档降级间隔 ≥ 5s；帧率恢复 ≥ 55fps 10s 后可升回一档（防抖动）。
- 逻辑纯函数化，便于 c4 单测（注入帧率序列断言降级顺序）。

### 3. 确定性回放回归（§5 确定性 + §9 测试策略）

- `replay.test.ts` 实现"headless 整局"：
  - mock renderer（不渲染，只消费 snapshot）；
  - 固定种子 + 脚本化输入序列（录制一段 60s 的移动/开火/扔雷/切枪脚本）；
  - 跑两遍，对每帧 snapshot 做状态哈希（所有实体 pos/hp/ammo/据点进度/胜负 → FNV/xxhash 字符串），断言逐帧一致；
  - 变异用例：改种子 / 改一个输入 → 断言哈希分歧（证明测试有效，非恒真）。
- 作为 CI 门禁（接入 npm test），任何影响确定性的改动（随机源、浮点、时序）必须过此门禁。
- 测试时长约束：整局可缩短（降低 killLimit/地图 100m 裁剪？——**不裁剪**，保持真实路径；通过固定 seed 让测试稳定在可接受时长，超时 60s 则缩脚本，不缩逻辑）。

### 4. PRD §8 六项验收走查

走查表（结果 + 证据记录到 checklist 文档，人工逐条勾选）：

| # | 验收项 | 验证方式 |
|---|--------|----------|
| 1 | WASD + 鼠标视角、开火/换弹/切枪/扔雷/ADS | 人工 playtest + T4/T9 相关单测 |
| 2 | 3-4 据点可占领，占领全部或击杀达标获胜 | T5 单测 + 结算界面人工验证 |
| 3 | 24 敌 + 8 友在场，状态机行为正确 | T6 转移表单测 + 人工观察 |
| 4 | 部分掩体可被手雷/足够伤害击碎 | T8 单测 + 人工投雷验证（含"足够伤害"——步枪连续命中可破坏盒也触发破坏，T8 破坏条件需支持伤害阈值，若 T8 未做则本任务补：damage 命中 destructible 盒累计阈值触发 box-destroyed） |
| 5 | 死亡延迟重生，HUD 显示生命/护甲/弹药/击杀/据点进度 | T5 重生单测 + T9 HUD 人工验证 |
| 6 | 单人完整打完一局（含胜负结算） | replay 门禁 + 人工整局 + T9 结算界面 |

- 注意验收项 4 的"足够伤害"：若 T8 只实现手雷破坏，本任务补齐"步枪持续命中可破坏盒累计伤害破坏"（在 damage/hitscan 命中盒分支加累计值，量小，属走查暴露的缺口）。

## 验收标准

- tdd criteria c1-c4 全绿；`npm test -- run` 全量通过（含 replay 门禁）。
- 人工：`npm run dev` 中端设备（或 devtools CPU 限速模拟）≥ 45fps 常驻；走查表六项全部勾选通过并有证据链接。
- 产出 `docs/dev/checklists/prd-acceptance.md` 作为验收归档。

## 假设

- "主流中端设备"以本项目开发机 + devtools 降速模拟为准（无真机矩阵）。
- replay 门禁对运行时长有硬约束，脚本输入序列固定为 60s，不随功能演进自动增长（手动维护）。
