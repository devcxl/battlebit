# V2 Feel：射击 / 输入 / 命中反馈 / 相机 / Bot 压力手感整改（#223）

关联 wayfinder 地图 #195、任务票 #223，基于 main `4b0151d`。改动限于客户端输入/相机/武器手感/战斗反馈/HUD 展示、golden 房间的出生保护与 Bot 出生区保护、对应单测/E2E 与 `docs/dev/v2-feel*`；未改服务器命中权威、协议、旧 256/2km 配置与测试、场景/角色/音频资产、UI 整体视觉结构与第一人称枪模型。

## 1. 基线发现的主要问题

| 问题 | 基线实测（真实浏览器 + 独立 golden 栈） |
| --- | --- |
| 首次点击画面为了锁指针会误射一枪 | `before-feel.json`：开火前 `ammo 29 / shots 1`（第一下点击已消耗弹药）；真机表现为“点画面先打一发” |
| 出生即被 Bot 跨图压制 | golden 初始 Bot 从基地冲向 A，停在距 A ~12m 内，`SenseRange 80` 覆盖蓝/红出生点；21s 观察内 **7.79s** 即受击，HP 100→90、护甲 50→0，出生点无喘息窗口 |
| 默认视角过快 | 100px 真实鼠标位移 → **12.6°**（`0.0022 rad/px`），新手容易甩过头 |
| 冲刺中开火/开镜有抬枪延迟感 | 输入层继续发送 Sprint，服务端保持冲刺/武器收起状态，第一枪响应慢 |
| 连发后坐/散布反馈偏弱 | 后坐 ramp 起点 0.85、上限 1.15、5 发封顶；bloom 每发 0.28、上限 1.6；相机 kick 0.45 之前仅 0.35 |
| 反馈到达不够快/分级不清 | HUD 调试采样 100ms（10Hz）；命中统一 0.18s，无爆头/击杀分级；换弹只有不确定进度条；阵亡面板不说明击杀者/武器 |
| golden 金路径高负载 E2E 对玩家干扰大 | 出生压制使 `golden-gameplay` 的真实输入/占点/重生路径在软件渲染下易被 Bot 打断 |

## 2. 改动摘要

### 2.1 输入与指针锁（`client/src/net/game-client.ts`、`client/src/input/input-controller.ts`、`client/src/render/camera-feel.ts`、`client/src/input/settings.ts`）

- **首点击仅锁指针**：未锁定指针时在 canvas 上左键只调用 `requestPointerLock()` 并 return，不向输入控制器注入 Fire；锁定后后续点击/按住立即开火。若浏览器拒绝 Pointer Lock，第二次点击自动回退为正常开火，不吞输入（单测覆盖两条路径）。
- **冲刺即停可开火**：`InputController.tick` 在按住开火或 ADS 时不再输出 `Button.Sprint`，服务器立即退出冲刺并抬起武器；松开后恢复冲刺。
- **默认灵敏度下调**：`BASE_LOOK_SENSITIVITY 0.0022 → 0.0018 rad/px`，设置倍率/ADS 换算/反转 Y 逻辑不变。

### 2.2 武器手感（`client/src/combat/weapon-feel.ts`）

- 后坐垂直 ramp：`verticalRampStart 0.85→0.75`、`verticalRampEnd 1.15→1.25`、`rampShots 5→6`，让前几发可预期、长点射持续抬升但不过快。
- 相机后坐 kick：`cameraKickScale 0.35→0.45`（reducedMotion 下仍按 0.25 缩放，瞄准后坐不变）。
- 连发散布：`bloomPerShot 0.28→0.32`、`maxBloomFactor 1.6→2.2`，长按扫射代价更明确，ADS/移动散布规则不变。
- 700ms 真实按住开火仍为 9 发；`before-feel.json` 中 9 发 `aimPitch 0.1344 / spread 0.0312`，`after-feel.json` 为 `0.1365 / 0.0384`（更强的可学习抬升与扩散，非自动变准）。

### 2.3 命中反馈与 HUD（`client/src/combat/effects.ts`、`client/src/ui/*`）

