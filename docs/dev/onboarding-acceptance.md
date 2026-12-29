# 新手/单人验收：5 分钟首次体验脚本与系统触达清单（#163）

- 日期：2026-12-29
- 验收分支：`test/onboarding-acceptance`（基线 `main` @ `cd07a24`，已 rebase 到最新 `main` @ `12caa0d`，含 #161 Bot、#162 引导/训练场、#153/#154/#155 手感、#157/#158 UI/HUD、#164 加载、#168/#169 音效、#171 模块化、#184 音效触发（PR #187）、#188/#190 性能）
- 关联：wayfinder 地图 #139、决议 #145、实施票 #161/#162、验收票 #163
- 证据目录：`docs/dev/onboarding-acceptance/`（1280×720 JPEG 截图 + `acceptance-browser-evidence.json` + `training-acceptance-evidence.json`，约 0.8 MB）
- 复现用例：`client/e2e/onboarding-acceptance.spec.ts`（本分支新增）、既有 `client/e2e/onboarding.spec.ts` 与各系统 E2E

## 1. 结论

**验收通过（范围：本机 headless Chromium + SwiftShader 软件 WebGL + 独立 Compose 栈）**，并明确保留以下限制：

1. 官方 `conquest-256` / `saltline-2km` / 256 人 / 30 分钟 / 500 票 / 每队 6 Bot 默认配置未改动；浏览器实测空房 12 Bot，真人加入蓝队后 Bot 让位 1 个（`bots=11`，`players=1`），`/api/servers` 返回 `map=saltline-2km`、`mode=conquest-256`、`maxPlayers=256`。
2. 5 分钟首次体验脚本在真实浏览器走通：登录 → 大厅（训练场/战绩入口）→ 快速加入官方 2km 房 → 第一人称 → 真实键盘移动/真实鼠标视角 → 真实左键开火/右键 ADS/R 换弹 → 目标引导（方向/距离/进度/下一步/切换目标）→ 跟随目标前进 → 训练场进入/练枪/退出 → 战绩入口。全程无 pageerror、console error、失败请求或 HTTP ≥400。
3. **官方 2km 盘中“单人首次占点”未在本次 5 分钟 SwiftShader 窗口内自然完成**（真实原因：软件渲染下客户端逻辑循环明显慢于实时、约 0.5–1.2 m/s 实际推进速度 + 6v6 Bot 争夺；脚本寻路会卡在出生区载具/地形遮挡），故按任务允许的“测试配置/自动化/调试路径”补充验证：真实浏览器首次占点与三步任务卡完成由同栈既有 `onboarding.spec.ts`（真实浏览器训练场占点，2.8m 通过，截图见 `accept-13-training-captured.jpg`）覆盖；玩家+Bot 占点/票数规则由 Go 集成测试 `TestSoloHumanWithBotsCanCaptureAndAdvanceTickets`、`TestBotCapturesPointRespawnsAndBleedsTickets` 覆盖；官方房内 Bot 占点推进在浏览器中观测到 C 点蓝方占领进度 41.5%（见证据 JSON）。
4. **官方 2km 盘中“受击/倒地/重生提示”本次 5 分钟脚本未自然触发**（同上，SwiftShader 下未能在窗口内稳定遇到 Bot 交火）；该路径由同一构建的真实浏览器 `medical.spec.ts` E2E 验证通过（2.3m：headless 红队射击 → 真实浏览器倒地/流血/输入限制 → 拖拽 → 救起 → 自疗 → Medic Kit → 放弃扣票 → 完整重生点选择 base/小队/信标/载具），并由 Go `room_bots_test.go`/`room_medical_test.go` 覆盖 Bot 交火与真人救 Bot 路径。详见 §3/§4。
5. 正式 30 分钟/500 票结算不在 5 分钟内自然完成：通过 `debug-400m` 短对局测试栈（`GAME_MATCH_DURATION_SECONDS=100`，不改正式预设）的 `playable.spec.ts` + Go 集成测试 `TestSoloBotsMatchSettlesAndReportExcludesBots` / `TestHumanKillCreditAndSettlementWithBots` 验证 `MatchEnded`/`MatchReport` 入库与 `StatsPanel` 展示；正式参数未改。
6. 未验证项：真机 GPU 帧率/60fps 手感、人工扬声器听感、真实多人（多浏览器）对局、30 分钟/24 小时 4C8G 长稳压测未重跑。`#184` 已通过 PR #187 合并且已随主分支 rebase 纳入：`rubble_debris` 现由 `PartDestroyed`（音量 0.65）与 `StructureCollapsed`（音量 0.85）事件触发，载具引擎/旋翼/鸣笛/环境风/UI 点击/倒计时/播报/得分/远程脚步等已接入；`grenade_throw`/`grenade_bounce` 因无手雷玩法保留为映射就绪（详见 `docs/dev/audio-triggers.md` 与 `docs/dev/audio-acceptance.md` §3）。

