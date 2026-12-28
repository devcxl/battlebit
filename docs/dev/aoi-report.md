# AOI 256 实体带宽评估报告（T9）

- 关联实现：`server/internal/aoi/bandwidth_test.go`（确定性测试 `TestAOI256EntityBandwidth`）
- 关联设计：`docs/dev/aoi.md`、`docs/dev/protocol.md`
- 日期：2026-12-28

## 1. 结论

在 256 实体、10 秒、60Hz 场景下，**AOI（64m 网格 + 128m 半径/16m 滞回）+ 确认基线 delta + 周期关键帧**相对“每客户端 20Hz 全量关键帧”基线：

| 指标 | 全量基线 | AOI + delta | 比例 |
| --- | --- | --- | --- |
| 单客户端平均带宽 | 1189.60 kbps | 36.94 kbps | 3.1% |
| 256 客户端推算出口带宽 | 304.5 Mbps | 9.46 Mbps | 3.1% |
| 10s 单客户端总字节 | 1,487,000 B | 46,178 B | 3.1% |
| 快照帧数 | 200（20Hz × 10s） | 200（20Hz × 10s，近距档） | — |
| 关键帧数 | 200 | 10（每 60 tick = 1s） | — |
| 平均 AOI 订阅实体数 | 256 | 12.9 | — |

- 断言：`AOI+delta bytes / 全量 bytes < 30%` 通过（实测 3.1%）。
- 推算 256 客户端出口 **9.46 Mbps**，低于规格每 Room 出口预算 ≤40 Mbps（推算值为单客户端实测平均 ×256，未计入广播复用/连接开销；仍留有 ≥4× 余量）。

## 2. 假设与方法（均与测试一致）

- **实体分布**：256 个实体（含监听者自身）按 16×16 网格分布在 1200m×1200m 区域（相邻间距 80m），监听者位于中心。对应 2km 地图、约 1.5km 可玩区的稀疏假设；若实体更密集，AOI 内实体数上升，比例会升高。
- **移动模型**：非监听者实体以小幅正弦轨迹移动（±10m），所有实体 yaw 每 tick 轻微变化；实体状态字段按 Room 当前完整实体结构（位置/朝向/速度/血量/护甲/队伍/动画/标志）编码。
- **全量基线**：每 3 tick（20Hz）对全部 256 实体编码完整关键帧（232 bit/实体 + 帧头 ≈ 7.4 KB/帧），模拟所有客户端收到全量快照。
- **AOI+delta**：每个 tick 更新 AOI；近距档（存在 64m 内非自身实体）按 20Hz 发送；首帧与每 60 tick 发送关键帧，其余基于“客户端已确认基线”发送 delta（模拟客户端每帧立即解码并确认基线）。
- **字节统计**：仅统计协议快照帧字节（含类型字节与位流字节对齐），不含传输层（QUIC/WS/TLS）开销、心跳、AuthorityState、输入与事件；出口按单客户端均值 ×256 线性推算。

## 3. 复现

```bash
cd server
go test ./internal/aoi -run TestAOI256EntityBandwidth -v
```

测试输出原文（2026-12-28）：

```text
256-entity bandwidth (10s, 256 entities on 1200x1200m grid, listener center): full=1189.60 kbps/client -> 304.5 Mbps egress (200 frames, 1487000 bytes); AOI+delta=36.94 kbps/client -> 9.46 Mbps egress (200 frames, 10 keyframes, avg 12.9 entities in AOI, 46178 bytes); ratio=3.1%
```
