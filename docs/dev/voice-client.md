# 客户端语音链路（Voice Client）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.8（语音规则）、§7.9（语音实现）
- 关联协议：`docs/dev/protocol.md` §4.6 `VoiceFrame`（类型 9）、`shared/protocol/golden.json`
- 实现：`client/src/voice/`、`client/src/protocol/voice.ts`、Go `server/internal/protocol/voice.go`
- 测试：`client/src/voice/*.test.ts(x)`、`server/internal/protocol/voice_test.go`、`client/e2e/voice.spec.ts`

## 1. 链路总览

```
麦克风 (getUserMedia, 48kHz mono)
  → AudioWorklet 采集（960 样本 / 20ms 帧，混为单声道）
  → RNNoise WASM 降噪（默认开启，可关；480 样本子帧 ×2）
  → WebCodecs AudioEncoder('opus', 20ms, 24–32kbps 可配)
  → VoiceFrame（11B 小包头 + Opus 载荷）
  → VoiceTransport：WT datagram / WS 回退二进制消息（当前 T39 提供 Loopback / BroadcastChannel 模拟）
  → 接收端按说话者独立自适应 jitter buffer（60–80ms 目标、150ms 上限）
  → WebCodecs AudioDecoder('opus') → Web Audio 播放调度
```

服务端路由与过滤（空间 25m 最近 8 路、小队全图、不解码不混音）由 T40 接入（见 `docs/dev/voice-server.md`）；客户端 `GatewayVoiceTransport` 经真实网关会话收发 `VoiceFrame`（WS 回退二进制消息 / WT datagram 封装接口），`LoopbackVoiceTransport` / `BroadcastChannelVoiceTransport` 保留用于本地回环与双标签页验证，统一经过真实语音帧编码/解码。

## 2. 模块与职责

| 文件 | 职责 |
| --- | --- |
| `client/src/protocol/voice.ts` | 与 Go 双端一致的 `VoiceFrame` 编解码、WT datagram / WS 二进制封装 helper |
| `voice/capabilities.ts` | 运行时探测 `AudioEncoder`/`AudioDecoder` 与 `isConfigSupported`（Opus 48kHz mono）；不支持时明确禁用并提示，不回退 WebRTC |
| `voice/worklets/voice-capture-worklet.js` | AudioWorkletProcessor：输入混单声道、累积 20ms 帧，向主线程 postMessage；输出静音避免回授 |
| `voice/capture.ts` | 优先 AudioWorklet（`?url` 由 Vite 打包），失败回退 ScriptProcessor（主线程按 960 样本切帧） |
| `voice/rnnoise.ts` | RNNoise WASM 加载器（动态导入 `@shiguredo/rnnoise-wasm`）与处理器；16-bit PCM 缩放、480 样本子帧、失败回退 |
| `voice/codec.ts` | WebCodecs `AudioEncoder('opus')` / `AudioDecoder('opus')` 封装，`AudioData` f32-planar 输入、解码输出下混单声道 |
| `voice/jitter-buffer.ts` | 每说话者 `AdaptiveJitterBuffer`（排序、过期丢弃、丢包衰减隐藏、连续丢失静音、自适应目标延迟） |
| `voice/playback.ts` | Web Audio 播放调度（`AudioBuffer` 背靠背排程 + 主音量增益） |
| `voice/transport.ts` | `VoiceTransport` 接口、内存 Loopback Hub、跨标签页 BroadcastChannel（不可用时回退内存 Hub）、同帧格式 WS/datagram helper |
| `voice/settings.ts` | 本地 `localStorage` 设置：总开关、RNNoise 开关、码率 24–32kbps、输入增益/AGC、PTT 键位（默认 V 空间 / B 小队）、主/空间/小队音量、单玩家静音列表 |
| `voice/VoiceClient.ts` | 生命周期编排：能力探测、麦克风授权、采集/编码/降噪/传输/解码/播放、PTT 频道、降级状态、调试状态 |
| `voice/VoicePanel.tsx` | 语音状态 UI（启用/关闭、RNNoise、自听回环、PTT 按钮/改键、实际麦克风 `getSettings()`、统计）；挂载 `window.__battlebitVoice` 调试 API |
| `client/src/ui/App.tsx` | 仅追加 `<VoicePanel />`，保留现有登录/渲染/NetPanel/AudioControls |

