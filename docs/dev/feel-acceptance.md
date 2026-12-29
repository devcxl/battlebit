# 手感验收 — TTK/射速/ADS/输入/预测与试玩证据（#155）

- 日期：2026-12-29
- 验收基线：最新 `main`（`26fc5a5`，含 #153 手感 A PR #180、#154 手感 B PR #182、#151 视觉 B PR #177、#150 视觉 A、#157/#158/#162 UI、#164/#165 性能、#168/#169/#184 音频）
- 关联：地图 #139、决议 #143、实施 #153/#154、视觉验收 #152、性能验收 #166
- 独立环境：Compose project `bb-t155`，`/tmp/opencode/bb155.env`（仅存 `/tmp`，未输出/入库密钥；HTTP 18095 / HTTPS 18455 / WT UDP 14445；未触碰共享栈 `battlebit` 与其他 worktree 栈），验收结束后已 `down -v` 清理
- 浏览器/机器：`/usr/bin/chromium` headless + ANGLE SwiftShader 软件 WebGL；AMD Ryzen 7 5700X / 32GB / 本机无独立 GPU；本机回环网络
- 证据目录：`docs/dev/feel-acceptance/`（10 张 1280×720 JPEG、`browser-acceptance.json`、`quantitative.json`、`e2e-summary.json`，约 0.8 MB）
- 复现脚本：`client/scripts/feel-acceptance.mjs`（真实浏览器验收）、`client/scripts/feel-acceptance-metrics.mjs`（量化指标）

## 1. 结论

**验收通过（范围：本机回环 + headless Chromium/SwiftShader + 独立 Compose 栈；真机 GPU、高刷新显示器主观手感、桌面真实 OS 指针锁行为未验证）。**

- 真实浏览器走通登录 → 快速加入（`net-connect`）→ 第一人称 `saltline-2km`：真实鼠标开火、ADS、真实键盘快速点按换弹 `R`（重绑定 `T` 后生效）、`Q` 切枪、`Digit1/2` 切槽；页面/控制台错误、失败请求、HTTP ≥400 均为 **0**。
- 设置中心 FOV/灵敏度/ADS 倍率/Y 轴反转/减少动态/震屏强度/hitStopScale 修改、刷新持久化与游戏内真实生效全部通过；按键重绑定（`R→T`、冲突提示+交换、PTT 同步、恢复默认）全部通过；聊天/菜单/设置焦点隔离通过。
- 量化指标全部通过：47 把武器 × 30/60/144 FPS 10 秒开火弹数 = `fireRate*10 ± 1`（最大偏差 1）；TTK 表 282 行 0 越界；后坐停火复位/下段复现；ADS 灵敏度比 `tan(ads/2)/tan(hip/2)` 公式与浏览器实测一致；延迟+丢包预测和解稳定；受击方向/击杀/爆炸反馈、闪白 ≤3 次/秒、重叠取最长、减少动态缩放符合决议 #143。
- 回归：typecheck/661 单测/build、`perf:budget` 5/5、`perf:render:check` ok、Go 全量测试+构建（含协议 golden）、视觉验收脚本（2km 9 机位/256 实体/400m，21 张 0 错误）、feel-a/feel-b/ui-hud/ui-lobby E2E 7 passed、旧 400m `playable` 1 passed、`vehicles` 1 passed。`onboarding` 在宿主机高负载（load avg ~21–24）下网络/软件渲染慢速触发既有的“训练场 Bot 击杀玩家未重生”超时，已在两份证据记录并如实列为未通过项（非本分支改动引入，详见 §5）。
- 本票未修改生产代码；仅新增验收脚本、验收证据文档，并在 `weapon-feel.test.ts` 增加 47 把武器全量射速断言。未发现阻塞问题。

## 2. 真实浏览器试玩与证据

命令：

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium \
  node client/scripts/feel-acceptance.mjs --base https://localhost:18455 \
  --out-dir docs/dev/feel-acceptance
