# 语音服务端路由与社交界面（T40 / Issue #92）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.8（语音与社交玩法规则）、§7.9（语音实现）、§3.1（传输）、§3.4、§5.1
- 关联文档：`docs/dev/voice-client.md`（T39 客户端语音链路）、`docs/dev/protocol.md` §4.6 `VoiceFrame`（类型 9）、`docs/dev/gateway.md`、`docs/dev/squad.md`、`docs/dev/medical.md`
- 服务端：`server/internal/voice/`（纯路由过滤）、`server/internal/room/room_voice.go`、`server/internal/game/voice.go`、`server/internal/game/session.go`、`server/internal/game/ws.go`、`server/internal/game/webtransport.go`、`server/cmd/game/main.go`
- 客户端：`client/src/voice/`（VoiceClient / VoicePanel / VoiceSocialHud / gateway-bridge / transport / devices / settings）、`client/src/net/game-client.ts`、`client/src/ui/NetPanel.tsx`、`client/src/ui/BattleHud.tsx`
- 测试：`server/internal/voice/router_test.go`、`server/internal/game/voice_test.go`、`server/internal/game/voice_priority_test.go`、`client/src/voice/*.test.ts(x)`、`client/src/net/game-client-voice.test.ts`、`client/e2e/voice.spec.ts`

## 1. 服务端路由（不解码 / 不混音 / 不落盘）

服务端只解析 `VoiceFrame` 头部并校验，保留原始帧字节转发；不解码 Opus、不混音、不录音、不写任何音频文件或磁盘缓存，仅在内存中跟踪活跃说话者与计时/计数。

| 频道 | `channel` | 路由规则 |
| --- | --- | --- |
| 空间 | 0 | 以权威 `Room` 玩家位置计算 3D 距离（含高度差，默认 ≤25m 可配）；**敌我皆可听**，不按队伍过滤；倒地（`Downed`）可说话也可收听；同一小队/敌方无差异；每个监听者只收到**最近 8 个活跃说话者**（按距离升序、距离相同按玩家 id 升序，超出不转发并计入 `droppedMaxSpeakers`）；不转发给自己 |
| 小队 | 1 | 仅同一小队成员（`SquadOf` 权威小队 id 相同），**全图不限距离**；不按队伍/距离过滤；未加入小队发送小队语音被拒绝并计数 `droppedNotInSquad`；跨小队隔离 |

- **说话者校验**：`SpeakerID` 必须等于该连接认证会话绑定的权威玩家 id（`playerID`）；不匹配视为伪造，丢弃并计数 `droppedForged`，不踢连接。
- **状态规则**：死亡玩家（`Dead`）禁言（所有频道丢弃并计数 `droppedDead`）；倒地玩家可语音（T20 医疗状态）；空间语音活跃集合按 `ActiveWindow`（默认 1s）过期；玩家离开/断线时从房间成员与活跃说话者集合移除（无幽灵说话者）。
- **单帧上限**：默认 Opus 载荷 ≤200B（`GAME_VOICE_MAX_PAYLOAD_BYTES` 可配），单帧总长 ≤1024B（`GAME_VOICE_MAX_FRAME_BYTES`）；超限丢弃并计数，不崩溃、不断开连接。协议本身仍允许最大 1000B 载荷（T39 兼容）。
- **限流**：每客户端独立令牌桶默认 burst 50 / 50 帧每秒（`GAME_VOICE_RATE_BURST` / `GAME_VOICE_RATE_PER_SEC`）；语音帧使用独立限流器，不会触发全局 120/s 消息限流断开；超限静默丢弃并计数 `droppedRateLimit`。
- **计数审计**：`Server.VoiceMetrics()` 暴露 `forwarded` 与各类 `dropped*` 计数（无效帧、超帧、超载荷、伪造 speaker、限流、死亡、未入队、超出 25m、最近 8 路上限、队列满、WS 拥塞、无房间）；不保存载荷内容。
- 配置项（`game.Config.Voice` / 环境变量）：`MaxDistance`（25）、`MaxSpeakersPerListener`（8）、`MaxPayloadBytes`（200）、`MaxFrameBytes`（1024）、`RatePerSecond`（50）、`RateBurst`（50）、`ActiveWindow`（1s）、`QueueSize`（16）。

### 1.1 传输与低优先级

- 入站：`VoiceFrame`（消息类型 9）在 WebTransport 走 datagram，在 WS 回退走二进制消息；网关在大小检查后优先分流到 `handleVoice`（独立限流，非法/超限只丢不踢）。
- 出站：每个会话有有界低优先级语音发送队列（默认 16 帧，`enqueueVoice` 非阻塞，队满丢弃并计数 `droppedQueueFull`）；独立 `voiceSender` goroutine 发送，不阻塞会话读循环与游戏 tick。
- 同一连接内语音低于游戏状态优先级：
  - WebTransport 走 datagram（best-effort，不占可靠流）；
  - WebSocket 回退的 `SendVoice` 使用 `writeMu.TryLock()`：当可靠游戏状态/事件/输入正在写连接时，语音帧直接作为拥塞丢弃（`errVoiceCongested`，计数 `droppedCongested`），不会让游戏状态排队等待语音。
- 游戏状态仍走原有可靠流/快照/输入路径，行为不变。

### 1.2 说话指示设计（不新增协议消息）

说话指示由接收端根据**实际收到的有效语音帧**推断：`VoiceClient` 记录每个 `speakerId:channel` 最后帧时间，`VOICE_SPEAKING_TIMEOUT_MS = 1000ms` 超时自动消失；本地正在发送则用 `transmitting` 状态显示。该设计无需新增 golden 或协议消息（append-only 协议保持类型 9 不变），服务器只转发有效帧，因此伪造/被过滤/被限流的帧不会产生说话指示。房间/会话关闭时客户端连接断开，说话列表随会话清理。

