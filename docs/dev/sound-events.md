# 完整音效集与游戏事件映射（T38 / Issue #90）

关联：规格 §5.3、§5.7、§7；ADR-9；`docs/dev/audio-pipeline.md`（T37 资产管线与运行时引擎）；`docs/dev/combat.md`、`docs/dev/rules.md`、`docs/dev/destruction.md`、`docs/dev/protocol.md`。

## 1. 槽位清单（53 个，全部来源/哈希齐全）

`shared/audio/slots.json` 与 `shared/audio/manifest.json` 由 `server/cmd/audio-import synthesize` 确定性生成；每个槽位对应 `shared/audio/<slot>.wav`，manifest 记录 `asset.sha256`、格式、来源（`source.type/origin/license`）与处理步骤，`compliance.rawGameAssetsIncluded=false`。

| 类别 | 槽位 |
| --- | --- |
| 武器 `weapon`（13） | `weapon_fire_rifle`(AR)、`weapon_fire_pistol`、`weapon_fire_carbine`、`weapon_fire_pdw`、`weapon_fire_smg`、`weapon_fire_lsg`、`weapon_fire_lmg`、`weapon_fire_dmr`、`weapon_fire_sniper`、`weapon_reload`、`weapon_dry_fire`、`weapon_switch`、`weapon_ads` |
| 移动 `movement`（5） | `player_footstep`、`player_footstep_alt`（随机变体）、`player_sprint`、`player_jump`、`player_land` |
| 战斗 `combat`（10） | `hit_marker`、`headshot_marker`、`kill_confirm`、`damage_taken`、`player_death`、`explosion`、`grenade_throw`、`grenade_bounce`、`bullet_impact_world`、`bullet_impact_flesh` |
| 医疗 `medical`（4，T20 占位） | `medical_bandage_use`、`medical_revive`、`medical_kit_place`、`player_downed` |
| 破坏 `destruction`（4，T21） | `part_damaged`、`part_destroyed`、`structure_collapsed`、`rubble_debris` |
| 载具 `vehicle`（5） | `vehicle_engine`、`vehicle_engine_heli`、`vehicle_horn`、`vehicle_collision`、`vehicle_weapon`（T23 占位） |
| 环境 `ambient`（1） | `ambience_wind` |
| UI `ui`（11） | `ui_click`、`ui_confirm`、`ui_error`、`ui_countdown`、`ui_announce`、`ui_capture`、`ui_score`、`ui_match_end`、`ui_ticket_warning`（#168 票数警告）、`ui_victory`（#168 胜利播报）、`ui_defeat`（#168 失败播报） |

### #168 新增与调整记录

- **新增槽位（3）**：`ui_ticket_warning`（票数偏低警告循环蜂鸣，非空间）、`ui_victory`（胜利上行琶音播报，非空间）、`ui_defeat`（失败下行播报，非空间）；均 `key=false`、`procedural`/`project-generated`/`CC0-1.0`，并加入 `SOUND_EVENT_MAP` 与 `asset-urls.ts`。
- **保留槽位（50）**：ID/类别/空间化/关键音/并发/优先级元数据保持兼容；全部升级为分层 DSP 合成配方并归一到 -24 LUFS / ≤ -1 dBTP；50 个非循环槽位补充可选 `variation` 元数据（循环槽位不声明）。
- **未新增**：已有 9 类武器开火、换弹/空仓、命中/爆头/击杀、受击/倒地/死亡、爆炸/破片/破坏、脚步/冲刺/落地/跳跃、医疗占位、载具引擎/喇叭/碰撞/车载武器、占点/记分/结算/倒计时/播报均已覆盖，避免重复造槽。

### #169 运行时联动补充