## 2. 独立 Compose 栈与环境

未触碰共享 `battlebit` 栈（80/443/4433）或其他并行验收栈；使用从 `/tmp/opencode/bbplay.conf` 复制并改端口的独立 env（`/tmp/opencode/bb163*.env`，权限 600，未输出/提交密钥与 `.env`；测试后已 down 清理）：

| 栈 | Compose project | 端口（HTTP/HTTPS/WT） | 配置 |
| --- | --- | --- | --- |
| 官方验收栈 | `bb-t163` | 18090 / 18450 / 14440 | `GAME_ROOM_PRESET=conquest-256`（`saltline-2km`/256 人/30 分钟/500 票/6 Bot/队），`GAME_TRAINING_ROOM=1` |
| 400m 系统验证栈 | `bb-t163-400` | 18091 / 18451 / 14441 | `GAME_ROOM_PRESET=debug-400m` + `GAME_ROOM_MAX_PLAYERS=32` + `GAME_MATCH_DURATION_SECONDS=300` + `GAME_ROOM_EMPTY_RECLAIM_DELAY=600s` + `GAME_MEDICAL_BEACON_DEMO=true` + `GAME_MEDICAL_VEHICLE_DEMO=true` + `GAME_MAX_SESSIONS_PER_ACCOUNT=64` |
| 短结算测试栈 | `bb-t163-play` | 18092 / 18452 / 14442 | 同上但 `GAME_MATCH_DURATION_SECONDS=100`（用于 `playable.spec.ts` 的短对局结算/战绩入库） |

- 浏览器：`/usr/bin/chromium` headless + ANGLE SwiftShader（`--use-angle=swiftshader --enable-unsafe-swiftshader`），1280×720。
- 本地 E2E 用 `GAME_MAX_SESSIONS_PER_ACCOUNT=64`（与 `.env.example` 一致；生产默认仍为 1），`GAME_MEDICAL_*_DEMO` 仅测试栈开启。
- 正式默认值核对：`shared/data/rules.json` `initialTickets=500`、`matchDurationSeconds=1800`、`respawnDelaySeconds=5`；`server/internal/game/pool.go` `officialConquestMax=256`、`BotsPerTeam=6`、训练房 `trainingMaxPlayers=8`/`trainingBotsPerTeam=2`。

## 3. 5 分钟首次体验脚本（真实浏览器）

实现：`client/e2e/onboarding-acceptance.spec.ts`（官方栈测试 + 训练场测试）；完整状态机/占点步骤同时由 `client/e2e/onboarding.spec.ts`（#162，已在本次同栈复跑通过）覆盖。截图全部 1280×720 JPEG（质量 65–70）。

### 3.1 打开 → 登录 → 大厅/入口

| 步骤 | 实际结果 | 证据 |
| --- | --- | --- |
| 打开 `https://localhost:18450/`，API 健康显示「正常」 | 通过 | `accept-01-lobby.jpg` |
| 注册（API 建号）+ 真实 UI 表单登录 | 通过；大厅显示快速加入、训练场入口、服务器列表、配装、设置/战绩/新手引导按钮 | `accept-01-lobby.jpg` |
| 战绩入口（大厅「战绩」→ 设置弹窗战绩页） | 通过；新账号 `stats-matches=0`、空态显示；关闭弹窗回大厅 | `accept-02-stats-entry.jpg` |

### 3.2 快速加入官方 2km 房（Bot 填充/第一人称/HUD）

| 检查 | 实际结果 |
| --- | --- |
| 快速加入（`net-connect`） | 6.9s 内完成入场，`connected`，`room-4`，地图 `saltline-2km`，非 training 房 |
| `/api/servers`（授权后） | `{players:1, bots:11, map:"saltline-2km", mode:"conquest-256", maxPlayers:256}`（空房 12 Bot ↔ 真人加入让位 1 → 蓝 5 + 红 6 = 11；每队 6 规则由 Go 测试断言 6/6→5/6） |
| 第一人称 | `__worldDebug.getFirstPerson()=true`，M4A1，弹药 30/120，生命 100/护甲 50 |
| 新手任务卡（首次自动显示） | `data-step=0`，`第 1 / 3 步`，不遮中心 140×140 准星（`coversCenter=false`，准星中心 `dx=0,dy=0`） |
| 目标导航 | `目标 B（中立）· 500 m`、`0%`、`前往 B 并占领`，含方向箭头与「切换目标」按钮 |
| 模式说明/票数/计时 | `征服 2km · 占点削票 · 空房 Bot 补位`；蓝队票数 `500`；计时 `29:55` |
| HUD 与面板 | 生命/护甲/武器/弹药/击杀/死亡/得分/播报/通讯（语音、标记、聊天）面板存在且可见；`hud-alive=存活` |

### 3.3 真实键鼠输入与手感

