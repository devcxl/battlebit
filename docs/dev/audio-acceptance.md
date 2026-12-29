# 音效验收：自动信号/响度/合规、事件覆盖与试听清单（#170）

- 日期：2026-12-29
- 基线：`main` @ `43ed13d`（已含 #168 音效 A / PR #174、#169 音效 B / PR #183、#154 分级反馈、#153 设置/相机、#164 懒加载；#158 设置 UI）
- 关联：#147 决议、#168、#169、#170、后续补齐票 #184
- 证据目录：`docs/dev/audio-acceptance/`
  - `signal-evidence.json`：本次真实 Chromium E2E 采集的信号/总线/声像/变体/ducking/可见性数据
  - `mixer-settings.jpg`：本次真实浏览器音频设置面板截图（1280×720 JPEG）

## 1. 验收结论

1. **资产合规/响度**：通过。`audio-import verify` 校验 53 个 WAV：来源/许可（全部 `procedural` / `project-generated` / `CC0-1.0`）、`rawGameAssetsIncluded=false`、SHA-256、slots/manifest 一致性、槽位连续覆盖、无原始游戏音频/工具目录零音频；综合响度 **-24.00 LUFS**（范围 -24.0003..-24.0002，目标 -24±2），最大真峰值 **-4.34 dBTP**（上限 -1 dBTP）。
2. **运行时信号/总线/降级**：通过自动化测试与真实 Chromium E2E。解锁前零 WAV、解锁后关键音优先加载、其余 48 槽懒加载；滑条 gain²→dB、0 静音与持久化；master mute；独立 duck（SFX -6 dB / Ambience -9 dB，不覆盖滑条，关键反馈旁路）；空间声像 ±0.75 与距离衰减；变体限幅 ±1 半音/±2 dB；切标签页暂停/恢复；无 Web Audio 降级、资源 500 回退确定性程序化 DSP；页内无异常。
3. **事件覆盖**：核心战斗反馈全链路（分武器开火、换弹、空仓、开镜、命中/爆头/击杀、受击/倒地/阵亡、爆炸、破坏、脚步/冲刺/跳跃/落地、占点、票数警告、胜负播报、UI 错误/确认、载具武器/上下车、侦察、工兵、医疗）已接入运行时触发；#184 已补齐环境风声、残骸碎屑、载具引擎/旋翼循环、载具喇叭、全局 UI 点击、倒计时/播报/记分、远程脚步，并修正 `vehicle_collision` 语义；**仅 `grenade_throw`/`grenade_bounce` 因项目尚无手雷投掷/弹道系统保持保留（仅映射/本地动作/调试）**，详见 §3 与 `docs/dev/audio-triggers.md`。
4. **真实浏览器**：通过。独立 preview 端口 4273/4274（未触碰共享栈/密钥/环境文件）运行：audio E2E **5 passed**、voice E2E **6 passed**。证据来自 headless Chromium + SwiftShader。
5. **回归**：通过。`npm run typecheck`、`npm test -- run`（108 files / 613 tests）、`npm run build`、`npm run perf:budget`、`cd server && go test ./...`（含协议 golden）与 `go build ./...` 全部通过。
6. **主观听感**：**未验证**。本环境无真实扬声器/耳机人工试听，不能宣称听感、混音主观平衡或手机扬声器效果通过；§5 为可执行试听清单，明确标注自动化已验证项与需人工评价项。

