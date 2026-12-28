# BattleBit 客户端体验现状审计（试玩 / 截图 / 性能 / 代码）

- 日期：2026-12-29
- 票号：devcxl/battlebit#141（Map: 重构优化 BattleBit 游戏客户端体验 #139 的 research 子票）
- 分支：`research/client-experience-audit`
- 审计对象：`origin/main` @ `8c68e99`（v0.3.0，本地 Compose 栈现有镜像，对应 `?map=saltline-2km`、`conquest-256` / `room-*` 预设）
- 证据目录：`docs/dev/research/client-audit-assets/`（截图 + `metrics.json` 原始量化数据）
- 结论一句话：**服务端/协议/渲染管线功能都在，但当前首次真实试玩体验不可玩——2km 地图下客户端碰撞与相机位置固定错位 ~500m（第一人称甚至掉到地形外/蓝底虚空），满屏常驻面板遮住画面并挡住可点击控件，进入游戏默认是鸟瞰且第一人称入口藏在被遮挡的调试面板里，单人进入 256 人 2km 房没有任何目标/敌人/引导。**

---

## 1. 环境与方法

| 项 | 值 |
| --- | --- |
| 本地栈 | 已运行的 Docker Compose：`https://localhost`（Caddy `tls internal`），`api`/`game`/`mysql`/`caddy` 全部 healthy；`curl -k https://localhost/api/health` → `{"mysql":"ok","status":"ok"}` |
| 房间配置 | `GAME_ROOM_PRESET=conquest-256`（`saltline-2km` / `conquest-256` / 256 人），`GAME_SIM_BOTS=0`，`GAME_PLACEHOLDERS=0`，本地 `GAME_MAX_SESSIONS_PER_ACCOUNT=4` |
| 账号 | `demo` / 本地演示账号（未读取/输出 `.env` 或 `/tmp/opencode/bbplay.conf` 密钥） |
| 浏览器 | `/usr/bin/chromium` + Playwright 1.66（headless），启动参数 `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` |
| WebGL | `WebGL 2.0 (OpenGL ES 3.0 Chromium)`，渲染器 `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`，`MAX_TEXTURE_SIZE=8192` |
| 视口 | 默认 `1440×900` DPR=1；加测短屏 `1024×600` |
| 输入 | 真实 Playwright 鼠标/键盘/指针锁定；仅在点击被 HUD 遮挡时通过 DOM `.click()` 进入第一人称（已在文中标注） |
| 截图处理 | 原始 PNG 经 256 色量化压缩，13 张共 1.2MB，均 < 160KB |

**环境限制（全文通用）：** 本机无独立 GPU，WebGL 由 SwiftShader 软件渲染，帧率只代表软件渲染基线，**不能**当作 RTX 3060 / 核显硬件结论；未在真实 GPU 机器、真实多玩家、扬声器/麦克风环境验证的项清单见 §7。

复现要点（审计脚本是一次性脚本，未入业务目录；关键数据已固化到 `metrics.json`）：

```bash
# 构建产物与体积
cd client && npm run build   # 输出 dist 体积/分块
# 试玩使用本地栈 https://localhost/?map=saltline-2km，登录 demo / Passw0rd123
# 核心观察接口：window.__worldDebug / window.__netDebug / window.__renderBenchmarkJson
```

---

## 2. 真实试玩路径与结果

按 issue 要求从打开页面走到各功能；每一步记录实际观察。截图均为 1440×900 全视口（除非注明）。

