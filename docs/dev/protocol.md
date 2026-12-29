# 多人协议契约（Protocol Contract）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3（协议与同步）、§2.1（仓库结构）
- 关联 ADR：`docs/adr/2026-12-28-battlebit-multiplayer-authority-and-sync.md`（ADR-4）
- 单一来源：`shared/protocol/golden.json`（跨端 golden 测试向量）
- Go 实现：`server/internal/protocol`
- TypeScript 实现：`client/src/protocol`

本文件定义 Go 权威服务端与浏览器客户端共用的二进制协议。所有帧都以 1 字节消息类型开头，随后是载荷。高频消息（输入、快照）使用手写位压缩二进制；控制/事件消息使用确定性 Protobuf wire 编码（手写实现，不引入额外依赖）。

## 1. 协议版本与握手

- 当前协议版本：`PROTOCOL_VERSION = 1`（`uint32`）。
- 版本策略：握手要求**严格相等**；`client.version != server.version` 立即拒绝，返回可识别错误码与提示。同一版本内 schema 只增不改（字段编号/位布局只追加，不重排不复用）；任何破坏性变更（改字段、挪位、改量化）都必须升版本。
- 握手请求（`MessageType = 1`，Protobuf）：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `version` | 1 | uint32 | 客户端协议版本 |
| `accessToken` | 2 | string | EdDSA JWT；`protocol.NegotiateHandshake` 只做非空校验，游戏网关层用 `JWT_PUBLIC_KEY` 验签（签名/alg/typ/issuer/aud/过期/`sub`/`sid`） |
| `clientVersion` | 3 | string | 客户端发布版本（如 `0.2.0`） |
| `capabilities` | 4 | uint64 | 能力位掩码，预留 |
| `nonce` | 5 | uint64 | 预留 |
| `roomId` | 6 | string | 可选：请求加入的官方房间 id；空表示任意可用房间/按池策略排队 |
| `classId` | 7 | string | T17 追加：兵种 id（assault/medic/engineer/support/recon）；空表示走旧默认路径 |
| `primary` | 8 | string | T17 追加：主武器 id（必须在兵种武器池内；空取兵种默认） |
| `secondary` | 9 | string | T17 追加：副武器手枪 id（空取兵种默认） |
| `gadget` | 10 | string | T17 追加：装备 id（必须在兵种装备池内；空取默认） |
| `armor` | 11 | string | T17 追加：护甲选项 id（必须在兵种护甲选项内；空取默认） |
| `attachments` | 12 | string | T18 追加：附件选择规范字符串 `primary=id,primary=id2,secondary=id`（空表示无附件；服务器校验/规范化） |

- 握手应答（`MessageType = 2`，Protobuf）：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `accepted` | 1 | bool | 是否接受连接 |
| `errorCode` | 2 | uint32 | 0 成功；见错误码表 |
| `protocolVersion` | 3 | uint32 | 服务端协议版本（拒绝时也返回，便于客户端提示更新） |
| `message` | 4 | string | 可读信息，版本不匹配形如 `protocol version mismatch: client=2 server=1` |
| `serverTimeMs` | 5 | uint64 | 服务端时间戳 |
| `roomId` | 6 | string | 已分配的房间 id（排队时为空） |
| `queued` | 7 | bool | 已通过认证但房间满员，进入等待队列 |
| `queuePosition` | 8 | uint32 | 排队位置（1 起，`queued=true` 时有效） |
| `mapId` | 9 | string | 服务端权威房间地图 id（`saltline-2km` / `training-400m`）；同版本追加字段，排队时也返回房间池模板地图，拒绝时为空 |

客户端会话（`GameSession`）以 `HandshakeAck.mapId` 作为碰撞/预测的唯一权威来源：按 id 加载 `shared/maps/<mapId>/baked/collision.json` 并重建 `MovementPredictor`，首帧 `AuthorityState` 之前到达的帧会先缓冲到碰撞包就绪，避免 2km 房间被 400m 边界夹住。页面 `?map=` 仅用于未加入房间时的展示/预选；加入房间后以握手返回的房间地图为准重新挂载渲染，离开房间后回到 URL 预选地图。旧 `training-400m` 仍作为 ≤32 人调试房可选可用。

- 错误码（`ErrorCode`）：

| 值 | 名称 | 含义 |
| --- | --- | --- |
| 0 | `OK` | 成功 |
| 1 | `ProtocolVersionMismatch` | 协议版本不匹配，握手被拒绝 |
| 2 | `AuthenticationFailed` | 缺失/非法/过期/验签失败的 token（网关层） |
| 3 | `RateLimited` | 单连接消息速率超限（网关层，回 `Error` 后断开） |
| 4 | `MessageTooLarge` | 单帧超过大小上限（网关层，回 `Error` 后断开） |
| 5 | `IdleTimeout` | 空闲超时（网关层，回 `Error` 后断开） |
| 6 | `InvalidMessage` | 非法帧/消息类型/解码失败（网关层，回 `Error` 后断开） |
| 7 | `ServerFull` | 并发会话已满（网关层，`HandshakeAck` 拒绝） |
| 8 | `RoomNotFound` | 请求的官方房间 id 不存在或已回收（网关层，`HandshakeAck` 拒绝） |
| 9 | `InvalidLoadout` | T17/T18：握手配装非法（兵种/武器池/槽位/装备/护甲/附件校验失败） |
| 10 | `TooManySessions` | T42：同账号并发会话超过 `GAME_MAX_SESSIONS_PER_ACCOUNT`（默认 1，`HandshakeAck` 拒绝，审计记录） |

3–10 为同版本追加的错误码，不改变既有消息布局与 golden 向量。

- 双端入口：Go `NegotiateHandshake(req, serverTimeMs) (HandshakeAck, error)`；TS `negotiateHandshake(req, serverTimeMs) -> { ack, error }`。拒绝时仍返回可编码发送的 `HandshakeAck`，同时给出 `ProtocolError{code, message}`（TS 为 `ProtocolError` 继承 `Error`，`code` 字段为 `ErrorCode`）。传输层收到该应答后应发送并关闭连接。

## 2. 消息清单

| 类型值 | 名称 | 编码 | 方向 | 通道 |
| --- | --- | --- | --- | --- |
| 1 | `Handshake` | Protobuf | C → S | 可靠流首帧 |
| 2 | `HandshakeAck` | Protobuf | S → C | 可靠流 |
| 3 | `Error` | Protobuf | 双向 | 可靠流 |
| 4 | `Event` | Protobuf | S → C（少量 C → S） | 可靠流 |
| 5 | `ClientInput` | 位压缩二进制 | C → S | datagram（WS 回退走可靠） |
| 6 | `Snapshot` | 位压缩二进制 | S → C | datagram（关键帧/WS 走可靠） |
| 7 | `AuthorityState` | 位压缩二进制 | S → C | datagram（仅本国玩家，20Hz） |
| 8 | `SnapshotAck` | 位压缩二进制 | C → S | 可靠流（WS 为二进制消息） |
| 9 | `VoiceFrame` | 位压缩小包头 + Opus 载荷 | 双向 | WebTransport datagram（WS 回退为二进制消息） |
| 10 | `MatchState` | Protobuf | S → C（按玩家个性化） | 可靠流（默认 10Hz + 状态变化强制） |
| 11 | `RespawnRequest` | Protobuf | C → S | 可靠流 |
| 12 | `DestructionState` | Protobuf | S → C | 可靠流（关键帧/新加入/请求/坍塌） |
| 13 | `LoadoutRequest` | Protobuf | C → S | 可靠流 |
| 14 | `LoadoutState` | Protobuf | S → C（按玩家个性化） | 可靠流（加入/请求/重生时） |
| 15 | `SquadState` | Protobuf | S → C（按玩家个性化） | 可靠流（默认 10Hz + 成员变化强制） |
| 16 | `SquadRequest` | Protobuf | C → S | 可靠流 |
| 17 | `VehiclesState` | Protobuf | S → C | 可靠流（默认 10Hz + 变化强制，T30） |
| 18 | `VehicleCommand` | Protobuf | C → S | 可靠流（T30 上下车/切座请求） |
| 19 | `ChatSend` | Protobuf | C → S | 可靠流 |
| 20 | `ChatMessage` | Protobuf | S → C（按频道隔离投递） | 可靠流 |
| 21 | `MarkerRequest` | Protobuf | C → S | 可靠流 |
| 22 | `MarkerState` | Protobuf | S → C（按玩家可见性个性化） | 可靠流（变化/1Hz） |
| 23 | `ToolCommand` | Protobuf | C → S | 可靠流（T23 工程兵弹药切换/维修请求） |
| 24 | `ToolState` | Protobuf | S → C（按玩家个性化） | 可靠流（T23 工程兵工具状态/响应） |
| 25 | `MedicalRequest` | Protobuf | C → S | 可靠流（T20 医疗/拖拽/放弃/Medic Kit） |
| 26 | `MedicalState` | Protobuf | S → C（按玩家个性化） | 可靠流（默认 10Hz + 状态变化强制） |
| 27 | `PlaceablesState` | Protobuf | S → C | 可靠流（新加入/周期关键帧/变化强制，T24） |
| 28 | `PlaceablesCommand` | Protobuf | C → S | 可靠流（T24 放置/引爆/修复请求） |
| 29 | `BeaconRequest` | Protobuf | C → S | 可靠流（T28 小队信标放置请求） |
| 30 | `BeaconState` | Protobuf | S → C（按玩家个性化冷却/可放置标记，信标列表全员可见） | 可靠流（默认 10Hz + 变化强制） |
| 31 | `SpecialState` | Protobuf | S → C | 可靠流（T25 特殊装备个性化状态，10Hz+变化强制） |
| 32 | `SpecialCommand` | Protobuf | C → S | 可靠流（T25 持盾/挥击/抓钩/弹药包请求） |
| 33 | `ReconState` | Protobuf | S → C（按玩家/队伍个性化） | 可靠流（T26 无人机/侦察加成状态，10Hz+变化强制） |
| 34 | `ReconCommand` | Protobuf | C → S | 可靠流（T26 部署/控制/引爆/召回无人机请求） |

