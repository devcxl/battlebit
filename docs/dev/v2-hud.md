# V2 HUD：极简现代 HUD/大厅/名牌与指针锁定引导（#216）

关联 wayfinder 地图 #195、任务票 #216，基于 main `f45258f`（已 rebase 最新 main）。改动限于 `client/src/ui/**`、`client/src/render/world-markers.ts`（世界空间名牌/标记渲染，用于修复巨型文字板）、对应单测/E2E 断言与 `docs/dev/v2-hud*`；未改服务端、协议、场景/角色/音频、第一人称枪模型与地图碰撞，未合并/关闭 issue 或地图。

## 1. 实现摘要

### 1.1 游戏内 HUD（去调试面板/信息条集合观感）

- **核心常驻精简**：顶部中央只保留极简票数/计时胶囊 + 小号据点字母条（细进度线、目标高亮）；目标方向合并为单行小箭头 + 距离/进度/下一步 + 循环切换小按钮；左下为生命/护甲细条 + 数字（无标签/底框），右下为大字号弹药 + 小武器名 + 小兵种/绷带信息（`房间队长`、`就绪` 等冗余文字不再可见）；命中/击杀反馈保留中心克制的斜刻度，不再显示遮挡中心的文字标签；受击红弧/暗角、换弹进度线保留。
- **移除常驻按钮条/侧边 tab**：移除顶栏按钮条、左侧「面板」竖排 tab、右下「通讯 展开」条。菜单/设置/HUD 开关/面板/按键帮助收进右上角 5 个低存在感 tiny 图标（保留全部 `data-testid` 与真实鼠标可达）；面板/通讯展开后仍为可用抽屉，通讯收起为右上小图标。`房间 room-N` 改为无障碍文本，训练场仅保留左上小徽标。
- **击杀播报/公告**：右上最多 3 条小号渐隐播报（新→旧逐级降低不透明度，去框、加投影保证亮天空可读）；「等待救援」尾缀不再显示；重要公告 4.2 秒自动消失并收敛为顶部单行。
- **世界名牌/标记**：`world-markers.ts` 改为小型队伍点/菱形 + 细血条（名牌不再绘制文字与大底板，基准尺寸 2.5×0.62 → 0.5×0.16），控制点改为小圆形字母徽章 + 细进度线，信标/标记/小队标记同步缩小；保留按距离收敛、近距隐藏与阵亡隐藏，彻底消除 `after-high-a-point.jpg` 中的巨型「敌人 #10 / 红队 · HP 100」文字板。
- **新手引导**：改为底部居中的单行/紧凑提示条（位于底部 HUD 上方，不遮中心、可收起、可跳过即隐藏），步骤/进度/跳过与完成逻辑、data-testid 全部保留。
- **状态面板**：医疗/倒地/载具/工兵等仍按状态自动显示或从角落图标/快捷键展开；阵亡重生面板修复为真正视口底部固定（修复 `hud-top` transform 导致 fixed 子元素被当作容器定位、按钮跑出视口的问题），可正常点击出生点。

### 1.2 大厅（极简现代、高留白）

- 首屏突出大号「快速加入」按钮 + 「训练场」按钮与地图/模式标签（黄金前线·快速 / 盐线 2km·征服 256 / 训练场 400m），去掉大段说明与半屏黑色面板。
- 当前配装收敛为一行摘要（兵种 · 主武器 · 护甲 · 装备），点击「配装」打开弹窗展示完整 47 把武器/附件选择（`LoadoutPanel` 不再平铺在大厅首屏）；弹窗内「完成」关闭并刷新摘要。
- 服务器列表只保留房名/地图/人数/加入（状态、AI 补位等改为无障碍文本，满员/排队通过按钮文案体现），刷新为右上小图标。
- 设置/战绩/新手引导收进右上角小图标；账号与绑定仍在设置弹窗内；API/世界状态收为顶部两枚微弱状态点。

### 1.3 指针锁定引导（手感相关）

- 未锁定鼠标时在画面中央显示明显的轻量提示卡「点击画面开始瞄准 / 锁定鼠标 · 按 Esc 释放」；提示层 `pointer-events: none`，点击直接落到画布，由既有真实鼠标输入路径请求 Pointer Lock，锁定后提示立即消失（保持“第一下点击即可锁定并正常开火”，不吞真实交互/测试输入）。
- 按 Esc/切窗释放 Pointer Lock 后提示重新出现；菜单打开或展开左侧面板/帮助时隐藏，避免与弹窗/刀具面板重叠。
- 修复了玩家真实试玩中“不知道点画面导致无法转视角”的可发现性问题；未改动输入/相机/武器逻辑。

## 2. 截图与证据（`docs/dev/v2-hud/`）

环境：独立 Compose 栈 `bb-v2-hud`（端口 HTTP 18116 / HTTPS 18466 / WT UDP 14466，独立 MySQL 卷；env 由 `/tmp/opencode/bb-v2-hud.conf` 临时生成、权限 600、未提交未输出密钥；测试完成后已 `docker compose down -v` 清理），未触碰共享 `battlebit` 栈。浏览器 `/usr/bin/chromium` headless + ANGLE SwiftShader 软件渲染。

### 2.1 大厅/HUD/交互（三档视口）