| 步骤 | 实际操作 | 实际结果 | 判定 | 证据 |
| --- | --- | --- | --- | --- |
| 1. 首屏/登录页 | 打开 `https://localhost/?map=saltline-2km` | DOMContentLoaded 188ms，登录表单 397ms，世界“已加载”979ms（本地回环）；首屏请求 57 个、3.50MB 传输 / 17.99MB 解码；右侧“世界渲染统计”调试面板默认常驻 | 功能可用，但信息架构/首屏过重 | ![](./client-audit-assets/login-landing.png) |
| 2. 登录 | 填 `demo` / `Passw0rd123` → 登录 | 登录成功（~3.6s 含 UI 等待）；匿名态 `POST /api/auth/refresh` 401 在 console 报两条错（预期行为但噪音）；无失败请求/页面异常 | 可用 | `metrics.json` → `errors.initialLoad` |
| 3. 服务器列表 | 查看“官方服务器”面板 | 空房已被回收，显示“暂无可用房间 / 快速加入”；服务器列表位于账号设置/修改密码/绑定 GitHub 下方，需要滚动 420px 面板才看到 | 可用但入口深 | ![](./client-audit-assets/servers-after-login.png) |
| 4. 快速加入 | 点“快速加入” | 1.48s 后显示“已加入服务器 room-4”（服务端按预设创建 `saltline-2km · conquest-256 · 1/256`）；但这只是 `GatewayClient` 握手连接，**没有**进入世界/战斗/相机 | 加入流程割裂 | `metrics.json` → `joinAndUi.quickJoin` |
| 5. 离开再进游戏 | 点“离开房间”→ 在左侧面板滚动找到“加入房间”并点击 | 2.64s 后 `net-status=connected`、HUD 出现；**默认仍不是第一人称**：相机是 `overview` 全图鸟瞰，HUD 与满屏面板同时存在；第一人称需点击右侧调试面板“第一人称 / 武器层” | 严重 UX 问题 | ![](./client-audit-assets/joined-overview-1440.png) |
| 6. 第一人称入口 | 用真实鼠标点击“第一人称 / 武器层” | **2.5s 点击超时失败**：按钮位于 `y=891~930`（超出 900 视口）且被右下 `.hud-social`（`x=1084~1424, y=532~884`）与 HUD 拦截 pointer events（Playwright 报 `marker-scope-squad` / `chat-input` intercepts pointer events）；改用 DOM `.click()` 才进入第一人称 | 明确 bug + 布局遮挡 | `metrics.json` → `joinAndUi.firstPersonToggleBlocked` |
| 7. 第一人称画面 | DOM 点击进入第一人称 | 相机在 `(-199.65, 3.95, ±89.9)`，但服务器权威位置是 `(-699.95, 2.45, ±89.67)`——**相差 500.3m**；出生在 `z=-89` 时相机位于 Saltline 地形外/地下，透过前向面剔除只能看到蓝底虚空（仅地平线一线绿色）；`z=+89` 时可见纯色草地与远山 | **P0 明确 bug** | ![](./client-audit-assets/first-person-clean-void.png) |
| 8. 指针锁定 + 视角/移动 | 点击画面（`document.pointerLockElement=CANVAS`）；移动鼠标 100px；按住 W 1.2s | 鼠标视角有效（yaw 0 → -0.22）；指针锁定生效；W 移动 1.2s 预测位置 z 前进约 4.2m（实际被 400m 碰撞边界/纠偏拉扯），纠偏计数持续飙升（见 §3.4） | 视角输入可用，位置错位 | `metrics.json` → `positionMismatch` |
| 9. 开火 / 换弹 / ADS / 切枪 | 真实鼠标左键按住 200–300ms；`R`；右键按住；`Q`；`Digit1` | 开火有效：30 → 27/28 发（射速 ~11.7/s 对应 3 发）；**快速点按 `R`/`Q` 无效果**，按住 350–400ms 才生效：换弹 `reloading=true` → 4s 后 30/118；ADS `ads=true`、准星间距 17px → 7px；切枪到 M9（`weaponNumericId=142`），`Digit1` 回 M4A1 | 输入链路通，低帧下快速点按被吞 | `metrics.json` → `positionMismatch.inputCheck` |
| 10. 社交/小队 | 聊天输入 `hello audit` 点发送；点“标记前方”；点“创建小队” | 全部成功：消息 `[全部] 你 05:53:43：hello audit`；标记列表出现“敌情 · 你 · 队伍 · 距离 12m · 15s”；Toast“你加入了小队 blue-1”；但小队列表里**自己**显示为“距离 500m · 位置 (-699.2, 2.8, 84.8)”（位置错位 bug 的 UI 佐证） | 功能可用，被 UI 遮挡/错位污染 | ![](./client-audit-assets/first-person-social.png) |
| 11. 设置/战绩/语音 | 滚动左侧 420px 面板逐段截图 | `stats-panel` 可用（0 战绩）；语音面板可显示（AudioContext running、关键音 5/5、活跃 0/24）；左侧面板 `scrollHeight=7402px` vs `clientHeight=802px`（约 9 屏）；账号设置/密码表单占据顶部 | 可用但信息架构极差 | ![](./client-audit-assets/panel-voice.png)、![](./client-audit-assets/panel-stats-squad.png) |
| 12. 死亡/重生 | 按 `X`（放弃治疗） | 存活状态下无效，`medical.dead=false, downed=false`，没有 `respawn-option-*`；单人无法受伤/倒地，重生 UI 未触发 | 未验证（需伤害来源） | `metrics.json` → `journey` 原日志 |
| 13. 载具/破坏/医疗 | 查看状态/调试接口 | 房间状态有 8 辆载具但出生点 `nearVehicle=null`、`localVehicle=null`；破坏部件 261 个全完好（`intact=261`，未触发）；医疗 HUD 正常显示存活/绷带 6/6，但没有队友可拖拽/救起；`GAME_SIM_BOTS=0` 使击杀/命中/倒地路径全部不可达 | 未验证（单人空房） | `metrics.json` → `visuals.destruction` |
| 14. 结算 | 无法触发 | 对局 30 分钟 / 500 票，单人房没有占点与击杀，无法在合理时间内结算；`MatchSettlement` 仅在 `match.status=Finished` 显示 | 未验证（玩法设计缺口） | 代码 `MatchSettlement.tsx` / `MatchHud.tsx` |
| 15. 短屏 1024×600 | 切换视口 | 中心 `.hud-match-panel` 高 752px（`y=80~832`，底边超出视口 232px）；`.hud-social` 410px 高（`y=174~584`）盖住右侧调试面板；左侧面板与顶部据点栏在水平方向重叠（panel x 48–468，objectives x 196–828） | 明确布局 bug | ![](./client-audit-assets/first-person-hud-1024x600.png) |

---

## 3. 量化证据

完整原始数据见 `client-audit-assets/metrics.json`。

### 3.1 首屏加载与包体

| 指标 | 实测 | 说明 |
| --- | --- | --- |
| DOMContentLoaded / 登录表单可见 / 世界就绪 | 188ms / 397ms / 979ms | 本机回环 + Playwright 无缓存；不能外推到公网/低端机 |
| 首屏请求数 / 传输 / 解码 | 57 个 / 3.50MB / 17.99MB | 含 50 个 WAV（750KB 传输）首屏即请求；解码体积主要来自 15.5MB 渲染 chunk 与 2.5MB 主 chunk |
| 主 JS（gzip 传输） | `render-*.js` 2.34MB 传输（14.79MB 解码，gzip 后 2.12MB）+ `index-*.js` 0.42MB 传输（2.43MB 解码） | `render` chunk 为 Saltline `render.json?raw` 15MB 整包 JSON 打进 JS 字符串；`index` 含 Three.js + training-400m + models.baked.json（3.2MB） |
| 构建产物 `dist/` | 23MB；`render-*.js` 15,511,404B、`index-*.js` 2,547,344B、`rnnoise-*.js` 4,819,392B（动态）、WAV 约 50 个 | Vite 警告 >500KB chunk；未分包模型/地图/音频 |
| Saltline 地图源文件 | `baked/render.json` 15MB、`baked/collision.json` 15MB | 客户端 `?raw` 全量解析 + 校验；服务器端另外持有碰撞 15MB |

### 3.2 WebGL 与画质档位