Protobuf 确定性编码规则（双端一致）：

- 字段按编号升序写出。
- proto3 风格默认值省略：varint 0、bool false、空字符串、double 0.0 不写。
- varint 为无符号 LEB128；string 为 UTF-8 长度前缀；double 为 fixed64 小端 IEEE-754。TS 侧 varint 安全整数上限为 `2^53 - 1`。

## 3. 坐标与量化约定

统一采用 Three.js 相机约定：

- **朝向**：`yaw = 0` 朝 `-Z`；右手系、`Y` 轴向上，正 `yaw` 向 `-X` 方向旋转；角度单位为弧度。
- **俯仰**：`pitch` 限幅 `±89°`（`89 * π / 180`）。
- **位置**：单位米，量化步长 `1/64 m`，24 位有符号（范围约 ±131 km / 实际地图足够）。
- **速度**：单位 m/s，量化步长 `1/128 m/s`，16 位有符号（范围约 ±256 m/s）。
- **移动轴**：`moveX` 横移、`moveZ` 前后，取值 `[-1, 1]` 量化为 8 位有符号（×127）；`moveZ = -1` 为朝当前 `yaw` 正前方。

量化公式（Go/TS 逐运算一致，舍入统一 `floor(x + 0.5)`）：

| 字段 | 编码 | 解码 |
| --- | --- | --- |
| 位置/速度 | `clamp(round(v * scale), int_min, int_max)`，二进制补码 | `q / scale` |
| 移动轴 | `clamp(round(clamp(v,-1,1) * 127), -127, 127)` | `q / 127` |
| `yaw` | 归一化到 `[0, 2π)` 后 `round(y / 2π * 65536) % 65536` | `q / 65536 * 2π`，`>= π` 时减 `2π` 落到 `[-π, π)` |
| `pitch` | `clamp(p, ±89°)` 后线性映射到 `[0, 65535]` | `-89° + q / 65535 * 178°` |

## 4. 位压缩二进制消息

位流统一 **LSB-first**（每个字节从 bit0 开始写）。所有整数为定长二进制补码/无符号。

### 4.1 `ClientInput`（类型 5，104 bit = 13 字节）

| 顺序 | 位宽 | 字段 | 说明 |
| --- | --- | --- | --- |
| 1 | 8 | type | 固定 5 |
| 2 | 32 | `seq` | 输入序号，用于和解 |
| 3 | 32 | `clientTick` | 客户端采样 tick |
| 4 | 8 | `moveX` | 横移量化值 |
| 5 | 8 | `moveZ` | 前后量化值（-1 前进） |
| 6 | 16 | `yaw` | 朝向量化值 |
| 7 | 16 | `pitch` | 俯仰量化值 |
| 8 | 16 | `buttons` | 按键位掩码 |

按键位（`Button`）：

| 位 | 名称 | 位 | 名称 |
| --- | --- | --- | --- |
| 0 | Fire | 5 | Reload |
| 1 | ADS | 6 | SwitchWeapon |
| 2 | Jump | 7 | Interact |
| 3 | Crouch | 8 | Sprint |
| 4 | Prone | 9 | UseGadget |
| 10 | WeaponSlot1（T13 追加，选主武器槽） | 11 | WeaponSlot2（T13 追加，选副武器槽） |

- 战斗动作（T13）：`Fire`/`ADS` 为按住语义（`Fire` 自动射击按武器射速、`ADS` 经过 `adsTime` 生效），`Reload`/`SwitchWeapon`/`WeaponSlot1`/`WeaponSlot2` 为按下沿触发。输入仍不含任何伤害/弹道/命中结果；服务器按权威武器状态机校验射速、弹药、换弹、ADS、切枪与存活状态，非法动作被忽略并写入房间战斗审计（不改变连接错误码）。详见 `docs/dev/combat.md`。

### 4.2 `Snapshot` 关键帧（类型 6，`baselineTick = 0`）

```
type 8 | tick 32 | baselineTick 32 (=0) | count 16
per entity (232 bit):
  id 32 | posX 24 | posY 24 | posZ 24 | yaw 16 | pitch 16
  | velX 16 | velY 16 | velZ 16
  | health 8 | armor 8 | team 8 | anim 8 | flags 16
```

实体在编码前按 `id` 升序排序，保证跨端字节确定性。

`EntityState.Flags`（以及 `AuthorityState.Flags`）在原有 bit0 `Grounded`、bit1 `Sprinting` 基础上追加（T13）：

| 位 | 名称 | 含义 |
| --- | --- | --- |
| 2 | `Dead` | 已阵亡（Health=0，不可移动/战斗） |
| 3 | `ADS` | 服务器权威开镜状态 |
| 4 | `Reloading` | 正在换弹 |
| 5 | `Switching` | 正在切枪 |
| 6 | `Riding` | T30：正在乘坐载具（位置由座位权威驱动，客户端移动预测禁用） |
| 7 | `Downed`（T20） | 倒地/流血中（Health=0，不可移动/开火，可被救起） |
| 8 | `Shield`（T25） | 正在持 Riot Shield（禁用武器/冲刺，正面减伤） |
| 9 | `Grapple`（T25） | 正被 Grappling Hook 服务器拉拽（客户端暂停本地移动预测） |

`EntityState.Anim` 为 8 bit 既有字段（布局/golden 向量未改变）。服务端现按其低 7 位写入权威角色动画状态，与角色 VAT 动画表顺序一致：

| 值 | 状态 | 说明 |
| ---: | --- | --- |
| 0 | `idle` | 静止（兼容旧客户端：`anim=0` 时客户端仍可按速度/受击回退） |
| 1 | `run` | 水平移动 |
| 2 | `fire` | 开火（开火边沿/连发刷新短 hold，约 0.2s；与连发射速无关） |
| 3 | `hit` | 受击硬直短 hold（约 0.15s） |
| 4 | `downed` | 倒地/流血中（同时带 `Flags.Downed`） |
| 5 | `death` | 阵亡（同时带 `Flags.Dead`），重生/救起后恢复 `idle`/`run` |

- 优先级：`death > downed > hit > fire > run > idle`；位 7（`0x80`）保留给客户端占位实体的载具标记，服务端不会设置。
- 服务端在每个快照阶段从权威状态推导该值；delta 编码继续只对变化字段写掩码，因此静止/稳定移动不增加带宽，开火/受击/状态切换仅在变化时写入 1 字节 `Anim`。无协议版本、字段位宽或 golden 向量变更。

### 4.3 `AuthorityState`（类型 7，仅本地玩家，35 字节 = 280 bit）

服务器在固定 tick 内完成移动/碰撞后，按 `StateAckInterval`（默认 3 tick = 20Hz）向每个连接发送其对应的权威移动状态，用于客户端预测和解。

| 顺序 | 位宽 | 字段 | 说明 |
| --- | --- | --- | --- |
| 1 | 8 | type | 固定 7 |
| 2 | 32 | `tick` | 服务端 tick |
| 3 | 32 | `playerId` | 接收者自己的实体槽位 id |
| 4 | 32 | `lastProcessedSeq` | 服务端已处理的最后客户端输入 seq |
| 5 | 24×3 | `posX/posY/posZ` | 权威脚底位置（1/64m 量化） |
| 6 | 16×3 | `velX/velY/velZ` | 权威速度（1/128m/s 量化） |
| 7 | 16 | `yaw` | 朝向（量化同输入） |
| 8 | 16 | `pitch` | 俯仰（量化同输入） |
| 9 | 16 | `flags` | bit0 `Grounded`，bit1 `Sprinting`；T13 追加 bit2 `Dead`、bit3 `ADS`、bit4 `Reloading`、bit5 `Switching` |
| 10 | 8 | `stamina` | 冲刺耐力（0–100，四舍五入） |

- 客户端按 `lastProcessedSeq` 丢弃已确认输入，回滚到权威状态并重放未确认输入，再平滑校正视觉位置。
- 服务器只接受输入（无位置字段），忽略重复/过期 seq；超速输入（房间 tick 时间令牌桶）与非法参数返回 `Error`（`RateLimited` / `InvalidMessage`）并断开。
- 关键帧 `Snapshot` 仍按 `SnapshotInterval`（默认 6 tick = 10Hz）走可靠通道发送，`EntityState.Flags` 复用相同 bit 定义。

