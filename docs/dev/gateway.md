# 游戏会话网关（Game Gateway）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.1（传输）、§3.2（协议）、§4.1–4.3、§8.3/§8.4
- 关联 ADR：`docs/adr/2026-12-28-battlebit-multiplayer-authority-and-sync.md`（ADR-4）、`docs/adr/2026-12-28-battlebit-service-split-auth.md`（ADR-5）
- 实现：`server/internal/game`（网关/会话/最小 Room）、`server/internal/game/client`（Go headless 客户端）、`server/cmd/game`（服务入口）、`server/cmd/headless-client`（CLI 占位）
- 协议：`server/internal/protocol`、`docs/dev/protocol.md`

## 1. 传输与端口

| 传输 | 端口/路径 | 承载 | 说明 |
| --- | --- | --- | --- |
| WebTransport（首选） | `game` 直出 UDP（默认 `4433/udp`），路径 `/webtransport` | 可靠双向流 + datagram | HTTP/3 + TLS 1.3；Caddy 不代理 |
| WebSocket 回退 | Caddy `443/tcp` `/ws` → `game:8081` `/ws` | 单一可靠有序二进制消息流 | 同一套二进制协议帧；输入/快照也走可靠消息 |
| 健康/内部 | `game:8081` `/healthz`、`/internal/rooms`、`/internal/session`、`/internal/stats`、`/internal/debug/pprof/*` | HTTP JSON / pprof | 除 `/healthz` 外均要求 `X-Service-Token`，仅 Compose 内网可达 |

- `game` 不直连 MySQL；只从 `JWT_PUBLIC_KEY` 验签 EdDSA access token（不持有私钥）。
- WebTransport 使用独立 UDP 端口直接对外；浏览器/客户端不把 token 放在 URL。
- 生产环境用 `WT_CERT_FILE` / `WT_KEY_FILE` 指定证书（只读挂载 Caddy 数据卷共享 ACME 证书，按 `WT_CERT_RELOAD_INTERVAL` / 握手重载并支持 SIGHUP，`docs/dev/ops-runbook.md`）；未配置时 `cmd/game` 生成 ECDSA P-256 自签开发证书（7 天有效期，仅本地/测试，不可用于公网）。

### Docker Compose 要点

- `game` 暴露 `"${WT_UDP_PORT:-4433}:4433/udp"`；HTTP 8081 不发布到宿主机。
- Caddy 负责 `443/tcp`：静态站、`/api`→`api:8080`、`/ws`→`game:8081`；不代理 WebTransport。
- 相关环境变量：`JWT_PUBLIC_KEY`（必需）、`JWT_ISSUER`（默认 `battlebit-api`）、`WT_ADDR`（默认 `:4433`，`off` 可关闭）、`WT_CERT_FILE`/`WT_KEY_FILE`、`GAME_*` 限制与超时（见 `.env.example`）。

## 2. 帧格式

所有应用消息均以 1 字节 `MessageType` 开头（见 `docs/dev/protocol.md`）。

| 通道 | 帧格式 |
| --- | --- |
| WebSocket | 每个二进制 WebSocket 消息 = 一帧应用消息（保留消息边界）；文本帧拒绝 |
| WebTransport 可靠流 | 客户端打开一条双向流；每帧前缀 4 字节大端无符号长度，后跟应用帧字节；服务端在同一双向流上回写（同样带长度前缀） |
| WebTransport datagram | 一个 datagram = 一帧应用消息（无长度前缀），默认上限 1024B |

- 心跳帧：**空载荷**（WebTransport 空 datagram / WebSocket 空二进制消息，可靠流中长度前缀为 0）。服务端按 `GAME_HEARTBEAT_INTERVAL` 发送；客户端回一个空心跳帧作为 pong；任何入站帧都会刷新空闲计时。
- 首帧必须是 `Handshake`（在可靠流/WS 首条二进制消息上），后续 `ClientInput` 在 WebTransport 走 datagram、在 WS 走二进制消息。

## 3. 认证与握手流程