| 档位 | 场景 | 分辨率缩放 / 像素比 | Draw calls（统计 / GPU） | 三角形 | 后处理 | rAF FPS | p50 / p95 帧时间 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| low（自动检测命中） | 鸟瞰 1440×900 | 1.00 / 0.878 | 383 / 388 | 529,321 | 关闭 | 3.0 | 366.6 / 383.4ms |
| medium | 鸟瞰 1440×900 | 1.00 / 1.0 | 383 / 389 | 529,321 | 4.3ms（>2ms 预算） | 5.3 | 199.9 / 200ms |
| high | 鸟瞰 1440×900 | 1.00 / 1.0 | 383 / 394 | 529,321 | 4.1ms（>预算） | 5.3 | 200 / 216.7ms |
| low | 第一人称 1440×900 | 1.00 / 0.878 | 105（98） | 161,304 | 关闭 | 7.3（另一轮 7.6） | 150 / 233.4ms |
| medium | 第一人称 1440×900 | 1.00 / 1.0 | 98 | 169,364 | 2.2ms（>预算） | 9.3 | 100 / 250.1ms |
| high | 第一人称 1440×900 | 1.00 / 1.0 | 98 | 169,364 | 1.4ms（预算内） | 9.0 | 116.6 / 133.4ms |
| low / medium / high（基准） | `?benchmark=1` 256 实体 640×360 | — | 81 | 125,584 | 0 / 6.5 / 9.6ms（p95） | 8.1 / 13.3 / 11.8 | p50 105 / 60 / 70ms |

观察：

- SwiftShader 下完整 2km 鸟瞰只有 3–5 fps，第一人称 7–9 fps；`?benchmark=1` 在 640×360 也只有 8–13 fps，medium/high 后处理 p95 超过 2ms 预算（与 `docs/dev/render-benchmark.md` 已知未达标一致）。**这些数字只能说明软件渲染极慢、预算在软件下不达标，硬件帧率必须真机复测。**
- 空图鸟瞰已经 383 draw calls / 529k 三角形，占预算（400 / 600k）的 96% / 88%；第一人称视角 98–105 draws / 161–169k tris。2km 世界 256 个 chunk 在鸟瞰全部可见；加入 256 实体（文档记录 55 实体 draw calls）+ 破坏/粒子后预算余量极小。
- 自动检测正确识别 SwiftShader → low；URL/调试面板可强制覆盖。但“画质”下拉框在右侧调试面板底部，默认被 HUD/视口裁掉，实际用户难以发现（见 §4.B）。
- 动态分辨率与自动降档在首轮第一人称低帧下自动降到 `degradationLevel=1, resolutionScale=0.95`，机制生效。

### 3.3 错误与网络

- 无未捕获页面异常（`pageErrors=[]`）、无失败网络请求（`requestfailed=[]`）。
- Console 唯一错误：匿名访问时 `POST /api/auth/refresh` 401（首屏 2 次，试玩 1 次）；属预期未登录刷新，但 console 红色报错 + 重复请求影响排障与首屏干净度。
- 本地延迟 `net-latency` 实测 3–24ms（本机回环）；无丢包/无损模拟未测。

### 3.4 位置错位量化（P0 bug）

- 客户端 `loadDefaultCollisionWorld()` 固定加载 `shared/maps/training-400m/baked/collision.json`（`client/src/net/default-world.ts:1`），`GameSession` 构造函数未接收地图参数（`game-client.ts:320`），`NetPanel` 也只传 `{ token, loadout }`（`NetPanel.tsx:85`）。
- 服务器 `conquest-256` 在 `saltline-2km` 的蓝方出生点为 `x=-700.31`，客户端预测被 400m 地图可玩边界（`±199.65`）夹住：
  - `displayedPos.x=-199.65`，`authoritativePos.x=-699.95`，每 400ms 采样恒定 `dx=500.30m, dz=0`；
  - `corrections` 在数十秒试玩观察中从 43 一路涨到 255（每 400ms 约 4 次），`lastCorrection` 在 `500.30m` 与 ~0.05m 间交替（快照纠偏→被 400m 边界夹回→再纠偏）；
  - 小队 HUD/世界标记里自己显示“距离 500m · 位置 (-699.2, 2.8, 84.8)”；
  - 第一人称相机使用该错误位置：在 `z=-89` 出生时相机掉出 Saltline 地形外，看到蓝底虚空（`first-person-clean-void.png`）；
  - 开火方向/命中起点来自 `predictor.getDisplayState()`（`game-client.ts:1740` 附近），意味着 2km 房射击起点与实际服务器位置差 500m，弹道/命中判定会严重失真。

---

## 4. 按 7 类痛点的问题清单

标记：`[BUG]` 明确缺陷可直修；`[UX]` 体验/设计问题；`[需决策]` 需要后续 grilling 定方向。严重度 P0 阻塞首次可玩 / P1 高优 / P2 中低优。

### A. 画面 / 模型 / 动画 / 光照材质

