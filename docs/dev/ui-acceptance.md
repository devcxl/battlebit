# UI 验收：首次路径、三档视口、遮挡点击与文案对比度（#159）

- 日期：2026-12-29
- 基线：`main` @ `1fd8385`（已含 #157 UI A / PR #176、#158 UI B / PR #179、#162 引导/训练场、#153 设置中心、#154 反馈、#164/#165 性能、#171 模块化 PR #190）
- 关联：wayfinder 地图 #139、决议 #144、本票 #159
- 证据目录：`docs/dev/ui-acceptance/`
  - 三档视口截图：`hud-1024x600.jpg`、`hud-1024x600-panels-open.jpg`、`hud-1280x720.jpg`、`hud-1920x1080.jpg`（由 `client/e2e/ui-hud.spec.ts` 在最终构建上生成，JPEG q70）
  - 首次路径截图：`accept-01-lobby.jpg`、`accept-02-settings.jpg`、`accept-03-hud-chat.jpg`、`accept-04-menu-loadout.jpg`、`accept-05-training.jpg`（由新增 `client/e2e/ui-acceptance.spec.ts` 生成）
- 引导截图（既有证据，本次回归通过）：`docs/dev/onboarding-training/onboarding-0*.jpg`

## 1. 验收结论

1. **首次路径**：通过。独立 Compose 栈 `bb-t159`（`https://localhost:18456`，`conquest-256` / `saltline-2km`，**生产单会话 `GAME_MAX_SESSIONS_PER_ACCOUNT=1`**）上，Chromium + SwiftShader 以真实鼠标点击走通：打开→登录→大厅（快速加入/训练场/服务器列表/配装/设置）→快速加入自动第一人称→真实键盘移动/真实鼠标开火/HUD→设置弹窗/Esc→聊天输入焦点隔离→局内菜单/配装→按键帮助→离开回大厅（恢复 `saltline-2km`）→服务器列表加入→训练场进入/离开。控制台错误/页面错误/失败请求/HTTP≥400 均为 0；每次加入仅建立一条 `/ws` 连接（1→2→3），单会话约束=1 下无残留旧连接冲突。
2. **三档视口与 HUD**：通过。1024×600（紧凑自动折叠，手动展开面板/通讯/按键帮助仍不溢出/不重叠/不挡中心）、1280×720、1920×1080 均无溢出/重叠，中心 140×140 准星安全区无遮挡且准星居中偏移 (0,0)。核心 HUD 常驻；场景/通讯渐进披露与折叠/展开可点可达；新引导卡在 1280×720 与 1024×600 均位于安全区、不遮中心准星、不阻断移动/开火输入。
3. **对比度/非纯颜色/文案**：通过。设计 tokens 在面板底色 `#111a24` 与最坏情况（0.86 面板叠亮天空）下正文/次要/强调色对比度均 ≥4.5:1（详见 §4）；敌我/据点/击杀/状态同时使用形状/文本/百分比，不只靠颜色。发现并最小修复 1 处开发者术语：配装「有效参数」来源标签 `服务器权威` → `服务器确认`（同步更新单测与 `loadout.spec.ts` 断言）。
4. **关系回归**：通过。`npm run typecheck`、`npm test -- run`（120 files / 670 tests）、`npm run build`、`npm run perf:budget`（5 项 PASS）、`cd server && go test ./...`（含协议 golden）与 `go build ./...` 全部通过；#157/#158 旧 `data-testid` 与功能在 `ui-lobby`/`ui-hud` 回归通过。

## 2. 验证环境与命令结果

### 2.1 自动化静态/单测/构建

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过 |
| 客户端单测 | `npm test -- run` | **120 files / 670 tests passed** |
| 构建 | `npm run build` | 通过（bake:models + tsc + vite build + precompress） |
| 性能预算 | `npm run perf:budget` | 5/5 PASS：dist 11.44 MiB；entry 404.7 KiB gzip；entry+map/model 832.9 KiB gzip；无 15MB JSON；最大非语音 JS 713.4 KiB |
| Go 测试（含协议 golden） | `cd server && go test ./...` | 全部包 `ok`（`internal/protocol`、`internal/game`、`internal/audioimport` 等） |
| Go 构建 | `cd server && go build ./...` | 通过 |

说明：修复文案后重新执行了上述客户端检查（第二次记录与第一次一致：120 files / 670 tests）。

### 2.2 真实浏览器 E2E（独立栈 `bb-t159`，端口 18456）

