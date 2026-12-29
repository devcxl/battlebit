# Golden UI：大厅 / HUD / 打击反馈视觉交互重做（#197）

本文件记录 wayfinder 地图 #195「2 分钟金路径体验样板」中任务票 #197 的设计方向、实现范围、截图证据、验证结果与未验证项。改动仅限 `client/src/ui/**`（`app.css`、`BattleHud.tsx`、`OnboardingCard.tsx`）与 `docs/dev/golden-ui/`，未改动服务端、协议、渲染场景/模型、音频资产；保留现有 `data-testid`、模块边界（#171）与 `SessionCommands` 接口。

## 1. 设计方向：轻量战术简报 + 战场仪表

告别整屏实心黑框与白盒堆叠，采用「轻量战术仪表」语言：深石板底色、低不透明度渐变玻璃、极细描边与切角/角标、信号青绿主强调 + 琥珀警示色、等宽数字（`tabular-nums`）、紧凑字号与清楚的信息层级。中心视野只保留准星与临时反馈，其余信息沿安全区四角锚定。

### 1.1 Tokens（`client/src/ui/app.css`）

| 类别 | Token | 值/说明 |
| --- | --- | --- |
| 底色 | `--bb-bg-0/1/2` | `#070d10` / `#0b1418` / `#122026` |
| 面板 | `--bb-panel` / `--bb-panel-strong` | `rgba(10,20,24,.62)` / `rgba(8,16,20,.9)`（由 0.86 实心降为轻透玻璃） |
| 描边 | `--bb-border` / `--bb-border-strong` | `rgba(183,222,226,.18)` / `.42` |
| 文本 | `--bb-text` / `--bb-text-muted` / `--bb-text-dim` | `#eef7f6` / `#b3c8cb` / `#8aa1a6` |
| 强调 | `--bb-accent` / `--bb-accent-strong` / `--bb-signal` | 信号青绿 `#6fe0cf` / `#1f7f76`；琥珀 `#f4c152` |
| 阵营/状态 | `--bb-ally` / `--bb-enemy` / `--bb-warning` / `--bb-success` / `--bb-danger` | `#5ab7ff` / `#ff6a5f` / `#f6c45a` / `#67dc92` / `#ff6a5f` |
| 字体 | `--bb-font` / `--bb-mono` | 系统无衬线（含中文回退）/ 等宽数字与键帽，无在线字体 |
| 尺寸 | `--bb-font-xs..lg`、`--bb-corner`、`--hud-gutter`、`--hud-top-offset`、`--hud-side-w`、`--hud-right-w` | 10/12/13/15px；切角 12px；HUD 槽 14px、顶偏移 88px（紧凑 84px）、侧栏 `min(256px,22vw)`、右栏 `min(280px,24vw)` |

### 1.2 布局

- **大厅（`LobbyPanel` + `app.css`）**：全屏简报覆盖层，顶部横向标题条（左侧青绿下划线 + 右上玩家/设置/战绩/引导），下方两栏网格：左栏「开始游戏」（醒目「快速加入」主按钮 + 「训练场 / 靶场」次按钮 + 服务器列表），右栏「配装（对局前）」可独立滚动。≤980px 自动单列；1920 宽屏网格限宽 420/760px，右侧保留场景视野。面板层 `pointer-events:none`，仅卡片/控件可点，不整屏拦截场景。
- **加载/进入（`WorldLoadingOverlay`）**：底部居中的轻量进度卡（3px 信号青绿进度线 + 百分比），无整屏黑影、无骨架条闪烁；加载完成直接淡出，不闪白。
- **游戏内 HUD（`BattleHud` + `MatchHud` 等）**：
  - 顶部居中：票数/计时/状态（蓝票 · 计时 · 红票三栏，计时居中等宽）+ 5 个据点细条（归属色下沿与进度线，目标点青绿描边与「· 目标」）+ 目标方向胶囊（圆形箭头、进度、下一动作、切换目标）。
  - 底部居中：三组轻量仪表（生命/护甲、武器/弹药/兵种/换弹条、击杀/死亡/得分/命中文本），取消整块黑底板与强分隔线。
  - 左侧：场景化面板（医疗/小队/信标/载具/工兵/放置物/特殊/侦察）渐变玻璃卡片、青绿左边线；宽屏默认展开，紧凑档默认收起，顶栏可展开/收起。
  - 右侧：击杀播报（右对齐渐变条 + 重要事件琥珀右边线）与通讯面板（语音/标记/聊天逐项可折叠）；紧凑档默认只保留「通讯 展开」。
  - 中心：仅准星；重生面板固定在底部中央，不遮挡中心视野；新手任务卡居中偏下，不与右侧通讯/底部 HUD 重叠。