| ID | 严重度 | 类型 | 现象与证据 | 涉及文件 / 根因假设 | 初步改进方向 |
| --- | --- | --- | --- | --- | --- |
| A1 | P1 | [UX][需决策] | Saltline 2km 整体像未完成白盒：鸟瞰 90% 是平涂绿色平板，只有 5 个据点附近零散灰盒/绿方块树；无道路、围栏、地形纹理、天空盒，天空是单色蓝背景；近地面视野空旷（`world-overview-clean.png`、`world-blue-spawn-clean.png`、`world-cp-b-clean.png`） | `client/src/render/chunk-builder.ts`、`material-batching.ts`、`world-renderer.ts`（仅 5 种平色材质 `concrete/foliage/metal/terrain/wood`、Fog + Hemisphere + Directional）；地图 prefab 本身简陋 | 引入程序化 PBR 纹理/顶点色噪声（可借鉴 Saltline 调研里的程序化材质）、道路标线贴花、地形高度细节、据点建筑群/掩体密度、天空盒与远景；需要美术方向决策 |
| A2 | P1 | [UX][需决策] | 第一人称武器是 99 三角形灰色块状 M4 模型，无手部、无贴图；ADS 时枪模变成屏幕中央大灰块遮挡视野（`first-person-clean-void.png`、`first-person-ads.png`） | `client/src/render/first-person.ts:122-148,257`：静态 `MeshStandardMaterial` + 固定 `basePosition/adsPosition`；模型来自 `shared/models/baked/models.baked.json`（`m4a1` 199 顶点/99 三角形） | 提高武器模型面数/倒角与握持手模、程序化金属/聚合物材质、调整基础 FOV/枪位/ADS 位置避免挡中心、增加瞄准镜/准星视觉；需 grilling 确定美术路线（程序化精修/CC0/模型改形） |
| A3 | P2 | [UX][需决策] | 角色/载具/第三人称武器同样极低模：5 兵种共 430 三角形、3 载具 276、47 武器 4,549；角色 174 顶点/86 三角形，整体呈方块人；材质只有单色因子 + 队伍色整体染色，缺乏辨识与体积感 | `docs/dev/model-assets-report.md`、`shared/models/`（`project_generated`）、`vat-material.ts`（基础色 × 队伍色 × 半球+方向光）、`model-rendering.md` | 提高角色/载具细节与配色，使用程序化贴图/法线或分材质（不要整体队伍色覆盖）；增加队伍标识而非整身染色 |
| A4 | P2 | [UX] | 无第一人称动作动画：武器只做位置/FOV瞬切（ADS），没有移动摆动（bob）、鼠标惯性（sway）、开火后坐/枪口位移、换弹/切枪动作；`combat-effects-view.ts` 有弹道/枪口/弹孔池，但第一人称武器层没有联动 | `first-person.ts`（`setAiming` 只复制位置和 FOV）、`world-renderer.ts` 每帧 `setAiming`；`combat-effects-view.ts` 的 `recoilPitch/recoilYaw` 只作用于世界相机/特效 | 加第一人称武器程序化动画（bob/sway/ADS 过渡/后坐 kick/reload/switch 曲线）与准星扩散联动 |
| A5 | P2 | [UX] | 光照/阴影在 low 档全关（SwiftShader 默认 low），中/高后处理在软件下超预算；画面整体偏平、对比度低；武器层独立场景只有两盏灯，与主场景光照不联动，容易显得和世界割裂 | `render/quality.ts`、`postprocess.ts`、`first-person.ts:148-151` | 硬件真机复测画质档位；后处理按预算降级；武器层光照从主场景环境采样/统一色调；需真实 GPU 验收 |

### B. HUD / UI 信息与交互

| ID | 严重度 | 类型 | 现象与证据 | 涉及文件 / 根因假设 | 初步改进方向 |
| --- | --- | --- | --- | --- | --- |
| B1 | P0 | [BUG] | 三栏常驻面板 + 全量 HUD 覆盖整屏：1440×900 下左侧 `.panel` 420×852（内容 7402px 高）、右侧 `.debug-overlay` 320×852 **始终渲染**（非 debug 模式也渲染）、中心 `.hud-match-panel` 435×700、右下 `.hud-social` 340×352；实际可见游戏画面只剩中间窄条（`joined-overview-1440.png`、`first-person-hud-1440.png`） | `App.tsx:656` 只要 `world.status==='ready'` 就渲染 debug aside，无 `debug`/场景态判断；`App.tsx:397+` 把所有管理功能（登录/设置/服务器/配队/联机/音频/语音/战绩）堆进同一个 `.panel`；`BattleHud.tsx:102-105` 无条件渲染 Match/Medical/Squad/Beacon + 社交 | 游戏态与大厅态分离：进入房间后隐藏/折叠管理侧栏与调试统计（调试面板仅 `?debug=1` 或 F3）；HUD 拆分为可配置模块、按状态显示（倒地才显示医疗详情、靠近载具才显示载具 HUD）；默认只保留核心 HUD；需要 UI 信息架构 grilling |
| B2 | P0 | [BUG] | 面板互相遮挡且拦截点击：右侧调试面板与 `.hud-social` 重叠（debug x 1096–1416 y 24–876；social x 1084–1424 y 532–884），“第一人称 / 武器层”按钮在 y 891–930（超出 900 视口）并被 social/chat 拦截点击；1024×600 下 `.hud-match-panel` 高 752px 溢出屏幕 232px，左侧 panel 与顶部据点栏水平重叠（panel 48–468，objectives 196–828） | `client/src/ui/app.css:26,209,465,548,1198` 均为固定像素 `position:absolute/fixed`，无响应式/避让/z-index 分层；`pointer-events` 仅在父层关闭、子元素打开 | 建立统一布局层（CSS Grid/安全区）+ 响应式断点（≤1280、≤900 高度折叠）；调试面板与 HUD 互斥层级；保证所有可交互控件在视口内且不被覆盖；补 E2E 遮挡用例（已有部分 `m4` 遮挡断言但未覆盖本组合） |
| B3 | P1 | [BUG] | 加入后默认不是第一人称：`firstPersonEnabled` 初始 `false`（`world-renderer.ts:411`），`initialPreset='overview'`（`App.tsx:110` 附近），点击画面只锁指针不切视角；玩家需在右侧调试面板找到“第一人称 / 武器层”按钮（且当前被 HUD 遮挡）才能进入真实视角；WASD 移动的是看不见的本地玩家 | `App.tsx:110,783`、`NetPanel.tsx:85`、`world-renderer.ts:411,783`、`attachSession` 未自动 `setFirstPerson(true)` | 连接 `GameSession` 成功后自动切换第一人称并退出轨道相机控制；指针锁定只作为视角输入；大厅/观战视角与游玩视角明确分离 |
| B4 | P1 | [UX] | 左侧面板信息架构倒置：登录后首先是“已登录/账号设置/绑定 GitHub/修改密码/设置密码”表单，官方服务器列表在首屏之下需滚动；之后依次是战绩、联机移动、配装、长串调试日志、音频、语音，共 7402px 高；新玩家找不到“开始游戏” | `App.tsx:397-655` 单列堆叠，所有面板无路由/折叠/tab | 大厅态只显示“开始游戏/服务器列表/配装/设置入口”；账号/语音/音频/战绩收进设置弹窗或侧 tab；游戏态折叠整个工作台 |
| B5 | P2 | [UX] | 文案/术语面向开发者：首屏称“联机玩法将在后续里程碑接入”（实际已可玩，`App.tsx:403`）；面板标题含 `T8/T12/T15/T28`、统计面板暴露 draw calls/三角形/材质/占位实体/破坏盒；操作提示是一整段 10+ 组按键的长文本；未加入小队时 HUD 职业标签显示“队长”（`loadout.isCaptain=true`，HUD 类标识易误解为小队队长） | `App.tsx:403,730+`、`NetPanel.tsx:180`、`BattleHud.tsx:150`；`loadout.isCaptain` 为服务端默认/房间队长身份 | 面向玩家重写文案、隐藏调试统计到 debug 模式；按键提示改为可展开/可改键面板；拆分“房间队长/小队队长”显示语义 |
| B6 | P2 | [UX] | 指针锁定后没有暂停/解锁提示，用户不知道按 Esc 退出；锁定期间点击被 canvas 接管，聊天/按钮无法点击（试玩中 chat-send 点击一度被 canvas 拦截）；锁定鼠标灵敏度固定 0.0022，无设置入口 | `game-client.ts:1944-1985`、`NetPanel.tsx`（无暂停/解锁 UI） | 增加“按 Esc 释放鼠标”提示与解锁态 HUD；提供灵敏度/FOV/按键设置；鼠标解锁时暂停输入但保持连接 |