### 4.4 `Snapshot` delta（类型 6，`baselineTick != 0`）

```
type 8 | tick 32 | baselineTick 32
| removedCount 16 | removedId 32 × removedCount
| updatedCount 16
per updated entity:
  id 32 | mask 16 | 按字段位升序仅写 mask 置位字段
```

字段掩码：

| 位 | 字段 | 载荷 |
| --- | --- | --- |
| 0 | `Pos` | posX/Y/Z 各 24 bit |
| 1 | `Yaw` | 16 bit |
| 2 | `Pitch` | 16 bit |
| 3 | `Vel` | velX/Y/Z 各 16 bit |
| 4 | `Health` | 8 bit |
| 5 | `Armor` | 8 bit |
| 6 | `Team` | 8 bit |
| 7 | `Anim` | 8 bit |
| 8 | `Flags` | 16 bit |

规则：

- 编码器以 `base` 为基线：按 `id` 遍历结果快照，仅写与基线不同的实体；基线中不存在的实体必须写全字段（`mask = 0x1FF`）；基线存在但结果中缺失的 `id` 生成升序 `removed` 列表。
- 解码器以基线重建**完整合并状态**（按 `id` 升序），并回填 `removed`；delta 帧必须带匹配 `baselineTick` 的基线，否则报错。
- `tick` 必须大于基线 `tick`；周期性关键帧用于丢包/新加入恢复。

### 4.5 `SnapshotAck`（类型 8，48 bit = 6 字节）

| 顺序 | 位宽 | 字段 | 说明 |
| --- | --- | --- | --- |
| 1 | 8 | type | 固定 8 |
| 2 | 32 | `tick` | 客户端已成功解码并作为新基线的快照 tick；0 表示只请求关键帧/暂无基线 |
| 3 | 8 | `flags` | bit0 `KeyframeRequest`：请求服务器在下一次快照发送完整关键帧 |

- 服务器按每个连接记录客户端已确认基线（落在每个连接最近发送的 AOI 快照历史中），只基于已确认基线生成 delta；未收到确认时退回完整关键帧（兼容不发送 ack 的旧客户端）。
- 新加入 AOI/新连接首帧、请求关键帧（`flags` bit0）、周期关键帧（`AOI.KeyframeInterval`，默认 60 tick = 1s）以及基线不可用时发送关键帧（`baselineTick = 0`）。
- 客户端解码 delta 结果为完整合并状态后，用该 tick 发送 `SnapshotAck` 推进基线；若 `baselineTick` 找不到本地历史基线或解码失败，发送 `flags = KeyframeRequest` 的 ack 请求恢复。
- delta 帧基于已确认基线，即使中间某帧关键帧未确认/丢失，服务器继续使用旧确认基线（客户端保留快照历史可解码），周期关键帧与关键帧请求保证完整状态可恢复。

### 4.6 `VoiceFrame`（类型 9，11 字节头 + Opus 载荷）

语音帧采用自定义小包头（LSB-first 位压缩），载荷为 WebCodecs `AudioEncoder('opus')` 输出的 20ms 单声道帧（不转码、不混音）。同一帧格式同时用于 WebTransport datagram 与 WebSocket 回退二进制消息（一个消息 = 一帧完整语音帧，无长度前缀）。

| 顺序 | 位宽 | 字段 | 说明 |
| --- | --- | --- | --- |
| 1 | 8 | type | 固定 9 |
| 2 | 2 | `channel` | 0 = 空间语音（spatial，25m）；1 = 小队语音（squad，全图） |
| 3 | 2 | `frameType` | 0 = Opus（保留其它值，只追加） |
| 4 | 16 | `seq` | 说话者语音包序号（uint16 回绕）；接收端按 seq 排序/过期丢弃 |
| 5 | 32 | `timestamp` | 48kHz 采样位置（uint32 回绕），20ms 帧步进 960 |
| 6 | 16 | `speakerId` | 说话者实体/玩家 id（uint16） |
| 7 | 10 | `payloadLength` | 载荷字节数，0–1000（单 datagram ≤1024B 约束） |
| 8 | 2 | reserved | 固定 0（保持载荷字节对齐） |
| 9 | 8×N | `payload` | Opus 帧字节（N = payloadLength） |

- 头固定 11 字节（88 bit），载荷紧随其后；解码拒绝未知 `channel`/`frameType`、非零 reserved、长度不匹配、超限载荷与非 9 类型首字节。
- 编码器输入 48kHz 单声道 20ms PCM（960 样本），Opus 码率 24–32kbps 可配（默认 28kbps）。`AudioEncoder` 可能不保证 1 次 `encode()` 严格对应 1 个 chunk，帧序号/时间戳由客户端按输出 chunk 维护。
- 传输：WebTransport 走 datagram（单包 ≤1000B 载荷）；WebTransport 不可用时整连接回退 WS，每帧封装为一条二进制 WS 消息（同帧格式、同 seq）。接收端对过期/重复 seq 丢弃，抖动缓冲按 seq 排序，丢包用上一帧衰减隐藏、不重传。
- Go：`EncodeVoiceFrame` / `DecodeVoiceFrame`；TS：`encodeVoiceFrame` / `decodeVoiceFrame`，以及 `encodeVoiceDatagram` / `encodeVoiceWsMessage` 等封装 helper。Go/TS 共享 golden 向量（`voice_frame_spatial`、`voice_frame_squad`）。
- 服务端路由/过滤见 `docs/dev/voice-server.md`：只解析头部并按权威房间状态转发原始帧（不解码/不混音/不落盘），说话指示由客户端基于收到的有效帧 + 1s 超时推断，不新增协议消息。

## 5. 事件与控制消息（Protobuf）

### 5.1 `Error`（类型 3）

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `code` | 1 | uint32 | `ErrorCode` |
| `message` | 2 | string | 可读错误信息 |

### 5.2 `Event`（类型 4）

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `kind` | 1 | uint32 | 事件类型，见下表 |
| `tick` | 2 | uint32 | 发生 tick |
| `actorId` | 3 | uint32 | 触发者实体 id |
| `targetId` | 4 | uint32 | 目标实体 id（可省略） |
| `text` | 5 | string | 聊天文本等 |
| `param1` | 6 | uint32 | 事件参数 1（如武器/道具 id） |
| `param2` | 7 | uint32 | 事件参数 2 |
| `value` | 8 | double | 通用数值参数（如坐标/进度/伤害） |
| `posX` | 9 | double | T13 追加：世界 X 坐标（枪口/命中点），默认 0 省略 |
| `posY` | 10 | double | T13 追加：世界 Y 坐标 |
| `posZ` | 11 | double | T13 追加：世界 Z 坐标 |
| `dirX` | 12 | double | T13 追加：弹道方向 X（单位向量，用于曳光视觉） |
| `dirY` | 13 | double | T13 追加：弹道方向 Y |
| `dirZ` | 14 | double | T13 追加：弹道方向 Z |

`EventKind` 当前清单：

| 值 | 名称 | 值 | 名称 |
| --- | --- | --- | --- |
| 1 | PlayerJoined | 7 | WeaponSwitched |
| 2 | PlayerLeft | 8 | GrenadeThrown |
| 3 | PlayerDied | 9 | PartDestroyed |
| 4 | PlayerSpawned | 10 | CaptureProgress |
| 5 | ShotFired | 11 | Chat |
| 6 | ReloadStarted | 12 | KillFeed |
| 13 | RoomAssigned |
| 14 | CombatDamage（T13） |
| 15 | BulletImpact（T13） |
| 16 | ReloadFinished（T13） |
| 17 | MatchEnded（T14） |
| 18 | RespawnDenied（T14） |
| 19 | PartDamaged（T21） |
| 20 | StructureCollapsed（T21） |
| 21 | PlayerLoadoutChanged（T17） |
| 22 | SquadJoined（T27） |
| 23 | SquadLeft（T27） |
| 24 | SquadLeaderChanged（T27） |
| 25 | SquadRequestDenied（T27） |
| 26 | VehicleEntered（T30） |
| 27 | VehicleExited（T30） |
| 28 | VehicleSeatChanged（T30） |
| 29 | VehicleDamaged（T30） |
| 30 | VehicleDestroyed（T30） |
| 31 | VehicleDenied（T30） |
| 32 | VehicleSpawned（T30） |
| 33 | ChatRejected（T29） |
| 34 | MarkerRejected（T29） |
| 35 | RPGExploded（T23） |
| 36 | AmmoVariantChanged（T23） |
| 37 | RepairState（T23） |
| 38 | ToolDenied（T23） |
| 39 | VehicleGunFired（T32） |
| 40 | VehicleGunReloadStarted（T32） |
| 41 | VehicleGunReloadFinished（T32） |
| 42 | PlayerDowned（T20） |
| 43 | PlayerRevived（T20） |
| 44 | BandageUsed（T20） |
| 45 | DragChanged（T20） |
| 46 | MedicalHeal（T20） |
| 47 | MedicKitPlaced（T20） |
| 48 | MedicKitRemoved（T20） |
| 49 | MedicalDenied（T20） |
| 50 | PlaceablePlaced（T24） |
| 51 | PlaceableDetonated（T24） |
| 52 | PlaceableTriggered（T24） |
| 53 | PlaceableDestroyed（T24） |
| 54 | PlaceableDamaged（T24） |
| 55 | PlaceableRepairStarted（T24） |
| 56 | PlaceableRepairProgress（T24） |
| 57 | PlaceableRepairCompleted（T24） |
| 58 | PlaceableCleared（T24） |
| 59 | PlaceableDenied（T24） |
| 60 | BeaconPlaced（T28） |
| 61 | BeaconDamaged（T28） |
| 62 | BeaconDestroyed（T28） |
| 63 | BeaconRemoved（T28） |
| 64 | BeaconDenied（T28） |
| 65 | ShieldState（T25） |
| 66 | ShieldBlocked（T25） |
| 67 | MeleeSwing（T25） |
| 68 | MeleeHit（T25） |
| 69 | GrappleFired（T25） |
| 70 | GrappleReleased（T25） |
| 71 | AmmoKitPlaced（T25） |
| 72 | AmmoKitResupplied（T25） |
| 73 | AmmoKitRemoved（T25） |
| 74 | SpecialDenied（T25） |

