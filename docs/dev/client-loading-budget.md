# 客户端拆包/懒加载、紧凑地图数据与加载预算（#164）

- 日期：2026-12-29
- 关联：Issue #164（性能 A）、决议 #146、审计 #141（E1/E4/F1）
- 代码/脚本：
  - `client/scripts/build-client-data.mjs`：构建期生成紧凑地图/模型资产
  - `client/scripts/precompress.mjs`：生成 `.br`/`.gz` 预压缩 sidecar
  - `client/src/render/compact-data.ts`：gzip 流式解压 + BBT1 高度场解码
  - `client/src/render/world-loader.ts` / `map-registry.ts`：按地图 id 按需加载
  - `client/src/models/default-catalog.ts`：模型包按需加载 + 失败回退
  - `client/src/net/default-world.ts`：saltline 碰撞包按需紧凑加载（保持握手 mapId 动态加载）
  - `client/src/ui/WorldLoadingOverlay.tsx`：独立加载骨架/进度/重试 UI
  - `client/src/audio/AudioControls.tsx`：音频首次解锁后才拉取 WAV
  - `client/src/auth/api.ts`：匿名态跳过 `/api/auth/refresh`（E4）
- 门禁：`client/scripts/perf-budget.mjs`（静态体积，CI）、`client/scripts/loading-budget.mjs`（浏览器加载时间）

## 1. 拆分与数据格式

### 1.1 紧凑地图/模型资产（构建期生成）

`npm run data:build --workspace client`（`predev`/`pretest`/`prebuild` 自动执行）从
`shared/maps/<map>/baked/*.json` 和 `shared/models/baked/models.baked.json` 生成到
`client/public/`（已 gitignore，不修改 `shared/` 原文件）：

| 产物 | 说明 | saltline-2km 大小 |
| --- | --- | --- |
| `maps/<id>/render.meta.json` | 渲染包去掉 `terrain.heights`，保留全部 chunk/prefab/据点/载具与原始 `sourceHash`/`contentHash` | 58 KB |
| `maps/<id>/collision.meta.json` | 碰撞包去掉 `terrain.heights`，保留静态盒体等 | 78 KB |
| `maps/<id>/terrain.bin.gz` | 渲染与碰撞共用的高度场（gzip 压缩） | 289 KB（解压 2.1 MB） |
| `maps/<id>/source.order.json` | 破坏位图对齐的 `{mapId, instances:[{id,prefab}]}` | 7.6 KB |
| `models/models.baked.json.gz` | 压缩后的烘焙模型包（原 3.2 MB pretty JSON → 1.03 MB compact → 62.8 KB gzip） | 62.8 KB |

**BBT1 二进制高度场格式**（小端序）：

```text
offset 0   magic "BBT1" (4B)
offset 4   version u32 = 1
offset 8   encoding u32 = 1 (int16 row-delta)
offset 12  scale u32 = 1000 (1mm)
offset 16  samplesPerSide u32
offset 20  sampleCount u32
offset 24  int16 delta samples（行主序 z 外层 x 内层，每行从 prev=0 重新差分）
```

- 高度场与 `mapbake` 的 1mm 量化一致：解码值与原 JSON 误差 ≤ 1e-15（浮点表示），
  地形网格/碰撞采样视觉与位置一致；`render.json`、`collision.json` 的 `contentHash`
  仍按原值保留在 meta 中，`shared/` 原文件与服务器 `mapbake`/`mapcollision` 哈希门禁
  未改变。客户端不再对紧凑加载结果重算 `contentHash`（量化后的 JS JSON.stringify
  文本与烘焙器长小数浮点噪声不再逐字节相同）；`verifyWorldPackageHash()` 仍用于
  原始 JSON/测试包。
- 高度场原始 ~15 MB pretty JSON 中约 7.5 MB 是空白缩进；紧凑二进制 2.1 MB 再 gzip 到
  0.29 MB，解码是 1M 次 int16 累加 + Float32 写入（单次 <20 ms），无需 `JSON.parse`
  15 MB 或 `?raw` 15 MB JS 字符串。