- 事件映射补齐 `PlayerDowned`/`PlayerRevived`/`BandageUsed`/`MedicalHeal`/`MedicKitPlaced`/`MedicKitRemoved`/`MedicalDenied`、`VehicleEntered`/`VehicleExited`/`VehicleSeatChanged`/`VehicleDamaged`/`VehicleDestroyed`/`VehicleDenied`；`MatchEnded` 结合本地队伍映射 `ui_victory`/`ui_defeat`（缺省/平局回退 `ui_match_end`）；`GameSession` 在本地队伍票数 ≤50 边沿触发 `ui_ticket_warning`；本地 `ads`/`dry_fire`（弹匣 0 按住开火）接入动作映射。
- 运行时总线/空间化/ducking/变体/反馈缩放/懒加载与验证方式详见 `docs/dev/audio-b.md`；`client/src/audio/runtime-mix.test.ts`、`loudness.test.ts` 与 `client/e2e/audio.spec.ts` 覆盖。

### 来源与合规

- **#199 起 16 个关键槽位**（步枪/手枪开火、换弹、空仓、切枪、肉体/金属命中、受伤、倒地/死亡、脚步×2/冲刺、爆炸、破坏/碎屑）替换为 OpenGameArt CC0-1.0 真实采样，经 `audio-import convert` 导入并在 manifest 记录 `source.type=cc0`、作者/URL/许可/SHA-256/处理步骤；响度仍归一至 -24±2 LUFS、真峰值 ≤ -1 dBTP。槽位清单/元数据/schema 未变（仍 53 槽）。
- 其余 37 个槽位（全部 UI/命中/爆头/击杀提示音、其余武器开火、载具/医疗/环境等）继续由项目内程序化 DSP 确定性分层合成（`source.type=procedural`、`origin=project-generated`、`license=CC0-1.0`）；#168 配方与 3 个 UI 槽位保持不变。详见 `docs/dev/golden-fp-audio.md`。
- 响度合规：#168 起全部程序化槽位归一至综合 -24 ± 2 LUFS、真峰值 ≤ -1 dBTP（纯 Go BS.1770 风格 K-weighting + 400ms/100ms 门限 + 4× 过采样 sinc 真峰值；短于 400ms 的提示音按整段单块近似），实测值记录在 manifest `asset.format.integratedLufs/truePeakDb/loudnessMethod`；`audio-import verify` 重算并强制校验，旧 manifest 缺少响度字段时向后兼容。
- 变体：非循环槽位可在 `slots.json`/`manifest.json` 声明可选 `variation: { pitchSemitones, volumeDb }`（±半音 / ±dB 小抖动，运行时 T19 消费；当前为向后兼容的增量字段），配合 `player_footstep`/`player_footstep_alt` 等文件级变体使用。
- 工具与 manifest 同时支持 `source.type=cc0`（要求 `sourceUrl` + `author` + `CC0-1.0` + SHA-256）与 `source.type=converted-original`（要求 `gameVersion` + 至少一项转换处理步骤；原始输入不入库），未来替换槽位时直接走 `audio-import convert` 更新 manifest。
- `audio-import verify` 与 Go 测试校验：所有必需槽位（含 #168 新增 UI 槽位）存在、类别/配方/空间标志符合约定、slots 与 manifest 同步（含 variation）、哈希/格式/响度字段一致、真峰值 ≤ -1 dBTP、程序化槽位综合响度 -24±2 LUFS、全部音频被 manifest 引用、禁止原始音频/游戏包与 `.raw.` 文件、`tools/audio-import` 不提交任何音频；`verify`/`inspect` 输出响度汇总与合规状态。CI 的 `go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import` 覆盖同一门禁。

## 2. 游戏事件 → 音效映射（`client/src/audio/event-mapping.ts`）