## 2. 自动化验证结果

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Go 全量测试（含 audioimport / 协议 golden） | `cd server && go test ./...` | 全部包 `ok`（`internal/protocol`、`internal/audioimport`、`internal/game` 等） |
| Go 构建 | `cd server && go build ./...` | 通过 |
| 音频合规/响度门禁 | `cd server && go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import` | `ok: ../shared/audio verified (slots, sources, hashes, loudness, no raw game audio)`；`loudness: 53 assets measured, integrated -24.00..-24.00 LUFS (target -24±2 LUFS), max true peak -4.34 dBTP (ceiling -1.0 dBTP) [compliant]`；`ok: ../tools/audio-import verified (no raw audio fixtures committed)` |
| 客户端类型检查 | `npm run typecheck` | 通过 |
| 客户端单测 | `npm test -- run` | 108 files / 613 tests passed（#170 基线；#184 后 rebase main 含 #162 为 113 files / 641 tests） |
| 客户端构建 | `npm run build` | 通过（53 WAV 作为独立资源输出，未内联进 JS） |
| 性能预算 | `npm run perf:budget` | 5 项全部 PASS：dist 11.37 MiB；entry 391.1 KiB gzip；entry+map/model 819.3 KiB gzip；无 15MB JSON；最大非语音 JS 684.0 KiB |
| 浏览器 audio E2E | `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_AUDIO_URL=http://127.0.0.1:4273 E2E_AUDIO_EVIDENCE_DIR=../docs/dev/audio-acceptance npx playwright test --config playwright.audio.config.ts --output /tmp/opencode/e2e-t170-audio` | **5 passed**（#170 基线；#184 后 **6 passed**，见 `docs/dev/audio-triggers.md`；独立 preview，`/api/health` ECONNREFUSED 为无后端 preview 的预期日志） |
| 浏览器 voice E2E | `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_VOICE_URL=http://127.0.0.1:4274 npx playwright test --config playwright.voice.config.ts --output /tmp/opencode/e2e-t170-voice` | **6 passed**（独立 preview，fake/full Chromium 音频设备） |

测试辅助改动（本分支验收改动）：
- `client/playwright.voice.config.ts`：根据 `E2E_VOICE_URL` 端口启动 preview，便于独立端口运行（默认仍为 4174）。
- `client/e2e/audio.spec.ts`：证据输出目录支持 `E2E_AUDIO_EVIDENCE_DIR`（默认仍为 `docs/dev/audio-b`）。

### 2.1 资产与响度/合规摘要

- 槽位总数：**53**（weapon 13、ui 11、combat 10、movement 5、vehicle 5、medical 4、destruction 4、ambient 1）；关键音（`key=true`）5 个：`ui_confirm`、`weapon_fire_rifle`、`weapon_reload`、`player_footstep`、`hit_marker`；循环槽 3 个：`vehicle_engine`、`vehicle_engine_heli`、`ambience_wind`；空间化槽 36 个；声明 `variation` 的槽位 50 个（循环槽不声明）。
- 来源/许可：53/53 `source.type=procedural`、`origin=project-generated`、`license=CC0-1.0`；无 `cc0` 外部采样、无 `converted-original`、无原始文件/游戏包入库（`compliance.rawGameAssetsIncluded=false`）。
- 响度：综合 LUFS 最小/最大 = **-24.0003 / -24.0002**（按 2 位小数均 -24.00，位于 -26..-22 合规带）；真峰值范围 **-17.9266 .. -4.3390 dBTP**，最大 -4.34 dBTP ≤ -1 dBTP。
- 方法与近似：Go 纯标准库 BS.1770 风格近似（K-weighting + 400 ms 块/100 ms 步进门限 + 4× 过采样 sinc 真峰值；短于 400 ms 提示音按整段单块近似），不是认证参考表；`audio-import verify` 重算并强制校验，`client/src/audio/loudness.test.ts` 在客户端侧断言 53 槽都有达标响度字段。
- SHA-256/格式/槽位同步：由 `audio-import verify` 与 Go `TestSynthDeterminismAndCommittedSharedAudioSync` 等测试校验通过；`shared/audio` 下 53 个 WAV 与 manifest 引用一一对应。

### 2.2 运行时信号测试覆盖（自动化）