新增事件类型只能追加新编号。`RoomAssigned`（13）在排队玩家被分配到房间后发送，`actorId` 为玩家实体 id，`text` 为房间 id；随后房间成员收到 `PlayerJoined`。

T13 战斗事件语义（均为可靠广播）：

| 事件 | 字段 |
| --- | --- |
| `ShotFired`（5） | `actorId` 射手；`param1` 武器数字 id；`param2` 剩余弹匣；`value` 子弹初速；`pos*` 枪口位置；`dir*` 弹道方向 |
| `ReloadStarted`（6） | `actorId`；`param1` 武器数字 id；`param2` 当前弹匣；`value` 换弹时长（秒） |
| `WeaponSwitched`（7） | `actorId`；`param1` 新武器数字 id；`param2` 当前弹匣；`value` 备弹 |
| `CombatDamage`（14） | `actorId` 射手；`targetId` 受害者；`param1` 武器数字 id；`param2` bit0=爆头；`value` 最终伤害；`pos*` 命中点 |
| `BulletImpact`（15） | `actorId` 射手；`targetId` 被命中玩家或 0；`param1` surface（0 世界、1 玩家、2 过期）；`param2` bit0=爆头；`text` surface 名称（terrain/box/player/expired）；`value` 飞行距离；`pos*` 命中点 |
| `ReloadFinished`（16） | `actorId`；`param1` 武器数字 id；`param2` 弹匣弹药；`value` 备弹 |
| `PlayerDied`（3） | `actorId` 击杀者；`targetId` 受害者；`param1` 武器数字 id；`param2` bit0=爆头；`value` 伤害 |

- 战斗拒绝码（房间审计/日志，不是连接错误码）：`dead`、`fire_cooldown`、`no_ammo`、`fire_reloading`、`fire_switching`、`reload_in_progress`、`reload_full_mag`、`reload_no_reserve`、`switch_in_progress`、`invalid_slot`、`ads_reloading`、`ads_switching`。

T14 Conquest 事件语义（均为可靠广播，append-only）：

| 事件 | 字段 |
| --- | --- |
| `CaptureProgress`（10） | `actorId`/`param1`=据点新归属队伍（1 蓝/2 红）；`text`=据点 id；`param2`=1（完成）；`value`=100 |
| `MatchEnded`（17） | `actorId`=胜方队伍（0 平局/1 蓝/2 红）；`text`=原因（`tickets_depleted`/`time_limit`/`time_limit_tie`/`overtime_tickets`）；`param1`/`param2`=四舍五入后的蓝/红票数；`value`=已进行秒数 |
| `RespawnDenied`（18） | `actorId`=玩家；`text`=拒绝原因（`cooldown`/`spawn_locked`/`invalid_spawn`/`not_dead`/`match_finished`）；`param1`=剩余冷却毫秒 |
| `PlayerSpawned`（4） | `actorId`=玩家；`text`=出生点 id（`base` 或 `cp:<pointId>`）；`param1`=kind（0 基地/1 据点） |
| `PlayerLoadoutChanged`（21，T17） | `actorId`=玩家；`text`=兵种 id；`param1`=主武器数字 id；`param2`=副武器数字 id；`value`=当前护甲值（加入/重生/配装生效时广播） |

### 5.3 `MatchState`（类型 10，Protobuf，S → C）

按玩家个性化下发：公共对局状态 + 该玩家重生状态/出生点选项。字段按编号升序、默认值省略：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `status` | 1 | uint32 | 1 进行中 / 2 已结束 |
| `blueTickets` / `redTickets` | 2 / 3 | double | 当前票数（可含小数掉票） |
| `timeRemainingMs` | 4 | uint32 | 剩余时间（毫秒；结束/加时 0） |
| `elapsedMs` / `durationMs` | 5 / 6 | uint32 | 已进行 / 配置时限（毫秒） |
| `winner` | 7 | uint32 | 0 平局/未定，1 蓝，2 红 |
| `reason` | 8 | string | 结算原因，进行中为空 |
| `points` | 9 | repeated `CapturePointState` | 据点状态列表 |
| `spawns` | 10 | repeated `SpawnOption` | 接收者队伍可用出生点选项 |
| `dead` | 11 | bool | 接收者是否阵亡 |
| `respawnRemainingMs` | 12 | uint32 | 重生冷却剩余毫秒 |
| `canRespawn` | 13 | bool | 当前是否可重生 |
| `team` | 14 | uint32 | 接收者队伍 |
| `tick` | 15 | uint32 | 状态对应服务器 tick |

嵌套 `CapturePointState`：`1 id string`、`2 owner uint32`（0 中立/1 蓝/2 红）、`3 progress double`、`4 progressTeam uint32`、`5 spawnLocked bool`、`6 posX double`、`7 posY double`、`8 posZ double`、`9 radius double`、`10 name string`。

嵌套 `SpawnOption`：`1 id string`（`base` / `cp:<id>` / `squad:<playerId>` / `beacon:<id>` / `vehicle:<id>`）、`2 kind uint32`（0 基地/1 据点/2 小队成员/3 队长信标/4 载具）、`3 available bool`、`4 locked bool`、`5 reason string`（T20：不可用/锁定原因，如 `spawn_locked`/`member_downed`/`beacon_destroyed`/`vehicle_unavailable`）、`6 name string`（T20：显示名称）。`MatchState` 追加字段 `16 downed bool`、`17 bleed_remaining_ms uint32`。

### 5.4 `RespawnRequest`（类型 11，Protobuf，C → S）

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `spawnId` | 1 | string | 选择的出生点 id（`base` 或 `cp:<id>`；空串按 `base` 处理） |

服务端由房间 `RequestRespawn` 裁决；冷却中/被 spawn lock/无效点/非死亡/对局已结束均被拒绝并通过 `EventRespawnDenied` + 房间审计记录，不改变连接错误码。详见 `docs/dev/rules.md`。

### 5.5 `DestructionState`（类型 12，Protobuf，S → C，T21）与破坏事件

服务端权威破坏状态全量关键帧（append-only，同协议版本 1）。字段按编号升序、默认值省略：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `tick` | 1 | uint32 | 状态对应服务器 tick |
| `partCount` | 2 | uint32 | 部件数量（等于碰撞包 `staticBoxes` 数量，索引即稳定顺序） |
| `partStates` | 3 | bytes | 每位 2bit LSB-first 打包：0 完好 / 1 受损 / 2 被毁 / 3 废墟；长度 `ceil(partCount/4)` |
| `partHP` | 4 | bytes | 每部件小端 uint32 当前 HP，长度 `4*partCount` |
| `rubble` | 5 | repeated `RubbleBox` | 已生成简化废墟碰撞盒：`1 id string`、`2 instanceId string`、`3..8 minX/minY/minZ/maxX/maxY/maxZ double` |
| `placeableRubble` | 6 | repeated `RubbleBox` | T24 追加：被摧毁工事的简化废墟碰撞盒（旧帧省略，既有 golden 字节不变） |

发送时机：新玩家加入的下一个 tick、`SnapshotAck` 请求关键帧（`flags` bit0）、周期关键帧（`keyframes` 默认 300 tick，配置 `shared/data/destruction.json`）以及坍塌时强制广播所有连接。

可靠破坏事件（与 `Event` 同一条事件类型 4，append-only）：

| 事件 | 字段 |
| --- | --- |
| `PartDamaged`（19） | `tick`；`actorId` 伤害来源（0 环境）；`text` 稳定部件 id `"<instanceId>/<partId>"`；`param1` 部件索引；`param2` 剩余 HP；`value` 本次伤害；`pos*` 部件中心 |
| `PartDestroyed`（9） | `tick`；`actorId`；`text` 部件 id；`param1` 部件索引；`param2`=0；`value` 本次伤害；`pos*` 部件中心 |
| `StructureCollapsed`（20） | `tick`；`actorId`；`text` 实例 id；`param1` 坍塌原因（1=受损比例达阈值，2=关键承重件被毁）；`param2` 生成的废墟盒数量；`value` 坍塌时受损比例 |