- **设置/游戏菜单/结算**：统一 2px 切角、青绿顶边、下划线标签页、统一的深色表单/滑块/复选/键帽样式；配装在局内菜单中完整可改（保持原功能与测试锚点）。

### 1.3 动效与反馈

- 大厅入场与任务卡入场 220–260ms 淡入上移；加载卡 180ms 淡入、进度条 160ms 线性过渡。
- 准星：动态扩散沿用 `hud-model` 的 `gapPx/lengthPx/color`；命中时中心出现两条 45° 斜刻度（琥珀，击杀转红）+ 右侧克制的文字标签（命中 / 爆头 / 击杀）；底部得分栏同步命中文本。
- 受击：薄红环 + 外圈受击方向红弧 + 屏幕边缘暗角（不遮挡中心）。
- 换弹：`hud-reload` 文本 + 新增 2px 不定式换弹进度条（`hud-reload-progress`）。
- 据点/目标：目标点边线高亮、进度条与百分比文本，颜色之外保留文字与形状（蓝圆/红菱形/中灰方块）。
- 减少动态：沿用 `prefers-reduced-motion` 与 `html[data-reduced-motion='true']`，新增动画（任务卡/大厅入场、换弹条、命中刻度）一并关闭；无持续闪烁动画。

### 1.4 交互与文案

- 保留所有既有 `data-testid`、`aria-expanded`/`aria-controls`/`aria-pressed` 与键盘焦点样式；顶栏按钮/面板折叠/聊天输入/设置重绑定等真实点击路径不变。
- 顶栏改为单行轻量条（紧凑档不换行遮挡 HUD 顶部）；`pointer-events` 与层级（HUD 20 / 场景 22 / 结算 30 / 顶栏 45 / 帮助 46 / 菜单 80 / 设置 110）沿用 #158 约定。
- 文案保持既有玩家可读中文；`hud-hit-marker` 文本、`hud-hit-text`、`hud-alive`、`match-status` 等测试断言文本未改。

## 2. 截图证据（`docs/dev/golden-ui/`）

环境：独立本地栈 `docker compose -p battlebit-golden --env-file /tmp/opencode/bbgolden.conf`（HTTP 18080 / HTTPS 18443 / WT UDP 14433，独立 MySQL 卷，未触碰共享栈；`https://localhost:18443`），headless Chromium + SwiftShader，1280×720 默认视口，JPEG q82。真实鼠标/键盘执行登录、设置、快速加入、开火、ADS、换弹、菜单；命中/爆头/击杀反馈截图通过浏览器内调试入口触发服务器事件/反馈状态以稳定捕获画面（非测试通过依据，功能行为由 E2E/单测验证）。

