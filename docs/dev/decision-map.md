# Decision Map — BattleBit 单人复刻（Web）

> 需求澄清阶段的决策追踪。Ticket 逐个解决（一次一个），全部 resolved 后凝固为 PRD。

## 目标
用 Three.js + React（Web 前端）复刻 BattleBit Remastered 的低多边形大战场射击体验，**单人模式，无联机**。

## Tickets

| Slug | Blocked by | Status | Type | Question | Answer |
|------|-----------|--------|------|----------|--------|
| gameplay-core | - | resolved | Grilling | 单人模式的核心玩法范围是什么？（视角、目标、规模） | 第一人称 + Bot 对抗的 Conquest 简化版：3-4 个据点，占领全部或击杀数达标获胜；死亡后延迟重生 |
| combat-system | - | resolved | Grilling | 战斗系统做到什么深度？（武器、伤害、手感） | 3 种武器（步枪/冲锋枪/手枪，2 主 1 副）+ ADS 开镜 + 弹匣换弹 + 手雷 + 生命/护甲条；不做改装/载具/职业系统 |
| destruction | - | resolved | Grilling | 是否包含环境破坏？（BattleBit 标志性特性） | 轻量可破坏掩体：部分墙体/木板设为可破坏对象，手雷或足够伤害击碎后消失；pre-fractured 网格非实时物理破碎 |
| art-assets | - | resolved | Grilling | 低多边形美术资源从哪来？（程序生成 vs 免费素材） | 程序化生成（Three.js Box/Cylinder 组合）+ CC0 免费武器素材；人物胶囊体+色块（BattleBit 风格） |
| enemy-ai | - | resolved | Grilling | 敌人以什么形态存在？（Bot 数量、行为复杂度） | 状态机 AI（巡逻/索敌/交战/占点/重生）+ NavMesh 寻路 + 视线检测；队友 Bot 简化版 |
| world-scale | - | resolved | Grilling | 战场规模与地图形态？（单张地图 vs 多张、尺寸） | 单张 400m×400m 地图；敌方 Bot 24 + 我方队友 Bot 8（共 32 人战场） |