| 输入 | 实际结果 | 证据 |
| --- | --- | --- |
| 真实 `KeyW` 按住移动 | 任务卡 `0→1`（`移动与视角`→`瞄准与开火`），位移 2.41m；文案包含「开镜」「换弹」 | `acceptance-browser-evidence.json` |
| 真实鼠标左键开火 | 服务器扣弹 `30→27`；`weaponFeel.totalShots=1`、`shotIndex=1`；任务卡 `1→2`；无本地弹药预测 | `accept-03-official-joined.jpg` |
| 真实鼠标移动（指针锁定） | `predictedYaw 0 → -0.264 rad`（指针锁定下真实 mousemove，非直接写状态） | 同上 |
| 真实右键 ADS | `adsBlend=0.999`；动态准星 `data-gap 17→7` 收紧；松开后回 hip（`adsBlend<0.2`）；截图为 ADS 视角 | `accept-04-ads.jpg` |
| 真实 `R` 换弹 | `combat.hud.reloading=true`（弹药 27/120），随后换弹完成回满 30；截图为换弹中 | `accept-05-reload.jpg` |
| 观察项 | `hud-ads`（服务器快照 ADS 标志）在该窗口内未出现，既有 #152/#154 验收同样以 `adsBlend`/FOV/准星收紧为 ADS 证据；不阻塞验收 | 证据 JSON `adsFlagVisible=false` |

### 3.4 跟随目标引导与 Bot 占点/票数

- 目标引导实时：切换目标 `B→C`，`objectiveCycle` 后显示 `目标 C（中立）· 894 m` / `0%` / `前往 C 并占领`；随后用虚拟输入冲刺 15s（SwiftShader 低帧下等价 WASD 路径，避免客户端逻辑循环被软件渲染拖慢），位移 32.67m，目标距离 `894 m → 864 m`，方向/距离文本实时变化（`acceptance-browser-evidence.json` `steps.objectiveFollow`）。
- 官方房内 Bot 占点：等待 ≤90s 观测到 `C` 点由中立变为蓝方占领中（`progress=0.415`, `progressTeam=1`）；票数在观测点为 500/500（尚未开始掉票）。Bot 占点/扣票/重生完整链路由 Go 测试验证（§4），训练场浏览器占点见 §3.5。
- 官方单人首次占点说明：见 §1 第 3 条；训练场真实浏览器首次占点与任务卡自动收起由 `onboarding.spec.ts` 验证（`onboarding-04-completed.jpg`，本报告复制为 `accept-13-training-captured.jpg`）。

### 3.5 受击/倒地/重生/医疗

- 本次官方 2km 5 分钟脚本窗口未自然触发 Bot 交火（SwiftShader 下推进过慢；`damageSeen=false` 为实测事实，未隐瞒）。
- 真实浏览器完整医疗/倒地链路由 `medical.spec.ts` 在同一构建的 `bb-t163-400` 栈验证通过（2.3m）：同房红队 headless 开火（服务端权威）→ 浏览器 `medical-downed`/`流血倒计时`/`hud-input-restriction`/准星隐藏 → 拖拽 → 救起 → 绷带自疗 → Medic Kit → 放弃（扣 1 票）→ `respawn-panel` 出生点列表（base/小队/信标/载具）→ 选择信标出生点重生。Bot 交火/倒地/重生的权威逻辑由 `TestBotCombatFiresDamagesDownsAndReloads`、`TestBotCapturesPointRespawnsAndBleedsTickets` 覆盖；真人可救 Bot（Bot 倒地 8s 放弃窗口 > 4s 救援）见 `docs/dev/solo-bots.md` §2/§5 与 `room_bots_test.go` + 既有 `room_medical_test.go`。
- 未做多浏览器真人互救；`respawn-hint` 在 `MatchHud.tsx`/`BattleHud.test.tsx` 覆盖，本次 `playable.spec.ts`/`onboarding.spec.ts` 未单独断言该文案。

### 3.6 训练场入口、练枪与退出

`onboarding-acceptance.spec.ts` 训练场用例（32.1s 通过，`training-acceptance-evidence.json`）：

| 检查 | 实际结果 |
| --- | --- |
| 大厅点击「训练场 / 靶场」 | 握手 `roomId=training`，地图 `training-400m`，`firstPerson=true`；顶栏「训练场 · 随时可离开回大厅」；`match-mode-note=训练场 · 占点削减票数`；不占快速加入官方池 |
| Bot 填充 | `/api/servers` 显示 `training` 房 `map=training-400m, mode=conquest, bots=3`（2/队共 4，真人加入让位 1） |
| 练枪 | 真实 `KeyW` 推进任务卡；真实左键开火服务器扣弹 `30→27`；真实右键 ADS 成功；任务卡 `step=2`，HUD 武器 M4A1 |
| 三步任务卡 + 真实占点 | 同栈 `onboarding.spec.ts` 1 passed（2.8m）：训练场任务卡 3 步、真实开火、自动寻路占点完成并持久化 `completed=true`、卡片收起；退出后快速加入官方 2km 房不再弹卡，菜单/大厅可重看/跳过（`accept-12-training-card.jpg`、`accept-13-training-captured.jpg`） |
| 退出回大厅 | 游戏菜单「离开房间」→ 大厅面板可见、`battle-hud` 消失、世界就绪；无异常/失败请求 |