| 能力 | 自动化证据 |
| --- | --- |
| 总线/滑条 gain²→dB、0 静音、持久化 | `client/src/audio/runtime-mix.test.ts`（映射 0→静音/`null` dB、0.5→0.25 gain/-12.04 dB、localStorage `battlebit.audio.settings.v1`、损坏回退、重建恢复）；`AudioControls.test.tsx`（真实控件持久化/重挂载）；浏览器 E2E 断言 sfx 0.5→gain 0.25→dB、master 0.8→gain 0.64、刷新保留 |
| 总线图（Master/SFX/UI/Voice/Ambience）与静音 | `runtime-mix.test.ts` 总线节点增益、静音 master=0、恢复；`engine.test.ts` 音量控制；E2E Analyser 采样 `peakBefore=0.0572 → peakMuted=0 → peakAfter=0.0946`（本次运行；数字采样峰值，非 BS.1770） |
| 语音 ducking 不覆盖玩家滑块 + critical 旁路 | `runtime-mix.test.ts`：duck 节点 -6/-9 dB、SFX 总线滑条值保持 0.8、critical 通路增益 1、`setVoiceActivity(false)` 恢复；E2E：`setVoiceActivity(true)` 后 `voiceDucking=true` 且 `busVolumes.sfx` 不变；`AudioControls.test.tsx`/`VoicePanel.test.tsx` 验证控件与真实 PTT/说话状态转发；`voice/gateway-bridge.ts` 将 Voice 总线增益乘入语音输出，主静音时为 0 |
| 空间衰减与声像 | `engine.test.ts` 距离衰减公式/超距丢弃/监听者位置；`runtime-mix.test.ts` `computeStereoPan`、StereoPanner 创建；E2E 左右声源 pan ±0.75，`panSupported=true` |
| 变体限幅 | `runtime-mix.test.ts` ±1 半音/±2 dB 硬限幅、循环槽忽略 variation；E2E 超限输入 `{pitch:9, db:-9}` 输出 `{pitch:1, db:-2}`，多次随机播放均在限幅内 |
| 懒加载零首屏 WAV | `AudioControls.test.tsx`（解锁前无 fetch）；E2E 首屏/刷新后 `wavRequests.length=0`、`readyKeySlots=0`、`unlocked=false`；解锁后关键音就绪、`ui_confirm` 播放、#168 新 3 槽（`ui_ticket_warning`/`ui_victory`/`ui_defeat`）异步加载；与 #164 契约一致 |
| 播放失败回退 DSP / 缺失槽位 | `engine.test.ts`（缺失/失败回退、未就绪时回退确定性程序化 DSP）；`runtime-mix.test.ts` #168 槽失败回退；E2E 拦截 `weapon_fire_rifle.wav` 返回 500 → `totalFallbacks>=1` 且继续播放、无页面错误 |
| 无 WebAudio 降级 | `engine.test.ts` 无 AudioContext 不崩溃；`runtime-mix.test.ts` 无 WebAudio/`resume()` 失败明确 `degraded`；E2E 注入缺失 AudioContext → 显示“Web Audio 不可用/降级”提示，`contextState=unavailable`，无页面错误 |
| 混响降级 | `engine.test.ts` 无 Convolver 时降级干声、有 Convolver 时启用（仅空间槽） |
| 并发/优先级/抢占/丢弃 | `engine.test.ts` 槽位与全局并发、优先级抢占与低优先级丢弃；`event-mapping.test.ts` 256 人 5 秒事件洪峰预算（处理耗时、播放数 ≤600、活跃 ≤24、无新增 AudioBuffer） |
| 切后台/恢复 | `runtime-mix.test.ts` `visibilitychange` suspend/resume、无重复声部、不改变静音；E2E `paused=true` 时 `play` 返回 `reason=paused`，恢复后 `play.ui_confirm` 为 played，`muted=false` |
| 反馈强度缩放（#154） | `runtime-mix.test.ts` reducedMotion/shakeIntensity/hitStopScale → `feedbackScale` ≥0.4 且 ≤1、UI 总线不受影响；`AudioControls` 订阅 `battlebit.game.settings.v1`；GameSession 每 tick 同步（代码核对 + `game-client-feel.test.ts` 相关设置传播） |
| 语音 E2E | `client/e2e/voice.spec.ts` 6 passed：本地 loopback（采集→RNNoise→Opus→解码→播放）、双标签回环、双标签 WS 回退+说话指示+单玩家静音持久化、RNNoise 失败回退原生降噪、无 WebCodecs Opus 降级提示、麦克风拒绝仅收听 |

