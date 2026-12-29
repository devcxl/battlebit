# 音效触发补齐：手雷保留、载具循环/喇叭、环境、残骸、UI 与远程脚步（#184）

- 日期：2026-12-29
- 关联：#170 音效验收（`docs/dev/audio-acceptance.md`）、#169 运行时混音、#168 资产、#164 懒加载
- 分支：`feat/audio-triggers`（提交见 PR）
- 范围：仅客户端触发/混音流程、输入键位、HUD 按钮、测试与文档；**未修改** `shared/audio` 资产、协议/golden、Go 服务端、渲染场景/模型与权威武器数值；未触碰地图 #139 与共享栈/密钥环境文件。

## 1. 槽位补齐结果

| 槽位/能力 | 运行时触发路径 | 行为与限制 | 状态 |
| --- | --- | --- | --- |
| `grenade_throw` / `grenade_bounce` | 协议 `EventKind.GrenadeThrown` 与本地动作映射已存在；项目尚无手雷/投掷物武器系统（`docs/dev/special-equipment.md` 说明「项目尚无手雷/投掷物武器系统」，服务端仅维护 `SpecialState.Grenades` 计数，无投掷/弹道/碰撞事件） | 不伪造无玩法的投掷音；槽位、映射、本地动作与调试 `playEvent` 保留，待手雷玩法接入时复用 | ⚠ 保留（未接入玩法） |
| `rubble_debris` | `PartDestroyed`（音量 0.65）与 `StructureCollapsed`（音量 0.85）随 `part_destroyed`/`structure_collapsed` 一并触发；映射 throttle 90ms、mergeDistance 2m；槽位 maxConcurrent 3 / priority 6 / variation | 空间化沿用事件位置与距离衰减；多条破坏事件通过事件合并/并发上限避免堆叠 | ✅ |
| `vehicle_engine` | `GameSession` 每 tick 根据本地乘坐载具（`VehiclesState` 本地座位）启动/更新 named loop `vehicle_engine`；位置=载具位置，音量 `0.4 + 0.6×clamp(speed/14)`；离开/死亡/断线/切图停止 | 与 `vehicle_engine_heli` 互斥；同一 id 同槽更新复用声部并平滑 gain/pan（`LOOP_FADE_SECONDS=0.15s`）；切槽先淡出旧声部；仅本地乘坐载具 | ✅ |
| `vehicle_engine_heli` | 同上，`type === 'helicopter'` 切换至旋翼槽；速度取水平+垂直速度，归一化 18 m/s；位置/声像/距离衰减同引擎 | 与 `vehicle_engine` 互斥；切型/上下车停止并平滑切换 | ✅ |
| `vehicle_horn` | 新增可重绑定动作 `vehicleHorn`（默认 `J`，`GameSettingsPanel`/`KeyHelp` 自动同步）；乘车时 `InputController` 产出 `vehicleHorn` → `GameSession.triggerVehicleHorn()` → `handleLocalAction('vehicle_horn')`；`VehicleHud` 新增「鸣笛」按钮（data-testid `vehicle-horn`） | 本地 HUD/玩家即时反馈；无协议广播，因此其他客户端暂时听不到（未伪造服务端事件）；不破坏既有 #153 重绑定与语音 PTT | ✅（本地） |
| `vehicle_collision` | 修正语义：不再借用于 `VehicleEntered/VehicleExited`（改为低音量 `weapon_switch` 机械声 0.35/0.30）；本地乘坐载具在 `VehiclesState` 中出现 `abs(prevSpeed)>4` 且单次 `prevSpeed - speed > 5.5 m/s` 的急停/撞击时触发 `vehicle_collision`；`VehicleDamaged` 若 `text==='collision'` 亦映射到碰撞音（向前兼容） | 客户端启发式（非服务端碰撞事件），阈值避免普通制动误触发；载具摧毁走既有 `explosion` | ✅（客户端推导） |
| `ambience_wind` | `GameSession` 进入已连接对局后自动 `setLoop('ambience_wind', …)`（音量 0.55、priority 2）；断线/离开/回大厅停止；静音停止、取消静音自动恢复；标签页后台沿用 suspend/resume | 仅在首次手势 `unlock()` 后加载/播放，首屏零 WAV；加载完成前返回 `loading` 不阻塞；未解锁/静音时保留 loop spec 并在解锁/取消静音时 reconcile | ✅ |
| `ui_click` | 新增 `installUiClickSound` 全局冒泡 `click` 监听（`AudioControls` 生命周期内）：仅命中启用的 `button` / `role=button` / `a.btn`；排除 `disabled`、`aria-disabled=true`、拖动（>8px）、指针锁、`data-ui-sound="off"`、已 `preventDefault` 事件；未解锁前不触发；不 preventDefault/stopPropagation | `audio-unlock` 标记 `data-ui-sound="off"` 避免与 `ui_confirm` 叠音；路由 30ms 节流；覆盖菜单/设置/HUD 按钮 | ✅ |
| `ui_countdown` | `MatchState` 边沿：对局最后 5 秒每个整秒一次；本地 `dead` 且 `respawnRemainingMs ≤ 5s` 每个整秒一次；离开区间复位秒数 | 路由 500ms 节流 + 秒级边沿去重，不刷屏 | ✅ |
| `ui_announce` | `MatchState`：首次 `Running`（开局播报）与剩余时间跨入 ≤60s（一分钟提示）各一次 | 边沿 latch；与 `ui_capture`/`ui_victory`/`ui_defeat` 专用槽位不重复替代 | ✅ |
| `ui_score` | `GameSession` tick 检测本地 `hud.kills` 增长（HUD 得分 = kills×100）边沿触发 `ui_score`（音量 0.55、priority 7） | 作为记分提示叠加，不替代 `kill_confirm`；路由 80ms 节流 | ✅ |
| 远程玩家脚步/冲刺 | `handleSnapshotFrame` 对快照中非本地实体按 `flags`（Grounded 且非 Dead/Downed/Riding）与水平速度 ≥0.8 累积移动距离；步行步幅 1.6m、冲刺 2.2m（Sprinting 或速度>5.8）触发 `footstep`/`sprint` 本地动作（带实体位置/actorId/近距音量）；单快照最多 2 个候选（按距离排序）+ 路由 120ms 节流/0.5m 合并 + 引擎 maxDistance 28/32m 衰减；>30m/传送 >25m 跳过 | 本地玩家脚步声源 `emitMovementAudio` 保持不变；避免每帧刷屏与声部池耗尽 | ✅ |