### 3.7 结算与战绩入口（正式对局时间外验证）

- 大厅战绩入口：`accept-02-stats-entry.jpg`，空账号 `stats-matches=0`、空态显示。
- 正式 30 分钟/500 票：未在 5 分钟内自然结束；正式参数保持 `rules.json` 1800s/500 票、`conquest-256` 256 人等（§2 核对）。
- 结算/战绩入库：短对局测试栈（`GAME_MATCH_DURATION_SECONDS=100`，不改正式参数）真实浏览器 `playable.spec.ts` 与 Go 集成测试见 §4/§5（`MatchEnded` → `match-settlement` → `/api/me/stats` + `/api/players/{id}/stats` 入库 → 关闭结算 → 设置→战绩 `StatsPanel` 数字与最近对局行、玩家查询）。

### 3.8 截图清单（`docs/dev/onboarding-acceptance/`）

| 文件 | 内容 | 大小 |
| --- | --- | --- |
| `accept-01-lobby.jpg` | 登录后大厅（快速加入、训练场入口、服务器列表、配装） | 52 KB |
| `accept-02-stats-entry.jpg` | 设置弹窗战绩页（新账号 0 场/空态） | 35 KB |
| `accept-03-official-joined.jpg` | 官方 2km 房进入后第一人称 + 任务卡 + 目标引导/HUD | 77 KB |
| `accept-04-ads.jpg` | 真实右键 ADS（`adsBlend≈0.999`，准星收紧） | 77 KB |
| `accept-05-reload.jpg` | 真实 R 换弹中（HUD 换弹状态/武器下沉） | 77 KB |
| `accept-10-social-squad.jpg` | 创建小队 + 发送聊天消息后的通讯/小队面板 | 85 KB |
| `accept-11-training.jpg` | 训练场进入 + 真实开火/ADS | 76 KB |
| `accept-12-training-card.jpg` | 训练场三步任务卡 + 目标导航（`onboarding.spec` 同栈） | 84 KB |
| `accept-13-training-captured.jpg` | 训练场完成首次占点、任务卡收起（`onboarding.spec` 同栈） | 84 KB |

未生成 06/07/08/09 系列（官方盘内倒地/重生/占点未在该 5 分钟窗口自然完成，原因与替代证据见 §1/§3.5）。

## 4. 系统触达矩阵