### 2.3 本次真实浏览器信号证据（`docs/dev/audio-acceptance/signal-evidence.json`）

- 信号（Master 后 AnalyserNode 数字采样峰值）：`peakBefore=0.0572376`，静音后 `peakMuted=0`，取消静音后 `peakAfter=0.0945542`（每次播放/采样时刻不同会波动；**非** BS.1770 真峰值/综合响度）。
- 总线：SFX 滑条 0.5 → 增益 0.25 → -12.041 dB；Master 滑条 0.8 → 增益 0.64；刷新后仍保留。
- 空间：右声源 pan +0.75，左声源 pan -0.75，`panSupported=true`。
- 变体：超限输入限幅为 `pitch=1` 半音、`volumeDb=-2`。
- Ducking：`voiceDucking=true`，玩家 SFX 滑条保持 1（不被覆盖）。
- 反馈缩放：减少动态 + 震屏 0 + 命中停顿 0 → `feedbackScale=0.4`。
- 可见性：暂停时播放返回 `paused`，恢复后播放成功。

## 3. 关键事件 → 槽位 → 运行时触发覆盖表

状态含义：✅ 已接入实际运行时路径；⚠ 部分接入/有范围限制；❌ 未接入实际玩法（仅映射表/调试 `playEvent` 可手动触发）。

### 3.1 武器与战斗

