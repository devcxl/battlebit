---
task_id: t7-navmesh-pathfinding
title: navmesh-pathfinding
depends_on: [t2-map-and-player]
acceptance:
  - "core/ai/navmesh.ts 将 400m 地图体素化为 1m walkable 位图（约 160k cell），从出生点 BFS flood fill 标记可达区"
  - "A*（8 邻域 + 对角修正）在可达区内返回最短路径，不可达目标返回空"
  - "路径抽稀 + 视线捷径：连续两点间无遮挡则跳过中间点，输出折点序列"
  - "提供 setCellWalkable(x, z, bool) 接口（T8 破坏掩体后同步），并支持增量重算受影响区域"
  - "单次 findPath 最坏情形耗时 < 1ms（§7.4 成本核算，在测试中粗测）"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx vitest run src/core/ai/navmesh.test.ts"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "体素化正确性：盒体占用的 cell 不可走，其余可走；出生点 flood fill 后孤岛（被围死区域）标记不可达"
      test_paths: ["src/core/ai/navmesh.test.ts"]
    - id: c2
      description: "A* 正确性：固定地图下从 A 到 B 路径连通且长度不大于 BFS 参考解；不可达目标返回空路径"
      test_paths: ["src/core/ai/navmesh.test.ts"]
    - id: c3
      description: "路径抽稀：直线可达的两点间路径被压缩为 2 个折点；绕过掩体的路径保留必要转折"
      test_paths: ["src/core/ai/navmesh.test.ts"]
    - id: c4
      description: "破坏同步：setCellWalkable 移除掩体 cell 后，原被挡路径变短/可达；同一 cell 再次阻塞后路径恢复绕行"
      test_paths: ["src/core/ai/navmesh.test.ts"]
---

# T7 NavMesh + A* 寻路

## 范围

Bot 全图移动的地基：1m 网格体素化、BFS 可达区标记、A*（8 邻域）、路径抽稀/视线捷径，以及可破坏掩体的增量更新接口。本任务可独立于 T6 验收（T6 依赖本任务的 `pathTo` 接口）。

产出文件（§3 目录）：

- `src/core/ai/navmesh.ts` — 体素化 + flood fill + A* + 抽稀

## 实现要点

### 1. 体素化（§7.3）

- 1m cell：400×400 → 160k cell，`Uint8Array`（`0=walkable, 1=blocked`）+ 可达位图 `Uint8Array`（`0=unreachable, 1=reachable`，flood fill 结果）。
- 判定规则：cell 与任何静态盒 AABB 相交 → blocked；cell 中心低于地面高度（无盒支撑的悬空）→ blocked（防 Bot 走悬崖）。
- flood fill 从红蓝双方出生点同时播种，标记可达区；孤岛 cell 永不出现在 `findPath` 结果中。

### 2. A*（8 邻域）

- 8 邻域 + 对角修正（对角线移动成本 ×√2 ≈ 1.414，用整数近似 14/10 避免浮点，KISS 可用 `Math.hypot`，确定性不受影响）。
- 优先队列：首版用数组线性最小堆（160k cell 上限，决策频率限制下足够，§7.4）；堆优化留 T10 若超标。
- `findPath(from, to): Vec3[]`：两格中心点间的折点序列；`to` 不可达或相同格 → 返回空/单点。
- 判定用格中心坐标，路径首尾对齐 Bot 实际位置（第一步直接朝目标格移动，无需精确贴格）。

### 3. 路径抽稀 + 视线捷径（§7.3）

- 抽稀：对折点序列做两次扫描——① 移除共线中间点；② 对任意两个相隔 ≥1 的折点做 `raycast`（射线 vs 静态盒），无遮挡则删除中间所有点（视线捷径）。
- **视线捷径必须用 T2 raycast 且排除"已被破坏的掩体"**：raycast 结果基于 spatial-hash（T8 破坏时同步移除盒体），因此捷径天然正确，无需 navmesh 自持遮挡数据。

### 4. 破坏同步接口

- `setCellWalkable(x, z, blocked)`：置位后对该 cell 做局部 BFS 重标记可达区（仅受影响连通分量，成本低）。T8 手雷爆炸时遍历破坏盒体覆盖的 cell 调用本接口。
- 本任务暴露接口 + 单测（c4 用模拟调用验证），不等待 T8 实现。

### 5. 随机可达点

- `randomReachablePoint(rng): Vec3`：PATROL 状态取点用（T6 消费）。实现：随机采格 + 可达性检查，失败重试 ≤ 8 次，兜底返回出生点。

## 验收标准

- tdd criteria c1-c4 全绿。
- 耗时粗测：c2 中记录最坏 findPath 耗时 < 1ms（`performance.now` 或 `Date.now` 粗测即可，T10 做正式预算）。
- 本任务不要求可见画面；T6 完成后可人工观察 Bot 寻路。

## 假设

- 对角穿越缝隙：A* 允许 8 邻域对角，但禁止"角穿越"（两相邻正交格都 blocked 时禁止对角走）——防止穿墙角，写入实现约束。
- 160k cell 的 BFS/A* 全部用 `Int32Array` 索引数组，避免 Map 对象分配。