独立栈通过临时环境文件 `/tmp/opencode/bb159.env` 启动（不输出/提交密钥与 `.env`，未触碰共享栈），用后 `docker compose down` 清理。关键配置：`GAME_ROOM_PRESET=conquest-256`、`GAME_ROOM_MAX_PLAYERS=256`、`GAME_MAX_SESSIONS_PER_ACCOUNT=1`（生产约束）。

| 套件 | 结果 | 关键覆盖 |
| --- | --- | --- |
| `ui-acceptance.spec.ts`（新增） | **2 passed**（最终构建复跑，1.3m） | debug 默认隐藏/F3/`?debug=1`；真实鼠标点击首次全路径（登录、设置标签、快速加入、聊天输入、配装切换医疗、菜单、离开、服务器列表加入、训练场进入/离开）；真实键盘 `KeyW` 移动、真实鼠标左键开火扣弹；单 `/ws` 连接；0 控制台/page/网络错误 |
| `ui-lobby.spec.ts` | 2 passed | #157 单一加入、双击重入仅一条连接（该既有测试用 DOM 双击模拟重入，其余为真实点击）、场景态/Esc/debug |
| `ui-hud.spec.ts` | 2 passed | #158 核心 HUD、真实点击折叠/展开/按键帮助/小队、三档视口无溢出/重叠/中心遮挡、紧凑折叠 |
| `onboarding.spec.ts` | 1 passed（3.6m） | #162 训练场入口、三步任务卡、目标导航、占领完成与持久化、正式房回归 |
| `feel-a.spec.ts` | 2 passed | #153 设置持久化/改键冲突/相机参数/快速点按 R/Q |
| `feel-b.spec.ts` | 1 passed | #154 真实输入开火/ADS/换弹/切枪与反馈调试证据 |
| `audio.spec.ts` | 6 passed | 懒加载/事件映射/降级/混音总线证据/无 WebAudio 提示/新触发 |
| `voice.spec.ts`（voice 配置，独立 preview 4274） | **6 passed**（1.6m） | 本地回环/双标签 WS/降噪降级/无 Opus 提示/麦克风拒绝 |
| `auth.spec.ts` / `oauth.spec.ts` | 2 passed / 2 passed | 登录/刷新/登出、OAuth 登录与绑定/解绑 |
| `perf-loading.spec.ts` | 5 passed | 首屏懒加载/无 WAV/按需地图/失败重试 |

### 2.3 依赖不同房间/客户端配置的 E2E 限制

本次在默认配置（`conquest-256`、单会话=1）下运行默认 Playwright 配置（40 tests）得到 **27 passed / 13 failed**；失败项均已核对为环境/配置限制，非本次 UI 回归：

- `beacon` / `helicopter` / `medical` / `special` / `vehicles` / `recon`：多客户端握手被 `ErrorTooManySessions (10 too many concurrent sessions for account)` 拒绝（本栈刻意设 `GAME_MAX_SESSIONS_PER_ACCOUNT=1` 验证生产单会话；这些用例需要 `=4` 或更多）。
- `social` / `squad`：需要多浏览器/headless 客户端同账号或指定调试房配置，在单会话/2km 栈上未建立辅助连接（Received 0）。
- `apc`：2km + SwiftShader 下 APC 速度阈值未达（`movedApc.speed=0.09` 期望 >1，帧率/地图配置相关）。
- `placeables`：预期 400m 调试房配置，2km 栈上 `placeables-hud` 未满足。
- `servers`：256 人排队填充用例依赖独立房间配置，当前栈房间状态为 `open` 而非 `full`。
- `voice.spec.ts` 在默认 60s 配置下有 2 项超时；改用 `playwright.voice.config.ts`（90s 超时、独立 preview 4274）后 **6 passed**。
- `playable.spec.ts`：另起 `debug-400m` 栈（`bb-t159-400`，端口 18457，32 人）运行到结算阶段，仅失败在 `durationMs <= 150_000` 的 SwiftShader 耗时断言（此前登录/服务器列表/加入/移动开火/占点/标记/32 容量均通过）；属软件渲染速度限制。
- `loadout.spec.ts`：未跑（#157 已记录 SwiftShader 下 >180s 超时上限；本次配装面板可达/切兵种/有效参数单测 670 项通过覆盖）。

## 3. 首次路径逐项结果（真实浏览器）