## 2. 混音/懒加载兼容

- 所有触发继续走 `SoundEventRouter → AudioEngine`：bus 分类（ambience→Ambience、ui→UI、其余→SFX）、priority 抢占、per-slot maxConcurrent、语音 duck 独立节点与 critical 反馈旁路、空间声像/距离衰减、mixer 滑条 gain²→dB 均未改变。
- Loop 新增引擎 `setLoop(id, slotId, options)` / `stopLoop(id)`（`__battlebitAudio` 暴露同名调试 API）：
  - 更新同一 loop 复用声部并平滑 `gain`/`pan`（`linearRampToValueAtTime`，无自动化 API 时回退直接赋值）；
  - 不同 slot 切换先淡出旧声部并启动新声部；
  - 静音（`setMuted(true)`）释放 loop 声部并保留 spec，取消静音 reconcile 重启；
  - 未解锁/加载中请求只保存 spec，不提前拉取 WAV；`unlock()`/槽位加载完成后 reconcile；标签页隐藏 suspend 不叠播，恢复后 reconcile；
  - 超出 maxDistance 暂停止声部但保留 spec，回到范围自动恢复。
- 首屏零 WAV 保持：全局 click、环境 loop 均在解锁前不播放/不加载；`AudioControls` 仅在 `engine.getDebugState().unlocked` 后触发 `ui_click`；E2E 既有断言 `wavRequests.length=0 / readyKeySlots=0` 仍通过。
- 无 WebAudio 降级：`setLoop` 返回 `no-context`，引擎不抛错；`ui_click`/事件路由异常捕获，页面无错误。
- #153/#154 设置：`reducedMotion/shakeIntensity/hitStopScale` 反馈缩放路径未变；新增 `vehicleHorn` 默认键 `J` 纳入冲突检测/交换/重置与 KeyHelp；现有 PTT（V/B）与改键兼容。
- 性能预算：新增 `loops` 调试字段、远程脚步按快照距离累积与候选限流；256 人事件洪峰预算测试仍通过（PartDestroyed 现在每事件 2 trigger，更新断言为 12,880 次 attempt、播放 ≤600、活跃 ≤24）。

## 3. 测试与验证

### 3.1 自动化单测

新增/扩展：

- `client/src/audio/loops.test.ts`：解锁前保留 spec 不建声部、解锁/加载后启动、同 id 复用声部并平滑目标 gain、静音停止与取消静音 reconcile、未知/非循环槽拒绝、地面→直升机切换、距离/声像与超距停止。
- `client/src/audio/ui-click.test.ts`：按钮/role/btn 链接匹配；禁用/aria-disabled/`data-ui-sound=off`/指针锁/拖动/已取消点击排除；监听器不劫持默认行为并可卸载。
- `client/src/net/game-client-audio.test.ts`（Fake WebSocket + 注入 `SoundEventRouter`/录制 sink）：票数警告边沿/复位、胜利/失败、倒计时（结算前 5 秒 + 重生倒计时）、开局/一分钟播报、本地击杀记分 `ui_score`；破坏事件 `rubble_debris`；环境风声 loop 启停、载具引擎/旋翼 loop 与速度音量、硬停碰撞 `vehicle_collision`、喇叭本地触发、离开/死亡/断线停止 loop；远程快照脚步（距离/死亡/乘车过滤与限流）。
- `client/src/audio/event-mapping.test.ts`：更新破坏双重触发、载具上下车改用 `weapon_switch`、`VehicleDamaged(text=collision)`、事件洪峰预算。
- `client/src/input/input-controller.test.ts`：`vehicleHorn` 仅乘车触发、默认键 `J`。
- `client/src/ui/VehicleHud.test.tsx`：新增鸣笛按钮回调。

