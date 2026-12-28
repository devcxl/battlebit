# 兴趣管理（AOI）与快照同步

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.4、§3.2、§4.2–4.3
- 关联 ADR：`docs/adr/2026-12-28-battlebit-multiplayer-authority-and-sync.md`（ADR-4）
- 协议：`docs/dev/protocol.md`（Snapshot 关键帧/delta、`SnapshotAck`）
- 实现：`server/internal/aoi`（索引/订阅/分档）、`server/internal/room`（AOI 快照阶段/基线状态机）、`server/internal/game`（`SnapshotAck` 网关接入）
- 带宽报告：`docs/dev/aoi-report.md`

## 1. 模块与配置

`server/internal/aoi.Manager` 是纯内存、确定性的兴趣管理模块，每个 tick 由 Room 调用 `Update(entities, listeners)` 刷新：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `CellSize` | 64m | 空间网格单元边长（按 X/Z 平面分列；距离按三维欧氏距离判定） |
| `Radius` | 128m | 进入 AOI 的半径；`distance <= 128m` 加入订阅 |
| `Hysteresis` | 16m | 离开滞回；已订阅实体仅在 `distance > 128+16 = 144m` 时移除，128–144m 区间保持订阅；离开后重新进入仍需 `<= 128m` |
| `NearRadius` | 64m | 近距分档半径（存在非自身订阅实体在 64m 内则监听者进入近距档；自身/常发远实体不会强制近距档） |
| `NearHz` / `FarHz` | 20 / 10 | 快照频率，按 `TickRate` 换算为 tick 间隔（60Hz 下 3/6 tick） |
| `TickRate` | 60 | Room tick 频率 |
| `KeyframeInterval` | 60 tick（1s） | 周期关键帧间隔 |
| `AlwaysSend` | 由 Room 注入 | 返回每个监听者必须常发的实体 ID（小队、据点、事件等占位）；Room 额外始终包含监听者自身实体 |

- 实体槽位即 Room 稳定 `uint32` 槽位；订阅集合按实体 ID 升序输出，保证编码字节确定。
- 64m 网格使用向下取整单元格坐标（负数坐标正确落格）；查询覆盖监听者 `Radius+Hysteresis` 的包围盒单元格。
- 网格淘汰实体/监听者离开时清理订阅；Room `Leave` 同时移除该玩家的快照基线与 AOI 监听者状态。

## 2. 常发实体

- `room.Room.SetAlwaysSend(func(listenerID uint32) []uint32)` 提供占位注入点，可返回同小队成员、据点、事件实体等 ID；这些实体无论距离都保留在该监听者的订阅集合中（不因 AOI 裁剪）。
- 监听者自身始终由 Room 注入，常发集合不会改变近/远分档判定（仅非自身、且在 `NearRadius` 内的订阅实体触发近距 20Hz）。

## 3. Room 快照阶段与基线状态机

`aoi_snapshot` 阶段执行：

1. 收集本 tick 所有玩家实体位置，更新 AOI 订阅与近/远档。
2. 对每个到达发送间隔的玩家（`ShouldSend`）构建其订阅实体的完整快照（`protocol.Snapshot`）。
3. 按该玩家连接状态选择编码：
   - **关键帧**（`baselineTick = 0`，完整字段）：无已确认基线、新加入 AOI/新连接首帧、客户端请求关键帧、`KeyframeInterval` 周期到期，或 delta 编码失败时。
   - **delta**（`baselineTick = 已确认基线 tick`）：基于客户端 `SnapshotAck` 确认的基线快照，编码字段掩码、`removed` 列表；新进入 AOI 的实体在 delta 中以全字段补齐。
4. 记录发送帧的完整快照到该连接的有界历史（最多 16 帧），用于处理后续 `SnapshotAck` 的 tick。
5. 所有快照帧当前经可靠通道发送（保持基线/确认顺序，复用现有网关发送通道；协议仍允许后续把可容纳的 delta 迁到 datagram）。

`Room.AckSnapshot(playerID, tick, keyframeRequest)` 由网关收到 `SnapshotAck` 后调用：

- `tick` 命中该连接已发送历史 → 该帧完整状态成为新的已确认基线，清理更旧历史；
- `flags` bit0 `KeyframeRequest` → 下一次快照强制关键帧；
- 未确认（旧客户端/丢 ack）时继续发送关键帧（向后兼容）；周期关键帧保证基线可恢复；delta 始终基于服务端已确认基线，客户端保留近期快照历史即可在关键帧与旧基线并行期间解码。

## 4. 协议与客户端

- `SnapshotAck`（消息类型 8，6 字节位压缩：`type 8 | tick 32 | flags 8`）为同版本追加消息；Go/TS 编解码与 golden 向量同步（`shared/protocol/golden.json`）。
- `client/src/net/game-client.ts` 维护快照历史（最近 16 帧）：关键帧直接解码；delta 按 `baselineTick` 查历史基线解码后再推进当前状态；缺基线/解码失败时发送 `KeyframeRequest`；每帧解码成功后回 `SnapshotAck` 推进基线。

## 5. 测试覆盖

- `server/internal/aoi/aoi_test.go`：128m 进入 / 130m 与 144m 滞回保持 / 144m+ 离开 / 140m 不重进 / 128m 重进；64m 网格跨边界；近距 20Hz / 远距 10Hz；常发实体超距保留；自身不强制近距；配置校验。
- `server/internal/aoi/bandwidth_test.go`：256 实体单客户端全量关键帧 vs AOI+delta 字节/带宽对比（断言 `< 30%` 全量，实测约 3.1%）。
- `server/internal/room/aoi_test.go`：Room→AOI 裁剪与常发注入；关键帧→ack→delta→重建状态与全量逐字节一致；周期关键帧；关键帧请求恢复；新加入首帧全量。
- `server/internal/game/simulation_test.go`：真实 WebSocket 网关 `SnapshotAck` 推进 delta 基线与关键帧请求端到端。
- `server/internal/protocol` + `client/src/protocol`：`SnapshotAck`/快照编解码 round-trip 与共享 golden（Go/TS 逐字节一致）。