- 运行时 `fetch` `.bin.gz`/`.json.gz` 后通过 `ReadableStream` + `DecompressionStream('gzip')`
  由浏览器异步解压（不阻塞主线程），再在内存组装 `RenderPackage`/`CollisionPackage`；
  单位测试在 Node/jsdom 中走同一条 fetch + DecompressionStream 路径（`client/vitest.setup.ts`
  从 `client/public/` 读取生成产物）。

### 1.2 Vite 分包与按需加载

- `client/vite.config.ts` 使用 `build.rolldownOptions.output.codeSplitting`（关闭依赖递归抓取）
  按模块拆成 `three`、`ui-vendor`（React）、`ui`、`map-data`（地图/紧凑数据加载）、
  `models`（模型校验/目录代码）与 `client` 应用块；动态 `rnnoise` 语音包保持独立。
- `map-registry.ts` 不再 `import ...?raw`：`training-400m` 与 `saltline-2km` 都按
  `?map=`/当前渲染地图 id fetch 各自的 `render.meta.json` + `terrain.bin.gz` +
  `source.order.json`，两图互不加载；包加载成功结果按 mapId 缓存，失败清除缓存允许重试。
- `default-world.ts` 的 saltline 碰撞包从 `collision.json?raw` 改为紧凑资产按需加载；
  `GameSession.finishHandshake` 仍按服务器握手 `mapId` 异步加载对应碰撞世界后再应用
  权威帧（#160 的 2km 位置一致性/缓冲逻辑不变）；training-400m 碰撞包保留同步默认回退
  （仅 375 KB，随 `game-client` 用于连接前预测，不影响 15 MB 地图包移除）。
- 模型：`models.baked.json` 不再静态 import；`App` 与地图并行 `loadDefaultModelCatalog()`
  fetch `models.baked.json.gz` 并传给 `WorldRenderer` → `EntitiesRenderer`/`WeaponLayer`。
  模型加载失败时降级为空目录（渲染器回退程序化占位几何）并显示可重试警告，不阻塞世界。
- 音频：`AudioControls`（#157 后位于设置弹窗的「音频」tab）不再 mount 时调用 `engine.start()`；首屏不请求任何 WAV。首次点击
  “启用音效并播放关键音”触发 `engine.unlock()` 后才加载 5 个关键音，其余 45 个在关键音
  就绪后异步加载；单槽加载失败继续走既有程序化 DSP 兜底并计入 `totalFallbacks`。

### 1.3 加载体验与匿名 401（E4）

- `WorldLoadingOverlay.tsx` 独立组件（不依赖 `NetPanel`/`App` 内部结构），提供覆盖场景
  画布右侧（避开 #157 左侧大厅面板）的骨架 + 进度条（地图元数据/地形/模型/校验/构建阶段百分比），`pointer-events: none`
  不遮挡控制面板；失败显示错误与“重试加载”按钮重建世界；模型失败显示非阻塞警告与
  “重试加载模型”。 App 在数据就绪后让出一帧（`requestAnimationFrame`）再同步构建
  Three.js 世界，确保加载骨架先绘制、首屏输入不被同步构建卡住，并写入
  `battlebit:interactive` / `battlebit:world-ready` 性能标记供测量脚本使用。
- 匿名首屏 401：`auth/api.ts` 用 `localStorage['battlebit.auth.hasSession']` 记录本浏览器
  是否曾成功登录/刷新；匿名首次访问直接跳过 `POST /api/auth/refresh`，不产生浏览器红色
  401 网络错误；登录/刷新成功写入、登出或刷新 401 清除；并发刷新继续由 in-flight promise
  去重。注意：升级前已有 HttpOnly refresh cookie 但没有该本地标记的旧会话，首次访问会按
  匿名处理，重新登录一次后恢复自动刷新（不修改服务端协议）。

## 2. 预压缩与缓存

