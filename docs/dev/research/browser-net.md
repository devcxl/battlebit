# WebTransport、WebCodecs Opus 与 Go 网络库可行性调研

- 票：#42（wayfinder 地图 #39）
- 调研日期：2026-12-28
- 模式：快速技术可行性查证（一手来源 + 少量第三方实测交叉核对）
- 结论用途：为 battlebit 的浏览器多人传输与空间语音选型提供依据

> 标记约定：**【事实】** 有来源支持；**【推断】** 基于事实的工程判断；**【未知】** 尚无一手证据，需要 PoC 验证。

## 1. 结论摘要

1. **WebTransport 已进入 Baseline 2026**，但 Safari 要 **26.4+**（2026-03-24 发布）才支持。桌面 Chrome/Edge 97+、Firefox 114+ 早已支持。若目标用户包含 2026 年 3 月前的 Safari/iOS，必须提供 **WebSocket 回退**。
2. **WebCodecs AudioEncoder/AudioDecoder（Opus）可用**：Chrome/Edge 94+（Opus 配置兼容表记 110+）、Firefox 130+（仅桌面，Android 不支持）、Safari 26+（2025-09）。Opus 是 WebCodecs 中跨平台最稳的音频编码选择，**无容器封装**，需要自己定义分包/时间戳协议。
3. **部署是最大风险，不是浏览器**：WebTransport 要求端到端 HTTP/3（QUIC/UDP）与 TLS 1.3。Nginx 不支持 WebTransport；Cloudflare 橙云/CDN 与 Tunnel 不转发 WebTransport 到源站；Caddy 的 WebTransport 支持仍是实验性，且截至 2026-12-28 **只在 master，未进入 2.11.x 稳定版**。最省事的部署是：**游戏源站（Go）直接用独立 UDP 端口 + 自己的证书对外提供 WebTransport**，Caddy 只负责静态站点和 WebSocket 回退。
4. **Go 生态可用但需锁版本**：quic-go v0.67.0（2026-12-20）活跃；webtransport-go v0.14.0（2026-11-29，draft-16）已恢复活跃维护，但仍是 v0.x、单一维护者、2026 年有多次内存耗尽类 CVE，且严格绑定 quic-go 版本。建议把 `webtransport-go` 与 `quic-go` 作为一组升级并盯安全公告。WebSocket 侧优先 `coder/websocket`（活跃），`gorilla/websocket` 稳定但基本处于低维护状态。
5. **语音采集**：`getUserMedia` 的 `echoCancellation`/`noiseSuppression`/`autoGainControl` 在 Chrome/Firefox 可用，但只是"请求"而非保证；**Safari 不暴露 noiseSuppression/autoGainControl 约束**（至少至 Safari 27.4），只能依赖系统默认处理或自己在 AudioWorklet 里做 DSP。采集还需要 HTTPS 安全上下文、麦克风授权与用户手势。
6. **容量粗算**（假设见 §5）：256 人全量 20Hz 快照约 **493 kbps/客户端、~126 Mbps 服务器出口**，且单帧约 3 KB 超过 WebTransport 单 datagram 实用的 ~1 KB 上限，**全量广播不可取**。做兴趣管理（同屏 32 人、delta）可降到 **~64 kbps/客户端、~16 Mbps 出口**。空间语音若客户端侧做 3D 声像、每人只收 4–8 个邻近说话人（Opus 24 kbps/人）：下行 **96–192 kbps/客户端**，服务器中继出口 **25–49 Mbps**（不转码时 CPU 压力主要在 QUIC 与快照分发，而不是音频）。

---

## 2. 目标浏览器支持现状

### 2.1 WebTransport

数据来源：MDN / caniuse / web-platform-dx web-features（访问日期 2026-12-28）。

| 浏览器（桌面） | WebTransport（流 + datagram） | serverCertificateHashes | 备注 |
| --- | --- | --- | --- |
| Chrome | 97+（2022-01） | 100+ | 当前稳定版 162；不支持 `allowPooling`、`requireUnreliable`、`congestionControl`（MDN 兼容数据）；`datagrams.writable` 为旧接口，无 `createWritable()` |
| Edge | 97+ | 100+ | 同 Chromium |
| Firefox | 114+（2023-06） | 125+ | 桌面与 Android 114+；支持 `congestionControl`、`allowPooling`；`protocols` 155+；`getStats()` 为部分实现 |
| Safari（macOS） | 26.4+（2026-03-24） | 26.4+ | 此前版本完全不支持；支持 `createWritable()`、`allowPooling`、`congestionControl`，但**不暴露 `datagrams.writable`** |
| Safari（iOS） | 26.4+ | 26.4+ | 同桌面 Safari |

