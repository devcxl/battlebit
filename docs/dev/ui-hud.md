# 游戏内 HUD 重构（#158）：渐进披露、响应式安全区与战术深色设计系统

本文件记录决策 #144 / 任务票 #158 的落地范围、布局与 token 约定、验证结果与未验证项。上游接口约定见 `docs/dev/ui-lobby-refactor.md`（#157），问题基线见分支 `origin/research/client-experience-audit` 的 `docs/dev/research/client-experience-audit.md`（B1/B2/B3/B5/B6/G3）。

## 1. 信息架构：核心常驻 + 场景化渐进披露

| 分类 | 内容 | 实现 |
| --- | --- | --- |
| 核心常驻 | 准星/命中/受击反馈、生命/护甲、弹药/武器/兵种、票数/计时/据点票数条、击杀播报、目标朝向 | `BattleHud.tsx`、`hud-model.ts`（新增 `buildObjectiveDirection`）、`MatchHud.tsx`（`compact` 模式只保留票数/计时/状态/重生面板） |
| 场景化 | 倒地/医疗/医疗包（仅医疗兵或倒地/阵亡/救援/治疗包等激活状态）、小队、小队信标、靠近/乘坐载具、工兵 RPG/维修、放置物/工事、兵种装备、侦察无人机 | `buildHudDisclosure`、`MedicalHud` / `SquadHud` / `BeaconHud` 位于左侧场景面板；`RoomView` 通过 `extra` / `criticalExtra` 传入 `.room-extra-hud`；`PlaceablesHud` / `SpecialHud` / `ReconHud` 在无相关兵种/装备/状态时不渲染 |
| 可折叠/可收起 | 左侧场景面板整体、医疗/小队/信标各面板、右侧通讯（语音/标记/聊天，含逐项折叠与整体收起） | `hud-panels-toggle`、`hud-social-toggle`、`hud-chat-toggle` / `hud-marker-toggle` / `hud-voice-toggle`、`hud-medical-toggle` / `hud-squad-toggle` / `hud-beacon-toggle`（均保留 `aria-expanded` 与 `data-testid`） |
| 按键帮助 | 可折叠按键说明（统一 keycap 键帽），HUD 顶栏与设置弹窗「游戏设置」复用 | `KeyHelp.tsx`、`hud-help-toggle` → `hud-key-help` |
| 默认隐藏 | 调试/统计面板仍仅 `?debug=1` 或 F3 显式开启；HUD 不再显示“更新 100ms · 准星间距”等开发字段 | `BattleHud` 移除 `.hud-debug-meta`；`App.tsx` 保持 #157 场景态规则 |

### 渐进披露规则（`client/src/ui/hud-model.ts`）

- `medical`：`loadout.classId === 'medic'` 或医疗状态处于倒地/阵亡/拖拽/被拖拽/被救起/救援动作/医疗包持续治疗/存在治疗包。
- `squad` / `beacon`：仅在服务器下发对应权威状态时显示。
- `PlaceablesHud`：无 C4/地雷/工事/修复权限且无放置物/提示时返回 `null`。
- `SpecialHud`：无防暴盾/近战/抓钩/弹药包权限且无激活装备/拒绝提示时返回 `null`。
- `ReconHud`：非侦察兵/无无人机装备且无无人机活动/发现目标/拒绝提示时返回 `null`。
- 小窗口/短屏（宽 < 1200px 或高 < 680px）自动进入 `compact`：左侧场景面板与右侧通讯默认收起；倒地/阵亡与靠近/乘坐载具仍以关键面板显示。用户可通过顶栏“展开面板”和通讯“展开”重新打开。

## 2. 安全区锚点布局与 pointer-events