1. 建立连接后客户端发送 `Handshake{version, accessToken, clientVersion, capabilities, nonce}`。
2. 网关严格校验协议版本：`version != PROTOCOL_VERSION` → 回 `HandshakeAck{accepted=false, errorCode=ProtocolVersionMismatch, protocolVersion=服务端版本, message=...}` 并关闭连接。
3. 协议版本一致后，用 `JWT_PUBLIC_KEY` 验签 `accessToken`：必须为 EdDSA（Ed25519）JWT，校验签名、`alg`/`typ`、issuer（`JWT_ISSUER`，默认 `battlebit-api`）、audience（`battlebit`）、过期时间，以及非空 `sub`/`sid`（`sub` 须为数字账号 id）。失败 → 回 `HandshakeAck{accepted=false, errorCode=AuthenticationFailed}` 并关闭。
4. 成功 → 回 `HandshakeAck{accepted=true, errorCode=OK, protocolVersion=1}`，服务端将会话加入最小 Room（当前单房间，默认 `room-1`），并向房间成员广播 `Event{kind=PlayerJoined, actorId=玩家 id}`。
5. 会话：服务端接收并解码 `ClientInput` 并提交给 Room 权威仿真（见下节）；收到未知/非法消息回 `Error` 并断开；离开时广播 `PlayerLeft`。
6. Room 每 tick 在 AOI/快照阶段向每个连接发送 `AuthorityState`（默认 20Hz，datagram/WS 二进制）与按 AOI 裁剪的 `Snapshot`（近距 20Hz / 远距 10Hz；新进入 AOI 或新连接先发全量关键帧，确认基线后发 delta + 周期关键帧；可靠通道），客户端解析并回 `SnapshotAck` 推进基线/请求关键帧，见 `docs/dev/protocol.md`、`docs/dev/aoi.md`。

拒绝与错误帧发出后服务端会短暂半关闭可靠通道（WebTransport FIN / WebSocket Close）以便对端读到原因再关闭连接。

## 4. Room 权威仿真（T8）

实现：`server/internal/room`（纯确定性仿真）+ `server/internal/game/room.go`（每 Room 独立 goroutine）。

- 每 Room 一个独立 goroutine，固定 60Hz tick；每 tick 串行执行固定阶段：
  `input → movement_collision → weapons_damage → projectiles_vehicles → capture_rules → aoi_snapshot`；阶段可扩展（`Room.AddHook` 可注册阶段钩子）。`weapons_damage`/`projectiles_vehicles` 为战斗系统（T13），`capture_rules` 为 Conquest 占点/spawn lock/票数/时限/胜负/死亡扣票（T14，见下文与 `docs/dev/rules.md`）。