- **【事实】** Baseline 2026（2026-03-24 起所有主流引擎最新版支持），全球使用率约 92%（caniuse，2026-12-28）。
- **【事实】** 规范状态为 W3C Candidate Recommendation Snapshot（2026-07-30）；底层 IETF WebTransport over HTTP/3 仍在推进，实现跟踪 draft（webtransport-go README 写 draft-16；Firefox 被 IETF 124 记录仍在从 draft-4 迁移、工作未完成）。
- **【事实】** 可选 API 成员在各引擎不一致（上表）；跨浏览器代码必须逐项特性检测，不能按规范假设全部存在。

**已知限制与坑：**

- **单 datagram 大小**：受路径 MTU 限制。第三方实测 Chrome 155 报告 `maxDatagramSize≈1211` 字节（服务端 1213），而 Chromium 2026-08 的 CL 仍保留 1024 字节的保守值；工程上以 `transport.datagrams.maxDatagramSize` 为准，并按 **~1000 B 载荷**设计分包。超出大小的写入会被浏览器**静默丢弃**（规范：resolve 但发送时跳过），不会报错。
- **datagram 是尽力而为**：不保证到达、可能乱序重复；仍受 QUIC 拥塞控制。游戏输入/快照应带序号，过期丢弃（可设 `outgoingMaxAge`/`incomingMaxAge`）。
- **【事实】** `serverCertificateHashes` 证书要求：叶证书 DER 的 SHA-256、整段有效期 ≤14 天、必须含 ECDSA P-256（不得 RSA）、不能与 `allowPooling` 同用。Chrome 要求根证书来自公共信任根（私有 CA/mkcert 不被接受，除非用 pin 或启动参数 `--webtransport-developer-mode`）。
- **【事实/第三方实测】** WebKit 与 Firefox 对 `algorithm: "SHA-256"` 的大小写比较可能按字面匹配，建议用规范小写 `"sha-256"`。
- **【事实】** 没有浏览器内的 WebTransport polyfill；缺失时只能降级到 WebSocket/WebRTC。

### 2.2 WebCodecs AudioEncoder / AudioDecoder（Opus）

| 浏览器（桌面） | WebCodecs 音频编码/解码 | 编码 `opus` | 备注 |
| --- | --- | --- | --- |
| Chrome | AudioEncoder/AudioDecoder 94+（2021-09） | 110+（caniuse 兼容表） | 长期可用；`isConfigSupported` 仍需运行时探测 |
| Edge | 94+ | 110+ | 同 Chromium |
| Firefox | 130+（2024-09） | 130+ | **仅桌面**；Firefox for Android 不支持 |
| Safari | 26+（2025-09） | 26+ | Safari 16.4–18.x 只有视频 WebCodecs；iOS 26+ 同版本支持音频 |

- **【事实】** MDN 明确推荐 **Opus** 作为 WebCodecs 音频编码首选；Opus 无需额外参数，codec string 为 `"opus"`，原生 48 kHz。AAC 编码在 Firefox 全平台、桌面 Linux 全浏览器缺失，且 Safari 的 AAC AudioEncoder 曾有解码配置错误（WebKit Bug 302253，2026-10 修复），Opus 在 Safari 实测正常。
- **【事实】** WebCodecs 需要安全上下文（HTTPS/localhost），暴露在 Window 与 dedicated worker。`AudioEncoder` 输入是 `AudioData`（PCM，`f32-planar` 等），输出 `EncodedAudioChunk`；**不做容器封装/分包/抗丢包**，需要自己打包和重组。
- **【事实】** Opus 每帧都是关键帧，20 ms 帧（48 kHz 下 960 样本）是常用配置；编码器可能合并/拆分输入块，不要假设 1 次 `encode()` 严格对应 1 个 chunk。Opus 有 pre-skip/尾部填充，实时语音场景可忽略或以连续流方式处理。
- **【事实】** 浏览器实现差异：
  - Safari 26 的多声道 Opus 解码有上限（2026-03 起 WebKit 支持 mapping family 1、最多 8 声道；16 声道 ambisonic 仍不支持）。**空间语音每路单声道不受影响**。
  - 【第三方 issue 观察】Safari 可能以采集设备实际采样率（如蓝牙设备 44.1 kHz）配置 Opus，导致跨端解码失败；工程上应显式重采样到 **48 kHz** 再编码，并用 `isConfigSupported()` 探测。
  - 【第三方兼容页】Chrome 的 `AudioEncoder` 在某些环境会延迟报错（例如移动端会话数限制），需处理 error 回调并降级。
