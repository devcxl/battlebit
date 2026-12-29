# 性能验收报告 — 基线 vs 结果、预算核对与运行时证据（#166）

- 日期：2026-12-29
- 验收基线：最新 `main`（`0a59a0e`，含 #164 性能 A PR #178、#165 性能 B PR #188、#150/#151 视觉、#153/#154 手感、#157/#158/#162 UI/引导、#168/#169/#184 音效）
- 关联：地图 #139、决议 #146、审计 #141、#152 视觉验收、#164、#165
- 独立环境：Compose project `bb-t166`（`/tmp/opencode/bb166.env` 仅存 `/tmp`，端口 HTTP 18094 / HTTPS 18454 / WT UDP 14444；未触碰共享 `battlebit` 与其他 worktree 栈），验收结束后已 `down` 清理
- 浏览器/机器：`/usr/bin/chromium` headless + ANGLE SwiftShader 软件 WebGL；AMD Ryzen 7 5700X / 32GB / 本机无独立 GPU；本机回环网络
- 证据目录：`docs/dev/performance-acceptance/`（`perf-budget.json`、`loading-budget.json`、`render-benchmark.json`、`render-budget-assertion.json`、`soak.json`、`quality-tiers.json`、`quality-notice.jpg`、`e2e-summary.json`，约 0.5 MB）

## 1. 结论

**验收通过（范围：本机回环 + headless Chromium/SwiftShader + 独立 Compose 栈；真机 GPU/公网/低端机未验证）。**

- 首屏包体/加载全部达标：`dist` 11.43 MiB（≤15）、入口 gzip 402.4 KiB（≤1.5 MiB）、入口+默认地图/模型 gzip 830.6 KiB（≤1.5 MiB）、首屏请求 15（基线 57）、首屏 0 WAV、匿名 console/page error 与失败请求 0、无 `/api/auth/refresh` 请求（E4 噪音清零）。
- 加载时间达标：可交互 204.6–906.9 ms（≤2s）、世界就绪 879.8–967.1 ms（≤5s）。
- 256 实体 + 64/80 破坏部件 + 3 坍塌 + 512 粒子压力 12 组（2 图 × 3 档 × 2 机位）：draw calls max **81 < 400**、可见三角形 max **252,786 < 600k**、页面/模型错误 0、模型无 fallback、碎块/粒子池 `runtimeObjectAllocations=0`；12/12 计数预算通过。SwiftShader 下 high/medium 后处理 p95 6.7–16.2ms 与 fps 2.3–5.2 如实标记 `environment-skipped`（阈值未放宽，真机 GPU 未验证）。
- 10 分钟 soak（608s，61 次采样）：GC 后 JS Heap 12.97→15.02MB（+2.05MB / 1.158×，峰值 17.02MB），事件监听 242→242、DOM 节点 794→794、Documents=1；粒子 512/512、碎块池峰值 174/256，零运行时对象分配；SwiftShader 下自动降档至 level 5 / 分辨率 0.6，但用户显式 `medium` 偏好保持不变；提示文案与 `role=status` 已实测。
- 回归：typecheck/660 单测/build/perf:budget、Go 测试+构建（含协议 golden）、perf-loading/ui-lobby/ui-hud/feel-a/feel-b/onboarding/audio/playable E2E 全部通过；无阻塞问题。

## 2. 包体与首屏加载（基线 vs 结果）

基线来源：审计 #141（`docs/dev/research/perf-a-assets/`、决议 #146）与 `docs/dev/client-loading-budget.md` §4；结果为本票 `bb-t166` 独立实测（`loading-budget.json` 3 次 + `perf-budget.json`）。