| 关键事件 | 槽位 | 运行时触发路径 | 状态 |
| --- | --- | --- | --- |
| 分武器开火（AR/Pistol/Carbine/PDW/SMG/LSG/LMG/DMR/Sniper） | `weapon_fire_rifle` 等 9 槽；RPG 借用 `weapon_fire_sniper` | 远端 `ShotFired` → `weaponFireEventKey`；本地 `CombatEffects.onLocalFire` → `audioRouter.triggerSlot(weapon.audioSlot)`；本地 `ShotFired` 回声跳过避免双播 | ✅ |
| 换弹 | `weapon_reload` | 服务端 `ReloadStarted`（本地/远端位置）；`mapLocalActionToTriggers('reload')` 存在但 GameSession 以服务端事件为准 | ✅（事件驱动） |
| 空仓击发 | `weapon_dry_fire` | GameSession 本地预测：弹匣 0 且按住开火（非换弹/切枪/倒地等）→ `handleLocalAction('dry_fire')` | ✅（仅本地） |
| 切枪 / 弹药类型切换 / 座位切换 | `weapon_switch` | `WeaponSwitched`、`AmmoVariantChanged`、`VehicleSeatChanged` | ✅ |
| 开镜 | `weapon_ads` | 本地瞄准按下边沿 `handleLocalAction('ads')` | ✅（仅本地） |
| 命中反馈 | `hit_marker` | `CombatDamage` 本地为射手且非爆头 | ✅ |
| 爆头反馈 | `headshot_marker` | `CombatDamage` 本地为射手爆头位；`PlayerDowned` 本地击杀爆头追加 | ✅ |
| 击杀确认 | `kill_confirm` | `PlayerDied`/`PlayerDowned` 本地为击杀者 | ✅ |
| 受击 | `damage_taken` | `CombatDamage` 本地为目标 | ✅ |
| 倒地 | `player_downed` | `PlayerDowned`/`PlayerDied` 本地为目标（非空间） | ✅ |
| 阵亡 | `player_death` | `PlayerDied` 本地/远端位置；`PlayerDowned` 远端低音量位置声 | ✅ |
| 世界/肉体弹着 | `bullet_impact_world` / `bullet_impact_flesh` | `BulletImpact`（surface 0/1）、`CombatDamage` 第三方目标、`ShieldBlocked` | ✅ |
| 爆炸 | `explosion` | `RPGExploded`、`VehicleShellExploded`、`PlaceableDetonated`/`PlaceableTriggered`、`DroneDetonated`、`VehicleDestroyed` | ✅ |
| 手雷投掷 | `grenade_throw` | 映射/本地动作保留；项目尚无手雷投掷玩法（服务端仅维护计数、不发 `EventGrenadeThrown`），#184 不伪造触发 | ⚠ 保留（见 `audio-triggers.md`） |
| 手雷弹跳 | `grenade_bounce` | 映射保留；无手雷弹道/碰撞事件与玩法，#184 不伪造触发 | ⚠ 保留（见 `audio-triggers.md`） |
| 破坏：部件受损/摧毁/结构坍塌 | `part_damaged` / `part_destroyed` / `structure_collapsed` | `PartDamaged`、`PartDestroyed`、`StructureCollapsed`、`VehicleDamaged`、`PlaceableDamaged/Repair*`、`Melee*`、`AmmoKit*`/`MedicKitRemoved` | ✅ |
| 残骸碎屑 | `rubble_debris` | #184：`PartDestroyed`（音量 0.65）与 `StructureCollapsed`（音量 0.85）随事件位置触发，90ms 节流/2m 合并/并发 3/priority 6 | ✅ |
| 脚步（随机变体） | `player_footstep` / `player_footstep_alt` | 本地预测落地移动每 0.42 s → `footstep`（RNG 选变体）；#184 远程快照实体按步幅 1.6m/速度与标志过滤触发（≤30m，单快照最多 2 候选，120ms 节流） | ✅（本地+远程） |
| 冲刺脚步 | `player_sprint` | 本地冲刺移动每 0.3 s → `sprint`；#184 远程 Sprinting/速度>5.8 步幅 2.2m 触发 | ✅（本地+远程） |
| 跳跃 / 落地 | `player_jump` / `player_land` | 本地 grounded 边沿检测 | ✅（仅本地） |

### 3.2 医疗、载具、侦察、工兵

| 关键事件 | 槽位 | 运行时触发路径 | 状态 |
| --- | --- | --- | --- |
| 绷带使用 | `medical_bandage_use` | `BandageUsed`（本地/远端） | ✅（事件驱动） |
| 救起 / 治疗 | `medical_revive`；被救本地 `ui_confirm` | `PlayerRevived`（施救者 `medical_revive`，本地被救 `ui_confirm`）、`MedicalHeal` | ✅（事件驱动） |
| 医疗包放置/移除/拒绝 | `medical_kit_place` / `part_damaged` / `ui_error` | `MedicKitPlaced`、`MedicKitRemoved`（仅本地）、`MedicalDenied` | ✅（事件驱动） |
| 载具武器/装填/上下车/座位/损坏/摧毁/拒绝 | `vehicle_weapon` / `weapon_reload` / `vehicle_collision` / `weapon_switch` / `part_damaged` / `explosion` / `ui_error` | `VehicleGunFired`、`VehicleGunReloadStarted`、`VehicleEntered/Exited`（#184 改用低音量 `weapon_switch` 机械声）、`VehicleSeatChanged`、`VehicleDamaged/VehicleDestroyed`、`VehicleDenied`；#184 `vehicle_collision` 仅用于本地乘坐载具速度骤降撞击（及未来 `VehicleDamaged(text=collision)`） | ✅（碰撞为客户端推导） |
| 载具引擎 / 直升机旋翼循环 | `vehicle_engine` / `vehicle_engine_heli` | #184：GameSession 按本地乘坐载具状态启动/更新/停止 named loop（位置跟随、速度音量、0.15s 平滑 gain/pan、切型淡出切换、离开/死亡/断线/切图/静音停止，解锁/取消静音/加载完成 reconcile） | ✅ |
| 载具喇叭 | `vehicle_horn` | #184：新增可重绑定动作 `vehicleHorn` 默认 `J`（乘车触发）+ `VehicleHud` 鸣笛按钮 → `triggerVehicleHorn()` → 本地 `handleLocalAction('vehicle_horn')`；无协议广播（本地） | ✅（本地） |
| 侦察（无人机部署/探测/引爆/移除/拒绝） | `ui_confirm` / `ui_click`（`future_marker_ping`）/ `explosion` / `weapon_switch` / `ui_error` | `DroneDeployed`、`DroneDetected`（仅本地）、`DroneDetonated`、`DroneRemoved`、`DroneDenied` | ✅（`DroneDetected` 经预留键 `future_marker_ping` 映射到 `ui_click`） |
| 工兵（RPG/弹药切换/维修拒绝/弹药包） | `weapon_fire_sniper` / `explosion` / `weapon_switch` / `ui_error` / `ui_confirm` / `part_damaged` / `part_destroyed` | `ShotFired`（RPG）、`RPGExploded`、`AmmoVariantChanged`、`ToolDenied`、`RepairState`（无音）、`AmmoKitResupplied`（本地 `ui_confirm`）、`AmmoKitPlaced/Removed` | ✅ |

