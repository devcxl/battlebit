# 最终验收报告 — 技术门槛总核对、本地试玩栈与用户签收清单（#172）

- 日期：2026-12-29
- 验收基线：最新 `main` @ `d33fa0f`（已合并 #152/#155/#159/#163/#166/#170/#171/#184 等全部验收/实施票）
- 验收分支：`test/final-acceptance`
- 关联：wayfinder 地图 #139、决议 #148（技术门槛全绿 + 用户本机试玩签收）、本票 #172
- 当前状态：**技术门槛全部通过；本地最新 main 试玩栈已重建并保持运行；等待用户本机真实试玩签收**。本票不关闭、地图 #139 不修改。

## 1. 结论

1. **技术门槛全绿**（在最新 `main` `d33fa0f` 上实际执行）：typecheck、671 项客户端单测、生产构建、体积预算 5/5、渲染预算断言 12/12（硬件项按环境跳过）、Go 全量测试与构建（含协议 golden）、安全脚本、模型烘焙校验、音频合规/响度校验全部通过。
2. **P0 清零且无回归**：2km 碰撞/会话一致性、单一加入/自动第一人称/隐藏工作台、Bot 自动填充、引导/训练场、性能拆包/运行时预算、音效补齐均已合并关闭；正式 256 人/30 分钟/500 票/旧 400m 调试房/持久化/协议 golden 均保持且通过测试。
3. **7 大痛点均有对应实现与验收证据**（§4），各验收报告与证据目录齐全，结论范围均明确为“本机 headless Chromium + SwiftShader + 本机回环”，未把真机/主观项写成通过。
4. **试玩栈就绪**：`/data/Projects/battlebit` 最新 `main` 已用 `/tmp/opencode/bbplay.conf` 重建并启动（80/443 TCP、4433 UDP），`https://localhost/?map=saltline-2km` 可登录/快速加入/第一人称，demo 账号可用，官方 `room-1` 为 `saltline-2km`/`conquest-256`/256 人/空房 12 Bot（含 `bots` 字段）。栈保持运行供用户试玩。
5. **未验证项不得视为通过**：真机 GPU 三档帧率与后处理 ≤2ms、公网/弱网/低端机、真实桌面 Pointer Lock/高刷手感、真实扬声器/耳机主观听感、移动端/触屏/手柄、30 分钟真人满员局、4C8G 长稳等仍为未验证/范围外，清单见 §5。**待用户本机真实试玩签收后**再由主会话完成最终关闭/宣布。

## 2. 技术门槛总核对（最新 main `d33fa0f`，本分支实测）

| # | 检查 | 命令 | 结果 |
| --- | --- | --- | --- |
| 1 | 类型检查 | `npm run typecheck` | ✅ 通过 |
| 2 | 客户端单测 | `npm test -- run` | ✅ **120 files / 671 tests passed** |
| 3 | 客户端生产构建 | `npm run build` | ✅ 通过（bake:models + data:build + tsc + vite build + precompress；31 sidecars 3893.0 KiB） |
| 4 | 包体/体积门禁 | `npm run perf:budget` | ✅ **5/5 PASS**：dist 11.44 MiB（≤15）、entry 404.7 KiB gzip（≤1.5 MiB）、entry+地图/模型 832.9 KiB（≤1.5 MiB）、无原始 15MB JSON、最大非语音 JS 713.5 KiB（≤1 MiB） |
| 5 | 渲染预算断言 | `npm run perf:render:check` | ✅ `ok=true` reports=12，draw max **81/<400**，tris max **252,786/<600,000**；`hardwareVerified=0 softwareSkipped=12`（后处理 p95 与帧率为 SwiftShader 环境跳过，**未宣称硬件达标**） |
| 6 | Go 全量测试（含协议 golden） | `cd server && go test ./...` | ✅ 全部包 `ok`（含 `internal/protocol`、`internal/game`、`internal/audioimport`、`internal/room` 等） |
| 7 | 协议 golden 定向 | `go test ./internal/protocol -run Golden -v` | ✅ `TestGoldenVectors` 全部 PASS（`ok internal/protocol`） |
| 8 | Go 构建 | `cd server && go build ./...` | ✅ 通过 |
| 9 | 安全门禁 | `bash scripts/security-check.sh` | ✅ `security-check: OK`（Caddy/CSP/头/内部路径/脚本语法与可执行/CI/Go 安全测试） |
| 10 | 模型烘焙校验 | `npm run bake:models:check` | ✅ `models.baked.json is up to date` |
| 11 | 音频合规/响度校验 | `cd server && go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import` | ✅ 53 资产合规；综合响度 -24.00 LUFS（目标 -24±2）；最大真峰值 -4.34 dBTP（≤-1）；槽位/来源/哈希/无原始音频通过 |