- 移动/碰撞消费 `shared/maps/<map>/baked/collision.json`（`mapcollision` 高度场 + 静态盒体空间哈希）。参数来自 `room.MoveConfig`（默认步行 4.5m/s、冲刺 7m/s、跳跃初速 6m/s、重力 18m/s²、胶囊半径 0.35m、高 1.7m、最大上步 0.4m、耐力）；地图尺寸/出生区由碰撞包读取（`terrain.size` / `playableSize` / `spawnZones`），不硬编码 400m。
- 实体使用 Room 内稳定 `uint32` 槽位（最低空闲槽位复用，按 id 升序模拟）；确定性 RNG 使用房间种子（`GAME_SIM_SEED`，默认 1），同种子 + 同输入序列得到完全一致状态（可回放）。
- 输入校验：协议输入不含位置/速度；拒绝 seq=0、重复/倒退 seq（`ErrStaleInput`，网关静默忽略）、非法移动轴向/NaN/Inf/未知按键位/俯仰超限/clientTick 异常跳变；每玩家输入令牌桶按 tick 时间补充（默认 burst 90、75/s），超速返回 `Error{RateLimited}` 并断开；服务端速度始终由物理参数裁剪，客户端无法超速或改位置。
- 服务端默认配置：`GAME_MAP_PATH`（可显式覆盖；缺省按房间模板的 `Map` 定位 `shared/maps/<map>/baked/collision.json`，容器镜像位于 `/app/shared/maps/...`）、`GAME_SIM_SEED`。断线/超时/超限路径会释放槽位并广播 `PlayerLeft`。
- 战斗系统（T13）：`server/internal/combat` 与 `room` 的 `weapons_damage`/`projectiles_vehicles` 阶段实现权威武器状态机、投射物弹道、伤害/护甲/爆头/距离衰减、200ms 位姿历史延迟补偿与拒绝审计；战斗事件（`ShotFired`/`CombatDamage`/`BulletImpact`/`PlayerDied`/`Reload*`/`WeaponSwitched`）可靠广播。`game.Config.WeaponsPath` / `GAME_WEAPONS_PATH` 可覆盖 `shared/data/weapons.json`。详见 `docs/dev/combat.md`。
- 武器与附件参数化（T18）：`shared/data/weapons.json` 完整 47 把武器（9 类，默认解锁，来源/设计参数标注）+ `shared/data/attachments.json`（7 类槽位/25 附件，add/mul 修饰模型）；`combat.Config` 加载并校验两份数据，`classes.Catalog.Resolve` 校验兵种武器池与附件合法组合，服务器计算有效参数并用于射速/弹药/换弹/ADS/切枪/散布/后坐/投射物/伤害。握手字段 12、`LoadoutRequest` 字段 6、`LoadoutState` 字段 16 追加附件选择字符串；非法附件组合返回 `InvalidLoadout`（握手）或 `LoadoutState.accepted=false` + 审计（运行中）。详见 `docs/dev/weapons.md`。
- Conquest 规则与基础重生（T14）：`server/internal/rules` + `room.capture_rules` 实现地图驱动的 4–5 据点占点（先回退到 0 再反转、多人加速封顶）、spawn lock（敌方存活进入据点即锁定、离开解除）、每队默认 500 票/30 分钟/据点差 0.5 票每秒掉票、死亡扣 1 票、票尽或时限票高者胜、时间到票同按 `tieRule`（默认平局/可选加时）、5s 重生冷却与基地/己方据点出生点选择；规则参数来自 `shared/data/rules.json`（`GAME_RULES_PATH` 或 `GAME_INITIAL_TICKETS`/`GAME_MATCH_DURATION_SECONDS`/`GAME_RESPAWN_DELAY_SECONDS`/`GAME_TIE_RULE` 覆盖，均为可调设计参数）。房间每 6 tick 及状态变化时向每个连接下发个性化 `MatchState`（消息类型 10），收到客户端 `RespawnRequest`（类型 11）后调用 `Room.RequestRespawn`，拒绝时产生 `RespawnDenied` 事件与房间审计但不发连接错误；结算广播 `MatchEnded` 事件并提供 `Room.MatchResult()` / `Server.RoomSimulation().MatchResult()` 供 T16 消费。详见 `docs/dev/rules.md`。
- 单人可玩 Bot 自动填充（#161）：官方 `conquest-256` 预设默认每队 6 个服务端权威 AI Bot（共 12，`GAME_BOTS_PER_TEAM` 或 `RoomTemplate.BotsPerTeam` 可配，`0` 关闭）；真人加入对应队伍时 Bot 自动让位、离开后补足，空房不计时且仍按延迟回收。Bot 走既有输入/移动/战斗/占点/医疗/重生/规则路径，会前往并占领据点、交火/换弹/倒地/重生；不生成自身出站帧、不计入 MatchParticipants；`GAME_SIM_BOTS>0` 仍优先用于压测显式机器人。详见 `docs/dev/solo-bots.md`。
- 占位实体（T12）：`GAME_PLACEHOLDERS`（默认 0，范围 0–1024）让 Room 生成确定性非会话占位实体（用于 256 渲染风洞/基准）；占位实体参与 AOI/快照但不接受输入、不发 `AuthorityState`，`Placeholders>0` 时网关自动抬高 outbound 可靠帧上限（`128+32*placeholders`）以容纳 256 实体关键帧/delta，详见 `docs/dev/render-benchmark.md`。
- 五兵种与配装（T17）：`server/internal/classes` 加载 `shared/data/classes.json`（`game.Config.ClassesPath` / `GAME_CLASSES_PATH` 可覆盖）；握手字段 7..11 可携带兵种/主副武器/装备/护甲，Room 池分配时校验并 `Room.JoinWithLoadout` 立即应用（非法返回 `HandshakeAck{errorCode=InvalidLoadout}` 且不占槽位/队列）。会话收到 `LoadoutRequest`（类型 13）调用 `Room.RequestLoadout`，校验通过存为待重生配装，非法请求写入 `LoadoutRejectCounts/Log` 并通过 `LoadoutState`（类型 14）`accepted=false` 返回原因而不断开；加入/请求/重生时可靠下发个性化 `LoadoutState`，重生应用配装并广播 `PlayerLoadoutChanged` 事件。Room 每队自动指派队长并支持 `SetCaptain`（任意兵种）。客户端 `LoadoutPanel` 本地校验/保存配装，HUD 显示兵种与队长标识。详见 `docs/dev/classes.md`。
- 载具（T30）：`projectiles_vehicles` 阶段执行 `server/internal/vehicles` 简化地面物理（油门/刹车/转向/坡度/贴地/扫掠碰撞/参数化边界）、座位裁决与乘员位置跟随；房间按地图 `vehicleSpawns` 生成载具（本票 `truck` 6 座无武装），`RequestVehicleCommand` 处理 `VehicleCommand`（类型 18）并可靠广播 `VehiclesState`（类型 17，10Hz + 变化强制）与 `VehicleEntered/Exited/SeatChanged/Damaged/Destroyed/Denied/Spawned` 事件；死亡/断线/摧毁自动清座，`ApplyVehicleDamage` 预留护甲伤害接口。详见 `docs/dev/vehicles.md`。
- 破坏系统（T21）：`server/internal/destruction` + `room.projectiles_vehicles` 集成部件级 HP/材质伤害表、爆炸 LOS 遮挡衰减、坍塌阈值（默认 60% 可配）/关键承重件规则、废墟简化碰撞盒与动态 `mapcollision.World` 盒体替换；`Room.Join`/关键帧请求/周期关键帧/坍塌时发送可靠 `DestructionState`（消息类型 12），进行中发送 `PartDamaged`/`PartDestroyed`/`StructureCollapsed` 可靠事件；`Room.Digest` 纳入破坏状态，`ResetDestruction`/空房新建重置。配置 `shared/data/destruction.json`，`GAME_DESTRUCTION_PATH` 可覆盖。详见 `docs/dev/destruction.md`。
- 小队系统（T27）：`Room.RequestSquad` 处理客户端 `SquadRequest`（消息类型 16），权威 8 人小队/队长转移/清理/审计；每次 tick 按 `SquadStateInterval`（默认 6 = 10Hz）或成员变化时向各连接发送个性化 `SquadState`（类型 15），小队成员通过 AOI 常发集合始终同步；详见 `docs/dev/squad.md`。
- 完整医疗与重生点（T20）：会话收到 `MedicalRequest`（类型 25）调用 `Room.RequestMedicalAction`，拒绝写入 `MedicalRejectCounts/Log` 并广播 `MedicalDenied` 而不断开；Room 在 `capture_rules` 阶段先运行医疗计时/流血/治疗，再执行 T14 死亡扣票（倒地/被救起不扣票，流血死亡/放弃扣 1 票），每 6 tick 及状态变化下发个性化 `MedicalState`（类型 26），并在 `MatchState`/`SpawnOption` 中提供基地/己方据点(spawn lock)/小队成员/信标/载具及自定义 `SpawnProvider` 重生点与不可用原因；配置来自 `shared/data/medical.json`（`GAME_MEDICAL_PATH`/`GAME_MEDICAL_BEACON_DEMO`/`GAME_MEDICAL_VEHICLE_DEMO`），详见 `docs/dev/medical.md`。
- 小队重生信标（T28）：会话收到 `BeaconRequest`（类型 27）调用 `Room.RequestSquadBeacon`，仅队长可放置（任意兵种），权威校验存活/队伍/冷却（默认 2 分钟）/同队唯一/范围/边界/碰撞/阻挡，拒绝写入 `BeaconRejectCounts/Log` 并广播 `BeaconDenied` 不断开；信标可被敌方子弹/爆炸（T21 LOS 衰减）摧毁，摧毁后重新计满冷却；广播 `BeaconPlaced/Damaged/Destroyed/Removed/Denied` 事件与全员可见的个性化 `BeaconState`（类型 28，10Hz + 变化强制），新加入玩家同样获得全量信标列表；小队成员/信标接入 T20 `SpawnProvider` 重生点并拒绝敌方/非本小队（`beacon_not_owned`/`not_squad_member` 审计）。配置来自 `shared/data/medical.json` 及 `GAME_SQUAD_BEACON_COOLDOWN_SECONDS`/`GAME_SQUAD_BEACON_HEALTH` 覆盖，详见 `docs/dev/squad-beacon.md`。
- 社交（T29）：`Room.RequestChat` / `Room.RequestMarker` 处理 `ChatSend`（类型 19）与 `MarkerRequest`（类型 21），可靠流按频道/可见性个性化投递 `ChatMessage`（类型 20）与 `MarkerState`（类型 22）；权威校验长度/控制字符/频道隔离/每频道令牌桶限流、标记位置/冷却/上限/TTL/可见范围，拒绝只审计并向请求者回 `EventChatRejected`/`EventMarkerRejected`，不断开连接。配置 `game.Config.RoomChat` / `RoomMarker` 与 `GAME_CHAT_*` / `GAME_MARKER_*` 环境变量；详见 `docs/dev/social.md`。
- 语音路由（T40）：会话收到 `VoiceFrame`（消息类型 9，WT datagram / WS 二进制消息）后由 `handleVoice` 校验单帧/载荷上限、speaker 归属与独立令牌桶（默认 50 帧/秒），交给 `Room.RouteVoice` 按权威位置/小队过滤（空间 25m、敌我皆可听、含倒地、每监听者最近 8 路；小队仅同队员全图；死亡禁言；未入队拒绝）；仅内存转发原始帧，不解码/不混音/不落盘。出站走每会话有界低优先级队列，WS 回退用 `writeMu.TryLock` 在游戏状态写入时直接丢弃语音帧保证游戏状态优先；计数通过 `Server.VoiceMetrics()` 暴露。配置 `game.Config.Voice` / `GAME_VOICE_*` 环境变量；详见 `docs/dev/voice-server.md`。
- 兴趣管理与快照（T9）：`server/internal/aoi` 维护 64m 空间网格、AOI 128m（16m 滞回，144m 离开）、近距 ≤64m 20Hz / 远距 10Hz（`room.Config.AOI` 可配 `NearHz`/`FarHz`/`NearRadius`/`KeyframeInterval`）；自己、小队、据点、事件等常发实体通过 `room.Room.SetAlwaysSend` 占位接口注入，不因距离被裁剪。`server/internal/room` 在 `aoi_snapshot` 阶段按连接生成 keyframe/delta，`SnapshotAck`（类型 8）由网关可靠通道交给 `Room.ackSnapshot` 推进已确认基线/请求关键帧；无 ack 时退回关键帧以兼容旧客户端。带宽报告见 `docs/dev/aoi-report.md`。