| 指标 | 审计 #141 基线 | #164/#152 参考 | 本票结果（最新 main） | 预算/判定 |
| --- | ---: | ---: | ---: | --- |
| `dist` 总量 | 23 MB（拆包前 ~39.2 MB） | 11.28 MiB | **11.43 MiB（11,986,306 B）** | ≤15 MiB ✅ |
| 入口关键 gzip 传输 | 2.92 MB gzip JS | 374 KiB | **402.4 KiB（412,028 B）** | ≤1.5 MiB ✅ |
| 入口+地图/模型 gzip 传输 | ~3.5 MB（含 50 WAV） | 802.2 KiB | **830.6 KiB（850,509 B）** | ≤1.5 MiB ✅ |
| 最大非语音 JS chunk | — | 632.3 KiB | **706.7 KiB（723,708 B）** | ≤1 MiB ✅ |
| dist 含原始 15MB 地图包 | 是（`render-*.js` 15.5MB） | 否 | **否** | 不得存在 ✅ |
| 首屏请求数 | 57（含 50 WAV） | 15 | **15** | 无 15MB 包/无 WAV ✅ |
| 首屏核心传输 / 解码 | 3.50 MB / 17.99 MB 总量 | ~341 KB / 1.52 MB | **374,741 B / 1,665,138 B** | ≤1.5 MiB ✅ |
| 首屏地图+模型传输 / 解码 | 含在总量内 | ~360 KB / 416 KB | **436,929 B / 492,862 B** | ≤1.5 MiB ✅ |
| 首屏 WAV 请求 | 50（~750 KB） | 0 | **0（解锁前）** | 必须 0 ✅ |
| DOMContentLoaded | 188 ms | 107–161 ms | **133.2–180.3 ms** | — |
| 首屏可交互 | 397 ms（登录表单，无正式 marker） | 901 ms 冷启动 | **906.9 ms 冷 / 207 / 204.6 ms 热** | ≤2s ✅ |
| 世界就绪 | 979 ms | 710–903 ms | **896.8 / 967.1 / 879.8 ms** | ≤5s ✅ |
| 匿名 console error / 401 | 2 条 `POST /api/auth/refresh 401` | 0 | **0（无 refresh 请求、无 page error/失败请求）** | 必须 0 ✅ |

首屏 15 个请求：HTML、1 CSS、7 JS chunk、`render.meta.json`、`terrain.bin.gz`、`source.order.json`、`models.baked.json.gz`、`/api/health`；无 `render.json`/`collision.json` 原包、无 WAV、无 4xx/5xx（见 `loading-budget.json` `requests`）。

## 3. 渲染压力基准（256 实体 + 破坏 + 512 粒子）

命令：`render-benchmark.mjs --maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview --entities 256 --duration 4000 --warmup 500`（1280×720、DPR=1、SwiftShader），12 组写入 `render-benchmark.json`，独立断言写入 `render-budget-assertion.json`（`ok=true`，`hardwareVerified=0`，`environmentSkipped=12`）。

| 地图 | 档位 | 机位 | draw max | 三角形 max | 后处理 p50/p95 (ms) | FPS（SwiftShader） | 判定 |
| --- | --- | --- | ---: | ---: | --- | ---: | --- |
| saltline-2km | high | center / overview | 75 / 81 | 252,786 / 191,346 | 5.8/10.3 · 4.8/8.6 | 4.49 / 5.19 | draw✅ tri✅ post 环境跳过 |
| saltline-2km | medium | center / overview | 75 / 81 | 252,786 / 191,346 | 4.6/11.4 · 4.8/10.4 | 4.70 / 4.63 | draw✅ tri✅ post 环境跳过 |
| saltline-2km | low | center / overview | 75 / 81 | 252,786 / 191,346 | 0 / 0（关闭） | 3.47 / 3.87 | 达标 ✅ |
| training-400m | high | center / overview | 71 / 79 | 209,262 / 232,926 | 4.6/6.7 · 4.8/8.4 | 4.86 / 4.87 | draw✅ tri✅ post 环境跳过 |
| training-400m | medium | center / overview | 71 / 79 | 209,262 / 232,926 | 5.9/11.6 · 9.0/16.2 | 3.46 / 3.38 | draw✅ tri✅ post 环境跳过 |
| training-400m | low | center / overview | 71 / 79 | 209,262 / 232,926 | 0 / 0（关闭） | 2.44 / 2.27 | 达标 ✅ |

