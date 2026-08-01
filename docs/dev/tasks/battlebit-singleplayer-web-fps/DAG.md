# DAG — battlebit-singleplayer-web-fps

> 任务依赖图与拆解总览。Flow Record: GitHub Issue #2
> 拆解依据：PRD `docs/prd/battlebit-singleplayer.md` + 技术方案 `docs/dev/specs/battlebit-singleplayer-web-fps.md` §10。

## Mermaid 依赖图

```mermaid
flowchart TD
    T1[t1-project-skeleton<br/>项目骨架 + GameCore 壳 + fixed timestep]
    T2[t2-map-and-player<br/>地图构建 + 玩家移动/碰撞]
    T3[t3-render-minimal-loop<br/>渲染最小闭环]
    T4[t4-weapon-system<br/>武器系统]
    T7[t7-navmesh-pathfinding<br/>NavMesh + A* 寻路]
    T5[t5-capture-scoring-match<br/>据点占领 + 计分/胜负/重生]
    T8[t8-grenade-destruction<br/>手雷 + 环境破坏]
    T6[t6-ai-state-machine<br/>AI 状态机 + 感知]
    T9[t9-hud-menu<br/>HUD + 菜单/结算]
    T10[t10-performance-regression<br/>性能调优 + 回归]

    T1 --> T2
    T2 --> T3
    T2 --> T7
    T3 --> T4
    T2 --> T4
    T4 --> T5
    T4 --> T8
    T2 --> T8
    T4 --> T6
    T7 --> T6
    T4 --> T9
    T5 --> T9
    T6 --> T10
    T8 --> T10
    T9 --> T10
```

## 关键依赖说明

- **T4 依赖 T2 + T3**：开火射线命中需要地图碰撞数据（T2），验证射击手感需要可见渲染（T3）。
- **T6 依赖 T4 + T7（不含 T5）**：AI 交战复用 T4 武器接口；移动复用 T7 寻路接口。据点占领判定由 T5 做成"任意单位进入范围"的通用逻辑（接口约定：占点范围检测接收通用 unit 而非仅玩家），T6 完成后 Bot 自动参与占点。
- **T10 聚合所有功能分支**：性能调优与回归需要全部功能合入后执行。

## 任务总览

| task_id | 标题 | 依赖 | 验收要点（摘要） |
|---------|------|------|------------------|
| t1-project-skeleton | 项目骨架 + GameCore 壳 + fixed timestep | — | dev 启动无报错；fixed timestep 60Hz 单测；事件总线单测 |
| t2-map-and-player | 地图构建 + 玩家移动/碰撞 | t1-project-skeleton | 地图 400×400 + 3-4 据点配置；碰撞不穿透；WASD 输入映射单测 |
| t3-render-minimal-loop | 渲染最小闭环 | t2-map-and-player | 场景构建函数单测；浏览器可见地图 + 相机跟随移动 |
| t4-weapon-system | 武器系统 | t2-map-and-player, t3-render-minimal-loop | 3 武器射/换弹/切枪/ADS 单测；伤害→死亡事件 |
| t7-navmesh-pathfinding | NavMesh + A* 寻路 | t2-map-and-player | A* 绕障/最短/无路径单测；NavMesh 节点不穿障 |
| t5-capture-scoring-match | 据点占领 + 计分/胜负/重生 | t2-map-and-player, t4-weapon-system | 占领进度/归属切换单测；胜负判定；死亡延迟重生 |
| t8-grenade-destruction | 手雷 + 环境破坏 | t2-map-and-player, t4-weapon-system | 手雷轨迹/爆炸伤害单测；可破坏墙击碎移除 |
| t6-ai-state-machine | AI 状态机 + 感知 | t4-weapon-system, t7-navmesh-pathfinding | 感知（视野锥+视线遮挡）单测；状态机转换；24+8 Bot |
| t9-hud-menu | HUD + 菜单/结算 | t4-weapon-system, t5-capture-scoring-match | HUD 数据映射单测；完整一局可玩 + 结算 + 重开 |
| t10-performance-regression | 性能调优 + 回归 | t6-ai-state-machine, t8-grenade-destruction, t9-hud-menu | 全量测试通过；32 Bot 场景流畅；PRD §8 六项验收走查 |

## 并行度

- 波次 1：T1
- 波次 2：T2
- 波次 3：T3、T7（并行）
- 波次 4：T4
- 波次 5：T5、T8（并行）
- 波次 6：T6、T9（并行）
- 波次 7：T10

最长串行链路 7 层（T1→T2→T3→T4→T5→T9→T10），并行度 ≤2，无环。