| 文件 | 内容 |
| --- | --- |
| `01-lobby-auth-1280x720.jpg` | 未登录大厅（登录/注册卡片 + 场景背景） |
| `02-lobby-1280x720.jpg` | 登录后首屏（快速加入/训练场 + 服务器列表 + 配装） |
| `03-settings-account-1280x720.jpg` | 设置弹窗「账号与资料」 |
| `04-settings-game-1280x720.jpg` | 设置弹窗「游戏设置」（FOV/灵敏度/减少动态/键位） |
| `05-lobby-1024x600.jpg` | 大厅 1024×600 |
| `05-lobby-1920x1080.jpg` | 大厅 1920×1080 |
| `06-enter-onboarding-1280x720.jpg` | 进入对局 + 新手任务卡 |
| `07-hud-hip-1280x720.jpg` | 第一人称腰射（核心 HUD 全景） |
| `08-hud-fire-1280x720.jpg` | 真实鼠标按住开火（后坐扩散/准星变化） |
| `09-hud-ads-1280x720.jpg` | 真实鼠标右键 ADS（准星 gap 17→7） |
| `10-feedback-damage-1280x720.jpg` | 受击方向弧 + 边缘暗角 + 状态文本 |
| `11-feedback-hit-1280x720.jpg` | 命中反馈（斜刻度 + 「命中」+ 底部命中文本） |
| `12-feedback-headshot-1280x720.jpg` | 爆头反馈（「爆头」+ 底部爆头命中文本） |
| `13-feedback-kill-1280x720.jpg` | 击杀确认（红色刻度 + 「击杀」+ 底部击杀文本） |
| `14-hud-reload-1280x720.jpg` | 换弹状态与换弹进度条 |
| `15-key-help-1280x720.jpg` | 按键帮助面板（统一 keycap） |
| `16-game-menu-1280x720.jpg` | 游戏菜单（返回/设置/重看引导/离开 + 局内配装） |
| `17-hud-1024x600.jpg` | HUD 1024×600（紧凑自动折叠） |
| `17-hud-1280x720.jpg` | HUD 1280×720 |
| `17-hud-1920x1080.jpg` | HUD 1920×1080 |

## 3. 验证记录

在 `feat/golden-ui`（基于 `main` `0ca95f3`）上执行：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | 120 files / 671 tests 通过 |
| `npm run build` | 通过（31 sidecars 3904.2 KiB） |
| `E2E_BASE_URL=https://localhost:18443 ... playwright test e2e/ui-lobby.spec.ts e2e/ui-hud.spec.ts` | 4 passed（含三档视口无溢出/无重叠/中心不遮挡/真实鼠标点击/紧凑自动折叠） |
| `... playwright test e2e/onboarding.spec.ts` | 1 passed（训练场入口、三步任务卡、目标引导、持久化、离开） |
| `... playwright test e2e/feel-a.spec.ts` | 2 passed（设置持久化/重绑定冲突/Esc/输入冻结） |
| `... playwright test e2e/feel-b.spec.ts` | 1 passed（真实输入开火/ADS/换弹/切枪与分级反馈） |
| `E2E_AUDIO_URL=http://127.0.0.1:4273 ... playwright test --config playwright.audio.config.ts` | 6 passed（音频设置/运行时降级/混音/触发） |

## 4. 未验证项 / 限制

- 本机为 headless Chromium + SwiftShader 软件渲染；截图期间出现的「帧率偏低，已自动调整渲染分辨率」提示是环境自动降档 toast，未在真机 GPU 上复核帧率与观感。
- 命中/爆头/击杀截图通过浏览器调试入口稳定触发反馈状态，而非真实多人对枪命中；真实输入开火/ADS/换弹由 `feel-b` 与截图流程覆盖，多人实战击杀播报/倒地救援/载具/无人机场景仍只做单测与布局验证，未做多客户端实机试玩。
- 未做真实屏幕阅读器、完整键盘手柄导航、触屏/移动端与超宽屏验收；`prefers-reduced-motion` 与设置项「减少动态效果」仅做 CSS/单测/构建层验证。
- 依赖不同房间配置的既有 E2E（`playable`/`loadout` 全量/`medical`/`squad`/`vehicles` 等）未在本次独立栈逐项重跑；已保留全部旧 `data-testid`、文案与默认展开行为，需在对应房间配置下由后续验收补跑。
- 未修改服务端/协议/Bot/渲染场景/模型/音频资产；未合并或关闭 #197/#195。