- 压力状态：所有组 `errors=0`、模型 `fallback=false`；2km 碎块 `debrisActive=256/256`、400m 40；粒子 `512/512`；碎块/粒子池 `runtimeObjectAllocations=0`；Shader 预热 `compiled=true`（25.1–52.9ms，`world/weapon/postprocess`，low 档无 postprocess）。
- 与基线对比：#152 基线（同 SwiftShader，无 512 粒子压力）draw max 80、三角形 max 246,642、后处理 p95 520–730ms、fps 1.4–2.1；#165（含 512 粒子）draw max 81、三角形 252,786、后处理 p95 7.3–10.4ms、fps 2.5–5.8。本票结果与 #165 一致（+1 draw / +6,144 三角形=512×12 粒子单批；后处理 p95 6.7–16.2ms 为 SwiftShader 波动，仍远低于基线软件峰值）。
- **诚实标注**：SwiftShader 下 high/medium 后处理 p95 仍 >2ms（p50 4.6–9.0ms），软件光栅化帧率不代表硬件；断言将后处理 p95 与帧率标记为 `environment-skipped`，未放宽阈值，也未宣称通过。`low` 档后处理关闭、计数与稳定性全部通过。

## 4. 10 分钟运行时 Soak、内存/GC、画质与提示

`runtime-soak.mjs --duration 600 --interval 10 --quality medium --map saltline-2km`（独立栈，608s、61 次采样；采样期间周期切换机位、触发 512 粒子压力与每 6 周期重放 40 个破坏部件；首尾 CDP `HeapProfiler.collectGarbage`）：

| 指标 | 结果 | 说明 |
| --- | --- | --- |
| 首屏可交互 / 世界就绪 | **1115.1 ms / 3138.3 ms** | ≤2s / ≤5s；当时同机有其他 E2E 高负载，仍达标（#165：667.4 / 2238ms） |
| JS Heap（GC 后） | **12.97MB → 15.02MB**（+2.05MB，1.158×；峰值 17.02MB） | #165：12.99→15.01MB（+2.02MB），一致 |
| `performance.memory.usedJSHeapSize` | 末值 42.4MB | 与 #165 一致 |
| JS 事件监听 | 242 → 242（瞬时峰值 442） | 无泄漏 |
| DOM 节点 / Documents | 794 → 794（峰值 800）/ 1 | 无泄漏 |
| WebGL geometries | 38 稳定 | — |
| 粒子池 | 512/512 active，spawned 98,604 / reused 98,092，**runtimeObjectAllocations=0** | 固定容量复用 |
| 碎块池 | capacity 256，peakActive 174，spawned 1,740 / reused 1,566，**runtimeObjectAllocations=0** | 无运行时分配 |
| 自动降档/动态分辨率 | SwiftShader 下 `degradationLevel=5`、`resolutionScale=0.6`；`preference/tier` 仍为 `medium`、`detectedTier=low` | 不覆盖用户显式画质偏好 |
| 提示行为 | `quality-notice.jpg` 实测显示「帧率偏低，已自动降档（第 1 级）：关闭泛光/后处理抗锯齿。可在设置/调试面板手动选择画质。」，`role=status`，`pointer-events:none` | 非阻塞、自动消失语义由 #165 单测/组件覆盖 |
| 错误 | 页面/console/失败请求/HTTP≥400 均为 **0**，`ok=true` | — |

三档行为实测（`quality-tiers.json`，`?quality=low|medium|high`）：三档 `preference` 与 `tier` 均保持显式选择，`detectedTier=low`（SwiftShader 自动检测）；low 后处理关闭（p95=0），medium/high 后处理开启（见基准表）；三档均无页面错误。`quality-notice.jpg` 取自 medium 档自动降档第 1 级时。

## 5. 回归验证