### C. 操作手感与相机

| ID | 严重度 | 类型 | 现象与证据 | 涉及文件 / 根因假设 | 初步改进方向 |
| --- | --- | --- | --- | --- | --- |
| C1 | P0 | [BUG] | 2km 房客户端使用 400m 碰撞世界，本地预测被夹在 ±199.65，与服务器位置恒定差 500.3m；纠偏计数在数十秒内由 43 增至 255（约 4 次/400ms），相机出生在地形外/地下看到虚空；开火原点/方向用客户端错位坐标；小队 HUD 自己显示“距离 500m”；`?map` 只影响渲染不影响联机会话 | `client/src/net/default-world.ts:1`、`game-client.ts:320`、`NetPanel.tsx:85`、`map-registry.ts`；协议 Handshake/MatchState 未传地图或客户端未读取房间地图 | 将房间地图 id 作为会话输入（握手/房间信息/URL 统一），按地图加载对应 `collision.json` 给 `MovementPredictor`；补 2km 房客户端-服务器位置一致性测试与 E2E 断言；`snapThreshold` 调大只掩盖症状，不能替代 |
| C2 | P1 | [BUG] | 默认 URL `https://localhost/`（无 `?map`）渲染 `training-400m`，而官方房是 `saltline-2km`；`?map=saltline-2km` 才匹配渲染；`ServersPanel` 加入房间也不会切换渲染地图/重建碰撞；`join-auto` 假造 `ServerInfo{map:'training-400m', maxPlayers:0}` | `map-registry.ts:20`（`DEFAULT_MAP_ID='training-400m'`）、`App.tsx:105`、`ServersPanel.tsx:198` | 房间决定地图：加入后按房间地图加载/切换；默认 URL 应进入大厅并自动跟随当前房间地图，而不是写死 400m；修正 `join-auto` 占位元数据 |
| C3 | P1 | [BUG] | 低帧率下快速点按键位丢失：`keyboard.press('KeyR')`、`press('KeyQ')` 无效果；按住 350–400ms 才触发换弹/切枪。根因：输入在 `setTimeout(loop, 1000/60)` 里轮询 `keys`（`game-client.ts:1706,1810,1873` 仅记录 keydown 集合，无按下边沿队列），SwiftShader 渲染阻塞主线程时按下+抬起落在同一轮询间隔内 | `game-client.ts:1700-1775,1810-1845,1873-1942`；渲染与输入/网络同一主线程 | 输入改为事件驱动边沿队列（keydown 立即入队，下一逻辑 tick 消费一次），逻辑/网络与渲染定时解耦（Web Worker 或 rAF 外固定步长补偿），并补快速点按单测/E2E |
| C4 | P2 | [UX] | 相机/手感细节缺失：无冲刺 FOV、无跑动/落地镜头晃动、无受击/爆炸相机震动、无武器后坐视觉与准星扩散联动；ADS 仅 FOV×0.7 + 位置瞬移；灵敏度/FOV/按键不可配置（仅语音与标记可改键） | `first-person.ts`、`world-renderer.ts:1255-1310`、`hud-model.ts` | 增加相机动画状态机（ADS 过渡、recoil、shake、sprint FOV、land bob）与玩家可调灵敏度/FOV；需手感 grilling 定基线参数 |
| C5 | P2 | [UX] | 载具/特殊状态的第一人称相机与输入规则（`localRiding` 用服务器快照、`eyeHeight=0.95`、roll 插值）代码存在，但出生点附近无载具（`nearVehicle=null`），未能在本次试玩验证实际驾驶手感 | `world-renderer.ts:1255-1290`、`server/internal/room` 载具点距离出生点远 | 出生点附近放置可用载具/训练场，便于首次体验与 E2E 覆盖 |

### D. 新手流程 / 可玩引导