- 统一 HUD 根节点 `.battle-hud`（`position: fixed; inset: 0; z-index: 20; pointer-events: none`），不再使用 `createPortal`，与 `.game-topbar`（z-index 45）在同一 stacking 上下文。
- 容器/装饰层 `pointer-events: none`；交互控件显式 `pointer-events: auto`（`.hud-panel`、`.hud-social`、`.hud-collapse-btn`、顶栏、按键帮助、`.room-extra-hud > *`）。交互控件全部为真实 `<button>`，不依赖 DOM `.click()` 绕过。
- 安全区锚点（CSS 变量 `--hud-gutter` / `--hud-top-offset` / `--hud-side-w` / `--hud-right-w`）：
  - 顶部居中 `.hud-top`：票数/计时/状态 + 据点条 + 目标朝向；宽度 `min(640px, 100vw - 2*侧栏 - 56px)`，1280/1920 不与左右栏重叠。
  - 左侧 `.hud-side-left`：医疗/小队/信标 + `.room-extra-hud`（载具/工兵/放置物/装备/侦察），内部纵向滚动。
  - 右侧 `.hud-right`：击杀播报 + 通讯（语音/标记/聊天）纵向 flex，互相不重叠。
  - 底部居中 `.hud-bottom`：生命/护甲/存活、武器/弹药/兵种、击杀/死亡/得分/命中文本。
  - 中心 `.hud-center`：仅准星，140×140 中心安全区不允许任何常驻面板覆盖。
- 紧凑档（`@media (max-width: 1199px), (max-height: 679px)`）：左右栏改为底部上方抽屉，底边避让底部 HUD（`bottom: 116px`），限制最大高度并内部滚动；底部 HUD 收紧间距。
- 层级规则：HUD 20 / 载具等场景 22 / 结算 30 / debug 35 / NetPanel 36 / 顶栏 45 / 按键帮助 46 / 游戏菜单 80 / 设置弹窗 110。

## 3. 战术深色设计系统

- `client/src/ui/app.css` 顶部定义 `:root` tokens：背景/面板/边框/文本/强调/敌我/警告/成功/危险、间距 `--bb-space-1..6`、字号 `--bb-font-xs..xl`、圆角 `--bb-radius-sm..lg`、系统字体栈 `--bb-font`（不引入在线字体或重依赖）、层级 `--bb-z-*`、透明面板 `--bb-panel` / `--bb-panel-strong`。
- 敌我/目标不只靠颜色：队伍形状（蓝圆 / 红菱形 / 中立方块）+ 文本标签（蓝方/红方/中立、击杀/爆头/命中）；据点进度带百分比文本；警告/锁定保留文字说明。
- 统一样式：`.keycap` 键帽、`.hud-collapse-btn`、`.hud-panel`、`.hud-section-head`、`.key-help`、`focus-visible` 统一强调色描边。
- 动画/闪烁克制：HUD 无持续闪烁动画；准星/方向箭头仅保留极短过渡（12ms 旋转/颜色），并通过 `@media (prefers-reduced-motion: reduce)` 全局关闭动画/过渡/平滑滚动。设置弹窗「游戏设置」文案去掉“后续版本/预留”占位字样，保留 #157 的插槽位置供 #153 接入可调 FOV/灵敏度/按键/减少动态，并展示统一按键说明。
- 文案清理：移除“征服模式（Conquest）”“Medic Kit”“Air Drone”“服务器权威/服务器校验”等开发者/未本地化术语，改为玩家可读中文；医疗面板等保留全部既有 `data-testid`。
- 可访问性：折叠按钮 `aria-expanded` / `aria-controls`；顶栏开关 `aria-pressed`；帮助/通讯面板 `aria-label`；世界标记快捷键改键（#153 约定）仍通过 `MarkerHud` 原功能保留。

## 4. 测试与证据

新增/更新：