| 步骤 | 结果 | 证据/说明 |
| --- | --- | --- |
| 打开首页 → 登录 | 通过 | 真实鼠标点击 `auth-submit`；`accept-01-lobby.jpg` |
| 大厅信息架构 | 通过 | 首屏「开始游戏」优先：唯一「快速加入」(`net-connect`)、训练场入口、服务器列表、配装；账号/绑定/密码/战绩/音频/语音/游戏设置收纳在设置弹窗标签 |
| 服务器列表/快速加入 | 通过 | 快速加入真实点击；列表加入真实点击 `join-room*`；均走同一 `joinRoom`，300ms 内无重复连接；每次仅 1 条 `/ws` |
| 自动第一人称 | 通过 | 进房后 `__worldDebug.getFirstPerson()=true`，无鸟瞰/轨道残留；HUD 可见、大厅工作台隐藏 |
| 移动/开火/看 HUD | 通过 | 真实 `KeyW` 位移 >0.5m；真实鼠标左键开火服务器弹药减少；核心 HUD 全可见（准星/血甲/弹药/武器/票数/计时/据点/目标方向/击杀播报） |
| 打开设置/配装/聊天 | 通过 | 顶栏设置打开标签页（账号/游戏），Esc 只关闭设置弹窗；局内菜单配装切医疗后 `medical-hud` 出现；聊天输入聚焦键入 `wwww dddd` 不移动/不扣弹；`accept-02-settings.jpg`、`accept-03-hud-chat.jpg`、`accept-04-menu-loadout.jpg` |
| Esc/菜单/释放指针提示 | 通过 | 顶栏显示「按 Esc 释放鼠标」/「鼠标已释放…（按 Esc 打开菜单）」；Esc 关闭设置、开关游戏菜单；headless 下指针锁由 `exitPointerLock` 等价释放后断言 `data-locked=false`（真桌面 Pointer Lock 行为见未验证项） |
| 打开/关闭训练场入口 | 通过 | 大厅 `training-enter` → `training` / `training-400m`、`training-badge`、自动第一人称，离开回大厅；`accept-05-training.jpg` |
| 离开房间回大厅 | 通过 | 菜单「离开房间」断开唯一会话，HUD/连接状态消失，恢复 `saltline-2km` 与 overview 机位 |
| debug 默认隐藏/F3/`?debug=1` | 通过 | 默认 `world-debug` 数量 0、`net-panel` hidden；F3 开关；`?debug=1` 显式显示；HUD 无「准星间距」/`T\d+` 字段 |
| `?map`/默认地图一致 | 通过 | 默认栈 `saltline-2km`；离开/训练场均恢复预选地图；`?map=training-400m` 恢复由 `ui-lobby` 回归通过 |
| 错误监控 | 通过 | pageerror=0、console error=0、失败请求=0、HTTP≥400=0 |

## 4. 三档视口、遮挡、对比度与文案

### 4.1 三档视口（`ui-hud.spec.ts` 断言 + 截图）

| 视口 | 截图 | 结果 |
| --- | --- | --- |
| 1024×600（紧凑） | `hud-1024x600.jpg`、`hud-1024x600-panels-open.jpg` | `data-compact=true`；场景面板/通讯默认收起；真实点击「展开面板」/通讯/按键帮助后仍无溢出/重叠/中心遮挡，帮助面板在视口内 |
| 1280×720 | `hud-1280x720.jpg` | `data-compact=false`；左场景面板、右通讯、顶部票数/据点/目标导航、底部生命/武器/得分互不重叠；中心准星 `dx=0,dy=0` |
| 1920×1080 | `hud-1920x1080.jpg` | `data-compact=false`；宽屏完整布局，安全区一致 |

每个视口均断言：`scrollWidth<=vw`、`scrollHeight<=vh`、无 overflow、无面板两两重叠、中心 140×140 安全区无命中、准星居中。新引导卡在 1280×720 与 1024×600 断言不遮中心/不溢出，并在卡片可见时真实移动与开火成功（不阻断输入）。设置弹窗/游戏菜单打开时通过 `setInputBlocked` 冻结游戏输入；聊天输入框聚焦时键入 WASD 不驱动角色/开火。

### 4.2 对比度（tokens 计算）

| 前景 token | 底色 `#111a24` | 最坏情况（0.86 面板叠亮天空 `#dfeaf4` → `#292f37`） |
| --- | --- | --- |
| `--bb-text #eef4fb` | 15.85:1 | 12.19:1 |
| `--bb-text-muted #b8c7d8` | 10.19:1 | 7.84:1 |
| `--bb-text-dim #97a9bd` | 7.29:1 | 5.61:1 |
| `--bb-accent #7cc0ff` | 9.06:1 | 6.97:1 |
| `--bb-ally #4da3ff` / `--bb-enemy #ff6b6b` / `--bb-warning #ffcf5c` / `--bb-success #5fe08e` | 6.68 / 6.32 / 11.97 / 10.48:1 | — |