```bash
npm run typecheck && npm test -- run && npm run build && npm run perf:budget -- --out docs/dev/performance-acceptance/perf-budget.json
# ✅ typecheck 通过；117 files / 660 tests passed；build+precompress 通过；perf-budget 5/5 PASS
cd server && go test ./... && go build ./...
# ✅ 全部 Go 包通过（含 shared/protocol golden）；build 通过
node client/scripts/loading-budget.mjs --base https://localhost:18454 --out docs/dev/performance-acceptance/loading-budget.json --runs 3
# ✅ 3/3 全部 checks true
node client/scripts/render-benchmark.mjs --base https://localhost:18454 --out docs/dev/performance-acceptance/render-benchmark.json --maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview --entities 256 --duration 4000 --warmup 500
# ✅ 12/12 完成，内置预算断言 ok=true
cd client && node scripts/render-budget-check.mjs ../docs/dev/performance-acceptance/render-benchmark.json --out ../docs/dev/performance-acceptance/render-budget-assertion.json
# ✅ ok=true maxDraw=81/<400 maxTris=252786/<600000 environmentSkipped=12
node client/scripts/runtime-soak.mjs --base https://localhost:18454 --out docs/dev/performance-acceptance/soak.json --duration 600 --interval 10 --quality medium --map saltline-2km
# ✅ ok=true duration=608s samples=61 heapGrowth=2046460 listeners=242→242 errors=0
```

E2E（独立栈 `bb-t166` + 独立 preview `127.0.0.1:4186`，依次运行，`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium`）：

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| `perf-loading` + `ui-lobby` + `ui-hud` | **9 passed** | 首屏紧凑懒加载/无 WAV/零错误、加载失败重试/模型降级、快速加入/菜单/设置、HUD 三视口 |
| `feel-a` + `feel-b` | **3 passed（2.3m）** | 独立运行通过；并发两个 Playwright 进程会争用 `client/test-results` 产物目录，属测试执行方式问题 |
| `onboarding` | **1 passed（1.4m）** | 重建全新 `conquest-256` game 后通过 |
| `audio`（preview 4186） | **6 passed（3.0m）** | 解锁前零 WAV、解锁后懒加载、混音/空间/降级/触发 |
| `playable`（`debug-400m` 32人/75s） | **1 passed（1.9m）** | 登录→加入→移动/射击→占点→标记→容量排队→结算；跑完切回 `conquest-256` |

过程记录（不隐藏）：首次跑 `perf-loading/ui-lobby/ui-hud/onboarding` 时因栈已运行，onboarding 断言官方房票数 500 但实际 485.8 失败；重启 game 后重跑单独通过。首次全量单测与 docker 构建并行时出现 1 例 App 新手引导卡片时序失败，单独与全量重跑 660/660 通过。高负载下 onboarding 的训练场自动寻路曾被 Bot 击杀且未重生导致超时，系统负载降低后 1.4m 通过；属慢软件渲染/测试鲁棒性的非阻塞 flake。详见 `e2e-summary.json`。

## 6. 环境限制与未验证项

- **真机 GPU 未验证**：本机无独立 GPU，Chromium 仅 SwiftShader。`low` 核显流畅、`medium` 1080p 60fps/p95≤16.7ms、`high` 1440p 60fps 以及真机后处理 p95≤2ms 均待真机复测；SwiftShader 的 FPS/后处理 p95 仅用于计数/稳定性/相对改善验证，基准断言已标记 `environment-skipped`，不得作为硬件达标结论。
- **公网/低端机/弱网加载未验证**：首屏可交互/世界就绪与传输体积为本机回环 + 宽带基准；低端 CPU/内存、4G/高延迟网络、旧浏览器（缺少 `DecompressionStream` 的可重试错误路径由单测覆盖）未实测。
- **高刷/真实输入设备**：120/144Hz 手感、桌面真实 Pointer Lock、真实扬声器音频主观听感沿用 #152/#153/#169 未验证项。
- **长局多客户端网络全链路**：10 分钟 soak 为单浏览器世界/破坏/粒子/对象池压力；256 人长局网络/语音全链路未在本票覆盖。
- **测试环境 flake**：见 §5 过程记录；不影响验收结论，但建议后续测试加固（onboarding 自动寻路增加死亡重生处理、E2E 串行执行）。
- 预压缩 sidecar 依赖部署侧（Caddy `precompressed` 等）配置；非 Caddy 未实测。