- **【未知】** 各浏览器 Opus 编码器在同码率下的实际 CPU 占用与延迟未在本调研中实测，需 PoC 测 Chrome/Firefox/Safari 的 20 ms 帧编码延迟。

---

## 3. WebTransport 部署条件

### 3.1 网络与 TLS 要求

- **【事实】** 浏览器 WebTransport 走 HTTP/3（QUIC，**UDP**）+ TLS 1.3。服务器必须：
  1. 公网可达的 **UDP 端口**（通常 443/udp，或独立高端口）；
  2. 浏览器信任的 TLS 证书（公共 CA）或通过 `serverCertificateHashes` 使用短期自签 ECDSA P-256 证书；
  3. 支持 HTTP/3 的 WebTransport 服务端（Extended CONNECT + H3 DATAGRAM）。
- **【事实】** 防火墙/企业网络/运营商可能封 UDP 或限速 QUIC；浏览器最终会走 TCP 上的 HTTP/2/1.1 加载页面，但 WebTransport 本身不会自动回退到 WebSocket，需要应用层回退。
- **【事实】** Linux 上高吞吐 QUIC 需要调大 UDP socket 缓冲（quic-go 官方文档建议）；Caddy 部署经验也指出 443/UDP 未放行时客户端会静默走 HTTP/2。

### 3.2 Caddy

- **【事实】** Caddy 自 v2.6 起默认启用 HTTP/3（UDP 监听），无需额外指令。
- **【事实】** PR #7669「experimental WebTransport passthrough」于 **2026-10-13** 合并到 master，提供实验性的服务端 WebTransport 与反向代理透传，通过 `servers { webtransport }` 显式开启，反代上游需 `transport http { versions 3 }`（实验性 HTTP/3 upstream）。
- **【事实】** 截至 2026-12-28，latest release 为 v2.11.9（2026-11-05），**2.11.8/2.11.9 源码中没有 WebTransport 配置**（维护分支未回移该特性），因此稳定版 Caddy 目前**不能**代理或终结 WebTransport，只能用 master/未来版本构建。PR 注释也明确标注 EXPERIMENTAL，可能变更或移除。
- **【推断】** 对 battlebit 当前阶段，不把 Caddy 放在 WebTransport 链路里更稳妥：Caddy 443/TCP 提供静态站与 WebSocket 回退，Go 源站另开 UDP 端口（例如 4433/udp）直接提供 WebTransport，并单独配置证书。

### 3.3 Nginx

- **【事实】** `ngx_http_v3_module` 自 1.25.0 提供实验性 HTTP/3，但**不支持 WebTransport**：不广播 `SETTINGS_ENABLE_CONNECT_PROTOCOL`/`SETTINGS_H3_DATAGRAM`，拒绝 CONNECT 方法，不处理 `:protocol` 伪头，H3 datagram 也不适用于 WebTransport。
- **【事实】** 2025-07 Nginx 官方论坛回应：近期没有支持 WebTransport 的计划。
- **【推断】** Nginx 只能承载静态资源/WebSocket 回退，不能作为 WebTransport 入口或代理。

### 3.4 Cloudflare

- **【事实】** Cloudflare CDN（橙云）终止 HTTP/3 但不向源站透传 WebTransport；社区 2025-12 抓包未见 `SETTINGS_ENABLE_WEBTRANSPORT`，使用 CF Tunnel 也无法转发 WebTransport 会话（2024-10 报告）。
- **【事实】** Cloudflare Workers/workerd 没有入站 WebTransport API，维护者 2026-03 明确表示不在近期优先级（workerd discussion #6454）。Cloudflare 的 MoQ relay（2025-08 技术预览）是 MoQ 协议而不是通用 WebTransport 托管。
- **【推断】** 若要保留 Cloudflare 代理（WAF/DDoS），只能让 WebTransport 走 **DNS-only（灰云）子域名直达源站**，或放弃 WebTransport 走 WebSocket；【未知】Cloudflare 是否会在 2027 年前支持 WebTransport 代理，无公开时间表。