### 3.2 浏览器 E2E 与证据

独立 preview 端口（未触碰共享栈/密钥；不读取/输出 `.env`）：

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 浏览器 audio E2E（含 #184 新用例） | `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_AUDIO_URL=http://127.0.0.1:4275 npx playwright test --config playwright.audio.config.ts --output /tmp/opencode/e2e-t184-audio`（`client/` 下） | **6 passed**（既有 5 项 + #184 触发补齐 1 项；`/api/health` 代理 ECONNREFUSED 为无后端 preview 预期日志） |
| 浏览器 voice E2E | `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_VOICE_URL=http://127.0.0.1:4276 npx playwright test --config playwright.voice.config.ts --output /tmp/opencode/e2e-t184-voice` | **6 passed** |
| 类型检查 | `npm run typecheck` | 通过 |
| 客户端单测 | `npm test -- run` | 113 files / 641 tests passed（rebase main 含 #162 后） |
| 客户端构建 | `npm run build` | 通过（53 WAV 仍为独立资源，未内联 JS） |
| 性能预算 | `npm run perf:budget` | 5 项 PASS（dist 11.41 MiB；entry 398.1 KiB gzip；entry+map/model 826.3 KiB gzip；无 15MB JSON；最大非语音 JS 695.6 KiB） |
| Go 测试/构建 | `cd server && go test ./... && go build ./...` | 全部包 `ok`（含协议 golden；Go/协议未改动） |

浏览器证据：`docs/dev/audio-triggers/trigger-evidence.json`（headless Chromium + SwiftShader，独立 :4275 preview）

- 真实按钮点击（设置页签）触发 `ui_click`：`attempted=1, played=1`；
- 环境风 loop：`ambience_wind active=true` → 勾选静音 `active=false` → 取消静音 `active=true`（gain 目标 0.175 = ambience_wind 槽 0.35 × volume 0.5）；
- 载具 loop：`vehicle_engine active=true`（gain 0.48）切到 `vehicle_engine_heli active=true`（distance≈4m、pan≈0.75、gain 0.585），切槽后 `activeVoices=1`，`stopLoop` 后 loop 移除；
- 其余待补齐槽位经调试 `playEvent` 实际播放成功且路由 `byKey.played=1`：`rubble_debris`、`ui_countdown`、`ui_announce`、`ui_score`、`vehicle_horn`（末次 lastPlayed=`vehicle_horn`，variation 在 ±1 半音/±2 dB 内）。

> GameSession 级触发（票数/胜负/倒计时/播报/记分/载具 loop/碰撞/喇叭/破坏/环境/远程脚步）由 `game-client-audio.test.ts` 在 Fake WebSocket + 注入音频 sink 下逐项断言；浏览器 preview 无后端，未在真实双客户端对局中逐项录音。

## 4. 未验证项与限制

1. **手雷投掷/弹跳未接入玩法**：项目无手雷投掷/弹道/碰撞系统；未伪造事件或音效。槽位、协议映射与本地动作保留，待后续手雷玩法票接入。
2. **载具喇叭/碰撞/引擎为本地客户端**：喇叭仅本地动作（无服务端广播事件），其他玩家暂不可听；碰撞为 `VehiclesState` 速度骤降启发式（非服务端碰撞事件）；引擎循环仅本地乘坐载具（未为远处载具做循环声部）；`VehicleDamaged(text=collision)` 为未来服务端事件预留。
3. **远程脚步为客户端快照推导**：基于快照位置累积 + 距离/并发限流，未做实体间精确插值或地形/蹲走材质区分；真实 256 人对局听感未验证。
4. **真实全栈浏览器对局未运行**：本分支未启动共享 Compose/密钥环境；浏览器 E2E 使用独立 preview（:4275/:4276），GameSession 级触发用单测 Fake WS 覆盖。
5. **主观听感未验证**：本环境无真实扬声器/耳机；音量/平滑/切换/ducking 只验证信号路径、状态与数值，听感平衡/手机外放/疲劳度需人工试听（沿用 `docs/dev/audio-acceptance.md` §4 清单）。
6. **`ui_announce` 触发源选择**：使用 MatchState 开局与剩余 1 分钟播报边沿，未额外为每个重要 Feed 事件叠加播报，避免与专用 `ui_capture`/`ui_victory`/`ui_defeat` 重复；若需要更细触发源可在后续调整。
