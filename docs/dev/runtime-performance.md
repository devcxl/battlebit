# 运行时性能、对象池、画质档与压力基准预算断言（#165）

- 关联：决议 #146、调研 #140 §6.5、审计 #141 E2/E3/E4、#150 视觉 A、#151 视觉 B、#152 视觉验收、#153 手感输入、#158 UI tokens、#164 拆包/懒加载
- 范围：客户端运行时/主线程、React 订阅与 10Hz 边界、逻辑固定步长补偿、对象池/复用、Shader 预热、画质三档与动态降级、256 实体 + 破坏/粒子压力基准与预算断言
- 不修改：协议、服务端权威逻辑、音频资产、地图/渲染内容风格、模型资产；`#139` 地图票未改动
- 证据：`docs/dev/runtime-performance/`（`render-benchmark.json`、`render-budget-assertion.json`、`soak.json`）

## 1. 运行时与主线程优化

| 问题 | 落地改动 | 代码位置 |
| --- | --- | --- |
| 每帧/10Hz React 整树刷新 | `WorldStore` 新增细粒度选择器 `useWorldStoreSelector`；`App` 在调试面板关闭时只订阅 `status/error` 字符串与 `qualityNotice`，不再因 10Hz `stats`/破坏汇总整树重渲染；调试面板打开时才订阅完整 `WorldUiState`。 | `client/src/state/use-world-store.ts`、`client/src/ui/App.tsx`、`world-store.test.tsx` |
| 10Hz 采样无效更新 | `useThrottledSessionDebug` 对 `GameSessionDebug` 深比较去重（数据未变保留旧引用），后台标签页 `visibilityState=hidden` 暂停采样，恢复可见立即补采一次；保持 10Hz 上限与现有 HUD/新手/音频行为。 | `client/src/ui/use-throttled-debug.ts`、`use-throttled-debug.test.ts` |
| 渲染卡顿拖慢逻辑/输入/网络 | `FixedStepAccumulator` 按真实时间补偿固定 60Hz 逻辑步；定时器延迟/主线程卡顿后单次最多追赶 4 步，单次累计最多 250ms，超出积压丢弃并记 `droppedMs`，避免输入洪峰；`GameSession` 继续每逻辑步发送原 `ClientInput`/推进 `InputController`/预测/手感，不改协议与预测和解。调度统计写入 `getDebug().scheduler` 与 `getSchedulerDebug()`。 | `client/src/net/fixed-step.ts`、`client/src/net/game-client.ts`、`fixed-step.test.ts`、`game-client-input.test.ts` |
| 每帧对象分配/GC 峰值 | 新增固定容量 `ParticlePool`（512 实例单 `InstancedMesh`，构造期分配槽位/几何/材质，运行时仅复用并原地写矩阵/颜色，`runtimeObjectAllocations=0`）；`DebrisPool` 既有固定容量继续复用；`CombatEffectsView` 改用 `DecalPool.getRawSlots()` / `CombatEffects.getRawTracers()` 避免每帧克隆弹孔/曳光对象，`end` 不分配，Explosion/Tracer 过期改原地压缩；`WorldRenderer` 复用 `focusVector`/`poseById` Map；`publishState()` 在渲染循环内按 10Hz 构建 UI 状态（WorldStore 仍 10Hz 尾沿发布），避免每帧构造破坏汇总/调试快照。 | `client/src/render/particle-pool.ts`、`client/src/combat/effects.ts`、`client/src/render/combat-effects-view.ts`、`client/src/render/world-renderer.ts` |
| 首帧 Shader 卡顿 | 启动时调用 `renderer.compile` 预热主场景、第一人称武器层与后处理场景（`getWarmupInfo()` 暴露 `targets/durationMs/programs/compiled/error`）；本机 SwiftShader 12 组预热 25–45ms，`compiled=true`。纹理仍按资源加载后上传，不改变紧凑/懒加载管线。 | `client/src/render/world-renderer.ts` |
| 内存泄漏/清理 | 新增 `qualityNotice` 自动隐藏定时器在 `dispose()` 清理；`ParticlePool.dispose()` 释放几何/材质/InstancedMesh；既有会话解绑、事件监听、ResizeObserver、调试 API、破坏/放置物/特殊装备/侦察/信标层销毁保持清理；玩家 ID/语音监听随会话 teardown 解绑。 | `client/src/render/world-renderer.ts`、`client/src/ui/App.tsx` |
| WebAudio/语音开销 | 不改 #164/#169：首屏零 WAV、首次手势解锁后懒加载、静音/暂停/降级路径保持；本票未新增音频逻辑或资产。 | 既有 `audio/*`、`voice/*` |

## 2. 画质三档、自动检测与动态降级

