# 音效 B：运行时总线混音、空间化、事件反馈联动与语音体验（#169）

- 日期：2026-12-29
- 关联：#147 决议（音效设计、混音与反馈落地方向）、#168 音效资产（53 槽 + variation/响度元数据）、#153 设置/输入/PTT、#154 game-feel 分级反馈、#164 懒加载、#157 SettingsModal、#158 HUD tokens。
- 范围：仅客户端运行时音频/语音与文档测试；不修改 `shared/audio` 资产、服务端协议/Go 代码、Bot、渲染场景/模型与地图 #139。

## 1. 总线与混音架构（`client/src/audio/engine.ts`）

```mermaid
graph LR
  subgraph Slots[53 槽位声音池（缓冲缓存 + 全局/槽位并发 + 优先级抢占）]
    W[weapon/movement/vehicle/destruction/medical]
    C[关键反馈 priority≥8 或 key]
    U[ui]
    A[ambient]
  end
  W -->|非关键 SFX| DuckS[SFX duck 节点<br/>-6 dB（语音时）]
  C -->|未压低关键通路| Crit[SFX critical 分支]
  DuckS --> SFX[SFX 总线 slider²]
  Crit --> SFX
  U --> UI[UI 总线 slider²]
  A --> DuckA[Ambience duck 节点<br/>-9 dB（语音时）]
  DuckA --> AMB[Ambience 总线 slider²]
  VO[Voice 输出总线 slider²<br/>VoiceClient outputGain] --> VBus[Voice 总线]
  SFX --> Master[Master slider² → 安全 limiter → Analyser → destination]
  UI --> Master
  AMB --> Master
  VBus --> Master
```

| 逻辑类别 (`AudioCategory`) | 总线 | 备注 |
| --- | --- | --- |
| `ui` | UI | 不被语音 duck 压低，保证 UI/播报清晰 |
| `ambient` | Ambience | 语音时 -9 dB（独立节点） |
| `weapon` / `movement` / `combat` / `vehicle` / `destruction` / `medical` | SFX | 语音时普通槽位经 duck 节点 -6 dB |
| Voice 播放（独立 AudioContext） | Voice | 通过 `gateway-bridge.setVoiceOutputBusGain` 将 Voice 总线线性增益（`slider²`，主静音时为 0）乘到语音输出音量 |

- **滑条映射**：`slider (0..1) → linear gain = slider² → dB = 20·log10(gain)`；`0` 为 0 增益并静音（`db=null` 表示静音，避免 `-Infinity` JSON 问题）。默认全部 1.0（0 dB）。
- **持久化**：`localStorage['battlebit.audio.settings.v1']` 保存 master/sfx/ui/voice/ambience 滑条值与 `muted`；`AudioSettingsStore` 做 0..1 clamp 与损坏回退；`AudioControls` 注入 localStorage store（单元测试默认用内存 store 防止污染）。
- **安全限幅**：Master 后若浏览器提供 `DynamicsCompressorNode`，串联阈值 -1 dB、20:1、3ms/250ms 的安全限幅器（只是兜底，不替代混音）；再经 AnalyserNode（只作为信号观测抽头，仍只有一条输出到 destination 的路径）到输出。
- **语音 ducking 与关键反馈**：`setVoiceActivity(true)` 只改独立 duck 节点（SFX -6 dB、Ambience -9 dB），**从不覆盖玩家滑条值**；关键反馈（`priority ≥ 8` 的非移动/非 ambient 槽位，或 key 战斗/医疗/破坏槽位）经 `SFX critical` 分支绕过 duck，语音优先但不会盖住命中/击杀/受击/爆炸等关键反馈。`AudioControls` 状态会显示“语音压低音效中”。
- **降级**：无 `AudioContext`/`webkitAudioContext`、创建失败、`resume()` 被拒绝或上下文关闭时，`getDebugState().degraded`/`AudioControls` 显示明确降级提示；播放返回 `no-context`/`locked`/`paused`，不抛异常，不影响游戏循环。没有独立输出设备时由浏览器默认设备/静音处理，提示检查系统输出设备或权限后重试。
- **切标签页暂停/恢复**：`AudioControls` 监听 `document.visibilitychange` → `engine.setPageHidden(hidden)`；隐藏时 `AudioContext.suspend()` 并拒绝新播放（`reason: 'paused'`），恢复可见且已解锁时 `resume()`，保留已有循环声部，不重复创建声部、不改变静音状态。隐藏/恢复转换幂等。
- **懒加载契约（#164）**：页面加载/unlock 前不请求任何 WAV；首次真实用户手势 `unlock()` 后先加载 5 个 `key` 槽位，其余 48 槽（含 #168 新增 `ui_ticket_warning`/`ui_victory`/`ui_defeat`）在关键音就绪后异步加载；单槽失败或播放时仍在加载则回退确定性程序化 DSP `synthesizeFallbackBuffer`。新增 3 槽仍为非 key 懒加载，`asset-urls.ts` 已映射，未增加首屏预加载。