| ID | 严重度 | 类型 | 现象与证据 | 涉及文件 / 根因假设 | 初步改进方向 |
| --- | --- | --- | --- | --- | --- |
| D1 | P0 | [UX][需决策] | 单人进入官方 256 人 2km 房是彻底空房：`GAME_SIM_BOTS=0`、`GAME_PLACEHOLDERS=0`，`entities=1`（只有自己），无敌人、无目标提示、无教程；5 个据点距蓝方出生点约 386–548m（出生 z 坐标随机，A Harbor 最近约 386m、最远约 548m），8 辆载具都不在附近；30 分钟/500 票对局无法单人推进，击杀/占点/倒地/重生/结算/破坏全部体验不到 | 房间配置 `/tmp/opencode/bbplay.conf`（`GAME_ROOM_PRESET=conquest-256`、`GAME_SIM_BOTS=0`、`GAME_PLACEHOLDERS=0`）；无训练/新手模式入口；`App` 无引导层 | 需要 grilling：提供单人可玩形态（Bot/PvE 填充、训练营、空房自动填充、简化目标或快速 400m 训练房默认）；进入后显示明确目标点/方向/距离与“先做什么”；可能增加出生点附近可交互目标与载具 |
| D2 | P1 | [BUG][UX] | 两套加入流程割裂：服务器列表“加入”只建 `GatewayClient` 裸连接（显示“已加入服务器 room-4”），不进入渲染/HUD/GameSession；玩家必须点“离开房间”后再到左侧“联机移动”面板点“加入房间”；并且 `ServersPanel` 与 `NetPanel` 各自创建会话；生产默认 `GAME_MAX_SESSIONS_PER_ACCOUNT=1` 时两连接会冲突（本地配成 4 才未暴露） | `ServersPanel.tsx:69-104`（`GatewayClient`）、`NetPanel.tsx:78-102`（`GameSession`）、`App.tsx:647`；`join-auto` 假造元数据（`ServersPanel.tsx:196-207`） | 合并为单一“加入房间”动作：网关会话直接作为 `GameSession`/世界渲染输入；加入成功后自动进入第一人称；删除/隐藏重复入口；修复生产单账号并发限制下的流程 |
| D3 | P1 | [UX] | 进入游戏后没有“我在哪/去哪/怎么打”的引导：HUD 展示 5 个据点和票数，但距离/方向只在世界标记（需看向目标才可见？）；按键提示是一段密集文本；无准星命中目标试射区；`X` 放弃治疗在存活时无反馈 | `BattleHud.tsx`、`NetPanel.tsx:180`、`hud-model.ts` | 新手引导 3 步（移动/看目标/开火占点），加入训练靶场与目标指引；当前目标高亮与距离/方向 HUD；按键提示分步/可关闭 |
| D4 | P2 | [UX] | Loadout/兵种选择藏在 7402px 左侧面板中部，默认折叠为紧凑版；47 把武器 + 7 类附件的大面板与对局前准备流程未串联；重生前更换配装需要打开左侧面板滚动查找 | `client/src/ui/LoadoutPanel.tsx`、`NetPanel.tsx:140-160` | 对局前独立配装屏，局内从 HUD 快捷打开；兵种/武器选择突出推荐项与差异 |

### E. 性能 / 帧率 / 加载

| ID | 严重度 | 类型 | 现象与证据 | 涉及文件 / 根因假设 | 初步改进方向 |
| --- | --- | --- | --- | --- | --- |
| E1 | P1 | [BUG] | 首屏包体过重：`dist` 23MB；首屏 3.50MB 传输/17.99MB 解码；Saltline `render.json` 15MB 整包以 `?raw` 打进单个 JS chunk（传输 2.34MB gzip），`models.baked.json` 3.2MB 与 Three.js 进主 chunk；首屏还请求 50 个 WAV（750KB）；首屏世界就绪 979ms 本地，低端机/公网风险大 | `client/src/render/map-registry.ts:45-51`（`import ...render.json?raw`）、`world-loader.ts:1`（training 包静态导入）、`models/default-catalog.ts:1`、音频预加载；`vite.config.ts` 无 manualChunks | 地图数据二进制/压缩流式加载或拆分（不再 `?raw` JSON 字符串）；模型按需加载/懒加载（兵种/武器/地图）；音频按需解锁加载；`manualChunks` 拆 three / UI / 地图；加构建体积预算门禁 |
| E2 | P1 | [UX/性能] | SwiftShader 软件渲染下极慢：鸟瞰 3–5 fps、第一人称 7–9 fps、`?benchmark=1` 640×360 8–13 fps；medium/high 后处理 p95 6.5–9.6ms 超 2ms 预算；空图鸟瞰 383 draws/529k tris 已贴近 400/600k 预算；世界 256 chunk 鸟瞰全可见，无 LOD/分块流式 | `render/world-renderer.ts`、`quality.ts`、`postprocess.ts`、`chunk-builder.ts`；软件渲染本身慢是环境因素，但 draw/tri 预算与后处理超支是结构性风险 | 真机 GPU 复测三档；减少/合批地形 chunk（大片地形合并或 LOD）、视锥/层次剔除、后处理按档降级（Bloom/阴影现状已有阶梯）；预算测试纳入真实 256 实体 + 破坏；避免首帧全量上传/编译 shader 卡顿 |
| E3 | P2 | [BUG] | 低帧下主线程阻塞同时拖慢输入轮询、React 10Hz HUD 更新与 UI 交互（Pointer 交互/切屏可能卡顿）；`useThrottledSessionDebug` 节流已有，但 Three 渲染仍在主线程 | `world-renderer.ts` rAF 循环、`NetPanel.tsx`、`use-throttled-debug.ts` | 见 C3（逻辑/渲染解耦）；减少每帧 React 订阅，复用几何/材质，预热 shader/上传；性能降级保留分辨率缩放并给出提示 |
| E4 | P2 | [BUG] | 匿名首屏 console 报 `POST /api/auth/refresh 401`（首屏 2 次/试玩 1 次）；无用户可见问题但污染错误监控，可能触发 React StrictMode 双调用或首屏重复 refresh | `client/src/auth/api.ts` / `App.tsx` init / React StrictMode；需确认 | 匿名态先检查 refresh cookie/只调用一次，或对预期 401 静默处理；E2E 断言零 console error |

### F. 音效 / 反馈 / 打击感