补充核对：

- 单测数随合入验收用例递增（视觉 518 → 手感 661 → UI 670 → 新手 671 → 本次 671），无回退。
- `shared/data/rules.json`：`initialTickets=500`、`matchDurationSeconds=1800`、`respawnDelaySeconds=5`；`server/internal/game/pool.go`：`officialConquestMax=256`、`BotsPerTeam=6`、训练房 8 槽/每队 2 Bot。正式参数未被验收改动。
- 协议兼容：唯一协议变更为 #160 在 `HandshakeAck` 追加 `map_id`（同版本向后兼容，golden 已更新，`docs/dev/protocol.md` 记录）；其余实施票无协议变更；协议 golden 本次通过。
- 旧 400m 调试房保留（`debug-400m` 预设与 `?map=training-400m` 预选）；持久化 key 规则见 `docs/dev/client-architecture.md` §4（设置/音频/语音/配装/引导/标记 key 兼容）。

## 3. 验收报告与证据一致性

| 报告 | 结果范围 | 证据目录/文件 | 本次核对 |
| --- | --- | --- | --- |
| `docs/dev/visual-acceptance.md`（#152） | 通过（SwiftShader+回环） | `docs/dev/visual-acceptance/`（21 图 + JSON） | 报告/证据齐全；真机 GPU/后处理 ≤2ms/扬声器明确未验证 |
| `docs/dev/feel-acceptance.md`（#155） | 通过（范围内） | `docs/dev/feel-acceptance/`（10 图 + 3 JSON） | 记录高负载下 onboarding 超时 flake，后续 #163 通过；真机高刷/Pointer Lock/主观听感未验证 |
| `docs/dev/ui-acceptance.md`（#159） | 通过 | `docs/dev/ui-acceptance/`（9 图） | 默认全套 27 passed/13 failed 已逐项归因为单会话/房间配置/SwiftShader 限制；分栈套件通过；文案修复最小且已测 |
| `docs/dev/onboarding-acceptance.md`（#163） | 通过（本机 headless+独立栈） | `docs/dev/onboarding-acceptance/`（9 图 + 2 JSON） | 已同步 #184 合并事实；官方 2km 5 分钟未自然占点/倒地如实披露并由训练场/400m/Go 测试补验；30min 真人局未验证 |
| `docs/dev/performance-acceptance.md`（#166） | 通过（SwiftShader+回环） | `docs/dev/performance-acceptance/`（7 图/JSON） | 预算全过；后处理/帧率标记 environment-skipped，未放宽阈值；公网/低端机/真机 GPU/长局未验证 |
| `docs/dev/audio-acceptance.md`（#170） | 通过（自动范围） | `docs/dev/audio-acceptance/`（1 图 + 1 JSON） | 53 资产合规；主观听感明确未验证；11 项未接入槽位已由 #184 补齐，2 手雷槽保留 |
| `docs/dev/audio-triggers.md`（#184） | 通过（自动范围） | `docs/dev/audio-triggers/trigger-evidence.json` | 51/53 槽位已接入；喇叭本地/碰撞启发式/远程脚步快照推导如实标注；grenade 2 槽待手雷玩法 |
| `docs/dev/client-architecture.md`（#171） | 完成 | 文档内命令与测试 | 模块边界/SessionCommands/10Hz/持久化 key 清楚；未验证真机/Pointer Lock/扬声器/部分特殊房间 E2E |

未发现相互矛盾的验收结论：各报告基线提交不同是顺序合入所致，结论均限定在软件渲染/回环/自动范围；`feel-acceptance` 与 `ui-acceptance` 记录的 flake/失败均已解释并在后续验收/分栈复跑通过或明确列为限制。

## 4. P0 清零与 7 大痛点闭环证据索引

### 4.1 P0/阻塞项关闭核对