客户端通过增量事件更新部件 HP/毁坏/坍塌；关键帧携带全量位图+HP+废墟盒保证新加入/丢包恢复一致。AOI 空间网格不因破坏改变。详见 `docs/dev/destruction.md`。

T17 配装消息（同版本追加，详见 `docs/dev/classes.md`）：

### 5.6 `LoadoutRequest`（类型 13，Protobuf，C → S）

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `classId` | 1 | string | 兵种 id |
| `primary` | 2 | string | 主武器 id |
| `secondary` | 3 | string | 副武器手枪 id |
| `gadget` | 4 | string | 装备 id |
| `armor` | 5 | string | 护甲选项 id |
| `attachments` | 6 | string | T18 追加：附件选择规范字符串（`primary=id,primary=id2,secondary=id`） |

服务端校验后存为待生效配装（下次重生应用）；非法请求不断开连接，写入房间审计并通过 `LoadoutState{accepted=false, reason=...}` 返回，原因码：`invalid_class` / `unknown_weapon` / `invalid_slot` / `weapon_not_allowed` / `invalid_gadget` / `invalid_armor` / `invalid_attachment_selection` / `unknown_attachment` / `duplicate_attachment_slot` / `attachment_not_compatible`。握手携带非法配装则以 `HandshakeAck{errorCode=InvalidLoadout}` 拒绝。

### 5.7 `LoadoutState`（类型 14，Protobuf，S → C）

字段按编号升序、默认值省略：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `accepted` | 1 | bool | 最近一次请求/当前配装是否合法 |
| `reason` | 2 | string | 拒绝原因码（accepted=true 时为空） |
| `classId` | 3 | string | 当前/待生效兵种 id（被拒时保留当前生效兵种） |
| `primary` / `secondary` | 4 / 5 | string | 主/副武器 id |
| `gadget` | 6 | string | 装备 id |
| `armor` | 7 | string | 护甲选项 id |
| `bandages` | 8 | uint32 | 该兵种绷带数量（Medic 20，其他 5–6） |
| `maxArmor` | 9 | uint32 | 护甲最大值（当前护甲选项） |
| `maxHealth` | 10 | uint32 | 兵种最大生命 |
| `moveSpeedMultiplier` | 11 | double | 兵种移速倍率 |
| `damageReduction` | 12 | double | 护甲减伤倍率（0–0.9） |
| `isCaptain` | 13 | bool | 是否队长（身份，任意兵种可担任） |
| `playerId` | 14 | uint32 | 接收者玩家实体 id |
| `applied` | 15 | bool | 配装是否已生效（false 表示下次重生生效） |
| `attachments` | 16 | string | T18 追加：当前/待生效附件选择规范字符串 |
| `effectiveStats` | 17 | string | T19 追加：当前/待生效配装的服务器有效武器参数 JSON（`{primary,secondary}`，空值省略；旧 golden 向量字节不变） |

### 5.8 小队系统（T27）：`SquadState`（类型 15）、`SquadRequest`（类型 16）与小队事件

`SquadState`（S→C 可靠，按玩家个性化，默认 10Hz；成员变化/被拒强制刷新）字段按编号升序、默认值省略：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `tick` | 1 | uint32 | 状态对应服务器 tick |
| `squadId` | 2 | string | 当前小队 id（空=未在队） |
| `team` | 3 | uint32 | 接收者队伍 |
| `leaderId` | 4 | uint32 | 当前小队队长玩家 id |
| `members` | 5 | repeated `SquadMember` | 当前小队成员状态列表 |
| `squads` | 6 | repeated `SquadSummary` | 本队小队列表（id/队长/人数/满员） |

嵌套 `SquadMember`：`1 playerId uint32`、`2 team uint32`、`3 leader bool`、`4 alive bool`、`5 downed bool`（T20 预留）、`6 health uint32`、`7..9 posX/Y/Z double`、`10 yaw double`、`11 classId string`（T17 五兵种 id）。
嵌套 `SquadSummary`：`1 id string`、`2 team uint32`、`3 leaderId uint32`、`4 memberCount uint32`、`5 maxMembers uint32`、`6 full bool`。

`SquadRequest`（C→S 可靠）：`1 action uint32`（0 自动加入/1 创建/2 加入指定/3 离开）、`2 squadId string`。服务端 `Room.RequestSquad` 裁决，非法操作以 `EventSquadRequestDenied` + 房间审计记录，不断开连接。详见 `docs/dev/squad.md`。

小队事件语义（append-only）：

| 事件 | 字段 |
| --- | --- |
| `SquadJoined`（22） | `actorId`=玩家；`text`=小队 id；`param1`=队伍；`param2`=队长 id |
| `SquadLeft`（23） | `actorId`=玩家；`text`=小队 id；`param1`=剩余队长 id；`param2`=1 表示解散 |
| `SquadLeaderChanged`（24） | `actorId`=新队长；`targetId`=原队长；`text`=小队 id |
| `SquadRequestDenied`（25） | `actorId`=玩家；`text`=原因（`already_in_squad`/`squad_not_found`/`squad_full`/`cross_team`/`not_in_squad`/`invalid_action`）；`param1`=action |

### 5.9 社交：文字聊天与标记（T29）

协议版本仍为 1，append-only 追加消息类型 19–22 与事件 33–34；详见 `docs/dev/social.md`。

`ChatSend`（消息类型 19，C→S 可靠）：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `channel` | 1 | uint32 | 0 = All（所有人）、1 = Team（仅同队）、2 = Squad（仅同小队） |
| `text` | 2 | string | 消息正文（UTF-8；服务端校验非空/控制字符/长度上限） |

`ChatMessage`（消息类型 20，S→C 可靠，服务端按频道隔离投递）：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `tick` | 1 | uint32 | 服务端消息 tick |
| `channel` | 2 | uint32 | 实际频道（权威，不可由客户端伪造） |
| `senderId` | 3 | uint32 | 发送者实体 id（权威） |
| `text` | 4 | string | 校验/规范化后的正文（去除首尾空白） |
| `team` | 5 | uint32 | 发送者队伍（1 蓝/2 红） |
| `squadId` | 6 | string | 发送者当时小队 id（空=未在队） |
| `timestampMs` | 7 | uint64 | 服务端时间戳（毫秒） |

`MarkerRequest`（消息类型 21，C→S 可靠）：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `action` | 1 | uint32 | 0 = 放置、1 = 删除 |
| `markerType` | 2 | uint32 | 1 敌情 / 2 地点 / 3 进攻 / 4 防守（只追加） |
| `scope` | 3 | uint32 | 0 = Team（同队可见）、1 = Squad（同小队可见） |
| `posX`/`posY`/`posZ` | 4/5/6 | double | 世界坐标（米） |
| `yaw` | 7 | double | 朝向（弧度） |
| `markerId` | 8 | uint32 | 删除目标 id（放置时 0） |

`MarkerState`（消息类型 22，S→C 可靠，按玩家可见性个性化，变化/过期/加入强制或默认每 60 tick=1s 刷新）：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `tick` | 1 | uint32 | 状态对应服务器 tick |
| `markers` | 2 | repeated `Marker` | 对该玩家可见且未过期的标记（按 id 升序） |

嵌套 `Marker`：`1 id uint32`、`2 ownerId uint32`、`3 team uint32`、`4 squadId string`、`5 type uint32`、`6 scope uint32`、`7..9 posX/Y/Z double`、`10 yaw double`、`11 createdTick uint32`、`12 expireTick uint32`。

社交拒绝事件（仅投递给请求者，可靠流，不断开连接）：

| 事件 | 字段 |
| --- | --- |
| `ChatRejected`（33） | `actorId`=玩家；`text`=原因（`invalid_channel`/`empty`/`too_long`/`control_chars`/`invalid_utf8`/`rate_limited`/`not_in_squad`/`no_team`）；`param1`=请求频道 |
| `MarkerRejected`（34） | `actorId`=玩家；`targetId`=删除目标 id（如有）；`text`=原因（`invalid_action`/`dead`/`invalid_type`/`invalid_scope`/`not_in_squad`/`invalid_position`/`out_of_range`/`cooldown`/`marker_limit`/`not_found`/`not_owner`）；`param1`=action；`param2`=markerType |

## 6. Golden 测试向量与兼容校验流程