三档配置沿用 `client/src/render/quality.ts`，并补充后处理降级字段：

| 档位 | 像素预算 | DPR 上限 | 阴影 | 后处理 | Bloom/FXAA | 粒子密度 | 目标 |
| --- | ---: | ---: | --- | --- | --- | ---: | --- |
| low | 1,000,000 | 2 | 关 | 关（前向） | 关 / 关 | 0.4 | 核显/720–1080p 流畅优先 |
| medium | 1,500,000 | 2 | 1024 map / 2 帧更新 | 开（亮度/色彩输出 + 轻量 FXAA） | 关 / 开 | 0.7 | 中端独显 1080p 60fps，p95≤16.7ms |
| high | 2,300,000 | 2 | 2048 map / 2 帧更新 | 开（+ Bloom） | 开 / 开 | 1.0 | 独显 1440p 60fps 可选 |

- **自动检测**：SwiftShader/llvmpipe/software → low；`UHD Graphics`/`HD Graphics`/`GMA` 等核显 → low；RTX/Radeon RX/Apple M → high；GTX/GT/Radeon R/Iris/Vega → medium；低内存/少核心/高 DPR 进一步降档。优先级仍为 URL `?quality=` > `localStorage['battlebit.quality']` > 自动检测。
- **动态分辨率**：`DynamicResolutionController` 在 0.6–1.0 间按窗口平均帧时间调整（30 帧窗口，>20ms 降 0.05，<13ms 升 0.05）；后台标签页不采样；基准期间不采样，避免干扰基准结果。
- **自动降档阶梯**：保持 `bloom → shadowQuality → particles → resolution → shadowsOff` 顺序；第 1 步同时关闭 Bloom 与 FXAA（后处理采样降级），后续依次降低阴影分辨率/更新频率、粒子密度减半、分辨率上限 0.8、关闭阴影。档位切换重置降级与动态分辨率。
- **不打断操作的提示**：自动降档或动态分辨率降低时写入 `WorldUiState.qualityNotice`，由 `QualityNotice` 组件在 HUD 底部安全区以 `role=status`（`pointer-events:none`）展示 5 秒并自动消失，复用 #158 tokens/安全区 CSS；`dismissQualityNotice()` 可手动清除。提示**不修改用户显式选择的 `qualityPreference`**（自动降档只是运行时降级；调试/设置面板仍显示原档位与降级级数）。
- 实测证据：`docs/dev/runtime-performance/quality-notice.jpg`（`?quality=medium` 在 SwiftShader 下自动降档至 level 1 / 分辨率 0.95 时显示非阻塞提示；`preference` 仍为 `medium`，未被自动降级覆盖）。
- 后处理预算仍为 `≤2ms`，`evaluatePostProcessBudget` / `evaluateRenderBudget` 阈值未放宽；失败自动回退前向渲染并标记 `fallback`。

## 3. 压力基准与预算断言

### 3.1 脚本

- `client/scripts/render-benchmark.mjs` 扩展：
  - 256 实体（240 角色 + 16 载具）+ 可破坏部件/坍塌压力（周期性重触发以在测量期保持碎块池活跃）+ **512 粒子压力**（`setParticleStress(true)` 持续粒子上限，单批次 1 draw call / 6,144 三角形）；
  - 记录 draw calls/三角形、后处理 p50/p95/max、帧时间/FPS、预热信息、粒子池/碎块池 `runtimeObjectAllocations`、页面错误、模型 fallback、`performance.memory` 前后值；
  - 默认 `--assert 1`：内置预算断言（失败退出码 1），并将断言结果写入报告 `assertion` 字段。
- `client/scripts/render-budget-check.mjs` + `render-budget-rules.mjs`：对基准 JSON 做可复现断言并输出 `render-budget-assertion.json`。
  - **始终严格断言**：`drawCalls.max < 400`、`triangles.max < 600000`、页面/模型错误 0、模型无 fallback、实体 ≥256、帧数/指标稳定无后处理 fallback、碎块/粒子池 `runtimeObjectAllocations === 0` 且 active 有界、粒子压力 active > 0。
  - **硬件严格阈值（不放宽）**：非软件渲染器下 `postProcess.p95 <= 2ms` 且 `fps >= targetFps`；超过即 FAIL。
  - **SwiftShader/llvmpipe 环境**：帧率与后处理 p95 标记 `environment-skipped`（记录实测值与原因），不静默放宽阈值；计数/稳定性/池断言仍必须通过。
- 复现命令（独立栈 `bb-t165`，`https://localhost:18452`；或本地 preview）：