- `client/scripts/precompress.mjs` 在 `npm run build` 末尾为 `dist` 中 `.js/.css/.html/.json/.svg/.wasm`
  （≥256B）生成 `.br`（quality 9）与 `.gz`（level 9）sidecar；>2 MB 的邻接包（rnnoise 语音
  wasm ~4.8 MB）默认只生成 `.br` 以避免 dist 重复膨胀（无 br 的客户端由 Caddy 动态 gzip）。
  可用环境变量 `PRECOMPRESS_BR_ONLY_OVER` / `PRECOMPRESS_GZ_SKIP_OVER_BYTES` 调整。
- `Caddyfile` / `caddy/Caddyfile.prod`：`file_server { precompressed br gzip }` 优先发送预压缩
  sidecar；`encode` 用 `@compressible not path *.gz *.br` 排除已压缩文件防止双重压缩；
  `/assets/*`（内容哈希）`Cache-Control: public, max-age=31536000, immutable`；
  `/maps/*`、`/models/*` `max-age=3600`（文件带 ETag/Last-Modified）；`/`、`/index.html`
  `no-cache`。`terrain.bin.gz` / `models.baked.json.gz` 由客户端 `DecompressionStream` 解压，
  服务器直接按 `application/gzip` 静态返回（不设 `Content-Encoding`），不会二次压缩。
- 本地/Vite 预览没有预压缩 sidecar 时，客户端仍按普通 `fetch` 读取原始 gzip/JSON 并解压，
  行为一致。

## 3. 预算门禁

### 3.1 静态包体门禁（CI）

```bash
npm run build
npm run perf:budget
# 可输出 JSON：node client/scripts/perf-budget.mjs --out /tmp/opencode/perf-budget.json
```

断言：
- `dist` 总量 ≤ 15 MiB
- 首屏入口关键资源（`index.html` + 入口脚本/modulepreload 的 JS/CSS）gzip 传输 ≤ 1.5 MiB
- 入口 + 默认地图/模型懒加载资源（`render.meta.json`、`terrain.bin.gz`、`source.order.json`、
  `models.baked.json.gz`）gzip 传输 ≤ 1.5 MiB
- `dist` 不含未拆分的 `render.json`/`collision.json` 原包
- 最大非语音 JS chunk ≤ 1 MiB

CI（`.github/workflows/ci.yml`）在 `npm run build` 后执行 `npm run perf:budget`。

### 3.2 运行时加载预算（本地/宽带基准）

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium \
  npm run perf:loading -- --base https://localhost:18443 \
  --out /tmp/opencode/loading-budget.json