# ok=true shots=10 errors=0
```

证据状态以 `docs/dev/feel-acceptance/browser-acceptance.json` 为准；截图人工检查结果如下：

| 截图（`docs/dev/feel-acceptance/`） | 状态/检查 | 观察 |
| --- | --- | --- |
| `01-hip.jpg` | 快速加入后第一人称 hip：M4A1、30/120、相机 FOV=105、reducedMotion=true、shakeIntensity=0.4、HUD 安全区无重叠/溢出、准星居中 | 武器居右下，准星中心无遮挡；HUD 分组可读 |
| `02-fire-hip.jpg` | 真实按住左键：`totalShots` 增加、`shotIndex=3`、`aimOffsetPitch=0.03885`、`spreadRad=0.02208`、准星 gap 17→22、弹药 30→28（本次采样段消耗 2 发，另一次 canvas 点击 1 发） | 准星扩散可见；枪口/手部正常，无遮挡 |
| `03-ads.jpg` | 真实右键：`adsBlend=1`、相机水平 FOV 80.43°（目标约 80.26°）、HUD gap 17→7、相机 FOV 平滑收敛 | 武器/瞄具居中下方，屏幕中心准星留空可读 |
| `04-reload.jpg` | 重绑定 `R→T` 后：旧键 `R` 不触发换弹，`T` 触发服务器换弹（`reloading=true`、HUD「换弹中」、`reloadProgress≈0.24`、`reloadBlend>0.05`） | 枪身下沉/侧翻，弹药 10/120 与「换弹中」可读 |
| `05-switch.jpg` | 真实 `Q`：M4A1(110)→M9(142)，HUD 显示 M9，`switchCount` 增加；真实 `Digit1`→M4A1、`Digit2`→M9、`Digit1`→M4A1 均成功 | 手枪双手握持模型正确，切换链路无回归 |
| `06-damage-direction.jpg` | `triggerCombatFeedback('damage',{angleDeg:90})`：`hud-damage-arc data-angle=90`、红弧+边缘暗角可见、`pointer-events:none`、中心 140×140 无面板覆盖 | 红弧在准星外圈（132px），不遮中心；暗角仅屏幕边缘 |
| `07-kill-hitstop.jpg` | 受击红弧过期后触发爆头击杀：`hitStopRemaining=0.01s`（=0.08×hitStopScale 0.5×reducedMotion 0.25）、`timeScale=0`，结束后恢复 1 | 无残留红弧；静帧无法体现瞬时 hit-stop，状态 JSON 为准 |
| `08-explosion.jpg` | 近爆炸（2m）：`hitStopRemaining=0.0175s`（=0.14×0.5×0.25）；相机 shake 非零（x=-0.00246, pitch=0.00503 等，`shakeIntensity=0.4`、`reducedMotion=true`） | 截图时临时将抖动 `decayRate` 调至 0.2/s 以对抗 SwiftShader 慢帧（采样后立刻还原 9/s，默认值由单测覆盖） |
| `09-settings-panel.jpg` | 真实操作滑块/复选：FOV 105、灵敏度 1.5、ADS 0.8、Y 轴反转、减少动态、震屏 0.4、命中停顿 0.5；刷新后全部回显；`html[data-reduced-motion=true]` | 设置面板布局完整、文案可读 |
| `09b-settings-bindings.jpg` | 冲突交换后 `切换武器=W`、`前进=Q`；`换弹=T`；PTT `空间=M`、`小队=U`；恢复默认按键后 `R/Q/W/V/B` 并同步回 `battlebit.voice.settings.v1` | 键帽与提示清晰 |

### 2.1 设置持久化与真实生效

- localStorage `battlebit.game.settings.v1`：修改后 `fov=105, sensitivity=1.5, adsSensitivity=0.8, invertY=true, reducedMotion=true, shakeIntensity=0.4, hitStopScale=0.5`；`page.reload()` 后设置面板回显一致，`data-reduced-motion="true"` 保留。
- 游戏内生效：相机调试 `fovSetting=105 / targetHorizontalFov=105 / horizontalFov=105`、`reducedMotion=true`、`shakeIntensity=0.4`；`hitStopScale=0.5` 与 `reducedMotion` 共同将爆头击杀 hit-stop 缩放到 0.01s、近爆炸缩放到 0.0175s；爆炸反馈相机 shake 非零且按 `0.4 × 0.25` 缩放。
- 按键重绑定实际生效：`reload` 改为 `T` 后，真实按 `R` 不触发换弹，真实按 `T` 触发服务器换弹并驱动动画；冲突 `W` 交换后 `switchWeapon=W / moveForward=Q`；PTT 改键同步写入 `battlebit.voice.settings.v1`（`pttSpatialKey=KeyM / pttSquadKey=KeyU`）；恢复默认同时恢复游戏与语音 PTT 存储。
- 焦点隔离（真实输入）：
  - 游戏菜单打开：`inputBlocked=true`，按住 `W`+点按 `R/Q` 后位置变化 0、弹药变化 0、武器不变、未触发换弹；关闭后 `inputBlocked=false`。
  - 设置弹窗打开：`inputBlocked=true`，同样 0 位移/0 弹药变化/无切枪换弹。
  - 聊天输入框聚焦输入 `rwq12`：输入框内容正确，游戏位置/弹药/武器/换弹均无变化。
- Esc 与指针锁：
  - 真实点击画布获取 Pointer Lock 成功（`realHeadlessLock=true`），`pointer-lock-hint` 显示「按 Esc 释放鼠标」且 `data-locked=true`；按住 `W` 时 `lastMoveZ=-1`；`document.exitPointerLock()` 后提示恢复「鼠标已释放 · 点击画面锁定视角（按 Esc 打开菜单）」，`lastMoveZ=0 / lastButtons=0`。
  - 另通过 `pointerlockchange` 模拟丢失：同样立即释放按住/按钮并更新提示（与单测 `game-client-input.test.ts` 一致）。
  - `Escape` 开关游戏菜单正常（打开→关闭）；真实桌面浏览器中 OS Esc 与菜单联动仍待真机确认。

### 2.2 FOV / ADS 灵敏度比例（真实鼠标实测）

设置 FOV 105、灵敏度 1.5、ADS 倍率 0.8、1280×720（16:9）、真实鼠标事件：

| 项 | 实测 | 期望/公式 | 结果 |
| --- | ---: | ---: | --- |
| hip 200px 水平 | Δyaw = -0.66 rad → `0.0033 rad/px` | `0.0022 × 1.5 = 0.0033` | 误差 0% ✅ |
| ADS 200px 水平 | Δyaw = +0.34155 rad → `0.00170777 rad/px` | `0.0033 × ratio(105°) × 0.8` | 误差 0% ✅ |
| ADS 比例（105°） | 实测/hip = `0.51751` | `ratio=tan(ads/2)/tan(105/2)=0.646884`，×0.8=`0.517507` | 一致 ✅ |
| ADS 相机水平 FOV | 80.43°（过渡中） | 目标 80.264°（105° 垂直×0.7 再换算） | 收敛 ✅ |
| 准星 gap | hip 17 → ADS 7 | ADS 收窄 | ✅ |
| Y 轴反转（invertY=true） | dy=80 → Δpitch = +0.264 | `80 × 0.0033 = 0.264` | ✅ |

### 2.3 HUD 遮挡与可读性

- hip / 受击 / 结算前最终三态：`centerHits=[]`（中心 140×140 安全区无面板）、`overlaps=[]`、`overflow=[]`、`scrollWidth=1280/scrollHeight=720`、准星中心偏移 `{dx:0, dy:0}`。
- `hud-damage-arc` / `hud-damage-vignette` / `hud-crosshair` 计算样式均为 `pointer-events: none`；红弧为 132px 外圈且 `clip-path` 仅上半弧，中心 2px 点与四条准星线保持可见。
- 截图人工检查：HUD 文本对比度与分组可读；SwiftShader 下出现的「帧率偏低，已自动调整渲染分辨率至 …%」提示位于底部 HUD 上方居中，不遮准星/武器/瞄准区（真机 GPU 正常不触发）。
- 受击/击杀/爆炸为瞬时表现，静帧截图仅作可读性证据；精确时长/节流/重叠以 `browser-acceptance.json` 与单测为准。

### 2.4 载具/炮塔相机

- 真实浏览器载具流程：切到 `debug-400m / 32 人` 配置运行 `client/e2e/vehicles.spec.ts` 通过（1.5m：真实进入卡车→行驶→HUD 切座→`Q` 循环座位→退出 + 无头乘客同步）。
- 相机平滑/进出硬切由 `client/src/render/camera-feel.test.ts` 覆盖并随全量单测通过：载具 `mode='vehicle'` 位置/偏航/俯仰/横滚统一 `1-exp(-18·dt)`；30fps 与 144fps 0.5s 进度一致；`reset('vehicle-enter'|'vehicle-exit'|'vehicle-seat'|'respawn'|'death')` 硬切立即贴合；`WorldRenderer` 在 `riding`/座位变化/死亡重生时调用对应 reset。本票未在真实多人载具里逐帧采集炮塔/机枪连续瞄准相机观感（限制见 §6）。

## 3. 量化与自动化验收

`docs/dev/feel-acceptance/quantitative.json`（脚本 `client/scripts/feel-acceptance-metrics.mjs`，`ok=true`）：

| 验收项 | 结果 | 来源/证据 |
| --- | --- | --- |
| 30/60/144 FPS 10s 开火弹数 | 47/47 武器全部 `|shots - fireRate*10| ≤ 1`，最大偏差 1；例：M4A1 11.67→117/117/117，AK15 10.83→109/109/109，FAMAS 15→151/150/151，M200 0.75→8/8/8 | `quantitative.json.fireCadence`；`weapon-feel.test.ts` 全 47 武器断言 |
| 移动/视角帧率一致 | 同一按住移动输入 30/60/144 FPS 位置一致（`toBeCloseTo` 9 位）；同一鼠标位移视角完全一致；快速点按 R 在三档 FPS 均只触发 1 tick | `client/src/input/fps-consistency.test.ts` |
| 延迟/丢包预测和解 | 固定 6 tick 延迟 + 约 8% 周期丢包 300 tick 冲刺：显示位置有限、不穿墙、客户端/权威 z 误差 <1m、`lastCorrection<1`、pending<30 | `fps-consistency.test.ts`（`stays stable under simulated latency/packet loss...`） |
| TTK 表 | 47 武器 × 6 距离带 = 282 行，全部有限；分类 50m 身体 TTK 全落设计带（AR 0.20–0.277s、SMG 0.273–0.429s、DMR 0.214–0.400s、Sniper 1.111–1.333s、Pistol 0.286–0.750s）；与 `docs/dev/feel-b-ttk.md` 逐字一致（`diff` 无差异） | `quantitative.json.ttk`；`ttk.test.ts`；`client/scripts/ttk-report.mjs` |
| 后坐可恢复/复位 | M4A1 连发 `shotIndex=6, aimOffsetPitch=0.0861, yaw=0.0042, spreadRad=0.0312, bloom=0.0192`；停火 4s 后 `shotIndex=0, pitch/yaw=0, spreadRad=0.012, bloom=0`；下一段首发 `yaw=0, pitch=recoil.pitch×0.85` | `quantitative.json.recoil`；`weapon-feel.test.ts`；浏览器 `fire.recoilRecovered=true` |
| ADS 灵敏度比 | 90° / 0.7 缩放：ADS FOV 67.364°，ratio=0.666468（等于 `tan(ads/2)/tan(hip/2)`）；105°：ADS FOV 80.264°，ratio=0.646884；叠加 0.8 倍率=0.517507 | `quantitative.json.ads` + §2.2 浏览器实测 |
| hit-stop | 默认击杀 0.06s、爆头 0.08s、倒地/阵亡 0.12s、近爆炸 0.14s；clamp 0.04–0.15；scale 0.5→0.03；reducedMotion ×0.25（0.06→0.015）；重叠取最长剩余（0.15−0.05=0.10 不被 0.04 缩短） | `quantitative.json.feedback.hitStop`；`feedback.test.ts` |
| 闪白 ≤3 次/秒 | 连续 4 次受击 `true,true,true,false`，`flashCountLastSecond=3`；重叠保持最长剩余 0.15s | `quantitative.json.feedback.flash`；`feedback.test.ts` |
| 受击方向 / 爆炸分级 / 震屏 | 红弧角度 90°/ttl 1.3s；近爆炸（2m）large hitStop + 强震；远爆炸（25m）medium 仅衰减震动；>45m 无反馈；震屏确定性衰减到 0；reducedMotion 震屏 ×0.25 | `quantitative.json.feedback.shake`；`feedback.test.ts`；浏览器 `feedback.ok` |
| 减少动态缩放 | 视觉后坐 ×0.25 但瞄准后坐不变；冲刺 FOV 关闭；落地下沉 ×0.25；武器动画 ×0.25；hit-stop/震屏 ×0.25 | `weapon-feel.test.ts`、`camera-feel.test.ts`、`feedback.test.ts`、`game-client-feel.test.ts` |
| 设置持久化/损坏回退/clamp | 默认值、范围 clamp、坏数据回退、冲突/交换/重置、PTT 同步、setBinding 全部通过 | `input/settings.test.ts`、`ui/GameSettingsPanel.test.tsx` |

## 4. 回归验证结果

```bash
npm run typecheck && npm test -- run && npm run build
# ✅ typecheck 通过；117 files / 661 tests 通过（本票新增 47 武器全量射速断言 1 条）；build+precompress 通过
npm run perf:budget
# ✅ 5/5 PASS：dist 11.43 MiB（≤15）、入口 gzip 402.4 KiB（≤1.5MiB）、入口+地图/模型 830.6 KiB、无原始 15MB json、最大非语音 JS 706.7 KiB
npm run perf:render:check
# ✅ ok=true reports=12 maxDraw=81/<400 maxTris=252786/<600000 hardwareVerified=0 softwareSkipped=12
cd server && go test ./... && go build ./...
# ✅ 28 个 Go 包通过（含 protocol golden），构建通过
node client/scripts/ttk-report.mjs | diff -q docs/dev/feel-b-ttk.md -
# ✅ TTK 表无变化
```

| 回归项 | 结果 |
| --- | --- |
| 视觉重构 A/B（同栈 `visual-acceptance.mjs`） | ✅ 21 张截图、0 console/page/请求错误；2km 9 机位与 256 实体近景正常、模型 `errors=[]`、对象 fallback 无；紧凑资源仅请求 `render.meta.json`/`terrain.bin.gz`/`models.baked.json.gz`，无 raw 15MB json/WAV；首屏可交互 826.5ms / 世界就绪 2240ms；playthrough 真实开火/ADS/换弹/切枪/菜单正常 |
| 旧 400m 调试房 | ✅ 视觉脚本 `training-400m` overview 26 draws（与旧基线一致）；独立栈切 `debug-400m / 32 人 / 75s` 后 `playwright.playable.config.ts` **1 passed（2.2m）** |
| feel-a / feel-b / ui-hud / ui-lobby E2E | ✅ **7 passed（3.6m）**（feel-a 2、feel-b 1、ui-hud 2、ui-lobby 2） |
| 载具 E2E | ✅ `vehicles.spec.ts` **1 passed（1.5m）**（`debug-400m / 32 人`，需不启用 75s 短对局，否则对局结算弹窗会挡住 HUD 点击——属测试栈配置组合，不是应用回归） |
| onboarding E2E | ⚠️ 2 次运行均在 `onboarding.spec.ts:307` 等待占点完成超时（300s）；页面快照显示训练场玩家「已阵亡，等待重生」、击杀播报「玩家#2 击杀了 你」，即训练场自动寻路途中被 Bot 击杀且脚本未处理重生。该现象在 `docs/dev/performance-acceptance.md` 已有相同记录（宿主机高负载/慢 SwiftShader 下的既有测试鲁棒性 flake）；本分支未修改 onboarding/Bot/服务端代码，且其他相关 E2E 均通过。建议后续给训练场 E2E 增加死亡重生/无敌处理或串行低负载运行。 |
| UI/协议/服务端 | ✅ 未改动协议/server；Go 测试含 protocol golden 通过；UI 实际点击测试通过（含 1024×600/1280×720/1920×1080 安全区） |

完整命令与结果见 `docs/dev/feel-acceptance/e2e-summary.json`。

## 5. 未验证项 / 风险

- **真实 GPU 与高刷新率主观手感**：本机无独立 GPU，Chromium 为 SwiftShader；120/144Hz 真机帧率、瞄准跟手度、后坐/镜头抖动观感、显示延迟等无法在软件渲染下评价，需真机复测。
- **真实桌面 Pointer Lock 与 OS Esc**：headless Chromium 可通过真实画布点击获得 Pointer Lock，且 `exitPointerLock`/`pointerlockchange` 释放已验证；但真实桌面浏览器中 OS 级 Esc 同时释放指针锁与触发游戏菜单的交互仍需真机确认。
- **真实多人物理事件反馈**：受击方向红弧/击杀 hit-stop/近爆炸震屏在浏览器通过 `__worldDebug.triggerCombatFeedback` 触发验证，服务器事件驱动路径由 `feedback.test.ts`/`effects.test.ts` 单测覆盖；未做双客户端实机对射/爆炸录制。
- **主观听感**：开火/命中/受击/换弹/切枪/爆炸音效仅事件映射与槽位/单测覆盖，未做真机听感验收。
- **载具/炮塔连续瞄准相机**：真实进出/换座流程由 `vehicles.spec.ts` 与 `camera-feel.test.ts` 覆盖；未在真实驾驶/炮塔机枪多客户端下逐帧观察相机平滑与遮挡。
- **onboarding E2E 高负载 flake**：见 §4；需在低负载/加固测试后复跑确认。
- **`?quality=high/medium` 后处理 p95 与帧率**：继承 #166 结论，SwiftShader 下不具代表性，真机复测。

## 6. 变更文件

- `client/scripts/feel-acceptance.mjs`：真实浏览器验收脚本（设置持久化/重绑定/指针锁/焦点隔离/真实射击与切枪/反馈/HUD 安全区 + 截图与 JSON）。
- `client/scripts/feel-acceptance-metrics.mjs`：量化指标脚本（全 47 武器射速、TTK 表、后坐恢复、ADS 比例、反馈约束）。
- `client/src/combat/weapon-feel.test.ts`：新增 47 把正式武器 × 30/60/144 FPS 10s 射速全量断言。
- `docs/dev/feel-acceptance/`：10 张 JPEG 截图 + `browser-acceptance.json` + `quantitative.json` + `e2e-summary.json`。
- `docs/dev/feel-acceptance.md`：本报告。
