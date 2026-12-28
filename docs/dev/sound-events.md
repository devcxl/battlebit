# 完整音效集与游戏事件映射（T38 / Issue #90）

关联：规格 §5.3、§5.7、§7；ADR-9；`docs/dev/audio-pipeline.md`（T37 资产管线与运行时引擎）；`docs/dev/combat.md`、`docs/dev/rules.md`、`docs/dev/destruction.md`、`docs/dev/protocol.md`。

## 1. 槽位清单（50 个，全部来源/哈希齐全）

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
| UI `ui`（8） | `ui_click`、`ui_confirm`、`ui_error`、`ui_countdown`、`ui_announce`、`ui_capture`、`ui_score`、`ui_match_end` |

### 来源与合规

- 当前全部 50 个槽位由项目内程序化 DSP 确定性合成（`source.type=procedural`、`origin=project-generated`、`license=CC0-1.0`），不包含任何原版或第三方采样。
- 工具与 manifest 同时支持 `source.type=cc0`（要求 `sourceUrl` + `author` + `CC0-1.0` + SHA-256）与 `source.type=converted-original`（要求 `gameVersion` + 至少一项转换处理步骤；原始输入不入库），未来替换槽位时直接走 `audio-import convert` 更新 manifest。
- `audio-import verify` 与 Go 测试校验：所有 T38 必需槽位存在、类别/配方/空间标志符合约定、slots 与 manifest 同步、哈希/格式一致、全部音频被 manifest 引用、禁止原始音频/游戏包与 `.raw.` 文件、`tools/audio-import` 不提交任何音频。CI 的 `go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import` 覆盖同一门禁。

## 2. 游戏事件 → 音效映射（`client/src/audio/event-mapping.ts`）

- `SOUND_EVENT_MAP` / `SOUND_EVENT_MAPPINGS`：每条映射包含 `key`、`variants[]`（manifest 槽位，随机变体）、`throttleMs`、可选 `mergeDistance` / `priority` / `volume` / `spatial` / `reserved`。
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
- 暴露调试：`window.__battlebitAudio.playEvent(key, opts)`、`handleLocalAction`、`getEventDebugState()`；`GameSession.getDebug().audio` 输出路由统计。

## 3. 256 人性能预算

`client/src/audio/event-mapping.test.ts` 模拟 256 名玩家 5 秒（60Hz tick、10Hz 开火 = 12,800 次 `ShotFired` + 40 次破坏事件），使用真实 `AudioEngine` + `FakeAudioContext`：

- 事件处理同步耗时断言 `< 1500ms`（本机约几十 ms）；
- `SoundEventRouterDebug.played` / `FakeAudioContext.createdSources` 均 ≤ 600（节流/合并丢弃 > 10,000 次）；
- 活跃声音 ≤ `maxVoices`（24），槽位并发上限与优先级抢占生效；
- 除一次性混响 impulse 外不新增 `AudioBuffer`，无异常/崩溃。

Node 数与并发受限来自「映射层节流/合并 → 引擎全局池/槽位并发 → 优先级抢占/丢弃」三层防线，不依赖页面帧率。

## 4. 测试与验证

- Go：`cd server && go test ./... && go build ./...`；新增 `server/internal/audioimport/slots_test.go` 校验 T38 必需槽位覆盖、类别/空间标志、manifest 来源与哈希，既有 `TestSynthDeterminismAndCommittedSharedAudioSync` 校验 50 个已提交 WAV/manifest 与 `synthesize` 输出逐字节一致。
- 客户端 vitest：`client/src/audio/event-mapping.test.ts` 覆盖映射表完整性（全部 manifest 槽位被映射引用）、T13/T14/T21/预留事件映射、随机变体、节流/空间合并/优先级参数、sink 失败降级、256 人性能预算；既有 `engine.test.ts` 覆盖关键音优先/异步加载、加载失败程序化兜底、并发/抢占/距离衰减/混响降级/音量静音。
- 浏览器 E2E：`client/e2e/audio.spec.ts`（`client/playwright.audio.config.ts`）在真实 Chromium 中点击 `audio-unlock` 解锁后验证 `playEvent` 触发开火/爆炸/占点/脚步槽位播放、事件路由统计以及主音量/静音控件；运行 `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:audio`。
- 本地实测结果见 PR 描述。