| 文件 | 内容 |
| --- | --- |
| `lobby-1440x900.jpg` / `lobby-1280x720.jpg` / `lobby-1024x600.jpg` | 登录后极简大厅（快速加入/模式/配装摘要/房间列表/右上图标） |
| `lobby-loadout-modal-1280x720.jpg` | 点击「配装」打开完整配装弹窗（47 把武器在弹窗内） |
| `hud-spawn-1440x900.jpg` / `hud-spawn-1280x720.jpg` / `hud-spawn-1024x600.jpg` | 锁定鼠标后的极简 HUD 第一人称出生（无遮挡、无溢出） |
| `spawn-pointer-prompt-1280x720.jpg` / `spawn-pointer-prompt-after-release-1280x720.jpg` | 未锁定鼠标居中轻量提示（首次与 Esc 释放后重现） |
| `spawn-onboarding-prompt-1280x720.jpg` | 进入对局时新手引导底部单行条 + 指针提示 |
| `hud-ads-1280x720.jpg` / `hud-fire-1280x720.jpg` | ADS 与开火状态 |
| `hud-damage-1280x720.jpg` / `hud-kill-feedback-1280x720.jpg` | 受击红弧/暗角 与 击杀反馈刻度 |
| `panels-open-1280x720.jpg` / `social-open-1280x720.jpg` / `help-open-1280x720.jpg` | 角落图标展开左侧面板 / 通讯 / 按键帮助（conquest-256 栈补拍，避免金路径近距离 Bot 干扰） |
| `game-menu-1280x720.jpg` / `settings-1280x720.jpg` | Esc 游戏菜单与设置弹窗 |
| `hud-v2-evidence.json` | 三档视口矩形/重叠/溢出/中心安全区/准星偏移、指针锁定前后状态、页面/控制台/失败请求错误记录（errors/failedRequests 均为空） |
| `onboarding/onboarding-*.jpg` | `onboarding.spec.ts` 真实走训练场三步引导、占点完成与持久化重拍截图 |

### 2.2 金路径真实浏览器证据（`docs/dev/v2-hud/golden-path/`，`GAME_ROOM_PRESET=golden`）

`golden-gameplay.spec.ts` 真实走完 登录→快速加入（golden-frontline/2 分钟房）→出生第一人称→真实键鼠移动/开火→接触战→击杀→占点→死亡/重生→票尽结算，0 错误；最新重拍 `01-lobby.jpg`、`02-spawn-first-person.jpg`、`03-contact-engagement.jpg`、`04-kill-feedback.jpg`、`05-capture-point.jpg`、`06b-respawn-ready.jpg`、`07-respawned.jpg`、`08-match-settlement.jpg` 与 `golden-browser-evidence.json`。世界内敌人/队友已缩为小队伍点 + 细血条，控制点缩为小徽章，`05-capture-point` 不再出现巨型文字板；击杀播报最多 3 条且不堆叠。

## 3. 验证记录

在 `feat/v2-hud`（基于 main `5d52905`）上执行：

| 命令/场景 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | 123 files / 701 tests 通过 |
| `npm run build` | 通过（39 sidecars 4063.2 KiB） |
| `npm run perf:budget` | 通过（dist 15720787 B / budget 15728640 B；同时清理被 V2 覆盖的旧 CSS 规则） |
| `cd server && go test ./... && go build ./...` | 全部通过 / 构建通过 |
| 独立栈 conquest-256：`playwright test --workers=1 e2e/ui-lobby.spec.ts e2e/ui-hud.spec.ts e2e/feel-a.spec.ts e2e/feel-b.spec.ts e2e/onboarding.spec.ts` | **8 passed**（6.8m；需 `--workers=1`，多 worker 并行会因本机 SwiftShader 争抢导致超时误报） |
| 独立栈 golden：`E2E_GOLDEN_DIR=.../golden-path playwright test --workers=1 e2e/golden-gameplay.spec.ts` | **1 passed**（3.9m；需先重置 game 创建全新 2 分钟房） |
| 自定义真实鼠标/三档视口脚本（`hud-v2-evidence.json`） | 1440×900 / 1280×720 / 1024×600 下 overlaps/overflow/centerHits 均为 `[]`，crossCenter `{dx:0,dy:0}`；点击画布前 locked=false + 提示可见，点击后 locked=true + 提示消失，Esc 释放后 locked=false + 提示重现；页面/控制台/失败请求错误为 0 |

## 4. 未验证项 / 限制

- 本机无独立 GPU，全部浏览器验证为 headless Chromium + SwiftShader 软件渲染；未在真机 GPU/真实用户桌面复核帧率与主观手感（指针锁定命中/转视角已通过真实鼠标点击自动化验证）。
- `golden` 紧促房第一人称截图受 Bot 压力影响，`panels-open`/`social-open`/`help-open` 与配装弹窗等交互截图在同一个独立栈重建为 `conquest-256` 后补拍；金路径对战/占点截图来自 `golden` 栈。
- 升级后的大厅模式标签中「盐线 2km · 征服 256」目前为当前房间池说明，实际从房间列表选择对应房间（协议未新增按地图创建房间的能力）；未改服务端/协议。
- 未逐项重跑 `social`/`m4`/`servers`/`ui-acceptance`/`onboarding-acceptance`/`loadout` 等旧 E2E（已同步更新其中默认大厅配装弹窗/指针提示断言）；建议后续验收补跑。
- 真机双人/满员大规模世界名牌叠加、真实屏幕阅读器/手柄/触屏未验证。