```bash
npm run build
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/render-benchmark.mjs \
  --base https://localhost:18452 --out docs/dev/runtime-performance/render-benchmark.json \
  --maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview \
  --entities 256 --duration 4000 --warmup 500
# 独立复核（读取基准 JSON，不启动浏览器）
cd client && node scripts/render-budget-check.mjs \
  ../docs/dev/runtime-performance/render-benchmark.json \
  --out ../docs/dev/runtime-performance/render-budget-assertion.json
```

### 3.2 实测结果（SwiftShader 软件渲染，帧率不代表硬件目标）

`docs/dev/runtime-performance/render-benchmark.json`（12 组：2 地图 × 3 档 × center/overview；1280×720；1280×720 DPR=1；结果全部 `errors=0`、模型无 fallback、`debrisActive` 2km 256/256、400m 40、粒子 512/512、`runtimeObjectAllocations=0`）：

| 地图 | 档位 | 机位 | draw max | 三角形 max | 后处理 p50/p95 (ms) | 帧率 (SwiftShader) | 预算 |
| --- | --- | --- | ---: | ---: | --- | ---: | --- |
| saltline-2km | high | center / overview | 75 / 81 | 252,786 / 191,346 | 4.0/7.7 · 4.6/9.2 | 4.8 / 4.9 | draw ✅ tri ✅ post 环境跳过 |
| saltline-2km | medium | center / overview | 75 / 81 | 252,786 / 191,346 | 4.2/9.9 · 4.5/7.3 | 4.9 / 5.5 | draw ✅ tri ✅ post 环境跳过 |
| saltline-2km | low | center / overview | 75 / 81 | 252,786 / 191,346 | 0 / 0（关闭） | 3.7 / 4.5 | ✅ 达标 |
| training-400m | high | center / overview | 71 / 79 | 209,262 / 232,926 | 4.3/10.4 · 3.4/8.1 | 4.8 / 5.6 | draw ✅ tri ✅ post 环境跳过 |
| training-400m | medium | center / overview | 71 / 79 | 209,262 / 232,926 | 3.4/8.7 · 3.5/7.4 | 5.3 / 5.8 | draw ✅ tri ✅ post 环境跳过 |
| training-400m | low | center / overview | 71 / 79 | 209,262 / 232,926 | 0 / 0（关闭） | 4.5 / 2.5 | ✅ 达标 |

- 预算断言：`ok=true`，12/12 组计数达标：最大 draw calls **81 < 400**，最大可见三角形 **252,786 < 600,000**；`hardwareVerified=0`、`environmentSkipped=12`（SwiftShader 后处理 p95 7.3–10.4ms、fps 2.5–5.8 仅记录，不作为硬件结论）。
- 与 #152 基线对比（同为 SwiftShader，同脚本 256 实体+破坏，本次额外加 512 粒子压力）：
  - #152（main 基线，无粒子压力）：draw max **80**，三角形 max **246,642**，后处理 p95 **520–730ms**（SwiftShader 偶发峰值）。
  - #165（含 512 粒子压力 + 周期破坏重触发）：draw max **81**（+1 粒子批次），三角形 max **252,786**（+6,144 = 512×12 粒子；粒子/碎块池 0 运行时分配），后处理 p95 **7.3–10.4ms**；draw/三角形仍远低于预算（400 / 600k），余量充足。
- 预热：`warmupInfo.compiled=true`，12 组 24–50ms，`targets` 为 `world/weapon/postprocess`（low 档无 postprocess）。
- 说明：高/中档后处理后处理 p95 在 SwiftShader 下仍 >2ms（软件光栅化限制），断言如实标记环境跳过；**真机 GPU p95 ≤2ms 与三档帧率目标（low 核显/medium 1080p 60/p95≤16.7ms/high 1440p 60）未验证**。

### 3.3 10 分钟运行时 Soak 与首屏/内存/GC

- 脚本：`client/scripts/runtime-soak.mjs`（headless Chromium + SwiftShader，独立栈 `bb-t165` `https://localhost:18452`，`?map=saltline-2km&quality=medium`；每 10s 采样 CDP `Performance.getMetrics` 与页面 `performance.memory`/渲染统计/池统计，期间切换机位、喷射粒子、每 6 个采样周期重置并重放 40 个可破坏部件触发碎块池；首尾采样前通过 CDP `HeapProfiler.collectGarbage` 回收）。
- 结果（`docs/dev/runtime-performance/soak.json`，605s / 61 次采样，`errors=0`，无失败请求/HTTP 错误）：
  - 首屏：`battlebit:interactive` **667.4ms**（≤2s），`battlebit:world-ready` **2238ms**（≤5s）；预热 `compiled=true`，55.4ms，`programs=17`，targets `world/weapon/postprocess`。
  - 内存/GC：CDP 回收后 JS Heap **12.99MB → 15.01MB**（+2.02MB，1.156×；峰值 17.42MB）；`performance.memory.usedJSHeapSize` 末值 42.4MB。
  - 泄漏指标：JS 事件监听 **242 → 242**（全程峰值 482 仅切换/采样瞬时）、DOM 节点 **794 → 794**、Documents=1；WebGL geometries 38 稳定。
  - 对象池：粒子 512/512 持续活跃，`spawned=152,144 / reused=151,632 / runtimeObjectAllocations=0`；碎块池 `capacity=256, peakActive=174, spawned=1,740 / reused=1,566 / runtimeObjectAllocations=0`。
  - 自动降级：SwiftShader 下自动降档至 level 5、分辨率 0.6；`preference/tier` 仍为 `medium`（用户显式档位未被覆盖），提示组件按设计显示（见 `quality-notice.jpg`）。