## 5. 限制与超时（默认值，可配置）

| 配置项 | 环境变量 | 默认 | 行为 |
| --- | --- | --- | --- |
| 可靠/WS 单帧上限 | `GAME_MAX_RELIABLE_MESSAGE` | 4096B | 超限回 `ErrorMessageTooLarge` 并断开（WS 可能由库直接关闭） |
| WebTransport datagram 单帧上限 | `GAME_MAX_DATAGRAM_MESSAGE` | 1024B | 超限回 `ErrorMessageTooLarge` 并断开 |
| 每连接消息速率 | `GAME_RATE_BURST` / `GAME_RATE_PER_SEC` | 240 条 / 120 条/秒 | 令牌桶；超限回 `ErrorRateLimited` 并断开（握手前首帧不计入） |
| 握手超时 | `GAME_HANDSHAKE_TIMEOUT` | 5s | 首帧未到即关闭连接，不占会话 |
| 心跳间隔 | `GAME_HEARTBEAT_INTERVAL` | 5s | 服务端发空心跳帧 |
| 空闲超时 | `GAME_IDLE_TIMEOUT` | 30s | 超过该时长无任何入站帧（含心跳回应）→ 回 `ErrorIdleTimeout` 并断开 |
| 最大并发会话 | `GAME_MAX_SESSIONS` | 256 | 满员回 `HandshakeAck{errorCode=ServerFull}` 并关闭 |
| 单账号并发会话 | `GAME_MAX_SESSIONS_PER_ACCOUNT` | 1 | 按 JWT `sub` 统计活跃会话；超限回 `HandshakeAck{errorCode=TooManySessions(10)}` 并写审计 `gateway.session_rejected reason=account_session_limit`；关闭旧会话后可重连 |
| 写超时 | 固定配置（默认 5s，测试可调） | 5s | 可靠写阻塞上限 |