| 票 | 状态 | 合并 | 实现/验收证据 |
| --- | --- | --- | --- |
| #160 2km 碰撞/会话一致性（500m 错位） | CLOSED | PR #167 | HandshakeAck `map_id` 权威地图、动态碰撞加载、纠偏忽略 <0.05m；`docs/dev/protocol.md`、`visual-acceptance.md`、`onboarding-acceptance.md` |
| #157 单会话/自动第一人称/隐藏工作台 | CLOSED | PR #176 | `ui-acceptance.md`（真实点击首次路径、单 `/ws`、debug 默认隐藏/F3/?debug=1）、`client-architecture.md` |
| #161 Bot 自动填充与 AI | CLOSED | PR #173 | `solo-bots.md`、`onboarding-acceptance.md`（空房 12 Bot/真人让位 11）、Go `room_bots_test.go` 用例 |
| #162 引导/训练场 | CLOSED | PR #186 | `onboarding-training.md`、`onboarding-acceptance.md`（三步任务卡/导航/训练场进出/持久化） |
| #164 性能 A（拆包/懒加载/体积门禁） | CLOSED | PR #178 | `client-loading-budget.md`、`performance-acceptance.md`、`perf:budget` 5/5 |
| #165 性能 B（运行时/画质档/动态分辨率/预算断言） | CLOSED | PR #188 | `runtime-performance.md`、`performance-acceptance.md`（10min soak/池化/断言）、`perf:render:check` |
| #168 音效 A（槽位/响度/变体） | CLOSED | PR #174 | `audio-pipeline.md`、`audio-acceptance.md`（53 资产 -24 LUFS/TP -4.34 dBTP） |
| #169 音效 B（总线/空间化/反馈/语音） | CLOSED | PR #183 | `audio-b.md`、`audio-acceptance.md`、voice E2E 6 passed |
| #170 音效验收 | CLOSED | PR #185 | `audio-acceptance.md`（自动范围通过 + 人工试听清单） |
| #184 音效触发补齐 | CLOSED | PR #187 | `audio-triggers.md`（51/53 槽接入，2 手雷槽保留） |
| #171 工程收口 | CLOSED | PR #190 | `client-architecture.md` |
| #152/#155/#159/#163/#166 验收票 | CLOSED | PR #181/#192/#193/#191/#189 | 本报告 §3 |

### 4.2 7 大痛点闭环

| 痛点方向 | 关键实现 | 验收证据 | 状态 |
| --- | --- | --- | --- |
| 画面/模型/动画/光照 | #150 2km 地形 LOD/合批/程序化材质天空光照；#151 模型细节/第一人称手部/ADS/WeaponAnimator | `visual-acceptance.md` + 21 图；256 压力 max 81 draws/252,786 tris；`visual-style.md`/`visual-b.md` | 通过（软件渲染）；真机观感/GPU 待确认 |
| HUD/UI 信息与交互 | #157 单一加入/场景态/大厅 IA；#158 渐进披露 HUD/三档视口/tokens/真实点击 | `ui-acceptance.md`（首次路径/三视口/对比度/文案/遮挡）；`ui-lobby`/`ui-hud`/`ui-acceptance` E2E | 通过；移动端/触屏/高刷人工待确认 |
| 操作手感与相机 | #153 事件输入/缓冲/灵敏度/FOV/改键/相机平滑；#154 后坐/动态准星/动画/分级反馈 | `feel-acceptance.md`（真实开火/ADS/换弹/改键/焦点隔离/量化）；`feel-a/feel-b` E2E | 通过（软件渲染）；真机高刷/Pointer Lock/载具连续瞄准待确认 |
| 新手流程/可玩引导 | #161 Bot 填充；#162 三步任务卡/目标导航/训练场 | `onboarding-acceptance.md`（5 分钟脚本/系统触达）；`onboarding`/`medical`/`playable` Go+E2E | 通过（训练场/400m 补验）；官方 2km 5 分钟内自然占点/倒地未自然触发，30min 真人局未验证 |
| 性能/帧率/加载 | #164 拆包/紧凑数据/预压缩；#165 固定步长/池化/画质档/动态分辨率/预热；#166 验收 | `performance-acceptance.md`（dist≤15MiB、可交互≤2s、世界就绪≤5s、10min soak、预算断言）；`client-loading-budget.md` | 包体/加载/计数/稳定性通过；真机 GPU 三档/后处理≤2ms、公网/弱网/低端机未验证 |
| 音效/反馈/打击感 | #168 53 槽资产/响度；#169 总线/ducking/空间化/语音；#184 触发补齐；#154 hit-stop/受击/闪白 | `audio-acceptance.md`（verify/信号/事件表/试听清单）；`audio-triggers.md`；audio E2E 6、voice E2E 6 | 自动范围通过；**主观听感/真实扬声器/耳机/双端录音未验证**；手雷 2 槽保留 |
| 玩法内容/节奏 | Bot 占点/交火/重生/让位；训练场；30min/500 票/256 人正式规则保持；旧 400m 保留 | `onboarding-acceptance.md` 系统触达矩阵；Go Bot/占点/结算测试；`playable.spec` 旧 400m 回归 | 验证通过；满员真人 30 分钟局/多浏览器互救未验证 |