## 4. 验证与回归

```bash
npm run typecheck                 # ✅ 通过
npm test -- run                   # ✅ 117 files / 660 tests passed
npm run build                     # ✅ 通过
npm run perf:budget               # ✅ 5/5 PASS（体积/懒加载预算不变）
cd server && go test ./... && go build ./...   # ✅ 通过（协议 golden / 服务端未改）
```

- 新增/扩展单测：`quality.test.ts`（核显检测、FXAA 降级、提示文案）、`particle-pool.test.ts`（固定容量/零运行时分配/压力保持）、`fixed-step.test.ts`（60Hz/卡顿追赶/积压丢弃）、`game-client-input.test.ts`（调度统计+补偿）、`render-budget-check.test.ts`（SwiftShader 环境跳过/严格计数/硬件阈值/池稳定性）、`world-store.test.tsx`（细粒度选择器不触发无关重渲染）、`use-throttled-debug.test.ts`（深比较去重/后台暂停恢复）、`QualityNotice.test.tsx`。
- 现有 E2E / 真实浏览器验收见 §5（待补）。

## 5. 真实浏览器验证与 E2E

- 采集环境：独立 Compose project `bb-t165`（`/tmp/opencode/bb165.env` 由 `/tmp/opencode/bbplay.conf` 改端口，密钥仅存 `/tmp`、未输出/未入库；HTTP 18092 / HTTPS 18452 / WT UDP 14442；未触碰共享 `battlebit` 栈）。
- 基准与断言：上述 12 组基准 + `render-budget-assertion.json`；页面错误/失败请求 0。
- 现有 E2E（Chromium + SwiftShader，`E2E_BASE_URL=https://localhost:18452`）：
  - `ui-lobby.spec.ts` + `ui-hud.spec.ts`：**4 passed（2.6m）**（真实点击快速加入/设置/Esc/焦点、HUD 三视口安全区与真实鼠标）。
  - `feel-a.spec.ts` + `feel-b.spec.ts` + `onboarding.spec.ts`：**4 passed**（`feel-b` 在修复 10Hz HUD 瞬态反馈保持后通过 41.1s）。
  - `audio.spec.ts`（`E2E_AUDIO_URL=http://127.0.0.1:4185` 复用本地 preview）：**6/6 passed**；其中 `maps gameplay/UI events` 在 SwiftShader 下使用 `--timeout=120000`（config 默认 30s 不足以完成音频解锁/加载等待，功能与断言全部通过）。
  - `playable.spec.ts`（独立栈切换 `debug-400m` + 32 人/75s 对局配置）：**1 passed（2.0m）**（登录→加入→移动/射击→占点→标记→容量排队→结算）。
  - 证据：`quality-notice.jpg`（自动降级/动态分辨率提示，26KB）；其余 JSON 见 `docs/dev/runtime-performance/`。

## 6. 未验证项与限制

- **真机 GPU**：本机无独立 GPU（Chromium + SwiftShader）；硬件帧率目标（low 核显流畅 ≥30/medium 1080p 60fps p95≤16.7ms/high 1440p 60fps 可选）与后处理真机 p95≤2ms 未验证；SwiftShader 下的 p95/FPS 已明确标记 `environment-skipped`，不能作为硬件达标证据。
- **高刷/Pointer Lock/真实扬声器**：未测 120/144Hz 手感、桌面真实 Pointer Lock 与音频主观听感（沿用 #152/#153/#169 未验证项）。
- **10 分钟 soak**：仅桌面 headless SwiftShader 世界/破坏/粒子压力路径；未覆盖真实多客户端 256 人长局网络/HUD/语音全链路（由后续 #166 性能验收补充）。
- 粒子池目前用于压力基准与通用特效预留（未接入新增美术特效内容，保持 #150/#151 视觉风格无回归）；碎块池/弹孔/曳光对象池语义未改。