`shared/protocol/golden.json` 为双端共同读取的测试向量文件，当前包含（T26 另含 `recon_command_*`/`recon_state`/`marker_state_recon_bonus`/无人机事件）：握手请求（含 T17 配装握手与 T18 附件握手）、成功/版本不匹配应答、错误消息、射击/聊天/子弹命中/破坏/配装变化/小队/载具事件、输入（移动/视角/战斗动作含武器槽位）、关键帧快照、AuthorityState、delta 快照、SnapshotAck、语音帧（spatial/squad）、Conquest `MatchState` 与 `RespawnRequest`、T17 `LoadoutRequest` / `LoadoutState`（T18 另含带附件字段的请求/状态向量）、T21 `DestructionState`、T27 `SquadState` 与 `SquadRequest`、T29 `ChatSend` / `ChatMessage` / `MarkerRequest`（place/delete）/ `MarkerState`、T30 `VehiclesState`/`VehicleCommand`、T23 `ToolCommand`/`ToolState` 与工程兵事件（`event_rpg_exploded`/`event_ammo_variant_changed`/`event_repair_state`/`event_tool_denied`）、T32 `vehicles_state_helicopter`/`vehicle_command_gun_fire`/`event_vehicle_gun_fired`、T20 `MedicalRequest`/`MedicalState`/倒地救起医疗事件/`match_state_medical`、T24 `placeables_state`/`placeables_command`/`event_placeable_placed`/`event_placeable_denied`/`destruction_state_placeable_rubble`、T28 `BeaconRequest`/`BeaconState`/信标事件、T25 `special_command_*`/`special_state` 与特殊装备事件（`event_shield_state`/`event_melee_swing`/`event_grapple_fired`/`event_ammo_kit_resupplied`/`event_special_denied`）。每个向量记录规范化输入值（`value`，delta 另含 `baseline`；语音帧的载荷以 `payloadHex` 表示）和期望的完整帧十六进制（`encodedHex`，含类型字节）。
- Go 测试：`server/internal/protocol/golden_test.go` 通过 `runtime.Caller` 定位仓库根并读取同一 JSON，验证 `value → encode() == encodedHex`、`encodedHex → decode()` 与 `value` 一致、以及 `decode() → encode()` 仍等于 `encodedHex`。
- TS 测试：`client/src/protocol/golden.test.ts` 直接导入同一 JSON，执行同样的编码/解码/重编码断言。
- CI：现有 `.github/workflows/ci.yml` 的 `check` job 同时运行 `npm test -- run`（覆盖 TS golden）与 `go test ./...`（覆盖 Go golden）；任一实现偏离共享向量即红灯。

变更流程：

1. 任何协议字段/位布局/量化变更先升 `PROTOCOL_VERSION`（破坏性）或只追加字段（同版本兼容），并同步修改 Go 与 TS 两套实现及 `docs/dev/protocol.md`。
2. 更新 `golden_test.go` 中的 `goldenSourceVectors` 输入值。
3. 重新生成向量（仅此脚本会写文件）：
   ```bash
   cd server
   UPDATE_GOLDEN=1 go test ./internal/protocol -run TestUpdateGolden
   ```
4. 在仓库根执行完整校验：
   ```bash
   npm run typecheck
   npm test -- run
   npm run build
   cd server && go test ./... && go build ./...
   ```
   Go 与 TS 必须同时通过；若仅一端通过，说明两套实现漂移，必须修复后再提交。
5. 评审 golden 文件 diff，确认 `protocolVersion` 与兼容策略一致。

注意：`UPDATE_GOLDEN=1` 只在明确变更协议时手动使用；日常 CI 只校验不生成。

## 7. 网关传输帧约定

- WebSocket：一个二进制 WebSocket 消息承载一帧完整协议消息（保留消息边界）；文本帧非法。
- WebTransport 可靠流：客户端打开一条双向流作为可靠通道，每帧前加 4 字节大端长度前缀（含类型字节的完整应用帧长度）；服务端在同一双向流上按相同格式回写。
- WebTransport datagram：一个 datagram 承载一帧完整协议消息，无长度前缀。
- 心跳：空载荷帧（WebTransport 空 datagram / WebSocket 空二进制消息 / 可靠流长度 0），服务端按间隔发送、客户端回空心跳；任意入站帧刷新空闲计时。网关默认限制（可配置）为可靠/WS 单帧 4096B、datagram 1024B、每连接 240 突发/120 条每秒、握手超时 5s、心跳 5s、空闲超时 30s。
- 连接建立首帧必须为 `Handshake`（WebTransport 在首条可靠双向流上，WebSocket 为首条二进制消息）；版本不匹配回 `HandshakeAck{errorCode=1}`，令牌校验失败回 `HandshakeAck{errorCode=2}` 后关闭。详见 `docs/dev/gateway.md`。

### 5.10 `VehiclesState`（类型 17，Protobuf，S → C，T30）

服务端权威载具状态（默认每 6 tick = 10Hz + 加入/命令/伤害/摧毁/重生强制下发），可靠广播。字段按编号升序、默认值省略：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `tick` | 1 | uint32 | 状态对应服务器 tick |
| `vehicles` | 2 | repeated `VehicleState` | 全部载具（含已摧毁） |

嵌套 `VehicleState`：`1 id uint32`、`2 type string`（`truck`/`apc`/`helicopter`）、`3 team uint32`（1 蓝/2 红）、`4..6 posX/posY/posZ double`、`7 yaw double`、`8 speed double`（带符号前进速度 m/s）、`9 health uint32`、`10 maxHealth uint32`、`11 alive bool`、`12 seats repeated VehicleSeat`、`13 seatCount uint32`。嵌套 `VehicleSeat`：`1 seat uint32`、`2 playerId uint32`（仅列已占用座位）。T32 追加（append-only，零值省略）：`14 verticalSpeed double`（飞行垂直速度 m/s）、`15 pitch double`（低头前倾角 rad）、`16 roll double`（倾斜角 rad）、`17 weapons repeated VehicleWeaponState`（嵌套 `VehicleWeaponState`：`1 seat uint32`、`2 slot string`、`3 ammo uint32`、`4 reserve uint32`、`5 heat double`、`6 overheated bool`、`7 reloading bool`，M134 左右独立）。

### 5.11 `VehicleCommand`（类型 18，Protobuf，C → S，T30）

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `action` | 1 | uint32 | 0=Enter、1=Exit、2=SwitchSeat；T32 追加 3=GunFire、4=GunReload |
| `vehicleId` | 2 | uint32 | 目标载具 id（SwitchSeat 可传 0 表示当前载具） |
| `seat` | 3 | uint32 | 座位号（0 起；`0xFFFFFFFF`=SeatAuto 自动选空座/下一空座） |

服务端由房间 `RequestVehicleCommand` 裁决；拒绝（满员/占座/非法座位/距离过远/死亡/未乘车等）通过 `EventVehicleDenied` + 房间审计记录，不改变连接错误码。事件字段：`VehicleEntered`（actor=玩家、target=载具、text=类型、param1=座位）、`VehicleExited`（text=`exit`/`dead`/`disconnect`/`destroyed`）、`VehicleSeatChanged`（param1=原座位、param2=新座位）、`VehicleDamaged`（actor=攻击者、target=载具、text=来源、value/param1=最终伤害）、`VehicleDestroyed`（param1=最大血量、value=原始伤害）、`VehicleDenied`（text=原因、param1=座位、param2=动作）、`VehicleSpawned`（target=载具、text=刷点 id、param1=座位数、param2=队伍）。详见 `docs/dev/vehicles.md`。

### 5.12 `ToolCommand`（类型 23，Protobuf，C → S，T23）

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `action` | 1 | uint32 | 0=SelectVariant（选择 RPG-7 弹药变体）、1=Repair（维修请求） |
| `variant` | 2 | string | RPG 变体 id（`heat`/`frag`/`tandem`，SelectVariant） |
| `targetId` | 3 | uint32 | 维修目标载具 id（Repair + TargetKind=0） |
| `targetKind` | 4 | uint32 | 0=载具、1=建筑/工事部件 |
| `targetText` | 5 | string | 结构部件稳定 id（Repair + TargetKind=1） |

RPG-7 发射与装填走输入按钮：工程兵装备 `rpg7` 时 `ButtonUseGadget`（bit9）发射、`ButtonReload` 装填（服务器拦截，不触发主武器换弹）；装备 `repair_tool` 时按住 `ButtonUseGadget` 或发送 Repair 命令维修。服务端 `Room.RequestToolCommand` 权威校验兵种/装备、弹药变体、冷却/装填间隔、目标合法性（载具友方/存活/未满血/范围，结构部件可修复受损状态）与维修速率；非法请求写入 `ToolRejectCounts/ToolRejectLog`，广播 `EventToolDenied` 并返回 `ToolState{accepted=false, reason=...}`，不断开连接。拒绝原因：`dead`/`invalid_action`/`invalid_equipment`/`invalid_ammo`/`cooldown`/`reloading`/`no_ammo`/`no_reserve`/`reload_full`/`invalid_target`/`too_far`/`enemy_target`/`full_health`。

### 5.13 `ToolState`（类型 24，Protobuf，S → C，按玩家个性化，T23）

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `accepted` | 1 | bool | 最近一次工具请求/状态是否合法 |
| `reason` | 2 | string | 拒绝原因码（accepted=true 时为空） |
| `toolId` | 3 | string | `rpg7` / `repair_tool` / 空 |
| `variant` | 4 | string | 当前 RPG 变体 id |
| `variants` | 5 | repeated `ToolVariantAmmo` | 各 RPG 变体弹药（`1 id`、`2 ammo`、`3 reserve`） |
| `cooldown` | 6 | double | 剩余冷却秒数（射速/切换/装填） |
| `repairing` | 7 | bool | 最近维修状态 |
| `targetId` | 8 | uint32 | 最近维修载具 id（结构为 0） |
| `targetHealth` / `targetMaxHealth` | 9 / 10 | uint32 | 最近维修目标血量/上限 |