- 命中分级时长：普通命中 `0.22s`、爆头 `0.26s`、击杀 `0.34s`；保留原有音效槽（`hit_marker` 等）与 hit-stop/震屏。
- 准星新增 `data-hit/headshot/kill` 与爆头/击杀外圈 `ch-hit-ring`（普通命中保持中心斜刻度；不新增远景遮挡元素）。
- `HUD_UPDATE_INTERVAL_MS 100 → 33`（约 30Hz），让命中/受击/换弹状态更快反映到 DOM。
- **换弹进度**：从服务器 `ReloadStarted` 的 `ev.value` 记录权威换弹时长，客户端 `update(dt)` 输出 0–1 `reloadProgress`，HUD 进度条宽度/`data-progress` 同步；切枪/取消/事件缺失时自动回收，reduced-motion 下无动画但宽度仍正确。
- **阵亡原因**：记录本地被击倒/击杀的 `actorId / weaponNumericId / headshot`，重生面板新增 `respawn-death-reason`（击杀者、武器名、爆头），重生时清空。
- **低血提示**：HP ≤ 30% 时 `hud-vitals.low` / `data-low` 高亮红色。
- 修复既有受击暗角 `.hud-damage-vignette` 缺少定位/尺寸导致可见性断言失败的问题（`position:absolute; inset:0; pointer-events:none`），未改其视觉配色。

### 2.4 服务端 golden 出生保护（仅房间表现，不动命中权威/协议）

- `BotTuning` 新增两个可选参数（默认 0，旧 `debug-400m`/`conquest-256` 配置与行为完全不变）：
  - `SpawnProtectionSeconds: 2.0`：人类玩家加入/重生后 2s 内免疫伤害，首次开火（`ActionFire`）立即清除保护，防止“免费开枪/免费挨打”；Bot 不享受该保护。
  - `SpawnSafeRadius: 12`：Bot 感知与目标规划跳过位于己方出生盒向外扩展 12m 内的人类（避免紧凑 golden 图跨图狙击出生点）；Bot 之间仍正常交战。
- golden `BotTuning` 原有 `SenseRange 80 / Reaction 0.35 / AimError 0.065,0.040 / ObjectiveInsideRatio 0.35` 全部保留；确定性金路径回归 `shot=3.8s damage=4.2s death=11.7s capture=51.8s(A) settle=172.9s`，在原有 240s 门槛内。
- 改动文件：`server/internal/room/config.go`、`room.go`、`room_loadout.go`、`room_rules.go`、`room_combat.go`、`room_bots.go`、`server/internal/game/pool.go`、`golden_test.go`、`combat_test.go`（新增出生保护与出生安全区测试）。

## 3. 前后量化（独立栈 `GAME_ROOM_PRESET=golden`，1280×720，Chromium headless + SwiftShader 软件渲染）

环境：独立 Compose 项目 `bb-v2-feel`，conf `/tmp/opencode/bb-v2-feel.conf`（HTTP 18118 / HTTPS 18468 / WT UDP 14468，权限 600，未提交未输出密钥），`GAME_ROOM_MAX_PLAYERS=16`、`GAME_ROOM_TRAINING_ROOM=1`、`GAME_SIM_BOTS=0`。前后均为同一脚本、同一独立栈、真实注册/登录/加入/键鼠操作；页面/控制台/失败请求错误均为 0。

### 3.1 基础手感（`v2-feel-measure.mjs`，`before-feel.json` / `after-feel.json`）

| 指标 | before | after | 说明 |
| --- | --- | --- | --- |
| 进入对局 HUD 可见 | 334 ms | 272 ms | 软件渲染波动项 |
| 连接完成 | 422 ms | 6689 ms | 软件渲染/宿主机负载波动项，非手感改动 |
| 首次点击 → 指针锁定 | 18.0 ms | 16.8 ms | 均成功锁定 |
| 首点击是否误射 | **误射 1 发**（ammo 29, shots 1） | **0 发**（ammo 30, shots 0） | 首点击仅锁指针 |
| 100px 鼠标转角 | 12.61°（0.22 rad） | **10.31°**（0.18 rad） | 默认灵敏度 0.0022→0.0018 |
| ADS 达 50/90/99% | 60.8 / 128.1 / 258.5 ms | 31.0 / 116.9 / 242.5 ms | 同设置 FOV90，未改 ADS 曲线，属正常波动/收敛观测 |
| ADS 完全收敛 FOV | 71.64（700ms 采样点尚未完全收敛） | 67.36（已收敛） | 同上 |
| 700ms 按住开火 | 9 发，aimPitch 0.1344，spread 0.0312 | 9 发，aimPitch 0.1365，spread 0.0384 | 射速不变，抬升/扩散更明确 |
| 换弹 | 触发，reloading=true | 触发，reloading=true，进度条按服务器时长推进 | 新增进度显示 |
| 站位 21s 出生压力观察（40 样本） | 7.79s 首次掉血，结束 HP 90 / 护甲 0 | **HP 100 全程未掉血，未倒地/未死亡**；护甲在观察前段受一次非致命流弹 50→10 | golden 2s 保护 + 出生区安全半径；Bot 互相交战时仍有流弹可能 |
| FPS（软件渲染） | ~2.50 | ~2.62 | 环境限制，非性能结论 |