全部文本 token ≥4.5:1，状态/敌我色 ≥3:1（且配有文字/形状，不单靠颜色）。非纯颜色编码：队伍显示「蓝方/红方/中立」+ 形状/颜色；据点进度带百分比文本；击杀/命中/状态均有文字（如「击杀/爆头/命中」「倒地/阵亡/换弹中/开镜」）。

### 4.3 文案检查

- 已验证无「后续里程碑接入」「T8/T12/T15/T28」「占位实体」「准星间距」等开发者/过时术语；大厅/对局/设置/引导文案面向玩家。
- 「房间队长」仅表示房间每队一名身份（`loadout.isCaptain`），「小队队长」用于小队 HUD；两者文案已区分，未出现未担任队长时的错位显示（`ui-hud`/`ui-lobby`/单测覆盖）。
- **本次最小修复**：`LoadoutPanel` 有效参数来源标签 `服务器权威` → `服务器确认`，不一致提示改为「本地预览与服务器不一致，已采用服务器确认数值」；同步更新 `LoadoutPanel.test.tsx` 与 `client/e2e/loadout.spec.ts` 断言。其余 `NetPanel`/注释中的「服务器权威」属调试面板或内部注释，不面向大厅/对局玩家。

## 5. 系统触达与渐进披露

- 核心常驻：准星/命中/受击、生命/护甲、弹药/武器/兵种、票数/计时/据点票数条、击杀播报、目标朝向/距离/进度/下一步动作。
- 场景化面板：医疗（自动切医疗兵后 `medical-hud` 实机出现）、兵种装备（默认突击兵可见）、小队（`ui-hud` 真实点击创建小队）、小队信标、载具/工兵/放置物/侦察（无相关兵种/状态时不渲染，单测 `hud-model-disclosure`/`SpecialHud`/`VehicleHud`/`PlaceablesHud`/`ReconHud` 覆盖渐进披露规则；对应多客户端/400m E2E 未在本单会话 2km 栈重跑，见 §2.3）。
- 社交可折叠：通讯整体、语音、标记、聊天逐项折叠/展开均真实点击可达（`ui-hud` 通过）；聊天输入与发送保留。
- 可发现性：顶栏「菜单 (Esc)/设置/隐藏 HUD/展开面板/按键帮助」，设置弹窗「游戏设置」含 FOV/灵敏度/ADS/反转/减少动态/震屏/命中停顿/改键/重看引导；按键帮助统一 `.keycap` 并位于视口内。

## 6. 未验证项与已知限制

- 本机无独立 GPU，WebGL 为 Chromium + SwiftShader；真实硬件帧率、输入延迟与操作手感未验证。
- headless Chromium 的 Pointer Lock/Esc 释放以 `document.exitPointerLock()` 等价路径验证；真实桌面浏览器在锁定状态下按 Esc 是否同时退出指针锁并打开菜单需人工复测。
- 未做移动端/触屏、手柄导航、屏幕阅读器、高 DPI 与 `prefers-reduced-motion` 视觉动效人工验收。
- 未做真实多玩家/多客户端实机对局下的击杀播报滚动、倒地救援、载具/工兵/放置物/侦察/信标完整交互回归；这些既有 E2E 依赖其他房间配置或更高并发会话限制（见 §2.3）。
- `playable.spec.ts` 在 SwiftShader 下未在 150s 断言内完成结算，`loadout.spec.ts` 因既有 180s 超时限制未跑。
- 音效主观听感、语音真实麦克风/扬声器未验证（沿用 `docs/dev/audio-acceptance.md` 结论）。

## 7. 用户试玩签收前待确认项

1. 真实硬件（独立 GPU）下 3 档视口 HUD 字号/密度、准星与场景可读性、操作手感（移动/开火/ADS/换弹）是否符合预期。
2. 5–30 分钟真实对局的首次体验节奏：三步引导卡是否清晰、目标导航是否足够、引导是否打扰。
3. 「房间队长 / 小队队长」与大厅配装说明文案是否易懂，是否需要进一步精简大厅说明（当前为 #157 约定文案）。
4. 真实桌面浏览器 Pointer Lock 与 Esc/菜单交互，以及移动端/触屏是否需要纳入后续验收。