- `SOUND_EVENT_MAP` / `SOUND_EVENT_MAPPINGS`：每条映射包含 `key`、`variants[]`（manifest 槽位，随机变体；#168 新增 `ui_ticket_warning`/`ui_victory`/`ui_defeat` 非空间 UI 映射）、`throttleMs`、可选 `mergeDistance` / `priority` / `volume` / `spatial` / `reserved`。
- `mapServerEventToSounds(ev, ctx)`：协议事件映射（本地动作已即时回显的事件跳过重复音）：
  - T13：`ShotFired`（远端按武器类别映射 `weapon_fire_*`；本地跳过）、`ReloadStarted`、`WeaponSwitched`、`CombatDamage`（本地射手 `hit`/`headshot`；本地目标 `damage_taken`；远处 `bullet_impact_flesh`）、`BulletImpact`（`bullet_impact_world`/`bullet_impact_flesh`）、`PlayerDied`（击杀 `kill`、本地倒地 `player_downed`/`player_death`、远端 `player_death`）、`GrenadeThrown`。
  - T14：`CaptureProgress`→`ui_capture`、`MatchEnded`→`ui_match_end`、`RespawnDenied`→`ui_error`、`PlayerSpawned`（本地）→`ui_confirm`。
  - T21：`PartDamaged`→`part_damaged`、`PartDestroyed`→`part_destroyed`、`StructureCollapsed`→`structure_collapsed`（均带事件位置做空间衰减）。
- `mapLocalActionToTriggers` / `SoundEventRouter.handleLocalAction`：本地动作 `fire`、`footstep`、`sprint`、`jump`、`land`、`reload`、`dry_fire`、`switch`、`ads`、`bandage`、`revive`、`medkit`、`grenade_throw`、`vehicle_horn`、`vehicle_weapon`。
- 预留钩子（`reserved: true`）：`future_medical_downed`、`future_medical_kit_tick`（T20）、`future_vehicle_destroyed`/`future_vehicle_enter`（T23）、`future_deployable_place`（T24）、`future_beacon_place`/`future_beacon_destroyed`/`future_marker_ping`/`future_squad_join`（T25）、`future_chat_message`/`future_match_start`（T30）、`future_class_changed`（T31/T32）；后续系统直接复用槽位与路由，不改引擎。

### 变体、节流、并发与空间合并

| 机制 | 行为 |
| --- | --- |
| 随机变体 | 映射 `variants[]` 经注入 RNG 选择槽位（如 `footstep`：`player_footstep`/`player_footstep_alt`）；测试注入确定性 RNG。 |
| 事件节流 | 每个映射 key 全局最小间隔 `throttleMs`（武器 22–140ms、UI 30–500ms、脚步 120ms 等），超限丢弃并计入 `throttled`。 |
| 空间合并 | 带 `mergeDistance` 的事件在 `max(throttleMs×4, 300ms)` 窗口内且位置距离 ≤ 阈值时合并丢弃（`merged`），避免 256 人同区域重复爆炸/命中音。 |
| 声音池/并发 | 复用 T37 引擎：全局 `maxVoices`（默认 24）+ 槽位 `maxConcurrent`；槽位满抢占最旧声音；全局满按优先级严格高于最低优先级才抢占，否则丢弃（`pool-full`）。 |
| 优先级 | 映射可传 `priority`，缺省使用槽位优先级（命中/爆头/击杀 10、开火 8–10、UI 7–9、环境 2）。 |
| 空间衰减/混响 | `spatial=true` 槽位按事件位置/本地监听位置计算距离衰减并在超过 `maxDistance` 时丢弃；UI/播报/命中/受伤/倒地等 `spatial=false` 不受距离影响；轻量卷积混响只挂在空间槽位，`createConvolver` 缺失/失败降级干声。 |
| 降级 | 事件路由捕获 sink 异常；引擎资源缺失/加载/解码失败/未就绪时使用 JS 程序化 DSP fallback 或静默返回，不抛错；关键音先加载、其余异步，不阻塞首帧。 |
| 设置 | 复用 `AudioEngine` 主音量/静音/分类音量；`AudioControls` 新增主音量滑条与「静音全部音效」，经 `window.__battlebitAudio.setMasterVolume/setMuted` 生效（语音单玩家静音仍由语音设置独立管理）。 |

### 接入点（`client/src/net/game-client.ts`）