## 3. 语音帧格式

见 `docs/dev/protocol.md` §4.6。摘要（LSB-first，88-bit 头 + 载荷）：

```
type 8 | channel 2 | frameType 2 | seq 16 | timestamp 32 | speakerId 16 | payloadLength 10 | reserved 2 | payload
```

- `channel`：0 = 空间（spatial），1 = 小队（squad）。
- `frameType`：0 = Opus（只追加）。
- `timestamp`：48kHz 采样计数；20ms 帧步进 960。
- `payloadLength`：0–1000 字节（含 11B 头后单帧 ≤1011B，满足 WT datagram ≤1024B 预算）。
- Go/TS golden 向量：`voice_frame_spatial`、`voice_frame_squad`；保持既有 T2/T6/T8/T9 向量不变。
- WS 回退：同一帧字节直接作为一条二进制 WS 消息（保留消息边界），播放端按 seq 排序并丢弃过期帧。

## 4. RNNoise 与降级策略

| 场景 | 行为 |
| --- | --- |
| `AudioEncoder`/`AudioDecoder` 缺失或 Opus 配置不支持 | 探测阶段进入 `unsupported`：禁用语音按钮与 PTT，显示明确提示；不请求麦克风，不回退 WebRTC |
| RNNoise 加载失败（WASM/网络/初始化） | `rnnoiseFailed=true`，继续采集/编码，回退 `getUserMedia` 请求的原生 `noiseSuppression`；UI 提示回退 |
| RNNoise 运行中抛错 | 销毁 RNNoise 状态、同一帧按原始 PCM 继续编码（不污染缓冲），回退原生降噪并提示 |
| 用户关闭 RNNoise | 不加载/销毁处理器；若麦克风实际 `noiseSuppression===false` 显示无降噪，否则为原生降噪 |
| 麦克风权限被拒/不可用 | 进入 `listening-only`：仍初始化解码器/播放/传输，可收听远端语音；PTT 不可用并提示“仅能收听语音” |
| AudioWorklet 加载失败 | 回退 ScriptProcessor（`createScriptProcessor(4096,1,1)` 按 960 样本切帧） |
| 麦克风实际参数 | 始终读取 `track.getSettings()` 展示真实生效的 echoCancellation/noiseSuppression/autoGainControl/sampleRate/channelCount；请求参数为 `{echoCancellation:true, noiseSuppression:true, autoGainControl:true, channelCount:1}`（AGC 可按设置开关） |
| WS 回退 | 帧编解码 helper（`sendVoiceOverWebSocket` / `receiveVoiceFromWebSocket`）与 datagram 使用相同帧格式；当前客户端模拟传输默认 `wt-datagram`，可切换 `ws-fallback` |

## 5. 抖动缓冲行为

`AdaptiveJitterBuffer`（每说话者一个，key 为 `speakerId:channel`）：

- **目标延迟**：最小 60ms、最大 80ms，按到达时间与 20ms 帧间隔偏差做 EMA，以 5ms 步长自适应；首次帧到达时锁定本段播放起点（首帧到达 + 当时目标延迟）。
- **上限**：缓冲深度上限 150ms（7 帧）；超过上限的过新帧计入 `overflowDropped` 丢弃。
- **排序/去重**：按 16-bit `seq` 环绕安全比较；重复帧 `duplicateDropped`、已播放/过期帧 `lateDropped`。
- **丢包隐藏**：缺失帧 ≤ `maxConsecutiveLoss`（默认 4 帧 = 80ms）时以最后解码样本 × 0.5^n 衰减输出（`conceal='decay'`）；超过阈值输出一帧静音（`conceal='silence'`，`silent=true`）并跳到下一个可用帧，不重传。
- **无后续帧时**：不无限伪造静音，等待数据。
- **播放调度**：`tick()` 每 20ms 推进；`VoiceClient.tick(nowMs)` 可注入确定性时钟测试。
- **静音/音量**：单玩家静音在帧入缓冲前与播放前双重过滤并清理该说话者缓冲；主/空间/小队音量在播放时相乘应用，设置本地持久化。

## 6. PTT / 频道接口

