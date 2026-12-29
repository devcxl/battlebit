# Golden HUD Polish：默认 HUD 收敛、面板收起与遮挡文案清理（#207）

关联 wayfinder 地图 #195、任务票 #207，基于 main `dbc6f85`（含 Golden UI #197、Golden Gameplay #198、Golden Scene #200）；随后已 rebase 到 `df404f3`（含 #206/#208 Golden Character 新角色模型/VAT 帧），并基于最新 main 重新构建/重跑全部验证、重拍截图。改动仅限 `client/src/ui/**`、`client/src/render/world-markers.ts`、对应单测与 E2E 断言、`docs/dev/golden-hud-polish*`；未改服务端、协议、渲染场景/模型/音频/第一人称、地图与碰撞。

## 1. 实现摘要

- **默认极简 HUD**：进入对局（所有视口）左侧场景面板与右侧通讯/语音/标记/聊天默认全部收起；保留左侧边缘「面板」竖排小按钮（`hud-panels-edge-toggle`）、顶栏「面板」（`hud-panels-toggle`）、右下「通讯 展开」（`hud-social-toggle`）与既有 `data-testid`；展开后功能完整、可再次收起。倒地/阵亡自动显示医疗面板，靠近/乘坐载具与工兵（工程兵/RPG/维修工具）仍按状态自动显示关键面板。
- **核心信息精简**：准星/命中/受击反馈、生命/护甲、武器/弹药、顶部紧凑票数/计时/据点条、目标方向距离、击杀播报与不在中心的公告保留。击杀播报最多显示最近 5 条（新→旧），限宽/限高/单行省略并按新旧淡出；重要公告 4.2 秒自动消失，移到顶部 HUD 下方，单行限量宽，不覆盖中心 140×140 安全区。
- **遮挡修复（占点截图巨型蓝色横幅）**：根因是世界空间队友名牌 Sprite 固定世界尺寸（2.5×0.62m），贴脸（约 1–2m）时会铺满屏幕。`world-markers.ts` 改为按距离缩放到近似恒定屏幕尺寸（上限 1.6×，最近 14m 参考），近距离淡出/隐藏（<1.5m 不可见），阵亡实体名牌隐藏；保持控制点/信标/标记可见，不挡中心视野。
- **新手卡紧凑化**：移到左下角（避开中心与底部 HUD），宽度收敛至 320px/紧凑 290px；新增「收起/展开」按钮（`onboarding-collapse`，保留 `data-collapsed` 与 `aria-expanded`），跳过/完成逻辑不变、完成自动消失。
- **顶栏与文案清理**：去掉“已加入服务器 room-10”，改为短房间标签「房间 room-N」；鼠标提示改为「点击画面锁定视角 · 按 Esc 菜单」/「按 Esc 释放鼠标」；训练场标签精简为「训练场」；模式说明去掉“空房 Bot 补位”（改为「训练场」「征服 2km」「占点削票」），状态行简化为「对局进行中 · 蓝队 · 征服 2km」。
- **大厅文案**：服务器空状态改为「还没有房间。点上方「快速加入」即可开始一局。」；地图/模式显示中文名（黄金前线/盐线 2km/训练场 400m、金路径/征服/征服 256）；Bot 计数改为「AI 补位 N」；训练场说明与开始卡片提示精简。
- **视觉**：保留 Golden UI tokens/切角/半透明描边；左缘边按钮、紧凑新手卡、公告条与播报收敛样式追加在 `app.css` 末尾，保留减少动态禁用。
- **测试适配**：更新 `ui-hud`/`ui-lobby`/`onboarding`/`servers`/`m4`/`social`/`ui-acceptance`/`onboarding-acceptance` 中对默认展开与旧文案的断言；新增单测覆盖播报条数上限+公告自动消失、新手卡收起/展开、世界标记近距离缩放/隐藏/阵亡隐藏、默认收起 HUD。

## 2. 截图与证据（`docs/dev/golden-hud-polish/`）

环境：本分支独立 Compose 栈 `battlebit-h207`（端口 HTTP 18081 / HTTPS 18444 / WT UDP 14434，独立 MySQL 卷，未触碰共享 `battlebit` 栈与共享 env 密钥；已 `down -v` 清理）。Chromium headless + ANGLE SwiftShader 软件渲染，页面/控制台/请求错误 0、失败请求 0（见 `hud-polish-evidence.json` 与 `golden-path/golden-browser-evidence.json`）。

### 2.1 HUD 三档视口与交互（`GAME_ROOM_PRESET=golden`）