| ID | 严重度 | 类型 | 现象与证据 | 涉及文件 / 根因假设 | 初步改进方向 |
| --- | --- | --- | --- | --- | --- |
| F1 | P2 | [UX] | 音频链路可运行：`audio-status` 显示“音效上下文：running · 关键音 5/5 · 活跃声音 0/24 · 程序化兜底 0”；开火/换弹无报错；但 headless 无法试听音质/音量/空间感；首屏一次性拉取 50 个 WAV（750KB），未按需 | `client/src/audio/*`、`AudioControls.tsx`；音频资源 50 个 WAV（`dist/assets/*.wav`） | 真实扬声器验收音质与混音；音频改为首次解锁/首用时按需加载；补齐命中/击杀/占点/受伤音效优先级测试；F1 与 E1 联动 |
| F2 | P2 | [UX][需决策] | 第一人称开火缺少镜头/武器后坐、枪口火光位置反馈未见（`combat-effects-view` 有池但不作用于武器层）；无命中/击杀目标可验证命中标记、受击闪屏、击杀反馈、TPS/VAT 受击动画（`idle/run` 两态） | `first-person.ts`、`combat-effects-view.ts`、`vat-material.ts`（仅 idle/run）；HUD 命中反馈存在但单人空房无法触发 | 增加第一人称后坐/镜头震/枪口闪光/弹壳、受击方向指示；在训练场/机器人目标上验收打击感；需 grilling 定反馈强度 |

### G. 玩法内容 / 节奏

| ID | 严重度 | 类型 | 现象与证据 | 涉及文件 / 根因假设 | 初步改进方向 |
| --- | --- | --- | --- | --- | --- |
| G1 | P0 | [UX][需决策] | 256 人 2km 官方房单人是空城：无 Bot/占位（`entities=1`），5 据点相距出生点约 500m+，8 辆载具不在出生点，30 分钟/500 票对局对单人无节奏；击杀/占点/医疗/重生/结算/破坏/载具全部不可在首次试玩中触达 | 运行配置 `GAME_SIM_BOTS=0` / `GAME_PLACEHOLDERS=0`；房间预设官方 `conquest-256`；无新手/训练模式；`docs/dev/m4-e2e-checklist.md` 用 headless 客户端补人验证，不是真人首次体验 | 需 grilling 决定单人可玩形态：Bot/PvE 自动填充、训练营/400m 快速房作为默认入口、或空房提示“等待玩家/训练模式”；目标点/载具/战斗密度重排 |
| G2 | P1 | [UX] | 2km 地图内容与 256 人规模不匹配：地图视觉稀疏（A1），建筑/掩体集中 5 个据点，出生区大片空地；出生到最近据点 500m+ 跑步约 100s+；默认对局时长 30 分钟、票数 500，空房无法自然结束 | `shared/maps/saltline-2km`、`shared/data/rules.json`、地图 prefab；地图设计/关卡节奏 | 需 level-design 评估：据点间距/出生点前移或载具投放、掩体与兴趣点、缩短默认对局/加小规模模式；与 G1 一起决策 |
| G3 | P2 | [UX] | 玩法系统完整但入口分散：小队/信标/医疗/破坏/载具/侦察/工兵/放置物 HUD 各自独立面板，功能未按“当前职业/当前状态”渐进披露；玩家一开始被全部按钮淹没（手枪弹药/绷带/拖拽/医疗包/信标/标记/聊天/语音同时可见） | `BattleHud.tsx` 组合 10+ HUD 组件；`NetPanel.tsx` 同时渲染 Vehicle/Engineer/Placeables/Special/Recon HUD | 渐进披露：只显示当前兵种/状态相关操作，长尾面板通过按键/菜单展开；场景化提示（靠近载具/倒地/可修复才出现） |
| G4 | P2 | [UX] | 无个人成长/解锁目标（全部 47 武器默认解锁，无等级/任务），战绩仅累计 K/D/得分/占点；首次游玩缺少短期目标与奖励反馈 | `shared/data/weapons.json` 全部默认解锁；`StatsPanel.tsx` | 需产品决策：保留全解锁（竞技定位）时，用训练/每日目标/勋章等提供短期目标；或增加轻量军衔解锁 |

---

## 5. 建议优先解决的 Top 10 体验问题

按“首次真实试玩阻塞程度 × 证据确定性 × 修复成本”排序：

1. **P0 2km 地图碰撞/位置错位**（C1，BUG，直修）：`GameSession` 固定用 400m 碰撞、相机与服务器差 500m、掉出地形、纠偏刷屏、射击起点错位。必须先修，否则 2km 房所有玩法验证都失真。
2. **P0 满屏面板/HUD 遮挡与点击拦截**（B1+B2，BUG，直修+UI 重构）：调试面板默认常驻、左右中下面板重叠、第一人称按钮不可点、1024×600 溢出。先做最小修复（默认隐藏调试面板、角色态隐藏工作台、修复层叠与 pointer-events），再做 HUD 信息架构。
3. **P0 单人空房不可玩**（D1/G1，需 grilling）：256 人 2km 房无 Bot/占位/训练，目标 500m 外，首次试玩几乎无事可做。需要决定单人可玩形态（Bot/PvE、训练营、空房填充或默认 400m 新手房）。
4. **P1 加入流程割裂 + 默认鸟瞰 + 第一人称入口隐藏**（D2+B3，BUG/UX）：服务器“加入”不等于进入游戏，进入后还需在调试面板找“第一人称”，且与单账号并发限制冲突。合并为单一加入流程，连接后自动第一人称。
5. **P1 地图来源不统一**（C2，BUG）：默认 URL 渲染 400m 而官方房是 2km，`?map` 只影响渲染不影响预测。房间地图应成为唯一数据源。
6. **P1 低帧下输入丢点按**（C3，BUG）：`R`/`Q` 快速点按在软件渲染/主线程阻塞时被吞；改为事件边沿队列 + 逻辑/渲染解耦，真机复测输入延迟。
7. **P1 包体/加载过重**（E1，BUG/性能）：15MB 地图 JSON 整包进 JS、首屏 2.9MB gzip JS + 50 个 WAV。拆包/懒加载/压缩/预算门禁，降低首屏与低端机解析时间。
8. **P1 2km 画面白盒化与第一人称武器观感**（A1+A2，需 grilling）：大面积平色草地、无道路/天空；灰块枪模、无手部、ADS 挡屏。需要确定美术/资产路线并做程序化材质与武器/角色精修。
9. **P2 HUD 信息过载与文案/术语**（B4+B5+G3，UX/需 grilling）：左侧 7402px、全量 HUD、开发者术语与过时文案“联机玩法将在后续里程碑接入”；需要整体信息架构与渐进披露设计。
10. **P2 手感/反馈/音效未闭环**（A4+C4+F1+F2，需 grilling）：无 bob/sway/recoil/换弹切枪动作、无受击/爆炸震动、无打击感验收；音效质量未在真实音频设备验证。需要手感参数与反馈优先级决策，并在训练/机器人目标上验收。