- 默认键位：空间 `KeyV`（按住）、小队 `KeyB`（按住），可在 UI 改键或 `VoiceClient.setPTTKeys(spatial, squad)`；`handleKeyDown/handleKeyUp` 忽略文本输入框，复选框/按钮聚焦不阻塞 PTT。
- 按住时生成语音帧写入对应 `channel` 标志（spatial=0 / squad=1）；同时按多键时以最后按下为准，释放后若另一键仍按住则保持发送。
- 输入增益 `inputGain` 与 AGC 请求开关来自设置。间距衰减/立体声定位留给 T40 与设置接口（当前接口已支持设置存储与音量）。

## 7. RNNoise 许可登记

| 组件 | 版本/来源 | 许可 | 说明 |
| --- | --- | --- | --- |
| `@shiguredo/rnnoise-wasm`（npm） | `2025.1.5`（`client/package.json` 依赖，`package-lock.json` 更新） | Apache-2.0 | 提供 WASM 打包与 JS 加载 API，WASM 随 npm 包分发（Vite 动态 chunk `rnnoise-*.js`），仓库不提交无授权二进制 |
| RNNoise（xiph/rnnoise） | Shiguredo 构建内含 | **BSD-3-Clause** | 算法/模型上游许可；已在规格 §7.9 与本文档登记 |
| `@sapphi-red/web-noise-suppressor` | 未引入（调研备选） | MIT（内含 shiguredo rnnoise-wasm） | 不需要，未加入依赖 |

## 8. 测试与运行

```bash
# 单测（jitter buffer、协议/golden、RNNoise 开关/失败回退、capability、codec、capture、设置、UI）
npm run typecheck
npm test -- run

# 真实浏览器 E2E（Chromium 159 实测 WebCodecs Opus 可用；假麦克风设备）
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:voice

# 全部协议/服务端校验
cd server && go test ./... && go build ./...
```

E2E 覆盖（`client/e2e/voice.spec.ts`，配置 `client/playwright.voice.config.ts`，使用 `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`）：

1. 单页本地回环自听：AudioWorklet 采集 → RNNoise → WebCodecs Opus 编码 → 传输 → 解码 → 播放，RNNoise 开关切换与 PTT 改键/频道标志；
2. 双标签页：标签 A 按小队 PTT，标签 B 经 BroadcastChannel 收到并解码播放（`speakers[].channel=1`）；
3. RNNoise 加载失败（`window.__battlebitForceRnnoiseFailure` 测试钩子）：回退原生降噪且链路继续工作；
4. 删除 `AudioEncoder`/`AudioDecoder`：明确禁用语音并显示提示；
5. 拒绝 `getUserMedia`：仅听不说提示，PTT 禁用。

调试 API（浏览器控制台 / E2E）：`window.__battlebitVoice = { getDebugState, probe, enable, disable, setRnnoiseEnabled, pressPTT, releasePTT, setEcho, tick, setMutedPlayer, setPTTKeys, setVolumes }`。

### 本地运行

```bash
npm run dev   # Vite dev server；页面下方「语音」面板
```

点击「启用语音」授权麦克风（提示佩戴耳机），勾选「本地回环自听」即可单页验证；打开两个标签页可互听（需各自启用语音）。T40 接入服务器路由后替换 `VoiceClient` 的默认 loopback transport 即可。

## 9. 验证结果与未验证项

已验证（2026-12-28，本分支）：

- 单元测试全量通过（含 51 个 voice 相关测试与协议 golden）；Go/TS 语音帧 golden 字节一致并可互解/重编。
- Chromium 159 headless + 假音频设备 E2E 5 项通过：真实 AudioWorklet、RNNoise WASM 加载与运行、WebCodecs Opus AudioEncoder/AudioDecoder 编解码、播放调度、双标签页 BroadcastChannel 传输、降级路径。

未验证/限制：

- 真实物理麦克风/扬声器采集质量、回声消除效果、Opus 跨浏览器互操作（Firefox/Safari）、真实网络抖动/延迟端到端指标未测（无设备/服务端路由）。
- RNNoise WASM 体积（构建 chunk 约 4.8MB，gzip ~3.2MB）与 CPU 占用未做压力测试；生产可考虑 SIMD/静态资源优化。
- T40 已接入服务端语音路由、25m/最近 8 路/小队过滤、WS 网关语音封装与低优先级队列；浏览器 WebTransport 会话接入仍待后续，WT 语音路径当前由 Go headless 网关集成测试覆盖。
- 说话指示由客户端基于有效语音帧与 1s 超时推断（无新增协议消息）。