### 3.3 规则、UI、环境与语音

| 关键事件 | 槽位 | 运行时触发路径 | 状态 |
| --- | --- | --- | --- |
| 占点 | `ui_capture` | 服务端 `CaptureProgress`（服务端仅在 EventPointCaptured 时发出，非进度刷屏） | ✅ |
| 票数警告 | `ui_ticket_warning` | GameSession `MatchState` 本地队伍票数 ≤50 边沿触发（>60 复位），priority 9 | ✅（逻辑代码核对；无 GameSession 级单测） |
| 胜利 / 失败播报 | `ui_victory` / `ui_defeat` | `MatchEnded.actorId`（服务端为获胜队伍，平局为 0）对比快照本地队伍；缺队伍/平局回退 `ui_match_end` | ✅ |
| 结算回退 | `ui_match_end` | `MatchEnded` 无本地队伍或平局时回退 | ✅（回退） |
| UI 确认 | `ui_confirm` | 音频解锁按钮；`PlayerSpawned` 本地；`PlayerRevived` 本地被救；`AmmoKitResupplied` 本地；`DroneDeployed` | ⚠ 非全局按钮通用确认 |
| UI 错误/拒绝 | `ui_error` | `RespawnDenied`、`ToolDenied`、`PlaceableDenied`、`SpecialDenied`、`DroneDenied`、`VehicleDenied`、`MedicalDenied`（及 CombatEffects 侧本地拒绝） | ✅ |
| UI 点击 | `ui_click` | #184：`installUiClickSound` 全局冒泡 click（启用 button/role=button/a.btn），排除 disabled/aria-disabled/拖动>8px/指针锁/`data-ui-sound=off`/已取消；未解锁前不播放，不劫持事件 | ✅ |
| 倒计时 / 播报 / 记分 | `ui_countdown` / `ui_announce` / `ui_score` | #184：MatchState 最后 5 秒整秒边沿 + 重生倒计时整秒边沿 → `ui_countdown`；开局首次 Running 与剩余 ≤60s → `ui_announce`；本地 `hud.kills` 增长 → `ui_score`（均节流/边沿） | ✅ |
| 环境风声 | `ambience_wind` | #184：进入已连接对局自动 named loop（音量 0.55、priority 2）；回大厅/断线/静音停止，取消静音 reconcile；保持解锁后懒加载与首屏零 WAV | ✅ |
| 语音（非 53 槽，独立 AudioContext） | Voice 总线 + VoiceClient 输出 | `VoicePanel` 真实 PTT/说话指示/重连提示/设备降级；`setVoiceActivity` 驱动 duck；`gateway-bridge` Voice 总线增益；voice E2E 6 项 | ✅（与游戏音 duck 由单测+audio E2E API 覆盖，未在单个实机对局中同时采集人声+枪声） |