```

断言：`battlebit:interactive` ≤ 2s、`battlebit:world-ready` ≤ 5s、首屏核心传输 ≤1.5 MiB、
地图+模型传输 ≤1.5 MiB、首屏无 WAV 请求、console/page error 与失败请求均为 0。
默认 headless Chromium SwiftShader 软件 WebGL、1440×900、本机回环；**公网带宽、低端机
CPU/内存、真机 GPU（RTX 3060/核显）帧率与加载时间未在本次实测覆盖**，需真机复测
（尤其 SwiftShader 下 Three.js 世界构建耗时只代表本机软件渲染基线）。

## 4. 前后对比（本机回环 + SwiftShader，1440×900）

### 4.1 静态包体

| 指标 | 指标前（main，含 #167） | 审计 #141 基线（main@8c68e99） | 指标后 |
| --- | --- | --- | --- |
| `dist` 总量 | ~39.2 MB（`render-*.js` 15.5 MB + `collision-*.js` 15.5 MB + `index` 2.5 MB + rnnoise 4.8 MB + WAV） | 23 MB | **11.8 MB（11.28 MiB）** |
| Saltline 地图 JS chunk | 15.5 MB `render-*.js`（gzip 2.12 MB） | 15.5 MB `render-*.js` | 无；改为按需 `terrain.bin.gz` 289 KB + meta 58 KB（gzip 8 KB） |
| 入口 JS/CSS gzip 传输 | `index-*.js` 422 KB gzip + 其余 | 2.92 MB gzip JS（含地图 chunk） | **374 KiB**（three 137 KB + client 133 KB + ui-vendor 60 KB + ui 32 KB 等） |
| 入口 + 地图/模型 gzip 传输 | 含上述地图与 3.2 MB 模型 JSON | ~3.5 MB 首屏传输（含 50 WAV 750 KB） | **802 KiB**（不含 WAV） |
| 首屏 WAV 请求 | 50 个（~750 KB） | 50 个（~750 KB） | **0**（首次解锁后加载） |

### 4.2 浏览器加载（本地 Compose Caddy + Chromium SwiftShader）

| 指标 | 审计 #141 基线 | 指标后（`perf:loading`） |
| --- | --- | --- |
| 首屏请求数 | 57 | 15（HTML、CSS、7 个 JS chunk、地图 meta/terrain/source、模型、health） |
| 首屏传输 / 解码 | 3.50 MB / 17.99 MB | 核心 ~341 KB（解码 ~1.52 MB）；地图+模型 ~360 KB（解码 ~416 KB；#151/#158 视觉/HUD 合并后静态预算实测 802 KiB 仍达标） |
| DOMContentLoaded | 188 ms | 107–161 ms（3 次） |
| 首屏可交互 | 登录表单 397 ms（无正式 marker） | `battlebit:interactive` 冷启动 901 ms，热缓存 173/222 ms（3 次，≤2s） |
| 世界就绪 | 979 ms | `battlebit:world-ready` 894/903/710 ms（3 次，≤5s） |
| 匿名 console error | 2 条 `POST /api/auth/refresh 401` | **0**（含零 page error/失败请求） |

> 原始数据：`docs/dev/research/perf-a-assets/loading-after.json`；截图：
> `world-loading.png`（骨架/进度）、`world-load-error.png`（失败与重试按钮）、
> `world-ready.png`（Saltline 2km 世界就绪）。不同机器/SwiftShader 版本会有波动，
> 门禁阈值按本地宽带基准设置。

## 5. 验证

```bash
npm run typecheck
npm test -- run
npm run build
npm run perf:budget
cd server && go test ./... && go build ./...
# E2E（本地栈/预览，设置 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium）：
#   e2e/perf-loading.spec.ts  e2e/audio.spec.ts  e2e/auth.spec.ts 等
```

新增/更新测试：
- `client/src/render/compact-data.test.ts`：BBT1 编解码/错误处理/gzip 解压/紧凑地图保留哈希与高度、训练图与 2km 独立按需
- `client/src/auth/api.test.ts`：匿名跳过 refresh、并发去重、401 清 hint、登录/登出 hint
- `client/src/audio/AudioControls.test.tsx`：首屏不拉 WAV、点击解锁后加载
- `client/src/ui/WorldLoadingOverlay.test.tsx`：骨架/进度/错误重试/模型警告
- `client/e2e/perf-loading.spec.ts`：首屏无 15MB 包/无 WAV/零 console error、训练图独立按需、
  加载失败重试、模型失败降级重试；保存 loading/error 截图到 Playwright 输出目录
- `client/e2e/audio.spec.ts`：解锁前零 WAV 请求、解锁后加载、资源失败程序化兜底
- 既有单测/E2E/协议 golden 与 #160 地图同步测试保持通过（`client/src/net/default-world.test.ts`、
  `game-client-map-sync.test.ts` 走紧凑碰撞加载路径）。

## 6. 未验证项

- 真实 GPU（RTX 3060/核显）与公网/低端机加载时间与帧率；本次仅本机回环 + SwiftShader。
- 真实扬声器上的音频听感/混音（本票只改加载时机，不改音频资产/合成）。
- 预压缩 sidecar 在非 Caddy 静态服务（如纯 nginx/CDN）上的启用需由部署方配置等价
  `precompressed`/gzip 行为；客户端本身不依赖 sidecar 存在。
- 旧版本浏览器若缺少 `DecompressionStream`，紧凑 `.gz` 资产加载会给出可重试错误（现代
  Chrome/Firefox/Safari 均支持）。