### 3.5 部署方案对比

| 方案 | 可行性 | 代价/限制 |
| --- | --- | --- |
| Go 源站独立 UDP 端口 + 公共证书 | **推荐** | 需暴露源站 UDP 端口、单独管理证书/防火墙；Cloudflare 只能灰云 |
| Caddy master + `servers { webtransport }` | 实验可用 | 非稳定版，需自建；上游也要 HTTP/3；仅实验特性 |
| Nginx | 不可行 | 不支持 Extended CONNECT/H3 datagram |
| Cloudflare 橙云/Tunnel/Workers | 不可行（针对 WebTransport） | 只能灰云直连或用 WebSocket |

---

## 4. Go 网络库成熟度

版本数据来自各仓库 GitHub Releases/源码（访问 2026-12-28）。

| 库 | 最新版本（日期） | 维护状态 | 适用场景与注意点 |
| --- | --- | --- | --- |
| `github.com/quic-go/quic-go` | **v0.67.0**（2026-12-20） | 活跃，单维护者主导（Marten Seemann），月级发版 | Go 1.26+；v0.x API 仍可能破坏性变更；WebTransport 依赖它，需要与 webtransport-go 版本配套（v0.14.0 绑定 v0.66.0） |
| `github.com/quic-go/webtransport-go` | **v0.14.0**（2026-11-29） | 活跃；2025-12 维护者宣布恢复开发后持续发版 | 实现 draft-16；需 Go 1.25/1.26+；v0.x，v0.14.0 有 breaking change（`ServeQUICConn`/`NewClientConn` 要求启用 stream credit release 等）；2026 年有 4 个安全公告（内存耗尽类，最新 CVE-2026-57497 在 v0.11.1 修复），必须用最新版并跟踪 GHSA；生态规模约 161 个依赖模块 |
| `github.com/coder/websocket` | **v1.8.17**（2026-12-18） | 活跃（Tailscale 维护，5.6k stars，2026-12 仍有提交） | 现代 context 风格 API，支持 net/http 集成与 wsjson 等；适合作为 WebSocket 回退 |
| `github.com/gorilla/websocket` | **v1.5.3**（2024-06-14） | 低维护/稳定（24.9k stars，最新提交 2025-03） | API 成熟、资料多，但无新版本约两年半；新项目更建议 coder/websocket |

- **【事实】** Go 侧 WebTransport 服务端方案成熟度足够做 PoC：浏览器互操作、流与 datagram、HTTP/3 均有实现；但**尚无 v1.0 稳定承诺**，单维护者风险与安全历史需要 pin 版本 + Dependabot/安全公告监控。
- **【推断】** 传输层建议抽象出接口：生产优先 WebTransport（datagram 承载 20Hz 状态，可靠流承载事件/聊天），自动降级 WebSocket（TCP，全部可靠有序）。两个传输共用同一份二进制消息编码。

---

## 5. WebAudio 采集、回声消除与 getUserMedia 约束

### 5.1 约束能力

| 约束 | Chrome/Edge | Firefox | Safari | 来源 |
| --- | --- | --- | --- | --- |
| `echoCancellation` | 支持（55+/67+ 起可控） | 支持（72+ 基线） | 支持（11+） | caniuse/MDN |
| `noiseSuppression` | 支持（67+） | 支持（55+，144+ applyConstraints 完整） | **约束不支持**（≤27.4） | caniuse/MDN |
| `autoGainControl` | 支持（67+） | 支持（55+/144+） | **约束不支持**（≤27.4） | caniuse/MDN |
| `echoCancellation: "all"/"remote-only"` | Chrome 141+ 支持 `"all"`；Edge 141+ | 不支持 | 不支持 | 第三方汇总（Baseline 数据），需以 MDN 最新为准 |