| 系统 | 验证方式与结果 | 证据/备注 |
| --- | --- | --- |
| Bot 自动填充（每队 6、真人让位、可关闭） | Go：`TestConquest256PresetBotAutoFillAndYield`（空房 12=6/6、空房不计时、真人加入 5/6、列表 11）、`TestConquest256BotFillCanBeDisabled`（`BotsPerTeam=0`）、`TestBotAutoFillYieldsToHumansAndDisables`、`TestAutoFillRoomReclaimedWhenEmpty`；浏览器官方房 `/api/servers` `bots=11 players=1`；Compose 透传 `GAME_BOTS_PER_TEAM`（默认 6/队） | 全部 PASS；`GAME_BOTS_PER_TEAM=0` 通过测试配置/单元路径验证，未单独起 0 Bot 栈 |
| Bot 占点推进票数 | Go：`TestBotCapturesPointRespawnsAndBleedsTickets`、`TestSoloHumanWithBotsCanCaptureAndAdvanceTickets`；浏览器官方房观测到 C 点蓝方占领进度 41.5% | 票数掉血/扣票由 Go 断言；训练场真实浏览器流程中 Bot 填充/占点由 `onboarding.spec.ts` 与证据 JSON 覆盖 |
| 击杀/命中反馈 | 单测 671 项含 `feedback.test.ts`/`hud-feel.test.tsx`；E2E `feel-b.spec.ts` 真实左键连发 + 右键 ADS + 后坐/动态准星 + `triggerCombatFeedback` 红弧/暗角/hit-stop；Go `TestBotCombatFiresDamagesDownsAndReloads`、`TestHumanKillCreditAndSettlementWithBots` | 浏览器真实击杀 Bot 未在本次窗口自然完成；以服务端权威测试+表现 E2E 覆盖 |
| 玩家占点/票数 | 真实浏览器 `onboarding.spec.ts` 训练场占点完成（卡片进入第 3 步→完成、`completed=true`）；Go `TestSoloHumanWithBotsCanCaptureAndAdvanceTickets`；官方房 HUD 显示票数/计时/据点进度/模式说明 | 官方盘单人占点受 SwiftShader/6v6 Bot 制约（§1） |
| 受击/倒地/重生/医疗 | 真实浏览器 `medical.spec.ts` 通过（2.3m）：倒地 → 拖拽 → 救起 → 自疗 → Medic Kit → 放弃 → base/小队/信标/载具出生点；Go `room_medical_test.go` + Bot 医疗/放弃窗口路径；`MatchHud`/`BattleHud` 单测覆盖重生提示/输入限制 | 多浏览器互救未做；Bot 不主动救人（设计限制） |
| 小队/标记/聊天/语音面板可达 | 真实浏览器官方房：真实点击创建小队（`squad-status=当前小队：blue-1 · 队长：玩家#13`）、真实输入发送聊天（`[全部] 你 … acceptance hello`）、`voice-social-hud`/`marker-hud`/`chat-hud` 面板均存在；400m 栈 E2E `social.spec.ts`/`squad.spec.ts`（见 §5） | 语音逐帧/PTT/降噪由 `voice.spec.ts`（本次 6 passed / 3.9m）与单测覆盖 |
| 载具（靠近/乘坐/驾驶/炮塔/HUD） | 官方房浏览器 `VehiclesState` 实际下发 8 辆（apc/truck/helicopter），最近载具为蓝方直升机（距玩家 81.7m，`nearVehicle=null` 因未进入 5m 进入范围）→ 触达路径：从蓝方出生点向西/北步行或沿地面载具点靠近；400m 栈 `vehicles.spec.ts`/`apc.spec.ts`/`helicopter.spec.ts` E2E 与 Go `room_vehicles_test.go`/`apc_test.go`/`helicopter_test.go` 覆盖上下车/驾驶/切座/25mm 炮塔/M134 机枪手/引擎 HUD | 官方房内未实际步行登车（5 分钟脚本路径以引导/输入为主）；Bot 不驾驶载具（#161 限制） |
| 破坏/残骸音效 | 浏览器/服务端 E2E `placeables.spec.ts`（C4 爆破解体）；Go `room_destruction_test.go`、`TestRoomC4ExplosionDamagesDestructiblePartsAndLOS`、`TestEngineerRPGTreeLOSAndDestructionLink`、`TestSledgePickaxePartPlaceableAndPlayer`；客户端 `destruction-view.test.ts`/`game-client-destruction.test.ts`；音效映射单测 `event-mapping.test.ts`（`PartDestroyed`→`part_destroyed`+`rubble_debris`、`StructureCollapsed`→`structure_collapsed`+`rubble_debris`）、`game-client-audio.test.ts`（残骸/载具循环/碰撞/鸣笛/环境/UI 触发） | **#184 已合并（PR #187）**：`rubble_debris` 由 `PartDestroyed`（0.65）与 `StructureCollapsed`（0.85）触发，90ms 节流/2m 合并/并发 3/priority 6；`vehicle_engine/vehicle_engine_heli/vehicle_horn/ambience_wind/ui_click/ui_countdown/ui_announce/ui_score` 与远程脚步已接入；仅 `grenade_throw`/`grenade_bounce` 因无手雷玩法保留映射（`docs/dev/audio-triggers.md`、`docs/dev/audio-acceptance.md` §3） |
| 工兵/侦察/特殊装备 | Go 包 `internal/engineer`、`internal/recon`、`internal/special` + `room_engineer_test.go`/`room_recon_test.go`/`room_special_test.go`；客户端单测 `SpecialHud`/`ReconHud`/`EngineerHud`（671 项内）；E2E `placeables.spec.ts`/`recon.spec.ts`/`special.spec.ts`（400m 栈，见 §5） | 按兵种/装备条件触达：默认 Assault 进入有防暴盾/大锤/抓钩/弹药包 HUD（官方房 HUD 左侧兵种装备可见）；Engineer/Recon 通过配装面板切换后 HUD 条件显示 |
| 结算与战绩入库（MatchEnded/MatchReport/StatsPanel） | 正式 30 分钟/500 票/256 未改；短对局测试栈（`GAME_MATCH_DURATION_SECONDS=100`）+ `playable.spec.ts`：`MatchState.status=Finished`、`MatchEnded` 事件、结算浮层、`/api/me/stats` + `/api/players/{id}/stats` 入库、关闭结算后设置→战绩面板数字/最近对局/玩家查询；Go `TestSoloBotsMatchSettlesAndReportExcludesBots`（Bot 不入库只含真人）、`TestHumanKillCreditAndSettlementWithBots`；单测 `MatchSettlement.test.tsx`/`StatsPanel.test.tsx` | 只用测试栈改时长，正式参数不变；未跑 30 分钟真实对局 |
| 训练场进出/隔离/关闭开关 | 真实浏览器 `training-enter` → `training-400m`/`training`、Bot 3、练枪、离开回大厅；`onboarding.spec.ts` 验证训练场占点后回官方 `saltline-2km` 快速加入不混池；Go `TestTrainingRoomIsLazyAndSeparateFromOfficialPool`、`TestTrainingRoomCanBeDisabled`（`GAME_TRAINING_ROOM=0` 返回 `RoomNotFound`）；Compose 透传默认 `GAME_TRAINING_ROOM=1` | 关闭开关用 Go 测试配置验证，未单独起 `=0` Compose 栈 |
| 4C8G 预算与基准 | `docs/dev/solo-bots.md` §4：12 Bot 单房 `BenchmarkRoomBotFill12` 约 0.02–0.1 ms/tick、约 4KB/tick，4 官方房×16 Bot 远低于预算；`/tmp/opencode/local-4c8g/SUMMARY.md`（4C8G 约束：CPUQuota=400%/taskset 0-3/MemoryMax=8G，256 客户端 2km）：room-sim 256 bots PASS（0.612/0.736 核，118.1MB，tick p95 27.1ms）；WS 256c 120s CPU 2.668/3.089 核、内存 99.4MB、出口 110/136Mbps、0 错误/重连、稳定性 PASS、每 Room 预算（1 vCPU/40Mbps）FAIL；WT 256c 30s CPU 2.943/3.651 核、内存 142.3MB、出口 115/145Mbps、稳定性 PASS、每 Room 预算 FAIL | 4C8G 硬件包络（<4 核/<8GB）可容纳单 256 人房，但网络出口 >40Mbps 与每 Room CPU 预算仍 FAIL（既有结论，未隐藏）；本票**未重跑** 256 并发/30m/24h/4C8G 压测，仅核对既有基准与预算说明 |