## 5. 未验证项与遗留风险（不得视为通过）

1. **真机 GPU 三档帧率与后处理 p95 ≤2ms**：本机无独立 GPU，Chromium 仅 SwiftShader；渲染断言 `environment-skipped=12`，`low` 关闭后处理达标；`medium` 1080p 60fps / `high` 1440p 60fps 与后处理 ≤2ms 必须在真机复测（`render-benchmark.mjs` + `render-budget-check.mjs`）。
2. **公网/弱网/低端机加载**：首屏可交互与世界就绪为本机回环/宽带实测；4G/高延迟/低端 CPU/旧浏览器未实测。
3. **真实桌面 Pointer Lock/Esc、120/144Hz 高刷手感、输入延迟**：headless 以 `exitPointerLock` 等价路径验证；真机 OS Esc 联动菜单、高刷手感和连续载具瞄准未人工确认。
4. **真实扬声器/耳机主观听感与混音平衡**：自动化只验证信号路径/响度合规/ducking/事件映射；无真实声卡人工试听、无 256 人+语音混音回采、无双客户端实机录音（`audio-acceptance.md` §4 试听清单待人工执行）。
5. **移动端/触屏/手柄/屏幕阅读器/高 DPI**：范围外，未验收。
6. **30 分钟真人满员 256 人局、多浏览器真人互救/配合、正式 2km 5 分钟内自然占点/倒地**：官方 2km 5 分钟脚本因 SwiftShader 慢帧+6v6 Bot 未自然完成占点/受击，已由训练场、400m 栈 E2E 与 Go 集成测试覆盖；30 分钟/多客户端全链路未实测。
7. **4C8G 长稳/256 并发/30m/24h 压测**：本票未重跑；既有 `/tmp/opencode/local-4c8g/SUMMARY.md` 资料显示 4C8G 硬件包络可容纳单 256 人房（稳定、0 重连），但每 Room CPU/出口 `>40Mbps` 预算 FAIL（既有结论未隐藏）。
8. **音频已知限制**：`grenade_throw`/`grenade_bounce` 因无手雷玩法仅保留槽位/映射；载具喇叭仅本地、碰撞为速度骤降启发式、远程脚步为快照推导；载具/全局 UI 等已接入但不代表所有 53 槽都有跨客户端实机录音。
9. **测试环境限制/flake**：`feel-b` 在 SwiftShader 并发负载下瞬态采样偶发超时（重跑通过）；`onboarding` 高负载下自动寻路被 Bot 击杀的超时已记录并由后续通过；`ui-acceptance` 默认全套 27 passed/13 failed 属单会话/房间配置/SwiftShader 速度；`loadout.spec.ts` 因既有 180s 超时未在 ui 验收跑；`playable` 在 SwiftShader 下结算耗时断言可能受速度限制。
10. **验收环境**：所有证据来自本机 headless Chromium + SwiftShader + 回环，不代表真机性能/观感/听感。

## 6. 本地最新 main 试玩栈（保持运行）