---

## 6. 明确 bug vs 需 grilling

- **可直接修（明确 bug/低争议）**：C1（按房间地图加载碰撞）、C2（地图来源统一 + 默认 URL/`join-auto` 数据）、D2（合并加入流程）、B1 最小修复（默认隐藏 debug 面板/场景态隐藏管理面板）、B2（z-index/遮挡/响应式与视口内控件）、B3（进房自动第一人称）、B5 文案（去除“联机玩法将在后续里程碑接入”等过时/调试文案）、C3（输入边沿队列）、E4（匿名 401 静默/去重）、E1 拆包与按需加载音频/地图（技术方案可先落地基础拆包）。
- **需要后续 grilling / 决策票**：
  - UI/HUD 信息架构与场景化渐进披露（保留哪些常驻 HUD、面板如何组织、视觉风格）；
  - 单人可玩形态与对局节奏（Bot/PvE/训练营/空房填充/默认模式与地图）；
  - 美术与资产路线（程序化精修 vs CC0 vs 改形）及 2km 关卡内容密度；
  - 第一人称手感/相机参数与反馈强度（bob/sway/recoil/ADS 过渡/震屏/命中确认）；
  - 音效设计验收方式与真实 GPU 三档性能门槛；
  - 玩法长线目标（成长/解锁 vs 竞技全解锁）。
- **关联文档**：`docs/dev/render-benchmark.md`、`docs/dev/model-rendering.md`、`docs/dev/model-assets-report.md`、`docs/dev/m4-e2e-checklist.md`、`docs/dev/playable-loop.md`、`docs/dev/research/saltline-render.md`（可借鉴的程序化材质/音频思路）以及既有 Canvas 调研。

---

## 7. 未验证项与环境限制

1. **真实 GPU 帧率**：本机 SwiftShader 软件渲染，三档 FPS（3–13fps）与后处理 p95 超 2ms 只代表软件基线；RTX 3060 / GTX 1050 / 核显目标未验证，需真机复测。
2. **真实多人对战**：本次只用一个浏览器 demo 账号；256 人房实际并发、AOI 远端实体渲染、击杀/命中/死亡/倒地/拖拽救起/重生、占点票数推进、载具驾驶/炮塔/直升机、破坏（C4/火箭/坍塌/碎片）未在本次真实试玩中触发；既有 Playwright/Go 测试覆盖见 `m4-e2e-checklist.md`，但本次未重跑全量 E2E。
3. **对局结算与战绩入库**：30 分钟/500 票且单人空房，无法触发 MatchEnded/MatchSettlement；仅验证 StatsPanel 空战绩展示。
4. **音效主观质量**：headless 无扬声器，只验证 AudioContext running、关键音 5/5 预加载、开火/换弹无错误；音质、空间感、混音音量未试听。
5. **语音双端通话**：仅确认语音面板可用/未启用；未开两个标签页做麦克风互听（既有 `npm run test:e2e:voice` 可覆盖）。
6. **破坏/可交互物**：调试接口显示 261 个可破坏部件完好，未在真实输入中触发破坏；放置物/工兵/侦察无人机/特殊兵种仅确认 HUD 组件存在与默认状态，未完整交互。
7. **输入延迟真机**：低帧下观测到 `page.keyboard.press` 丢失；高帧硬件上是否仍丢点按未验证（根因代码轮询架构，风险仍在）。
8. **移动端/触屏/手柄**：不在范围，未验证。

---

## 8. 附件清单

`docs/dev/research/client-audit-assets/`：

| 文件 | 内容 |
| --- | --- |
| `login-landing.png` | 登录页 + 默认常驻右侧调试面板 + 2km 鸟瞰背景 |
| `servers-after-login.png` | 登录后左侧面板：账号/改密在前，服务器在折叠下方；右侧调试常驻 |
| `joined-overview-1440.png` | 进入游戏默认状态：鸟瞰相机 + 左/中/右/下四块 UI 覆盖 |
| `first-person-hud-1440.png` | 第一人称 HUD 与面板同时覆盖（1440×900） |
| `first-person-hud-1024x600.png` | 短屏 1024×600：中心面板溢出屏底、右侧重叠、HUD 大面积遮挡 |
| `first-person-clean-void.png` | 隐藏所有 DOM 后第一人称：相机在错误位置/地形外（蓝底虚空）+ 灰块 M4 |
| `first-person-ads.png` | ADS 开镜：灰色枪模占据屏幕中心 |
| `first-person-social.png` | 聊天/标记/小队/语音/指挥面板叠加在第一人称上 |
| `world-overview-clean.png` | 隐藏 DOM 的 2km 全图鸟瞰：大片平色草地 + 稀疏灰盒 |
| `world-blue-spawn-clean.png` | 蓝方出生区干净视角：平坦空地、树与少量道具 |
| `world-cp-b-clean.png` | 据点 B 干净视角：零散建筑白盒，无道路/纹理 |
| `panel-stats-squad.png` | 左侧面板滚动到战绩/小队后的状态（小队自己距离 500m 异常） |
| `panel-voice.png` | 左侧面板滚动到语音/音频设置 |
| `metrics.json` | 量化数据：加载/包体/遮挡坐标/画质档位/输入测试/位置纠偏/错误日志/基准摘要 |

复现/核查命令参考（不修改业务代码）：

```bash
# 查看本地栈
docker compose --env-file /tmp/opencode/bbplay.conf ps
curl -sk https://localhost/api/health
# 构建产物（在 research worktree）
cd client && npm ci && npm run build
# 截图与指标对应的浏览器试玩脚本为一次性审计脚本，核心接口：
# window.__worldDebug.getStats()/getQuality()/getCamera()
# window.__netDebug.getDebug()（displayedPos / authoritativePos / corrections / combat / match）
# window.__renderBenchmarkJson
```