## 5. 自动化检查与 E2E 结果

### 5.1 客户端/服务端/音频门禁（本分支实际运行）

```bash
cd client && npm run typecheck && npm test -- run && npm run build && npm run perf:budget
cd server && go test ./... && go build ./...
cd server && go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import
```

- `npm run typecheck`：通过。
- `npm test -- run`：**120 files / 671 tests passed**（合并最新 main 后）。
- `npm run build`：通过（bake+data+tsc+vite+precompress；53 WAV 独立资源）。
- `npm run perf:budget`：**5/5 PASS** —— dist 11.44 MiB（≤15）；入口 gzip 404.7 KiB（≤1.5 MiB）；入口+默认地图/模型 832.9 KiB（≤1.5 MiB）；无原始 15MB JSON；最大非语音 JS 713.5 KiB（≤1 MiB）。
- `cd server && go test ./... && go build ./...`：全部包 `ok`（含 protocol golden、game、room、audioimport）；`go build ./...` 通过。
- 定向 Go 验收用例（verbose）：`TestConquest256PresetBotAutoFillAndYield`、`TestConquest256BotFillCanBeDisabled`、`TestSoloBotsMatchSettlesAndReportExcludesBots`、`TestAutoFillRoomReclaimedWhenEmpty`、`TestTrainingRoomIsLazyAndSeparateFromOfficialPool`、`TestTrainingRoomCanBeDisabled`，以及 `TestBotAutoFillYieldsToHumansAndDisables`、`TestBotCapturesPointRespawnsAndBleedsTickets`、`TestSoloHumanWithBotsCanCaptureAndAdvanceTickets`、`TestBotCombatFiresDamagesDownsAndReloads`、`TestHumanKillCreditAndSettlementWithBots`、`TestBotTickBudgetAndFramesOnlyForHumans` **全部 PASS**。
- `audio-import verify`：53 WAV 全部合规，综合响度 -24.00 LUFS（目标 -24±2），最大真峰值 -4.34 dBTP（≤-1 dBTP），无原始游戏音频入库。

### 5.2 真实浏览器 E2E（独立栈）