| 文件 | 内容 |
| --- | --- |
| `01-lobby-auth-1280x720.jpg` | 未登录大厅 |
| `02-lobby-1280x720.jpg` / `02-lobby-1024x600.jpg` / `02-lobby-1920x1080.jpg` | 登录后大厅（空状态文案、精简训练场提示、配装） |
| `03-onboarding-card-1280x720.jpg` | 进入对局 + 左下紧凑新手卡（可收起/跳过） |
| `04-hud-1280x720.jpg` | 跳过引导后的极简 HUD（左右面板收起，边缘入口可见，播报 ≤5 条） |
| `05-panels-open-1280x720.jpg` | 真实鼠标点击左缘「面板」展开左侧小队/信标/兵种装备 |
| `06-social-open-1280x720.jpg` | 真实鼠标点击「通讯 展开」打开语音/标记/聊天 |
| `hud-1024x600.jpg` / `hud-1280x720.jpg` / `hud-1920x1080.jpg` | 三档视口默认 HUD（无溢出/无重叠/准星区无遮挡） |
| `panels-open-1024x600.jpg` / `panels-open-1920x1080.jpg` | 三档视口展开面板后仍无重叠/无遮挡 |
| `hud-polish-evidence.json` | 三档视口矩形/重叠/溢出/中心安全区/播报条数/顶栏文本、收起高度与错误记录 |

### 2.2 金路径 E2E 证据（`golden-path/`，`GAME_ROOM_PRESET=golden`）

`golden-gameplay.spec.ts` 真实走完登录→快速加入（golden-frontline / golden，2 分钟紧凑房）→出生第一人称→接触战→真实键鼠→击杀→占 A→死亡/重生→票尽结算，0 错误；最新构建重拍 `01-lobby.jpg`、`02-spawn-first-person.jpg`、`03-contact-engagement.jpg`、`04-kill-feedback.jpg`、`05-capture-point.jpg`、`06-death-respawn-panel.jpg`、`06b-respawn-ready.jpg`、`07-respawned.jpg`、`08-match-settlement.jpg` 与 `golden-browser-evidence.json`。占点截图已不再出现巨型蓝色文字横幅：公告位于目标条下方，存活队友名牌尺寸收敛、阵亡名牌隐藏；场景/枪/角色沿用最新 main（并行金路径视觉/角色票未合并，不包含其未落地改动）。

## 3. 验证记录

在 `feat/golden-hud-polish`（基于 main `dbc6f85`）上执行：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | 122 files / 690 tests 通过（含 main #206 新增角色测试） |
| `npm run build` | 通过（39 sidecars 4004.4 KiB） |
| `cd server && go test ./... && go build ./...` | 全部通过 / 构建通过 |
| rebase 后独立栈 golden：`E2E_BASE_URL=https://localhost:18446 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium playwright test e2e/golden-gameplay.spec.ts` | 通过（3.8m；需先重置游戏服务以创建全新 2 分钟房，否则会加入遗留房间导致票数断言不满足；已重拍最新 main 角色/场景 + 本分支 HUD 截图） |
| rebase 后独立栈 conquest-256：`playwright test e2e/ui-hud.spec.ts e2e/ui-lobby.spec.ts e2e/feel-a.spec.ts e2e/feel-b.spec.ts` | **7 passed**（3.5m，一次跑全绿） |
| rebase 后独立栈 conquest-256：`playwright test e2e/onboarding.spec.ts` | 1 passed（1.4m：训练场入口/三步任务卡/目标引导/占点完成/持久化/离开） |
| 自定义真实鼠标/三档视口脚本（`hud-polish-evidence.json`，rebase 后重跑） | 三档视口 overlaps/overflow/centerHits 均为 `[]`；边缘「面板」/「通讯」按钮真实点击展开/收起；新手卡收起高度 29px；播报 5 条封顶；errors=0、failedRequests=0 |

## 4. 未验证项 / 限制

- 本机无独立 GPU，全部浏览器验证为 headless Chromium + SwiftShader 软件渲染；截图右上角的“帧率偏低，已自动调整渲染分辨率/降档”是本机软件渲染自动降档提示，未在真机 GPU 复核帧率与观感。
- 金路径截图在 `GAME_ROOM_PRESET=golden` 独立栈拍摄；`ui-hud`/`ui-lobby`/`onboarding`/`feel-a`/`feel-b` 在同一个独立栈重建 `game` 服务为 `conquest-256` 后执行（避免 golden 2 分钟紧凑战斗在用例期间击倒玩家，与 #200 做法一致），都未触碰共享栈/共享 env。
- 未在本次逐项重跑 `social`/`m4`/`servers`/`ui-acceptance`/`onboarding-acceptance` 等旧套件（已同步更新其默认收起/文案断言；依赖特定房间配置，建议后续验收补跑）。
- 真实多人对战中大规模名牌叠加、倒地救援全流程、载具/工兵面板真实战斗只做了单测与布局/自动显示逻辑验证；未做真实屏幕阅读器/手柄/触屏验收。
- 未修改服务端、协议、渲染场景/模型/音频/第一人称、地图/碰撞；未合并/关闭 #207 或地图 #195。