- **【事实】** 这些约束是"尽量满足"（`perfect` 语义），不会因不满足而失败（除非 `exact`）；实际生效值要读 `track.getSettings()`，能力用 `navigator.mediaDevices.getSupportedConstraints()` 与 `track.getCapabilities()` 检查。不认识的约束会被浏览器忽略。
- **【事实】** `getUserMedia({audio:true})` 需要安全上下文（HTTPS/localhost）和用户授权；首次使用应在用户手势（点击"加入语音"）后调用。页面需要有可见的录制状态提示（浏览器 UI 也会提示）。
- **【推断】** Safari 不暴露 `noiseSuppression`/`autoGainControl` 约束，不代表完全没有系统级处理（macOS/iOS 可能由系统音频栈处理），但 **Web 层无法控制/关闭**；跨浏览器一致的降噪不能只依赖约束。
- **【事实】** WebAudio 本身不提供 AEC/NS/AGC 节点；如果要求跨浏览器一致的降噪/AEC，需要在 `AudioWorklet` 中接入 WASM DSP（如 RNNoise）或 WebRTC 的音频处理，同时用 `echoCancellation:false` 避免重复处理。**代价**是 CPU 与实现复杂度，且浏览器原生 AEC 通常与 WebRTC 场景调优、在 WebAudio 场景效果不一。
- **【推断】** 游戏内语音建议：
  - 默认请求 `{ echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }`，允许失败并读取 `getSettings()` 展示实际状态；
  - 用 `AudioContext({sampleRate: 48000})` + `MediaStreamAudioSourceNode` + `AudioWorklet` 采集单声道 PCM，再以 48 kHz 送 `AudioEncoder`（Opus 20 ms 帧 / 20–32 kbps）；
  - 若做自定义降噪，用 `echoCancellation:false` 并在 AudioWorklet 中处理，同时提示用户使用耳机。

### 5.2 采集与播放管线注意点

- `MediaStreamTrackProcessor` 在 Chrome 94+（仅 Window）、Safari 18+（worker 内），Firefox 未实现，不建议作为唯一路径；`AudioWorklet` 兼容性更好。
- `AudioContext` 播放端通常需要用户手势 `resume()`；解码用 `AudioDecoder` → `AudioData` → 写入 `AudioBuffer`/AudioWorklet，再用 `PannerNode`（`panningModel: "HRTF"`）做 3D 定位，单声道源即可。
- 【未知】不同浏览器 `AudioEncoder` 端到端语音延迟（采集缓冲 + 编码 + 网络 + 解码 + 播放）尚未实测；目标应控制在 100–200 ms 以内，需 PoC 验证。

---

## 6. 256 人游戏快照与空间语音粗算

> 所有数字均为量级估算，标注了假设；未含 QUIC/TLS/UDP/IP 开销（约 5–10%）和重传/包头开销。

### 6.1 快照（20 Hz）

假设：每玩家状态 12 B（2 B id + 6 B 量化位置 + 1 B 朝向 + 1 B 动画 + 2 B 状态/血量），包 8 B 头。

| 模式 | 单快照大小 | 单客户端下行 | 服务器总出口（256 客户端） |
| --- | --- | --- | --- |
| 全量广播（256 人） | 3,080 B | 61.6 KB/s ≈ **493 kbps** | 15.8 MB/s ≈ **126 Mbps** |
| 兴趣管理 32 人 + delta | ~400 B | 8 KB/s ≈ **64 kbps** | 2.05 MB/s ≈ **16 Mbps** |
| 兴趣管理 64 人 + delta | ~800 B | 16 KB/s ≈ **128 kbps** | 4.1 MB/s ≈ **33 Mbps** |

关键推论：

- **【事实】** WebTransport 单 datagram 实际上限约 1 KB（见 §2.1），3 KB 全量快照必须拆成多个 datagram（带序号，允许丢包）或走可靠流（会有队头阻塞）。**【推断】** 直接按 32–64 人兴趣范围生成 ≤800 B 的 delta 快照，天然放进一个 datagram，最省事。
- **【推断】** 输入上行很小（20–60 B × 20–60 Hz ≈ 10–30 kbps），不是瓶颈。广播全量 256 人时服务器 CPU/带宽主要花在为每个连接序列化相同数据；可用共享序列化 buffer + 每客户端按需裁剪。
- **【未知】** quic-go 单进程 256 连接、每连接 0.5–1 Mbps 的实际 CPU 与内存占用需压测（参考量级：小型 VPS 2–4 核通常可承载，但不能替代实测）。