工程兵事件语义（append-only，可靠广播）：

| 事件 | 字段 |
| --- | --- |
| `RPGExploded`（35） | actor=射手；text=变体 id；param1=RPG 数字 id（200）；param2=变体索引；value=爆炸半径；pos*=爆炸中心 |
| `AmmoVariantChanged`（36） | actor=玩家；text=变体 id；param1=变体索引；param2=当前装填；value=备弹 |
| `RepairState`（37） | actor=玩家；targetId=载具 id（结构 0）；text=`<kind>:<id>`；param1=当前 HP；param2=最大 HP；value=本次修复量 |
| `ToolDenied`（38） | actor=玩家；targetId=目标；text=拒绝原因码；param1=action |

RPG 投射物由服务器权威模拟（初速/重力/地图与载具/玩家 AABB 碰撞），命中/过期时按 `shared/data/engineer.json` 爆炸：对敌方步兵按变体距离衰减 + T21 LOS 衰减、对建筑部件复用 T21 `destruction.Explosion`（材质/坍塌/LOS）、对敌方载具经通用 L-Armor/H-Armor 伤害表（`shared/data/vehicles-damage.json`）结算并复用 `VehicleDamaged`/`VehicleDestroyed`/乘员退出事件。`CombatDamage`/`PlayerDied` 的 `param2` bit1 标记爆炸伤害，bit8+ 记录 RPG 变体索引。详见 `docs/dev/engineer.md`。

### 5.14 医疗/倒地系统（T20）：`MedicalRequest`（类型 25）、`MedicalState`（类型 26）与事件

`MedicalRequest`（C→S 可靠）：`1 action uint32`（0 拖拽切换/1 释放拖拽/2 绷带自疗/3 救起/4 放弃/5 Medic Kit 持续治疗开关/6 放置治疗包/7 取消）、`2 target_id uint32`。

`MedicalState`（S→C 可靠，按玩家个性化，默认 10Hz `MedicalStateInterval=6` + 状态变化强制）字段按编号升序、默认值省略：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `tick` / `player_id` | 1 / 2 | uint32 | 状态对应 tick / 接收者玩家 id |
| `downed` / `dead` | 3 / 4 | bool | 是否倒地流血中 / 是否最终死亡 |
| `health` / `max_health` | 5 / 6 | uint32 | 当前/最大生命 |
| `bleeding_remaining_ms` | 7 | uint32 | 倒地流血剩余毫秒 |
| `bandages` / `max_bandages` | 8 / 9 | uint32 | 当前/最大绷带数量 |
| `bandage_cooldown_ms` | 10 | uint32 | 绷带冷却剩余毫秒 |
| `action` / `action_target_id` / `action_progress` | 11 / 12 / 13 | uint32/uint32/double | 当前动作（0 无/1 自疗/2 救起）、目标与进度 0..1 |
| `being_revived_by` / `revive_progress` | 14 / 15 | uint32/double | 正在救起自己的队友 id（取进度最高、平手取最小 id）与最高进度 |
| `dragged_by` / `dragging_target_id` | 16 / 17 | uint32 | 被谁拖拽 / 正在拖拽谁 |
| `medic_kit_active` | 18 | bool | Medic Kit 持续治疗是否激活 |
| `medic_kit_remaining_ms` / `medic_kit_cooldown_ms` / `medic_kit_place_cooldown_ms` | 19 / 20 / 21 | uint32 | 持续治疗剩余/冷却/放置冷却毫秒 |
| `kits` | 22 | repeated `MedicalKitState` | 当前存活治疗包：`1 id`、`2 owner_id`、`3 team`、`4..6 pos_x/y/z double`、`7 health`、`8 max_health`、`9 remaining_ms`、`10 radius double` |
| `can_give_up` | 23 | bool | 当前是否可放弃 |

T20 医疗事件语义（均为可靠广播，append-only）：

| 事件 | 字段 |
| --- | --- |
| `PlayerDowned`（42） | `actorId`=击倒者；`targetId`=倒地者；`param1`=武器数字 id；`param2` bit0=爆头；`value`=伤害 |
| `PlayerRevived`（43） | `actorId`=施救者；`targetId`=被救起者；`param1`=施救者剩余绷带；`value`=救起后 HP |
| `BandageUsed`（44） | `actorId`=`targetId`=使用者；`param1`=剩余绷带；`value`=实际恢复 HP |
| `DragChanged`（45） | `actorId`=拖拽者；`targetId`=被拖拽者；`param1`=1 开始/0 结束；`text`=原因 |
| `MedicalHeal`（46） | `actorId`=治疗来源；`targetId`=受治疗者；`param1`=1 持续治疗/2 放置治疗包；`value`=本次回血 |
| `MedicKitPlaced`（47） | `actorId`=放置者；`targetId`=`param1`=治疗包 id；`pos*`=位置 |
| `MedicKitRemoved`（48） | `actorId`=操作者/原因来源；`targetId`=治疗包 id；`text`=`expired`/`destroyed`/`respawn`/`owner_left` |
| `MedicalDenied`（49） | `actorId`=请求者；`targetId`=目标；`text`=拒绝原因；`param1`=请求 action |

`PlayerDied`（3）在最终死亡（流血/放弃）时广播并追加 `text`=`bled_out`/`give_up`、`actorId`=击倒者、`param1`=武器、`param2` bit0=爆头；倒地本身不再触发 `PlayerDied`。详见 `docs/dev/medical.md`。

### 5.15 放置物/工事（T24）：`PlaceablesState`（27）、`PlaceablesCommand`（28）与事件 50–59

- `PlaceablesState`（S→C 可靠）：`1 tick uint32`、`2 placeables repeated PlaceableState`；嵌套 `PlaceableState`：`1 id uint32`、`2 kind string`、`3 owner_id uint32`、`4 team uint32`、`5..7 pos_x/y/z double`、`8..10 normal_x/y/z double`、`11 yaw double`、`12 health uint32`、`13 max_health uint32`、`14 state uint32`（0 活跃/1 已毁）、`15 repairing bool`。新加入下一 tick、周期关键帧（默认 300 tick）、状态变化强制广播。
- `PlaceablesCommand`（C→S 可靠）：`1 action uint32`（0 Place/1 Detonate/2 RepairStart/3 RepairStop）、`2 kind string`、`3 target_id uint32`；非法/冷却/超限/无权限由房间审计并通过 `EventPlaceableDenied` 返回，不断开连接。
- `DestructionState` 字段 6 `placeable_rubble repeated RubbleBox`（工事摧毁废墟盒，旧帧省略）。
- 事件字段与联动详见 `docs/dev/placeables.md` §5；`EventKind` 50–59 为 append-only。

T32 追加：5.10 `VehicleState` 字段 14-17（`verticalSpeed`/`pitch`/`roll`/`weapons`，嵌套 `VehicleWeaponState` 字段 1-7）；5.11 `VehicleCommand` 动作 3=GunFire、4=GunReload；事件 `VehicleGunFired=39`（actor=机枪手、target=载具、text=槽名、param1=座位、param2=剩余弹药、value=初速、pos/dir）、`VehicleGunReloadStarted=40`、`VehicleGunReloadFinished=41`；新增审计原因 `height_mismatch`/`vehicle_airborne`/`not_gunner`/`gun_cooldown`/`gun_overheated`/`gun_no_ammo`/`gun_reloading`/`reload_full_mag`/`reload_no_reserve`。详见 `docs/dev/helicopter.md`。

### 5.16 小队重生信标（T28）：`BeaconRequest`（类型 29）、`BeaconState`（类型 30）与事件

`BeaconRequest`（C→S 可靠）：`1 action uint32`（0=放置）、`2 has_pos bool`、`3 pos_x double`、`4 pos_y double`、`5 pos_z double`（`has_pos=false` 时服务器使用队长权威位置；为 true 时校验范围/边界/碰撞后贴地）。

`BeaconState`（S→C 可靠，按玩家个性化冷却/可放置标记，但所有活跃信标对全员可见——敌方也能看到并摧毁；默认 10Hz `MedicalStateInterval=6` + 放置/受损/摧毁/移除/拒绝/加入强制）字段按编号升序、默认值省略：

| 字段 | 编号 | 类型 | 说明 |
| --- | --- | --- | --- |
| `tick` | 1 | uint32 | 状态对应 tick |
| `cooldown_remaining_ms` / `cooldown_total_ms` | 2 / 3 | uint32 | 接收者小队的信标冷却剩余/总时长（默认 120000ms） |
| `can_place` | 4 | bool | 接收者当前是否满足放置条件（存活、在队、队长、无冷却、无已有信标） |
| `has_active_beacon` | 5 | bool | 接收者小队是否有活跃信标 |
| `active_beacon_id` | 6 | string | 接收者小队活跃信标 id（无为空） |
| `beacons` | 7 | repeated `BeaconInfo` | 全部活跃信标（按 id 升序）：`1 id string`、`2 squad_id string`、`3 team uint32`、`4 owner_id uint32`、`5..7 pos_x/y/z double`、`8 yaw double`、`9 health uint32`、`10 max_health uint32`、`11 remaining_ms uint32`（0=无自然过期） |