所有断线/超时/超限路径都会关闭传输、注销会话、移出 Room 并回收 goroutine；`Server.Close()` 等待所有会话 goroutine 退出。

## 6. 错误码（新增，追加式）

`protocol.ErrorCode` 在原有 0–2 基础上追加（TS 侧 `client/src/protocol/version.ts` 同步）：

| 值 | 名称 | 含义 |
| --- | --- | --- |
| 0 | `OK` | 成功 |
| 1 | `ProtocolVersionMismatch` | 协议版本不匹配 |
| 2 | `AuthenticationFailed` | 缺失/非法/过期/验签失败 token |
| 3 | `RateLimited` | 单连接消息速率超限 |
| 4 | `MessageTooLarge` | 单帧超过大小上限 |
| 5 | `IdleTimeout` | 空闲超时 |
| 6 | `InvalidMessage` | 非法帧/消息类型/解码失败 |
| 7 | `ServerFull` | 并发会话已满（HandshakeAck） |
| 10 | `TooManySessions` | 同账号并发会话超限（HandshakeAck，T42） |

## 7. Headless 客户端

Go 包：`github.com/devcxl/battlebit/server/internal/game/client`

```go
opts := client.Options{
    AccessToken:   token,
    ClientVersion: "headless-0.1.0",
    TLSConfig:     &tls.Config{InsecureSkipVerify: true}, // 仅本地自签证书测试
}
c, err := client.DialWebSocket(ctx, "ws://localhost:8081/ws", opts)
// 或 client.DialWebTransport(ctx, "https://localhost:4433/webtransport", opts)
defer c.Close()
// c.Ack() 为已接受的 HandshakeAck；首条应用事件为 Event{PlayerJoined}
frame, err := c.Recv(ctx)
err = c.SendInput(ctx, protocol.ClientInput{Seq: 1, MoveZ: -1})
err = c.SendRespawnRequest(ctx, protocol.RespawnRequest{SpawnID: "base"}) // T14 重生请求
```