## 2. 空间化与变体

- **距离衰减**：沿用 `ref/(ref + rolloff·(max(d,ref)-ref))`，`d ≥ maxDistance` 丢弃；仅 `spatial=true` 且带位置时生效。
- **立体声声像**：`computeStereoPan(position, listener, listenerYaw, distance)` 以监听者右向量 `right=(cos(yaw), 0, -sin(yaw))` 计算左右投影，`pan = clamp(lateral,-1,1)·0.75`；浏览器提供 `createStereoPanner` 时插入 `StereoPannerNode`（失败/缺失降级为干声单声道，`panSupported` 记录状态）。`GameSession` 每 tick 将本地位置/朝向同步到 `__battlebitAudio.setListener(pos, yaw)`（位移/朝向变化才更新）；`PlayOptions.listener/listenerYaw` 可临时覆盖。
- **混响**：延续单 Convolver + 0.45s 衰减噪声 impulse + 0.18 send，仅空间槽位；无 Convolver 自动降级，混响输出经 SFX 总线受玩家音量影响。
- **变体（避免机枪重复）**：每个非循环槽位读取 `manifest.variation`，软限制硬上限 **±1 半音 / ±2 dB**（即使元数据更大也会 clamp）；`playbackRate = 2^(semitones/12)`，音量按 `10^(dB/20)` 乘入增益；循环槽位忽略 variation 保持无缝音高稳定；`PlayOptions.variation` 可注入确定性值（同样 clamp）。`PlayResult` 记录 `pitchSemitones/volumeDb/pan/bus`。
- **采样池/并发/优先级**：解码后的音频缓冲按槽位缓存（采样池），活动声部受全局 `maxVoices=24`、槽位 `maxConcurrent`、优先级抢占/丢弃三层约束；事件层另有节流与空间合并（`event-mapping.ts`）。`silly` 的 `sample pool` 实现为每槽位缓冲池 + 声部池，不为每次播放重新解码或新增 AudioBuffer。

## 3. 事件映射与 #154 分级反馈联动

事件表 `client/src/audio/event-mapping.ts` 保持 53 槽全覆盖，本次补齐战斗反馈全链路：

| 事件 / 本地动作 | 映射 key → 槽位 |
| --- | --- |
| 分武器开火 | `ShotFired` 远端/RPG → `weapon_fire_*`（9 类）；本地即时回显跳过重复 |
| 换弹/切枪/开镜/空仓 | `ReloadStarted`/`WeaponSwitched`/本地 `ads`/本地 `dry_fire`（`GameSession` 弹匣为 0 按住开火时触发，经节流）→ `weapon_reload`/`weapon_switch`/`weapon_ads`/`weapon_dry_fire` |
| 命中/爆头/击杀确认 | `CombatDamage`（射手）→ `hit_marker`/`headshot_marker`；`PlayerDowned`/`PlayerDied` 本机击杀 → `kill_confirm`（爆头倒地追加 `headshot_marker`） |
| 受击/倒地/阵亡 | `CombatDamage` 目标 → `damage_taken`；`PlayerDowned`/`PlayerDied` 本地目标 → `player_downed` + `player_death`；远端死亡/倒地位置声 |
| 爆炸/破坏 | `RPGExploded`/`VehicleShellExploded`/`PlaceableDetonated`/`DroneDetonated` → `explosion`；`PartDamaged`/`PartDestroyed`/`StructureCollapsed`→对应槽位；`VehicleDamaged`→`part_damaged`，`VehicleDestroyed`→`explosion` |
| 脚步/落地/跳/冲刺 | 本地移动状态（`GameSession` 60Hz 预测）→ `footstep`（`player_footstep`/`player_footstep_alt` 随机）、`sprint`、`jump`、`land` |
| 占点/票数警告/胜负 | `CaptureProgress`→`ui_capture`；`MatchState` 本地队伍票数 ≤50 边沿触发（>60 复位）→ `ui_ticket_warning`；`MatchEnded` 结合本地队伍（快照 `team`）→ `ui_victory`/`ui_defeat`，无队伍信息/平局回退 `ui_match_end` |
| UI/报备 | UI 点击/确认/错误/倒计时/播报/记分/结算槽位 + `RespawnDenied`/`ToolDenied`/`PlaceableDenied`/`SpecialDenied`/`DroneDenied`/`MedicalDenied`→`ui_error` |
| 载具 | `VehicleGunFired`→`vehicle_weapon`、`VehicleGunReloadStarted`→`weapon_reload`、`VehicleEntered/Exited`→`vehicle_collision`（音量降低）、`VehicleSeatChanged`→`weapon_switch`、`VehicleDenied`→`ui_error`；引擎循环槽位 `vehicle_engine`/`vehicle_engine_heli` 保留供载具系统持续循环接入 |
| 医疗 | `BandageUsed`→`medical_bandage_use`；`PlayerRevived`（施救者→`medical_revive`，被救本地→`ui_confirm`）；`MedicalHeal`→`medical_revive`；`MedicKitPlaced`→`medical_kit_place`；`MedicKitRemoved`→`part_damaged`；`MedicalDenied`→`ui_error` |
| 枪械/世界命中 | `BulletImpact`/`CombatDamage` 第三方→`bullet_impact_world`/`bullet_impact_flesh`；护盾/近战/抓钩/特殊装备保留既有映射 |