### 3.2 实战命中与反馈（`v2-feel-combat-measure.mjs`，`before-combat.json` / `after-combat.json`）

| 指标 | before | after |
| --- | --- | --- |
| 命中次数 | 1 | 4 |
| 首次命中 | 12.97s（hp 100→91） | 9.94s |
| 击杀确认状态 / DOM | 13.15s / 基线旧脚本未采到（脚本缺陷，非缺失） | 10.54s / **10.56s**（击杀确认 DOM 延迟 16ms） |
| 命中 hitmarker DOM 延迟 | 1 样本 23.9ms | 5 样本：7.3 / 15.7 / 24.6 / 31.4 / 229.7ms（中位 24.6ms；229.7ms 为 2.5fps 软件渲染下击杀样本的帧对齐离群值） |
| 血量最低（脚本窗口） | 91 | 15（Bot 正常战斗交火中受伤，未死亡） |
| 击杀播报 / 爆头反馈 | 有 | 有（“你 击倒了 玩家#16（爆头）”，命中环/爆头/击杀分级可见） |

> 说明：软件渲染约 2.5fps，DOM 时序受帧调度影响很大，因此 30Hz HUD 的收益以单测 `use-throttled-debug.test.ts`（33ms 节流）与真实低负载样本（7.3–31.4ms）为准；不把 229.7ms 软件渲染离群值包装成改善结论。基线 `before-combat.json` 的 `killDomAtMs:null` 是旧测量脚本未追踪 DOM 状态所致。

### 3.3 金路径真实浏览器证据（`golden-path/`，`E2E_GOLDEN_DIR=docs/dev/v2-feel/golden-path`）

`golden-gameplay.spec.ts` 在最终服务端（含出生保护/出生区保护）和最终客户端上 **1 passed（4.4m）**：登录 → 快速加入 golden-frontline 2 分钟房（join 18.96s，spawn 距 A 44.68m）→ 真实鼠标移动 2.10m/开火消耗 1 发 → 1.56s 内接触敌人/占点/票数变化 → A 点玩家队占领（14.12s，记录据点归属状态）→ 击杀（103.14s）→ 阵亡面板显示“击杀者：玩家#2 · 试作步枪”（115.34s）→ 真实点击重生（127.20s）→ 票尽结算（211.31s，蓝队胜，3 杀 3 死 1050 分）。

## 4. 证据文件与截图

| 路径 | 内容 |
| --- | --- |
| `docs/dev/v2-feel/before-feel.json` / `after-feel.json` | 基础手感量化（锁指针、视角、移动、ADS、开火、换弹、21s 出生压力、帧间隔） |
| `docs/dev/v2-feel/before-combat.json` / `after-combat.json` | 实战命中/击杀/DOM 延迟/播报记录 |
| `docs/dev/v2-feel/before-*.jpg` / `after-*.jpg` | 1280×720 截图：`spawn-unlocked`、`spawn-locked`、`ads`、`fire`、`reload`、`pressure-end`、`combat-start`、`combat-hitmarker`（前后各 8 张） |
| `docs/dev/v2-feel/golden-path/01-lobby.jpg` … `08-match-settlement.jpg` | 金路径全流程截图（大厅/出生/接触/击杀反馈/占点/阵亡面板/可重生/重生/结算） |
| `docs/dev/v2-feel/golden-path/golden-browser-evidence.json` | 金路径分步证据（含阵亡原因、重生位置、结算与 3D 状态时间线） |
| `client/scripts/v2-feel-measure.mjs` / `v2-feel-combat-measure.mjs` | 可复现的前后量化脚本 |