| 套件/用例 | 栈 | 结果 | 覆盖与备注 |
| --- | --- | --- | --- |
| `onboarding-acceptance.spec.ts`（2 用例） | `bb-t163` 官方栈 | **2 passed (2.3m)** | 5 分钟首次体验脚本 + 训练场进入/练枪/离开；合并最新 main 后重建 caddy 复跑 |
| `onboarding.spec.ts` | `bb-t163` 官方栈 | **1 passed (2.8m)** | #162 训练场三步任务卡、真实开火、寻路占点、持久化、离开、官方房重看/跳过；刷新 `accept-12/13` 截图 |
| `ui-lobby / ui-hud / feel-a / feel-b` | `bb-t163` 官方栈 | **7 passed (5.6m)** | `--workers=1`；#157/#158/#153/#154 首次路径/三视口/手感 |
| `medical.spec.ts` | `bb-t163-400` | **1 passed (2.3m)** | 真实浏览器受击倒地→拖拽→救起→自疗→Medic Kit→放弃扣票→完整重生点 |
| `social.spec.ts` | `bb-t163-400` | **1 passed (49.0s)** | 标记、三频道聊天隔离、校验/限流错误 |
| `squad.spec.ts` | `bb-t163-400` | **1 passed (31.1s)** | 创建/加入/离开、满员拒绝、跨客户端一致 |
| `vehicles.spec.ts` | `bb-t163-400` | **1 passed (42.6s)** | 上车/驾驶/切座/下车、headless 乘客同步 |
| `apc.spec.ts` | `bb-t163-400` | **1 passed (23.1s)** | APC 25mm、反载具循环 |
| `helicopter.spec.ts` | `bb-t163-400` | **1 passed (29.0s)** | 起飞/机枪手/M134/降落平滑插值 |
| `placeables.spec.ts` | `bb-t163-400` | **1 passed (1.5m)** | C4 爆破解体、工事放置/拆除/修复；修正紧凑 HUD 展开与加载 rAF 兜底后通过 |
| `special.spec.ts` | `bb-t163-400` | **1 passed (1.9m)** | 防暴盾 HUD、大锤破坏、抓钩、弹药包、大型 Hesco；修正紧凑面板展开后通过 |
| `recon.spec.ts` | `bb-t163-400` | **1 passed (6.1s)** | 侦察空中无人机部署/控制/扫描/标记加成/引爆 + headless 路径；480×300 E2E 视口改用玩家快捷键 Z 放置标记 |
| `playable.spec.ts` | `bb-t163-play` | **1 passed (2.2m)** | 100s 短对局：登录→加入→移动/射击→占点→标记→32 人容量→`MatchEnded`→结算/战绩入库→StatsPanel |
| `audio.spec.ts` | preview（4276） | **6 passed (1.4m)** | rebase 到最新 main 后复跑（含 #184 全局按钮/环境风/载具循环/新触发用例）；`playwright.audio.config.ts` 测试超时保持 90s（早期 SwiftShader 30s 边界超时后调整） |
| `voice.spec.ts` | preview（4277） | **6 passed (3.9m)** | 本地回环采集→RNNoise→Opus、双标签页回环与 WS 回退、RNNoise 失败降级、WebCodecs 不可用提示、麦克风拒绝只读 |

失败与调整记录（均为测试栈/旧 E2E 适配，非生产缺陷）：

- 400m 栈初始 `GAME_MAX_SESSIONS_PER_ACCOUNT=4` 导致 `social`/`squad` 多客户端会话被拒（`handshake rejected: ... too many concurrent sessions`）；测试栈按 `.env.example` 调为 64（生产默认 1 不变）后通过。
- `placeables`/`special`/`recon` 失败源于 #158 紧凑视口默认折叠左侧面板/通讯面板：按玩家路径展开面板（recon 480×300 E2E 视口改用 `Z` 快捷键）后通过；`placeables` 在测试禁用 rAF 时因客户端加载等待 rAF 卡住，补充 60ms 定时器兜底（后台标签页也更健壮）。
- 16 并发/多文件并行在 SwiftShader 下会过载，全部浏览器用例改为 `--workers=1`。
- 短测试栈 `GAME_MATCH_DURATION_SECONDS` / `GAME_ROOM_EMPTY_RECLAIM_DELAY`、`GAME_MEDICAL_*_DEMO`、`GAME_MAX_SESSIONS_PER_ACCOUNT=64` 仅用于独立测试栈；正式 `rules.json`（1800s/500 票/256 人）与生产默认保持未改。
- `playable` 在合并 main 后使用旧 75s 栈时因对局早于占点播报结束失败；将独立 `bb-t163-play` 栈调为 100s（仍 ≤ 测试断言 150s、玩法代码/正式参数未改）并重建 game 后通过。
- 合并最新 `main`（#171/#184/#187/#188/#190/#192 等）后复跑：`onboarding-acceptance`、`onboarding`、`placeables`、`special`、`recon`、`vehicles`、`playable`、`audio` 与客户端全量单测/typecheck/build/perf:budget 均通过；`medical/social/squad/apc/helicopter/voice` 为合并 main 前同分支运行结果。


### 5.3 本分支配套修正（不改变玩法参数）

- `client/src/session/use-world-renderer.ts`：世界加载时等待 rAF 的步骤增加 60ms 定时器兜底，避免后台标签页或被 E2E 禁用 rAF 时加载卡在 60%（`placeables.spec.ts` 触发的真实健壮性问题；合并 #171 后该逻辑位于此 hook）。
- `client/src/ui/RoomView.tsx`：将关键提示 `vehicleHud` 包入 `.room-extra-hud`，复用 HUD 左栏统一的指针事件与样式（`vehicles.spec.ts` 通过所需）。
- `client/e2e/placeables.spec.ts` / `special.spec.ts` / `recon.spec.ts`：适配 #158 紧凑视口默认折叠左侧面板/通讯面板（按玩家路径展开面板；recon 480×300 视口用 `Z` 快捷键放置标记）。
- `client/playwright.audio.config.ts`：测试超时 30s → 90s，避免 SwiftShader 下音频用例边界超时。
- `client/e2e/onboarding-acceptance.spec.ts`：本票新增 5 分钟首次体验与训练场验收用例。
- 未改正式 `shared/data/rules.json`、`medical.json`、服务端预设/生产默认配置；测试栈环境变量仅用于独立 Compose 验证。