- **#154 音画同步与强度缩放**：`AudioEngine.setFeedbackIntensity({reducedMotion, shakeIntensity, hitStopScale})` 计算 `feedbackScale = clamp(max(0.4, (reducedMotion?0.7:1) × (0.6+0.4·shakeIntensity) × (0.85+0.15·hitStopScale)), ≤1)`，仅作用于反馈槽位（`combat`/`destruction`/`medical` 与 `weapon_fire_*`），UI/移动/语音总线不受影响；视觉+听觉由同一事件触发（小/中/大档位），即使减少动态/震屏为 0 关键反馈仍保留 ≥0.4 增益与独立未 duck 通路，保证可同时识别。`GameSession` 每 tick 同步设置到 `__battlebitAudio.setFeedbackIntensity`，EQ 设置面板订阅 `battlebit.game.settings.v1` 即时生效（与 #153 减少动态/震屏/命中停顿设置兼容）。
- **测试覆盖**：`client/src/audio/event-mapping.test.ts` 验证全部 53 槽位引用、关键事件→槽位映射、本地/远端过滤、胜利/失败/票数/载具/医疗；`runtime-mix.test.ts` 验证反馈缩放、变体、声像、ducking、总线、可见性、降级、Analyser、懒加载与兜底；`loudness.test.ts` 校验 manifest 响度/真峰值合同。

## 4. 响度与真峰值验证方式

- **资产离线测量（权威数据）**：`shared/audio/manifest.json` 每个槽位记录 #168 `audio-import` 实测 `integratedLufs` / `truePeakDb` / `loudnessMethod`。测量为 Go 纯标准库 BS.1770 风格近似：K-weighting（高架/高通）+ 400ms 块/100ms 步进门限（<400ms 单块近似）+ 4× 过采样 sinc 真峰值；`audio-import verify` 会重算并强制：真峰值 ≤ -1 dBTP、procedural 综合响度 -24±2 LUFS。本次运行结果：`loudness: 53 assets measured, integrated -24.00..-24.00 LUFS (target -24±2 LUFS), max true peak -4.34 dBTP (ceiling -1.0 dBTP) [compliant]`。
- **运行时验证**：
  - 单元 `loudness.test.ts` 断言 53 槽位都有实测响度字段且范围达标（-26..-22 LUFS、≤ -1 dBTP），防止运行时使用缺失/不合规资产。
  - 浏览器 E2E 通过 Master 后 AnalyserNode 采样峰值（真实 Chromium/SwiftShader）：`peakBefore=0.0765 → mute 后 0 → unmute 后 0.0765`（见 `docs/dev/audio-b/signal-evidence.json`）；这是**数字采样峰值**，不是 BS.1770 真峰值，也不是综合响度；用于验证信号路径/静音恢复而非认证测量。
  - Master 安全 limiter 仅作为多声部叠加时的防削波兜底；当前未用 `ffmpeg ebur128` 或硬件声卡回采做完整对局混音响度测量。