汇总：53 个槽位全部在 `SOUND_EVENT_MAP` 与 manifest 中有槽位引用且资源存在。#170 时未接入的 11 项/能力中 9 项由 **#184** 补齐（`rubble_debris`、`vehicle_engine`、`vehicle_engine_heli`、`vehicle_horn`、`ambience_wind`、`ui_click`、`ui_countdown`、`ui_announce`、`ui_score`）并修正 `vehicle_collision` 语义、新增远程脚步；**`grenade_throw`/`grenade_bounce` 因无手雷玩法保留为映射/本地动作就绪**（见 `docs/dev/audio-triggers.md`）。#184 补齐后 51/53 槽位具备实际运行时触发路径（2 个手雷槽保留）。

## 4. 人工试听清单（需真实扬声器/耳机，本环境未验证）

> 下列自动化已验证项只证明信号路径、状态、数值、事件映射与无异常；**主观听感、响度舒适度、设备外放效果均需人工试听**。本机为 headless Chromium + SwiftShader，无真实音频输出、无人工试听，故本表所有 ⚠ 项均标记为未验证，不能宣称听感通过。

| # | 场景与可复现步骤 | 自动化已验证 | 需人工试听 ⚠（判定标准） |
| --- | --- | --- | --- |
| 1 | 启动本地 preview/栈 → 打开设置 → 音频页 → 点「启用音效并播放关键音」 | 解锁前零 WAV；点击后 `AudioContext=running`、关键音 5 槽就绪、`ui_confirm` 播放、总兜底 0 | ⚠ 提示音清晰、不刺耳、首音延迟可接受 |
| 2 | 音频页拖动 主/音效/界面/语音/环境 滑条 100%→50%→0%；刷新页面 | gain²→dB 数值、0 为静音、刷新持久化、Analyser 静音归零与恢复非零 | ⚠ 各档位响度变化平滑自然；0% 完全无声；刷新后听感一致 |
| 3 | 开启语音并让队友/回环说话，同时触发枪声/命中/爆炸 | duck 节点 -6/-9 dB、玩家滑条不变、关键反馈旁路、语音总线增益 | ⚠ 队友语音清晰；duck 无抽吸/突兀；命中/击杀/爆炸仍可辨识；无回声/叠音 |
| 4 | 调试 API `play('weapon_fire_rifle',{position:{x:4..}})` / 左右/远近声源 | pan ±0.75、距离衰减公式、超距丢弃、混响降级 | ⚠ 左右定位准确；远近过渡自然；混响不过度不糊 |
| 5 | 连发开火/连续脚步/连续 UI 点击 | 变体 ±1 半音/±2 dB、限幅与随机范围、采样池/并发/抢占 | ⚠ 消除“机枪重复感”；长连发不疲劳；无爆音/削波 |
| 6 | 实战或调试触发 小/中/大 反馈（开火/命中、受击/击杀/远爆、击杀倒地/阵亡/近爆），并在设置中切换 #153 减少动态/震屏 #154 命中停顿强度 | 事件→槽位、分级反馈缩放 0.4–1、关键通路未 duck、设置持久化 | ⚠ 小/中/大层次分明；爆头/击杀确认易辨识；减少动态/震屏 0 时仍能听清关键反馈；震屏/闪屏不掩盖声音 |
| 7 | 占点、票数 ≤50 警告、胜利/失败结算（完整对局或调试事件） | 映射/本地队伍胜负/票数阈值边沿代码核对；#168 新 3 槽懒加载 | ⚠ 播报不被枪声淹没；胜负情绪合适；票数警告不过频/不刺耳 |
| 8 | 切到其他标签页 3–5 秒再切回 | `visibilitychange` suspend/resume、暂停播放被拒、恢复后不叠播、不改变静音 | ⚠ 恢复后无叠播/爆音；循环声部位置合理继续；状态未被重置 |
| 9 | 模拟无音频设备/浏览器拒绝/资源 500 失败 | 无 Web Audio 降级提示、500 回退程序化 DSP、无页面错误 | ⚠ 降级文案易懂；回退音可接受、不突兀；游戏仍可玩 |
| 10 | 语音设置：重绑定 PTT（默认 V 空间/B 小队）、按住说话/说话指示、切换 WS 回退/断线重连、拒绝麦克风 | `voice.spec` 6 项、PTT 状态/重连提示/duck 转发单测 | ⚠ 耳机下延迟/回声可接受；重连提示足够醒目；权限拒绝文案清晰 |
| 11 | #158/#153 设置 UI：音频页滑条/静音/降级提示布局、#154 命中停顿/震屏滑条联动音频 | E2E 截图 `docs/dev/audio-acceptance/mixer-settings.jpg`、设置持久化与订阅单测 | ⚠ 文案可读、控件可操作、窄屏不遮挡；关闭震屏/减少动态后声音仍平衡 |
| 12 | #168 资产升级主观评估：逐槽试听 53 个 WAV（至少 9 类武器开火、UI 三新槽、循环音） | manifest 响度/真峰值/哈希/来源全合规；合成确定性已验证 | ⚠ 各武器可区分；循环音无缝；UI 三新槽（票数/胜利/失败）易辨识且不刺耳；无毛刺/爆音 |