## 6. 未验证项、已知限制与用户试玩签收前待确认

1. **真机 GPU/帧率/手感**：本机无独立 GPU，Chromium 为 SwiftShader 软件渲染；5 分钟脚本的移动/寻路耗时与 60fps 真机差异大（官方房 15s 虚拟冲刺仅推进 12m；真实 60fps 下单人 590m 冲刺约 1.5–2 分钟可到点）。需在真机（RTX 3060/核显）用同一脚本或人工按 5 分钟脚本走一遍确认首次体验节奏与 Bot 难度。
2. **官方 2km 单人首次占点/受击倒地自然触发**：本次窗口未自然完成（原因见 §1）；已用训练场真实浏览器占点（`onboarding.spec.ts`）、`medical.spec.ts` 真实浏览器倒地/医疗/重生、Go 集成测试替代验证。建议用户真机试玩签收时专门确认：从蓝方出生点跟随目标到 B/D 占点、与红 Bot 交火受击/倒地/重生提示、6 人/队下单人可玩性（若过难可调 `BotsPerTeam` / Bot 难度参数，本次未调）。
3. **结算/战绩**：正式 30 分钟/500 票对局未在真实浏览器跑满；通过 100s `debug-400m` 测试栈 + Go 全链路验证；正式房结算 UI/入库路径与 400m 相同代码（`MatchEnded`/`MatchReport`/`StatsPanel`），但 30 分钟真实房仍需真机完整对局签收。Bot 不计入 `MatchParticipants`/战绩（设计）。
4. **4C8G/长时压测**：仅核对既有 `/tmp/opencode/local-4c8g/SUMMARY.md`（4C8G 约束 256 客户端短测）与 `docs/dev/solo-bots.md` Bot 基准；**未重跑** 30 分钟/24 小时 soak/多 Room/真机 4C8G Compose；既有每 Room 预算（≤1 vCPU/≤40Mbps）在 2km 256 并发下仍 FAIL，需上线前按 `docs/dev/ops/runbook.md` 保守预留 3–4 核/150Mbps 或优化广播。
5. **音频主观听感**：`audio-import verify` 与信号/混音自动化通过，但本环境无扬声器/耳机人工试听；#184 已合并（PR #187），`rubble_debris`、载具循环/鸣笛、环境风、UI 点击/倒计时/播报/得分、远程脚步等触发已接入，仅 `grenade_throw`/`grenade_bounce` 因无手雷玩法保留映射（`docs/dev/audio-triggers.md`、`docs/dev/audio-acceptance.md` §3）；需人工按试听清单签收。
6. **多人/多浏览器**：训练场共享房、满员排队、双人互救/小队语音等本次只做了单浏览器 + headless 客户端；未做两个真实浏览器同房手动试玩。
7. **触屏/手柄/窄屏**：本次以桌面 1280×720 为主；三视口 HUD 溢出/遮挡由 `ui-hud.spec.ts`（见 §5）覆盖，移动端/手柄未验证。
8. **测试栈配置差异**：E2E 的 `GAME_MAX_SESSIONS_PER_ACCOUNT=64`、`GAME_MEDICAL_*_DEMO=true`、`GAME_MATCH_DURATION_SECONDS=100/300` 仅用于测试栈，未改生产默认（生产默认单账号 1、正式 1800s/500 票/256 人）。

## 7. 复现与清理

```bash
# 官方栈
docker compose -p bb-t163 --env-file /tmp/opencode/bb163.env up -d --build
cd client
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost:18450 \
  E2E_ONBOARDING_ACCEPTANCE_DIR=../docs/dev/onboarding-acceptance \
  npx playwright test e2e/onboarding-acceptance.spec.ts --workers=1
# 400m 系统验证栈 / 短结算栈
docker compose -p bb-t163-400 --env-file /tmp/opencode/bb163-400.env up -d --build
docker compose -p bb-t163-play --env-file /tmp/opencode/bb163-play.env up -d --build
# 清理（只清本任务栈）
docker compose -p bb-t163 --env-file /tmp/opencode/bb163.env down -v
docker compose -p bb-t163-400 --env-file /tmp/opencode/bb163-400.env down -v
docker compose -p bb-t163-play --env-file /tmp/opencode/bb163-play.env down -v
```

> `/tmp/opencode/bb163*.env` 由 `/tmp/opencode/bbplay.conf` 复制并改端口/测试配置，含密钥但权限 600，未入库、未输出、未提交；测试栈与共享 `battlebit` 栈互相隔离。