- 位置：`/data/Projects/battlebit`（`main` @ `d33fa0f`），Compose project `battlebit`
- 环境：`/tmp/opencode/bbplay.conf`（密钥仅存 `/tmp`，未输出/未入库）；执行 `docker compose --env-file /tmp/opencode/bbplay.conf up -d --build` 重建 api/game/caddy 镜像并重启
- 端口监听：TCP **80**/**443**、UDP **4433**（已核对）
- 服务健康：mysql/api/game/caddy 均 healthy/running；`https://localhost/api/health` → `{"mysql":"ok","status":"ok"}`
- 关键配置：`GAME_ROOM_PRESET=conquest-256`、`GAME_ROOM_MAX_PLAYERS=256`、`GAME_TRAINING_ROOM=1`、`GAME_MAX_SESSIONS_PER_ACCOUNT=4`（本地试玩便利值）、`GITHUB_OAUTH_MOCK=true`；未修改正式默认值
- 官方房间：授权访问 `GET /api/servers` 返回
  `[{"id":"room-1","map":"saltline-2km","mode":"conquest-256","players":0,"maxPlayers":256,"status":"empty","queue":0,"bots":12}]`
- demo 账号：`demo` / `Passw0rd123`（已存在，`POST /api/auth/login` 200 通过；浏览器真实登录表单通过）
- 前端资源：最新构建产物已部署，Caddy 预压缩生效（`index.html`/JS/模型返回 `206` + `content-encoding: br|gzip`），主 chunk `client-CeYVA706.js`（730,609B）与 `three-AOldHWQt.js` 与最新构建哈希一致；紧凑地图 `maps/saltline-2km/render.meta.json` 与 `models/baked/models.baked.json` 200 可访问；按需懒加载/无原始 15MB JSON
- 浏览器烟测（headless Chromium + SwiftShader，1280×720）：`https://localhost/?map=saltline-2km` → demo 表单登录 → 大厅 → 点击快速加入 → `connected`、第一人称 `true`、`battle-hud` 可见、新手任务卡 `data-step=0`、弹药 `30 / 120`、debug 面板默认隐藏（0 个）；无页面/控制台业务错误。截图：`docs/dev/final-acceptance/smoke-firstperson.jpg`
- 懒加载网络核对：首屏 15 个请求，WAV=0、原始 `render.json`/`collision.json`=0，按需请求 `maps/saltline-2km/render.meta.json`、`terrain.bin.gz`、`models/models.baked.json.gz`；加入后按需请求 `collision.meta.json`，手势/入场后 53 个 WAV 懒加载，错误 0。
  - 注：`/api/servers` 需 Bearer 认证；页面内未带认证头的临时抓取返回 401 属于预期，非应用错误。
- 栈保持运行，未执行 `down`，供用户本机试玩。

## 7. 用户试玩签收清单（5–10 分钟）

建议在装有真实 GPU 的桌面 Chrome/Chromium 打开（首次访问使用本地自签证书，需手动信任/继续）：

1. **打开与登录（1 分钟）**
   - 打开 `https://localhost/?map=saltline-2km`（或 `https://localhost/`）
   - 用 `demo` / `Passw0rd123` 登录 → 确认大厅显示：快速加入、训练场入口、服务器列表（`room-1 · saltline-2km · conquest-256 · 256 人`）、配装、设置/战绩
2. **快速加入与第一人称（1 分钟）**
   - 点击「快速加入」→ 应直接进入第一人称（非鸟瞰），工作台/debug 面板默认隐藏
   - 确认核心 HUD：准星居中、血量/护甲、武器/弹药（30/120）、票数 500、计时 30:00、据点条、目标方向/距离
   - 按 F3 可显式开关调试面板，再按 F3 关闭（或 `?debug=1`）
3. **移动/视角/开火/换弹/ADS（2 分钟）**
   - 点击画面锁定鼠标（顶栏应显示「按 Esc 释放鼠标」）；`WASD` 移动、鼠标环视、空格跳跃
   - 左键开火（看弹药减少、后坐、准星扩散、枪口火光）；`R` 换弹（枪身动画 + HUD「换弹中」）；右键按住 ADS（瞄准镜居中不挡中心，松开回 hip）；`Q`/数字键切枪
   - 可切 `?quality=low|medium|high` 对比三档画面与帧率（SwiftShader 不计，真机请记录各档大致 FPS）
4. **新手引导与目标导航（1 分钟）**
   - 首次进入应见三步任务卡（移动视角 → 瞄准开火 → 占点），不遮准星、不阻断输入；随操作自动推进
   - 查看目标方向/距离/占点进度/「接下来做什么」，点击「切换目标」确认切换；可在菜单中跳过/重看引导
5. **Bot 交火/占点/受击/重生（1–2 分钟）**
   - 空房默认 12 个 Bot（每队 6）；真人加入后同队 Bot 让位（列表 players/bots 更新）
   - 前往目标据点，观察 Bot 移动/交火/占点进度与票数变化；尝试受击/倒地（红弧/暗角、倒地倒计时、拖拽/救起/自疗/放弃、重生面板选出生点）
   - 若 5 分钟内未自然遇到交火/占点，可在训练场或稍后重试；这是单人 Bot 对局正常节奏
6. **HUD 响应式与折叠（30 秒）**
   - 将窗口调整为 1024×600 / 1280×720 / 1920×1080：HUD 不溢出/不重叠/不遮准星
   - 点击展开/收起场景面板、通讯（语音/标记/聊天）、按键帮助；确认可点可达
7. **设置/按键/FOV/灵敏度/减少动态（1 分钟）**
   - 顶栏「设置」→ 游戏设置：调整 FOV（80–110）、灵敏度、ADS 倍率、Y 轴反转、减少动态、震屏强度、命中停顿；刷新页面确认持久化
   - 按键重绑定（含 PTT）：修改后旧键失效新键生效，冲突提示可交换，恢复默认可用；`Esc` 在设置/菜单中行为正确
   - 聊天输入框聚焦时输入 `WASD` 不应移动角色/开火
8. **音效与语音面板（30 秒）**
   - 设置 → 音频：点击「启用音效并播放关键音」解锁音频（首屏解锁前零 WAV 为设计）；调节 Master/SFX/UI/Voice/Ambience 滑条与静音
   - 设置 → 语音：检查 PTT（默认 V 空间 / B 小队）、说话指示、设备/降级提示；可试听开火/命中/换弹/脚步/UI 点击/环境风声
9. **训练场入口（30 秒）**
   - 返回大厅点击「训练场 / 靶场」→ 进入 `training-400m`（8 槽、每队 2 Bot，不进快速加入池）；完成三步任务卡/占点，确认卡片完成收起；从菜单「离开房间」回大厅
10. **可选：旧 400m 调试房**
    - 打开 `https://localhost/?map=training-400m&debug=1`（仅预选地图/显式调试）→ 确认旧 400m 地图与调试叠加层可用，未影响官方 2km 默认房

### 检查点与“主观项请确认”

- **客观检查点**：登录成功；快速加入自动第一人称；移动/开火/换弹/ADS 生效且弹药变化；三步引导卡显示/推进/不遮准星；目标方向/距离/进度可切换；Bot 存在且票数/占点变化；HUD 三档视口无溢出；设置持久化与改键生效；音频解锁后有声；训练场可进出；旧 400m 可选可用；控制台无明显报错。
- **主观项请确认**：画面风格/模型/光照/天空是否可接受；移动/视角/后坐/ADS 手感与灵敏度是否顺手；打击反馈（准星/受击/击杀/hit-stop/震屏）是否适度；音效力度/平衡/是否重复或刺耳、语音清晰度与 ducking；HUD 信息密度/可读性/遮挡；真机三档帧率与后处理体感；新手 5 分钟是否清楚且不打扰。
- **已知限制/未验证项**：见 §5；特别提示官方 2km 5 分钟内可能未自然完成占点/倒地，手雷槽位未接入玩法，载具喇叭仅本地，真机 GPU/高刷/真实 Pointer Lock/扬声器主观听感/30 分钟满员局/移动端未验证。

## 8. 复现命令

```bash
# 工作目录：/data/Projects/battlebit-worktrees/t-final（main @ d33fa0f）
npm ci
npm run typecheck && npm test -- run && npm run build
npm run perf:budget && npm run perf:render:check
bash scripts/security-check.sh
npm run bake:models:check
cd server && go test ./... && go build ./... && go test ./internal/protocol -run Golden -v
go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import
# 本地栈（不输出密钥）
cd /data/Projects/battlebit && docker compose --env-file /tmp/opencode/bbplay.conf up -d --build
```

## 9. 交付流程状态

- 本分支仅新增最终验收报告与 1 张烟测截图；未改业务代码/地图/协议/资产。
- #172 保持打开，等待用户本机真实试玩签收；#139 地图正文未修改；未关闭本票。