## 2. 客户端接入真实网关

- `GameSession`（现有真实网关 WS 会话）新增语音链路：
  - 收到 `MessageType.Voice` 时调用 `decodeVoiceFrame` 并分发给 `onVoiceFrame` 订阅者；
  - `sendVoiceFrame` / `createVoiceGatewayLink()` 把 `VoiceFrame` 编码为同一帧格式的一条二进制 WS 消息（WS 回退路径），`kind()='ws-fallback'`；
  - 本地 `playerId` 从 `PlayerJoined`/`AuthorityState` 解析并通过 `onPlayerIdChange` 通知；
  - `VoiceGatewayLink` 抽象同时支持 `wt-datagram`/`ws-fallback` 帧字节封装（`GatewayVoiceTransport`），后续浏览器 WebTransport 接入只需实现同一 link。
- `NetPanel` 在连接/断开时通过 `gateway-bridge` 注册/清理 `GatewayVoiceTransport`、本地玩家 id；`VoicePanel` 注册当前 `VoiceClient`，使其在启用时优先使用真实网关链路（未加入房间或断开时回退 T39 loopback/BroadcastChannel 本地传输）。
- `VoiceClient.setSelfSpeakerId(playerId)` 绑定会话玩家 id，确保服务端 speaker 归属校验通过。
- 保留 T39 全链路：AudioWorklet/ScriptProcessor 采集 → RNNoise → WebCodecs Opus 编码 → 抖动缓冲 → WebCodecs Opus 解码 → Web Audio 播放；降级路径（WebCodecs 不支持、麦克风拒绝仅听不说、RNNoise 失败回退）保持不变。

## 3. 设置与 HUD / 计分板 UI

`VoicePanel`（页面「语音」面板）与 `VoiceSocialHud`（嵌入 `BattleHud`）：

| 功能 | UI / 行为 |
| --- | --- |
| 总开关 | `voice-enabled-toggle`：关闭调用 `disable()` 并持久化 `enabled=false`，开启重新启用 |
| 输入设备选择 | `voice-input-device`：`enumerateDevices` 列出 `audioinput`（`voice-refresh-devices` 刷新），选择后保存 `inputDeviceId` 并以 `deviceId:{exact}` 重新申请麦克风 |
| PTT 改键 | 保留 `voice-set-spatial-key` / `voice-set-squad-key`，默认 V 空间 / B 小队，可分别录制新键并持久化 |
| 输入增益 / AGC | `voice-input-gain`（0–3）、`voice-agc`（重新申请麦克风应用 `autoGainControl`） |
| 主/空间/小队音量 | `voice-master-volume` / `voice-spatial-volume` / `voice-squad-volume`（0–2），播放时相乘 |
| 单玩家静音 | `voice-mute-<id>` 与 HUD `hud-voice-mute-<id>`；按玩家 id 写入 `localStorage`（`battlebit.voice.settings.v1.mutedPlayers`），同时丢弃该玩家待播放缓冲与后续帧 |
| 说话指示 | 面板 `voice-speaking-<id>`、HUD `hud-voice-speaking-<id>`（🔊 + 频道 + 玩家），超时消失；HUD 花名册同时列出小队成员与静音入口 |
| 状态/降级提示 | 保留生命周期、降级提示、麦克风真实参数、降噪模式、统计与传输种类显示 |

## 4. 测试与验证

服务端：

```bash
cd server && go test ./... && go build ./...
```

- `internal/voice`：空间 25m/敌我皆可听/倒地可语音/死亡禁言、最近 8 路筛选、小队仅队员全图、跨小队隔离、未入队拒绝。
- `internal/game/voice_test.go`（真实 Go headless 客户端，**WebSocket 与 WebTransport 双传输**）：空间近距敌我转发/远处不转发、倒地仍可转发、死亡禁言、伪造 speaker 拒绝、小队跨距离仅同队员/跨小队隔离、限流丢弃不断开连接、单帧载荷上限、转发后输入通道仍正常。
- `internal/game/voice_priority_test.go`：WS 游戏状态写入持锁时语音 `errVoiceCongested` 丢帧；会话语音队列有界非阻塞。
- 不落盘：服务端语音路径只操作内存字节与计数，无文件写入/录音代码。

客户端 vitest：

- 设置/设备/AGC/增益/音量/PTT 改键/总开关/单玩家静音持久化与说话超时；
- `GatewayVoiceTransport` 经真实 `GameSession` WS link 收发 `VoiceFrame`（二进制消息、speakerId 绑定、玩家 id 通知）；
- `VoicePanel` 新设置控件与说话/静音列表；`VoiceSocialHud` 说话指示与静音入口；
- 保留全部 T39 语音与既有功能测试。

浏览器 E2E（`client/e2e/voice.spec.ts`，`playwright.voice.config.ts`，假麦克风设备）：

- 单页 loopback 全链路、双标签页 WT datagram 传输；
- 双标签页 **WS 回退**传输、说话指示出现、单玩家静音持久化到 localStorage；
- RNNoise 回退、WebCodecs 不支持禁用、麦克风拒绝仅听不说。

已知限制：浏览器 `GameSession` 当前仅实现 WebSocket 回退连接；真实 WebTransport 语音路径由 Go headless 网关集成测试覆盖，`GatewayVoiceTransport` 已保留 `wt-datagram` 封装接口，待浏览器 WebTransport 会话接入时复用。