T28 事件语义（可靠广播，append-only）：

| 事件 | 字段 |
| --- | --- |
| `BeaconPlaced`（60） | `actorId`=放置队长；`text`=信标 id；`param1`=队伍；`param2`=最大 HP；`pos*`=位置 |
| `BeaconDamaged`（61） | `actorId`=攻击者（0=系统）；`text`=信标 id；`param1`=剩余 HP；`param2`=最大 HP；`pos*`=位置 |
| `BeaconDestroyed`（62） | `actorId`=摧毁者；`text`=信标 id；`param1`=队伍；`param2`=最大 HP；`pos*`=位置 |
| `BeaconRemoved`（63） | `actorId`=操作者/原放置者；`text`=信标 id；`param1`=队伍；`param2`=原因码（1=过期/2=小队解散/0=其他）；`pos*`=位置 |
| `BeaconDenied`（64） | `actorId`=请求者；`text`=拒绝原因（`not_in_squad`/`not_leader`/`cooldown`/`beacon_exists`/`out_of_range`/`out_of_bounds`/`blocked`/`invalid_position`/`in_vehicle`/`dead`/`downed`/`invalid_action`）；`param1`=action；`param2`=剩余冷却毫秒 |

`shared/protocol/golden.json` 额外追加 `beacon_request`、`beacon_state`、`event_beacon_placed`、`event_beacon_destroyed`、`event_beacon_denied` 向量。详见 `docs/dev/squad-beacon.md`。

### 5.17 突击/支援专属装备（T25）：`SpecialState`（31）、`SpecialCommand`（32）与事件 65–74

- `SpecialCommand`（C→S 可靠）：`1 action uint32`（0 ShieldSet/1 MeleeSwing/2 GrappleFire/3 GrappleRelease/4 AmmoKitPlace）、`2 variant string`（工具/弹药包 id）、`3 active bool`（盾目标状态）、`4 target_id uint32`（保留）；未知 action 解码网关直接 `InvalidMessage`，业务拒绝由房间审计并经 `EventSpecialDenied` 返回。
- `SpecialState`（S→C 可靠，按玩家个性化，默认 6 tick=10Hz + 加入/变更强制）：`1 accepted bool`、`2 reason string`、`3 class_id`、`4 gadget`、`5 shield_active`、`6 shield_cooldown double`、`7 swing_cooldown double`、`8 swing_tool`、`9 grapple_active`、`10..12 grapple_anchor_x/y/z double`、`13 grapple_cooldown double`、`14 grapple_uses uint32`、`15 grapple_max_uses uint32`、`16 ammo_kit_kind`、`17 ammo_kit_uses uint32`、`18 ammo_kit_max_uses uint32`、`19 ammo_kit_cooldown double`、`20 repeated ammo_kits AmmoKitState`（`1 id`/`2 kind`/`3 owner_id`/`4 team`/`5..7 pos_x/y/z`/`8 radius`/`9 charges`/`10 max_charges`/`11 remaining_ms`）、`21 grenades`、`22 max_grenades`、`23 explosives`、`24 max_explosives`、`25 ammo_reserve`。
- `EventKind` 追加：`ShieldState=65`（actor=玩家、text=activated/deactivated、param1 active、value 冷却）、`ShieldBlocked=66`（actor=攻击者、target=持盾者、text=front/explosion、param1 武器数字 id、value 原始伤害）、`MeleeSwing=67`（actor=玩家、text=tool、param1 结果 0 空/1 部件/2 工事/3 玩家/4 地形、param2 目标参数、value 距离、pos 命中点/dir 方向）、`MeleeHit=68`（actor=玩家、target 目标、text=player/part/placeable、param1 工具数字 id、value 伤害）、`GrappleFired=69`（actor=玩家、text=grappling_hook、param1 1 已固定、value 距离、pos 锚点/dir 方向）、`GrappleReleased=70`（actor=玩家、text 原因、pos 位置）、`AmmoKitPlaced=71`（actor=拥有者、target=包 id、text kind、param1 charges、param2 team、value radius、pos）、`AmmoKitResupplied=72`（actor=拥有者、target=受益者、text kind、param1 弹药、param2 投掷物、value 爆炸物、pos）、`AmmoKitRemoved=73`（actor=拥有者、target=包 id、text 原因、pos）、`SpecialDenied=74`（actor=请求者、text 原因、param1 action、target 目标）。
- 详细规则/设计参数/客户端/E2E 见 `docs/dev/special-equipment.md`。

### 5.18 侦察专属装备（T26）：`ReconState`（33）、`ReconCommand`（34）与事件 76–80

- `ReconCommand`（C→S 可靠，独立文件 `protocol/recon.go` / `client/src/protocol/recon.ts`）：`1 action uint32`（0 Deploy/1 Control/2 Detonate/3 Recall）、`2 move_x double`（-1..1 横移）、`3 move_z double`（-1..1，-1 为前飞）、`4 vertical double`（-1..1 升降）、`5 yaw double`（目标朝向弧度）。非法数值/越界 action 由 `ValidateReconCommand` 拒绝（网关 `InvalidMessage`）；业务拒绝（权限/冷却/次数/上限/无无人机/非法输入）房间审计并经 `EventDroneDenied` 返回，不断开连接。
- `ReconState`（S→C 可靠，按接收者个性化：本人冷却/次数 + 同队可见无人机/侦测；敌方不可见任何侦察情报，默认 6 tick=10Hz + 变化/加入强制）：`1 accepted bool`、`2 reason string`、`3 class_id string`、`4 drone_active bool`、`5 drone_id uint32`、`6..8 drone_x/y/z double`、`9 drone_yaw double`、`10 drone_health uint32`、`11 drone_max_health uint32`、`12 drone_expire_ms uint32`、`13 drone_cooldown double`、`14 drone_uses uint32`、`15 drone_max_uses uint32`、`16 drone_max_active uint32`、`17 drone_scan_radius double`、`18 drone_scan_enabled bool`、`19 drone_detonate_enabled bool`、`20 drone_auto_mark bool`、`21 repeated detected DroneDetectionState`（`1 player_id`/`2 team`/`3..5 pos_x/y/z`/`6 distance`/`7 last_seen_tick`）、`22 marker_bonus bool`、`23 marker_ttl_multiplier double`、`24 marker_cooldown_multiplier double`、`25 marker_max_per_player uint32`、`26 marker_range_multiplier double`、`27 repeated drones DroneState`（`1 id`/`2 owner_id`/`3 team`/`4..6 pos_x/y/z`/`7 yaw`/`8 health`/`9 max_health`/`10 expire_ms`/`11 repeated detected`）。
- `Marker`（嵌套于 `MarkerState`，T29）追加字段 `13 recon_bonus bool`（T26 侦察加成/无人机自动标记；旧向量省略字节不变）。
- `EventKind` 追加：`DroneDeployed=76`（actor=侦察兵、target=无人机 id、text=`air_drone`、param1=HP、param2=team、value=生命周期秒、pos）、`DroneDetected=77`（仅向拥有者+同队定向投递：actor=拥有者、target=敌人 id、param1=无人机 id、value=距离、pos=敌人位置）、`DroneDetonated=78`（actor=拥有者、target=无人机 id、text=`detonate`/`expired`、param1=半径、value=步兵/结构伤害、pos=爆心）、`DroneRemoved=79`（text=`recalled`/`expired`/`owner_death`/`reset`/`disconnect`、pos）、`DroneDenied=80`（actor=请求者、text=原因、param1=action；原因：`invalid_input`/`invalid_action`/`invalid_equipment`/`cooldown`/`no_uses`/`limit_reached`/`no_drone`/`disabled`/`dead`/`riding`/`out_of_bounds`/`unavailable`）。
- Golden 追加 `recon_command_deploy`、`recon_command_control`、`recon_command_detonate`、`recon_state`、`marker_state_recon_bonus`、`event_drone_deployed`、`event_drone_detected`、`event_drone_detonated`、`event_drone_removed`、`event_drone_denied`；旧向量字节不变。详见 `docs/dev/recon.md`。

T31 追加（append-only，协议版本仍为 1）：5.12 `VehicleWeaponState` 字段 8 `cooldown double`（剩余射速冷却秒）、9 `aim_yaw double`（炮塔相对车体 yaw，rad）、10 `aim_pitch double`（炮塔俯仰，rad）；旧帧/零值省略，既有 golden 向量逐字节不变。事件 `VehicleShellExploded=75`（actor=炮手、target=载具、text=槽名 `25mm_autocannon`、param1=座位、value=爆炸半径、pos=命中点）。新增 `autocannon_25mm` 装甲伤害表条目（`shared/data/vehicles-damage.json`）。Golden 追加 `vehicles_state_apc`、`event_vehicle_shell_exploded`。详见 `docs/dev/apc.md`。