- `DialWebSocket` / `DialWebTransport` 完成连接 + 首帧握手；拒绝时返回 `*client.HandshakeError`（含服务端 `HandshakeAck`）。
- 客户端自动回应服务端心跳（`Options.DisableAutoHeartbeat=true` 可关闭，用于空闲超时测试）。
- `Recv` 返回可靠/数据帧（心跳已内部处理）；`SendInput` 在 WebTransport 走 datagram，在 WS 走二进制消息。

CLI 占位：

```bash
cd server
go run ./cmd/headless-client -transport ws -url ws://localhost:8081/ws -token "$TOKEN"
go run ./cmd/headless-client -transport wt -url https://localhost:4433/webtransport -token "$TOKEN" -insecure
```

## 8. 测试与验证

```bash
cd server
go test ./...
go build ./...
```

`server/internal/game` 测试使用真实 `httptest` WebSocket 与真实 WebTransport UDP 监听 + 自签 ECDSA P-256 测试证书，覆盖：

- 两条传输首帧认证成功、进入最小 Room、发送输入、断线后会话/房间人数归零；
- 缺失/非法/错误密钥/过期 token、协议版本不匹配被拒（`HandshakeAck` 可识别错误码），不产生会话；
- 超速触发 `RateLimited` 并断开；超可靠帧/超 datagram 帧触发 `MessageTooLarge`/断开；
- 心跳保活与空闲超时（无心跳回应时回 `IdleTimeout` 并清理）；
- 握手超时、反复连接/断线、原始 WebSocket 突然断开后服务不崩溃、会话与房间计数归零，且可继续接受新会话。