- **近似与限制**：BS.1770 风格 Go 近似实现不是认证参考表；单声部资产合规不等于 256 人混音后综合响度仍精确 -24 LUFS；混音层通过总线滑条/duck/优先级/限幅控制动态，完整对局混音 LUFS/真峰值需用真实扬声器/录音回采复测。

## 5. 语音体验（`client/src/voice/*`）

- **PTT 与重绑定**：#153 可重绑定 `KeyV`（空间）/`KeyB`（小队）继续通过 `VoicePanel` 真实键盘事件驱动；`GameSettingsPanel` 与 `VoicePanel` 双向同步 `PTT_KEYS_EVENT`；UI 显示当前按住键与发送状态（`voice-ptt-status`），HUD `VoiceSocialHud` 保持本地发送/远端说话者指示。
- **语音优先/与游戏音平衡**：`VoicePanel` 将 `transmitting || activeSpeakers.length>0` 同步给音频引擎 `setVoiceActivity` 触发独立 duck；语音 Voice 总线滑条（`audio-bus-voice`）经 `gateway-bridge.setVoiceOutputBusGain` 乘入语音输出音量（与既有 `VoiceSettings.masterVolume/spatialVolume/squadVolume` 相乘）；语音触发时关键反馈走未 duck 分支，不被压低到听不清。
- **断续/重连提示**：`VoiceClient.setGatewayTransport`/帧传输切换记录 `transportNotice`：WS 回退链路、断开等待重连自动恢复、恢复实时传输；`VoicePanel` 展示 `voice-reconnect-hint`；弱网/重连时保留既有帧抖动缓冲 conceal 逻辑不崩溃。
- **降级提示**：
  - 无 WebCodecs Opus → 既有 `voice-unsupported` 提示并禁用按钮（`voice.spec` 保留）。
  - 无麦克风设备 → `voice-no-device` 提示可仅收听；权限拒绝/NotFoundError/采集失败 → 既有 `仅能收听语音` 状态 + 禁用发送控件（`VoicePanel`/`voice.spec` 覆盖）。
  - 输入设备选择、增益/AGC/音量/单玩家静音继续持久化在 `battlebit.voice.settings.v1`；与 `battlebit.game.settings.v1` 的 PTT 重绑定兼容。
- **未改变**：Opus 编码/解码、RNNoise 回退、WS/WT 传输协议、服务端语音协议与 `voice.spec.ts` 断言。

## 6. 自动化验证与证据

已运行命令与结果（本分支 `feat/audio-runtime`）：

- `npm run typecheck`：通过
- `npm test -- run`：108 files / 613 tests 通过（新增 `settings.ts`、`runtime-mix.test.ts`、`loudness.test.ts`、`audio-integration.test.ts` 与既有测试扩展）
- `npm run build`：通过
- `npm run perf:budget`：全部 PASS（dist 11.37 MiB / entry 391.1 KiB gzip / entry+map/model 819.3 KiB gzip / 无 15MB JSON / 最大非语音 JS 684.0 KiB）
- `cd server && go test ./... && go build ./...`：通过（服务端未改动，协议 golden 通过）
- `cd server && go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import`：通过（53 资产响度/真峰值/许可/hash 合规）
- 浏览器 E2E（独立 preview + 端口 4175，Chromium headless SwiftShader，不触碰共享栈/密钥）：
  - `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_AUDIO_URL=http://127.0.0.1:4175 npm run test:e2e:audio`：**5 passed**
    1) 首次手势前零 WAV 请求，解锁后关键音优先、其余（含 `ui_ticket_warning`/`ui_victory`/`ui_defeat`）异步懒加载；
    2) 事件到槽位映射与静音/音量 UI；
    3) 单槽 500 失败回退程序化 DSP 且不影响播放；
    4) 总线滑条 gain²/dB 与刷新持久化、Analyser 非零→静音 0→恢复非零、声像 ±0.75、变体 ±1 半音/±2 dB 限幅、ducking 不覆盖滑条、反馈缩放、visibilitychange 暂停/恢复；
    5) 无 Web Audio 时清晰降级提示且无页面异常。
  - `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:voice`：**6 passed**（loopback/两标签 WS 回退/RNNoise 回退/Opus 不可用/麦克风拒绝）。