- `GameSession` 持有 `SoundEventRouter`（可注入以便测试），默认 sink 调用 `window.__battlebitAudio.play`。
- 收到协议 `Event` 时先调用 `audioRouter.handleServerEvent(ev, { localPlayerId, localPosition, lookupPosition })`，再抑制 `CombatEffects` 的重复服务端音并更新视觉/HUD；`localPlayerId`/实体位置来自快照。
- 本地开火经 `CombatEffects` sound 回调走 `audioRouter.triggerSlot`；60Hz 循环根据本地预测速度/落地/起跳触发 `footstep`/`sprint`/`jump`/`land`。
- 暴露调试：`window.__battlebitAudio.playEvent(key, opts)`、`handleLocalAction`、`getEventDebugState()`、`setLoop`/`stopLoop`；`GameSession.getDebug().audio` 输出路由统计。
- #184 触发补齐（详见 `docs/dev/audio-triggers.md`）：`GameSession` 接入环境风 loop（进入对局启动/回大厅或静音停止）、本地乘坐载具引擎/旋翼 loop（位置/速度音量/平滑切换，离开/死亡/切图停止）、`vehicleHorn` 输入（默认 J）/HUD 鸣笛按钮、本地载具速度骤降 `vehicle_collision`、`MatchState` 最后 5 秒/重生倒计时 `ui_countdown`、开局/1 分钟 `ui_announce`、本地击杀 `ui_score`、远程快照脚步/冲刺；`PartDestroyed`/`StructureCollapsed` 追加 `rubble_debris`；全局 `ui_click` 按钮钩子（排除禁用/拖动/指针锁/标记静音）；`grenade_throw`/`grenade_bounce` 因无手雷玩法保留映射/本地动作。

## 3. 256 人性能预算

`client/src/audio/event-mapping.test.ts` 模拟 256 名玩家 5 秒（60Hz tick、10Hz 开火 = 12,800 次 `ShotFired` + 40 次破坏事件），使用真实 `AudioEngine` + `FakeAudioContext`：

- 事件处理同步耗时断言 `< 1500ms`（本机约几十 ms）；
- `SoundEventRouterDebug.played` / `FakeAudioContext.createdSources` 均 ≤ 600（节流/合并丢弃 > 10,000 次）；
- 活跃声音 ≤ `maxVoices`（24），槽位并发上限与优先级抢占生效；
- 除一次性混响 impulse 外不新增 `AudioBuffer`，无异常/崩溃。

Node 数与并发受限来自「映射层节流/合并 → 引擎全局池/槽位并发 → 优先级抢占/丢弃」三层防线，不依赖页面帧率。

## 4. 测试与验证

- Go：`cd server && go test ./... && go build ./...`；`slots_test.go` 校验必需槽位覆盖（含 #168 新增 UI）、类别/空间标志、manifest 来源与哈希；`loudness_test.go` 校验响度测量线性度/参考信号/短音频/真峰值过采样、归一与上限、变体校验与旧 manifest 兼容、53 槽位响度合规；`TestSynthDeterminismAndCommittedSharedAudioSync` 校验全部已提交 WAV/manifest 与 `synthesize` 输出逐字节一致。
- 客户端 vitest：`client/src/audio/event-mapping.test.ts` 覆盖映射表完整性（全部 manifest 槽位被映射引用）、T13/T14/T21/预留事件映射、随机变体、节流/空间合并/优先级参数、sink 失败降级、256 人性能预算；既有 `engine.test.ts` 覆盖关键音优先/异步加载、加载失败程序化兜底、并发/抢占/距离衰减/混响降级/音量静音。
- 浏览器 E2E：`client/e2e/audio.spec.ts`（`client/playwright.audio.config.ts`）在真实 Chromium 中点击 `audio-unlock` 解锁后验证 `playEvent` 触发开火/爆炸/占点/脚步槽位播放、事件路由统计以及主音量/静音控件；运行 `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:audio`。
- 本地实测结果见 PR 描述。