不依赖 MySQL 或外部网络。

## 8. 官方房间池与服务器发现（T7）

- 配置化官方房间池：`game.Config.RoomPool`（环境变量 `GAME_ROOM_*`）定义单个官方房间模板。预设 `GAME_ROOM_PRESET=debug-400m`（默认：`training-400m` / `conquest` / 32 人 / `queue` / `MaxRooms=8`）或 `conquest-256`（`saltline-2km` / `conquest-256` / 256 人 / `new_room` / `MaxRooms=4`）；`GAME_ROOM_MAP`、`GAME_ROOM_MAP_PATH`、`GAME_ROOM_MODE`、`GAME_ROOM_MAX_PLAYERS`、`GAME_ROOM_FULL_POLICY`（`queue` 排队或 `new_room` 满员自动开新房）、`GAME_ROOM_MAX_ROOMS`、`GAME_ROOM_INITIAL_ROOMS`（默认 1）、`GAME_ROOM_EMPTY_RECLAIM_DELAY`（默认 30s 空房延迟回收）可逐项覆盖预设。`RoomTemplate.MapPath` 未设置时按 `Map` 自动定位碰撞包。
- 生命周期：启动时创建 `InitialRooms` 个房间；玩家握手携带 `Handshake.roomId` 时只能加入指定房间（不存在/已回收返回 `HandshakeAck{errorCode=RoomNotFound}`）；未指定时按顺序选择有容量的房间，满员按策略进入 FIFO 排队或新建房间（达到 `MaxRooms` 后排队）。空房在后台 janitor goroutine 中超过 `EmptyReclaimDelay` 后从池中移除，之后的新玩家按需创建新房间（id 递增如 `room-2`）。
- 排队：满员时 `HandshakeAck{accepted=true, queued=true, queuePosition=N}`；有玩家离开/房间腾出容量时按 FIFO 自动分配，并向该会话发送 `Event{RoomAssigned, text=roomId}`，随后广播 `PlayerJoined`。所有容量判断在 RoomPool 互斥锁 + Room 保留成员下串行，避免并发超员。
- `GET /internal/rooms` 返回实时 `{rooms:[{id,map,mode,players,maxPlayers,status,queue}]}`（`status`: `empty` / `open` / `full`）；`/internal/rooms` 与 `/internal/session` 均要求 `X-Service-Token` 头，值来自 `SERVICE_TOKEN`（未配置时使用开发默认 `battlebit-dev-service-token`，生产必须显式设置，api 与 game 使用同一值）。
- `api` 的 `GET /api/servers` 需要玩家 JWT（`Authorization: Bearer`），带服务令牌查询 `GAME_INTERNAL_URL/internal/rooms`，并按 `SERVERS_CACHE_TTL`（默认 1.5s，1–2s）缓存；`game` 不直连数据库。
- 服务间 `game → api` 的 `POST /internal/matches`（T16 对局结算上报，失败指数退避重试、`matchId` 幂等）同样约定使用 `X-Service-Token`（或 `Authorization: Bearer`）与 `SERVICE_TOKEN`；详见 `docs/dev/match-records.md`。
- 浏览器客户端登录后在服务器列表展示地图/模式/人数/状态/排队，点击加入通过 `/ws` 握手携带房间 id；满员显示排队位置并在被分配后自动进入房间。
- Go headless：`client.Options.RoomID` 指定房间；`client.ListServers(ctx, apiURL, token, tlsConfig)` 查询服务器列表；`cmd/headless-client` 支持 `-list-servers -api-url`、`-room`、`-wait-room`。
- 压测与监控（T10）：`cmd/loadtest` 与 `scripts/loadtest.sh`（256 并发/30m/24h、Room 内模拟 bots、报告输出与预算断言），`/internal/stats`（tick p95/p99、CPU/内存、带宽、AOI 快照、goroutine）与 `/internal/debug/pprof/*`（服务令牌保护）；Room 内不联网 bots 通过 `GAME_SIM_BOTS` 或 `cmd/loadtest -mode room-sim` 启用，默认 0 不影响正常模式。详见 `docs/dev/loadtest.md`。