- 证据文件（`docs/dev/audio-b/`，小体积）：
  - `mixer-settings.jpg`（1280×720 JPEG q72，音频设置弹窗真实截图：总线滑条/静音/状态）
  - `signal-evidence.json`（信号峰值、总线增益/dB、声像、变体、ducking、反馈缩放、暂停/恢复状态）

## 7. 真实试听清单（需人工扬声器/耳机验证）

以下条目中“自动化已验证”仅表示信号路径/状态/数值经测试/分析器/浏览器验证，**不代表主观听感已由人耳确认**；带 ⚠ 的必须在真实扬声器/耳机试听：

| # | 场景 | 自动化已验证 | 需人工试听 ⚠ |
| --- | --- | --- | --- |
| 1 | 首次进入设置 → 点“启用音效并播放关键音” | 解锁、无首屏 WAV 请求、`ui_confirm` 播放、兜底计数 | 提示音是否清晰、不刺耳 |
| 2 | 主/音效/界面/语音/环境滑条 0–100% | gain²→dB 数值、0 静音、刷新持久化、Analyser 静音归零 | 各档位响度变化是否平滑自然、0 是否完全无声 |
| 3 | 语音说话时游戏音压低 | duck 节点 -6/-9 dB、玩家滑条不变、关键反馈不 duck | 队友语音是否清晰、duck 是否自然无明显抽吸、关键命中/击杀是否仍清楚 |
| 4 | 左右/前后声源 | pan ±0.75、距离衰减公式/超距丢弃 | 左右定位是否准确、前后/远近过渡是否自然、混响是否过度 |
| 5 | 连发开火/脚步重复 | variation ±1 半音/±2 dB、随机范围、采样池/并发 | 是否消除“机关枪重复感”、长连发是否疲劳 |
| 6 | 命中/爆头/击杀/受击/倒地/爆炸/破坏 | 事件→槽位单测、反馈缩放 0.4–1、未 duck 通路 | 小/中/大反馈是否有层次、爆头/击杀确认是否易辨识、减少动态/震屏低档是否仍可辨 |
| 7 | 占点/票数警告/胜利/失败播报 | 映射/本地队伍胜负/票数阈值触发单测 | 播报音量是否压过枪声、胜负播报情绪是否合适、票数警告是否过于频繁/刺耳 |
| 8 | 切标签页/回标签页 | 真实浏览器 visibilitychange 暂停/恢复、暂停时 play 被拒 | 恢复后声音是否从合理位置继续、有无叠播/爆音/静音 |
| 9 | 无音频设备/浏览器拒绝/加载失败 | 无 AudioContext 降级提示、500 回退 DSP、无页面错误 | 降级提示文案是否易懂、回退音是否可接受 |
| 10 | 语音 PTT V/B 与重绑定、说话指示、WS 回退/断线重连、拒绝麦克风 | `voice.spec` 6 项、重连提示/PTT 状态/duck 单测 | 真实耳机下回声/延迟、断线提示是否够醒目、权限拒绝提示是否清晰 |

## 8. 未验证项 / 限制

- 无独立 GPU，Chromium 为 headless SwiftShader，未做人耳主观听感与手机扬声器测试；上表 ⚠ 项待 #170 音效验收/人工试听。
- 运行时完整对局混音（多人交火 + 语音）未做截图/ffmpeg 回采响度积分；BS.1770 风格数据来自 Go 近似实现与单资产 manifest，混音后综合响度/真峰值需硬件回采复核。
- 载具引擎循环槽位（`vehicle_engine`/`vehicle_engine_heli`）映射/槽位已就绪，但本票未在 GameSession 中为载具状态机启动/停止持久循环；载具一次性事件已映射，循环接入留待载具/验收票。
- 真实多人对局中的 `MatchState` 票数警告/`MatchEnded` 胜负播报由单测覆盖映射与本地队伍判定；无双客户端实机对局录像。
- `ui_click`/`ui_confirm` 等 UI 槽位已映射可由事件/调试触发，但未全局劫持所有业务按钮点击（避免与既有交互/测试冲突）。
- 当前 `npm run test:e2e:audio`/`voice` 使用独立 preview 栈验证；未在共享 `https://localhost` 全栈重跑其它玩法 E2E（未修改服务端/协议/资产）。
- 未修改地图 #139、未合并/关闭 #139/#169。