- `client/src/ui/hud-model-disclosure.test.ts`：渐进披露规则、目标朝向角度/距离/空状态。
- `client/src/ui/BattleHud.test.tsx`：目标朝向、医疗渐进披露、通讯/聊天折叠、紧凑自动收起、无调试字段。
- `client/src/ui/SpecialHud.test.tsx`、`VehicleHud.test.tsx`：更新面向玩家文案断言。
- `client/e2e/ui-hud.spec.ts`：真实鼠标点击关键控件、三档视口（1024×600 / 1280×720 / 1920×1080）无溢出/重叠/中心遮挡断言、准星居中、渐进披露、折叠/展开、按键帮助视口内、调试默认隐藏。

截图证据（Chromium + SwiftShader，`https://localhost` 本地 Compose 栈，JPEG 量化压缩）：

| 视口 | 文件 | 观察 |
| --- | --- | --- |
| 1024×600（紧凑，默认折叠） | `docs/dev/ui-hud/hud-1024x600.jpg` | 核心常驻居中；场景/通讯收起为按钮；无溢出/重叠；中心准星无遮挡 |
| 1024×600（手动展开面板） | `docs/dev/ui-hud/hud-1024x600-panels-open.jpg` | 真实点击「展开面板」后左侧小队/信标抽屉可见且不挡底部 HUD/准星；可收起 |
| 1280×720 | `docs/dev/ui-hud/hud-1280x720.jpg` | 左场景面板（小队/信标/兵种装备）、右通讯（语音/标记/聊天）、顶部票数/据点/目标朝向、底部配装 HUD 完整且互不重叠 |
| 1920×1080 | `docs/dev/ui-hud/hud-1920x1080.jpg` | 宽屏完整布局，锚点/安全区与 1280 一致 |

改造前对照见 `origin/research/client-experience-audit` 的 `docs/dev/research/client-audit-assets/first-person-hud-1024x600.png`（中心 `.hud-match-panel` 溢出、`.hud-social` 盖住 debug 面板、左侧面板与据点栏水平重叠）与 `first-person-hud-1440.png`。

已运行验证：

- `cd client && npm run typecheck`：通过
- `cd client && npm test -- run`：90 files / 498 tests 通过
- `cd client && npm run build`：通过
- `cd server && go test ./... && go build ./...`：通过
- `client/e2e/ui-hud.spec.ts`：2 passed（Chromium 1280×720 等三视口；真实鼠标点击；本地栈）
- `client/e2e/ui-lobby.spec.ts`：2 passed（#157 回归；已重新用本分支构建的 caddy 验证）
- 本地验证方式：重新构建 `caddy` 镜像并重建/更新 `battlebit-caddy-1` 静态资源（未 down 整个共享栈，未读取/输出 `.env` 或 `/tmp/opencode/bbplay.conf` 密钥）。

## 5. 未验证项 / 环境限制

- 本机无独立 GPU，WebGL 为 Chromium + SwiftShader 软件渲染；帧率与硬件观感需真机复测。
- 依赖特定服务端房间配置的既有 E2E（`medical` / `squad` / `social` / `beacon` / `vehicles` / `apc` / `helicopter` / `placeables` / `special` / `recon` / `m4` / `playable` / `loadout` / `servers`）本次未在共享栈逐项重跑：本地栈预设为 `conquest-256` / `saltline-2km`，与部分用例预期的 `training-400m` 调试房 / 多客户端配置不一致；已保留全部旧 `data-testid` 与桌面默认展开行为以降低回归风险，需在对应房间配置下由 #159 验收票补跑。
- 真实多人对战中的击杀播报滚动、倒地救援全流程、载具/无人机面板真实战斗场景只做了单测与布局/点击验证，未做多客户端实机试玩。
- 未做真实屏幕阅读器/键盘全导航/触屏与手柄验收；`prefers-reduced-motion` 仅在 CSS 层验证，未接入 #153 设置持久化（设置弹窗仍保留插槽）。
- 未修改协议、服务端 Bot/输入、渲染场景/模型/音频资产或地图 #139；未合并/关闭 #158/#139。