## 5. 未验证项与风险

1. **主观听感未验证**：无人工扬声器/耳机试听，无法验证真实听感、混音主观平衡、手机扬声器档位、疲劳度与空间定位自然度。
2. **混音后响度未回采**：-24 LUFS / ≤-1 dBTP 是单资产离线 Go 近似测量；未用 `ffmpeg ebur128` 或硬件回采测量 256 人混音 + 语音后的综合响度/真峰值。Master limiter 仅防削波兜底。
3. **未接入玩法槽位（#184 后）**：`grenade_throw`/`grenade_bounce` 因项目无手雷投掷/弹道系统保留（仅映射/本地动作/调试），未伪造触发；`vehicle_horn`/`vehicle_collision`/载具循环为本地客户端路径（喇叭未跨客户端广播、碰撞为速度骤降启发式）；远程脚步为快照推导；其余详见 `docs/dev/audio-triggers.md`。
4. **GameSession 级集成自动化**：#184 已新增 `client/src/net/game-client-audio.test.ts`（Fake WebSocket + 注入音频 sink）覆盖票数警告/胜负/倒计时/播报/记分/载具/破坏/环境/远程脚步/喇叭/碰撞；浏览器 E2E 在独立 preview 覆盖真实点击/loop/播放入口，仍缺真实双客户端实机对局录音/录像与主观听感。
5. **浏览器环境**：headless Chromium + SwiftShader，无独立 GPU/真实声卡；未在共享 Compose 全栈重跑玩法 E2E（未修改服务端/协议/资产，仅验收测试配置微调）；`/api/health` 代理错误为独立 preview 无后端时的预期日志。
6. **测量实现限制**：Go 响度测量是 BS.1770 风格近似（非认证实现）；短音频按单块近似；不同采样率/编码器未覆盖。

## 6. 验收后续

- 补齐票：#184（未接入玩法的音效槽位）已实施，补齐结果/证据/限制见 `docs/dev/audio-triggers.md`；手雷槽位保留待手雷玩法系统。
- 资产/映射文档：`docs/dev/audio-pipeline.md`、`docs/dev/sound-events.md`、`docs/dev/audio-b.md`、`docs/dev/feel-b.md`。