### 6.2 空间语音（Opus）

假设：单声道语音 Opus 24 kbps（16–32 kbps 区间均可），20 ms 帧（50 包/秒），无服务端混音，客户端用 HRTF 对每个远程说话人定位。

| 场景 | 每客户端上传 | 每客户端下行 | 服务器中继出口（256 客户端，假设所有人都在语音） |
| --- | --- | --- | --- |
| 邻近 4 个活跃说话人 | 24 kbps（1 路） | 4 × 24 = **96 kbps** | 256 × 96 kbps ≈ **24.6 Mbps** |
| 邻近 8 个活跃说话人 | 24 kbps | 8 × 24 = **192 kbps** | 256 × 192 kbps ≈ **49.2 Mbps** |
| 全局 16 个活跃说话人（无空间裁剪） | 24 kbps | 16 × 24 = **384 kbps** | 256 × 384 kbps ≈ **98.3 Mbps** |
| 服务端混音后下发 1 路立体声 48–64 kbps | 24 kbps | 48–64 kbps | 256 × 64 kbps ≈ **16.4 Mbps**，但服务器需解码/混音/重编码 256 路 |

CPU 量级（**经验估计，需实测**）：

- 客户端：1 路 Opus 编码 + 4–8 路解码（WebCodecs/原生编解码）通常占单核个位数百分比；WebAudio HRTF 声像器每个活跃源有少量开销，4–8 个活跃源可接受；20 ms 帧的 48 kHz 单声道 PCM 原始数据仅 192 KB/s，AudioWorklet 传输成本低。
- 服务端：纯中继不做转码时，CPU 主要在 QUIC 收发、加解密、快照序列化和房间路由，音频只是转发 24 kbps 包；若做服务端混音，需同时解码数百路并编码 256 路，单机压力显著上升，且失去客户端精确 HRTF 定位信息。**【推断】** 首版优先"客户端定位 + 服务器按邻近关系选择性转发"，不做服务端混音；音频总带宽与快照带宽同一量级（数十 Mbps），但可按活跃说话人数与距离大幅裁剪。
- **【未知】** 客户端最大可同时解码/定位的语音路数（建议上限 8–12 路）和低端设备 CPU 表现，需要 PoC 测量。

---

## 7. 风险、边界与建议下一步

1. **浏览器回退必须做**：Safari <26.4、旧版 Firefox/Chrome、UDP 被封的网络都连不上 WebTransport；服务端同时提供 WebSocket 路径，客户端启动时探测（超时 2–3 s 回退）。
2. **部署先按"独立 UDP 端口"设计**，不要把 Caddy/Nginx/Cloudflare 串在 WebTransport 前面；若必须用域名统一入口，关注 Caddy 新版本是否稳定发布 WebTransport，或让 WebTransport 走灰云子域。
3. **PoC 必测清单**：
   - Chrome/Firefox/Safari 26.4+ 桌面三端 + iOS Safari 26.4+ 连接 Go webtransport-go v0.14.0 + quic-go v0.66/0.67（注意版本配套）；验证 datagram 1 KB 上限、20 ms 快照节奏、丢包行为；
   - WebCodecs Opus 编解码在 Chrome/Firefox/Safari 的 `isConfigSupported`、48 kHz 采集与解码、跨端互通（Chrome 编码 → Safari 解码）；
   - 256 连接压测（可用多进程模拟），记录服务器 CPU/内存/出口带宽与客户端渲染/语音 CPU；
   - 语音端到端延迟与回声消除效果（外放 vs 耳机），Safari 约束行为；
   - WebSocket 回退链路与状态同步一致性。
4. **安全**：webtransport-go 必须锁定包含安全修复的版本（≥v0.11.1，建议最新 v0.14.0）；Go module 漏洞扫描纳入 CI；服务端按连接限制流数量与缓冲（相关 CVE 均为内存耗尽类）。

---

## 8. 来源