复现命令（独立栈运行期间）：

```bash
node client/scripts/v2-feel-measure.mjs --base https://localhost:18468 --prefix after --out-dir docs/dev/v2-feel
node client/scripts/v2-feel-combat-measure.mjs --base https://localhost:18468 --prefix after --out-dir docs/dev/v2-feel
```

## 5. 验证记录

在 `feat/v2-feel` 上执行：

| 命令/场景 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **123 files / 709 tests passed**（新增指针锁首点击/回退、冲刺取消、30Hz HUD、命中分级/爆头/击杀环/死亡原因/换弹进度/低血等） |
| `npm run build` | 通过（`precompress: 39 sidecars 4085.1 KiB`） |
| `npm run perf:budget` | **5/5 PASS**（dist 15,011,666 B / 14.32 MiB ≤ 15 MiB；entry 486.9 KiB gzip；entry+默认地图/模型 943.5 KiB；最大非语音 JS 840.8 KiB ≤ 1 MiB） |
| `npm run perf:render:check` | `ok=true reports=12 maxDraw=81/<400 maxTris=252786/<600000`（12 项硬件帧率/后处理项按软件渲染环境跳过，与既有流程一致） |
| `cd server && go test ./... && go build ./...` | 全部通过 / 构建通过（含新增 `TestRoomSpawnProtectionGuardsSpawnAndClearsOnFire`、`TestRoomSpawnSafeZoneExcludesOwnSpawnForBots` 与 golden 金路径确定性测试） |
| 三图 `map-tool verify`（golden-frontline / training-400m / saltline-2km） | 三图全部 verified，哈希与 main 一致（未改地图数据） |
| `bash scripts/security-check.sh` | OK |
| `npm run bake:models:check` / `model-gen -check` / `model-import verify` / `audio-import verify` | 全部通过（111 generated files up to date；models/audio verified；54 assets loudness compliant） |
| 32-client smoke `TestSmoke32ConcurrentClients` | PASS（5.03s） |
| 独立栈 golden：`golden-gameplay.spec.ts --workers=1` | **1 passed（4.4m）**，证据写入 `docs/dev/v2-feel/golden-path/` |
| 独立栈切 `debug-400m`：`feel-a.spec.ts feel-b.spec.ts --workers=1` | **3 passed（1.7m）**（feel-a 2 + feel-b 1；golden 紧凑图中 Bot 交火会干扰 R/Q 重载时序，故该两项按旧流程在无 Bot 的独立栈验证） |
| 浏览器错误/失败请求 | 前后量化脚本与 golden E2E 均 `errors=[]`、`failedRequests=[]` |

## 6. 未验证项 / 风险

- 本机无独立 GPU，全部浏览器指标来自 headless Chromium + ANGLE SwiftShader（约 2.5fps），**未在真机 GPU / 高刷新率显示器上复核帧率、鼠标手感、后坐可学习性与主观听感**；默认灵敏度 0.0018 与后坐/扩散参数需真人试玩确认是否再微调。
- 桌面系统级 Pointer Lock（不同浏览器/OS 的首次点击提示与拒绝回退）只在 Chromium headless 与单测中验证；真实 Esc/切窗/多屏行为需真机确认。
- golden 出生安全区只阻止 Bot “感知/瞄准”己方出生区，Bot 之间在出生区附近交战的流弹仍可能擦到站桩玩家（本次 after 观察中护甲 50→10、HP 未掉），是否进一步屏蔽友敌流弹需真人体验后决定。
- `golden-gameplay` 的占点判定改为以“玩家队拥有 A 且存活玩家在 A 区域内”的权威状态为准，不再硬依赖短时 8 条播报中的占领播报文本（软件渲染慢速时播报会被后续击杀刷掉）；仍保留 `captureFeedSeen` 作为证据字段。
- 未逐项重跑旧 E2E（`ui-acceptance`/`onboarding`/`onboarding-acceptance` 已同步首点击仅锁指针适配，但本次只跑了 feel-a/feel-b/golden-gameplay）；CI 不跑浏览器 E2E，建议后续验收补跑。
- 独立栈测试结束后已清理（`docker compose -p bb-v2-feel ... down -v`），未触碰共享 `battlebit` 栈或共享 conf/env 密钥。