- caniuse WebTransport：https://caniuse.com/webtransport （访问 2026-12-28）
- caniuse WebTransport API（MDN）：https://caniuse.com/mdn-api_webtransport
- MDN WebTransport API：https://developer.mozilla.org/en-US/docs/Web/API/WebTransport_API （更新 2026-11-13）
- MDN WebTransport() constructor（serverCertificateHashes 规则）：https://developer.mozilla.org/en-US/docs/Web/API/WebTransport/WebTransport
- W3C WebTransport Candidate Recommendation Snapshot（2026-07-30）：https://www.w3.org/TR/webtransport/
- web-platform-dx web-features webtransport：https://github.com/web-platform-dx/web-features/blob/main/features/webtransport.yml.dist ；https://web-platform-dx.github.io/web-features-explorer/features/webtransport/
- WebTransport browser support matrix（MDN bcd v8.1.7，2026-12-24）：https://webtransport.day/browser-support/
- MDN WebCodecs Codec selection：https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API/Codec_selection （更新 2026-08-12）
- caniuse AudioEncoder configure opus：https://caniuse.com/mdn-api_audioencoder_configure_opus
- caniuse AudioDecoder：https://caniuse.com/mdn-api_audiodecoder
- caniuse WebCodecs：https://caniuse.com/webcodecs
- web-platform-dx WebCodecs：https://web-platform-dx.github.io/web-features-explorer/features/webcodecs/
- WebKit Bug 302253（AAC AudioEncoder description 错误）：https://bugs.webkit.org/show_bug.cgi?id=302253
- Nginx community forum（2025-07-22）：「Webtransport support in NGINX」：https://community.nginx.org/t/http3-webtransport-webtransport-support-in-nginx/5500
- Nginx ngx_http_v3_module 文档：https://nginx.org/en/docs/http/ngx_http_v3_module.html
- Caddy PR #7669（experimental WebTransport passthrough，merged 2026-10-13）：https://github.com/caddyserver/caddy/pull/7669
- Caddy issue #5421（WebTransport support via quic-go）：https://github.com/caddyserver/caddy/issues/5421
- Caddy releases（v2.11.8 / v2.11.9）：https://github.com/caddyserver/caddy/releases
- Caddy master server.go（WebTransport 配置，2026-12-28 查看）：https://github.com/caddyserver/caddy/blob/master/modules/caddyhttp/server.go
- Cloudflare community「Is WebTransport supported by CloudFlare?」：https://community.cloudflare.com/t/is-webtransport-supported-by-cloudflare/587646
- Cloudflare community「WebTransport not supported by Cloudflare Tunnel」：https://community.cloudflare.com/t/webtransport-not-supported-by-cloudflare-tunnel/724088
- workerd Discussion #6454（WebTransport 不在近期优先级）：https://github.com/cloudflare/workerd/discussions/6454
- Cloudflare MoQ relay 发布（2025-08-22）：https://blog.cloudflare.com/moq/
- Lupyd「The State of WebTransport」（2026-10-14，第三方汇总）：https://blogs.lupyd.com/blog/the-state-of-webtransport-and-the-proxy-problem/
- WebTransport compatibility 第三方实测汇总：https://echo.semantic-ui.com/compat
- IETF 124 webtrans minutes（2025-11）：https://datatracker.ietf.org/doc/minutes-124-webtrans/
- quic-go releases：https://github.com/quic-go/quic-go/releases （v0.67.0，2026-12-20）
- webtransport-go releases：https://github.com/quic-go/webtransport-go/releases （v0.14.0，2026-11-29）；安全公告：GitHub Security Advisories（CVE-2026-57497 等）
- coder/websocket releases：https://github.com/coder/websocket/releases （v1.8.17，2026-12-18）
- gorilla/websocket releases：https://github.com/gorilla/websocket/releases （v1.5.3，2024-06-14）
- MDN MediaTrackConstraints（echoCancellation/autoGainControl/noiseSuppression）：https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints
- MDN MediaStreamTrack.getCapabilities：https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/getCapabilities
- MDN Capabilities, constraints, and settings：https://developer.mozilla.org/en-US/docs/Web/API/Media_Capture_and_Streams_API/Constraints
- caniuse noiseSuppression constraint：https://caniuse.com/mdn-api_mediastreamtrack_applyconstraints_noisesuppression_constraint
- caniuse autoGainControl constraint：https://caniuse.com/mdn-api_mediastreamtrack_applyconstraints_autogaincontrol_constraint
- web-platform-dx media-capture：https://github.com/web-platform-dx/web-features/blob/main/features/media-capture.yml.dist
- SDP/带宽假设为本文估算，非外部来源。
