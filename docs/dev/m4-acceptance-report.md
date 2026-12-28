# M4 完整内容与 128v128 新图验收报告（T41 / Issue #93）

- 日期：2026-12-29
- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §5.6、§7、§9.1–9.3、§10
- 清单：`docs/dev/m4-e2e-checklist.md`（浏览器 E2E 全量结果与复现命令）
- 压测原始报告：`docs/dev/loadtest-reports/` 与 `docs/dev/loadtest-report.md`
- 渲染基准原始数据：`docs/dev/m4-render-benchmark.json` 与 `docs/dev/render-benchmark.md` §8
- 环境：本机开发机（AMD Ryzen 7 5700X / 32GB / 无独立 GPU，headless Chromium 159 SwiftShader 软件渲染），真实 Docker Compose（api / game / mysql / caddy）与 Go 本机压测二进制。非 4C8G 基准机、无 RTX 3060/GTX 1050/核显真机。

## 1. 结论摘要

| 验收域 | 结论 | 依据 |
| --- | --- | --- |
| 5 兵种 / 47 武器 + 附件 / 3 载具 / 破坏 / 医疗 / 8 人小队 / 信标 / 语音 / 聊天 / 标记 / 特殊装备 / 侦察 | ✅ 通过 | Go 全量测试 + 18 个浏览器 E2E spec（26 用例）全过，见 `m4-e2e-checklist.md` |
| 模型 55+（5 兵种 + 47 武器 + 3 载具 + 注册表 58 + VAT）/ 音效 50 槽位 | ✅ 通过 | `bake:models:check`、`model-gen -check`、`model-import verify`、`audio-import verify` 全过 |
| 2km 新图（`saltline-2km`）完整对局 + 256 人房（`conquest-256`） | ✅ 通过（联调层） | `m4.spec.ts` 真浏览器 + 8 headless 混合同房 + 240 占位，实测通过；地图/房间元数据 256/5 据点/8 载具点/261 碰撞盒/202 可破坏 |
| 旧 400m 调试房（≤32 人）回归 | ✅ 通过 | 32c smoke 压测 PASS；`playable.spec.ts` 完整对局含 32 容量/第 33 人排队/结算 PASS |
| 256 并发稳定性（短时） | ✅ 无崩溃/无错误 | WS 120s、WT 30s、room-sim 60s：重连 0、连接/会话错误 0、解码错误 0、末值 activeSessions=0 |
| 每 Room 资源预算（≤1 vCPU / ≤256MB / ≤40Mbps） | ❌ 未达标（如实保留） | 2km 256c WS：CPU 2.70 核、出口 114.2Mbps；WT：3.53 核、119.9Mbps；room-sim 不联网：0.71 核 / 118.7MB PASS |
| 30 分钟 / 24 小时 soak | ⚠️ 未完成 | 本环境仅跑 120s/60s/30s 短时；未把短测写成 30m，复测命令见 §4.4 |
| 渲染预算（draw calls <400、三角形 <600k、后处理 ≤2ms） | draw/tri ✅（含破坏压力）；后处理 ⚠️ 软件渲染下 high/medium >2ms，low 档关闭后处理 PASS | 12 组基准，2km 峰值 399 draws / 575,956 tris |
| 三档真机帧率（RTX 3060 high ≥60、GTX 1050 medium ≥60、核显 low ≥30） | ⚠️ 未验证 | 本机无真 GPU；SwiftShader 帧率无参考意义，复测命令见 §5.3 |
| 构建与单测门禁 | ✅ 通过 | `cd server && go test ./... && go build ./...`；根 `npm run typecheck && npm test -- run && npm run build` |

## 2. 审计发现与修复的集成缺口

未重复实现既有功能，重点审计跨系统串联与回归，本次修复：

1. **网关 WS 语音偶发丢帧（flaky）**：`server/internal/game/ws.go` 的 `SendVoice` 原先单次 `TryLock` 失败即丢弃，与游戏态写入瞬时冲突会丢语音帧（让 `TestGatewayVoiceSquadOnlyMembersAnyDistanceBothTransports/websocket` 偶发超时）。改为 2ms 有界重试，游戏态仍然优先，持续拥塞仍返回 `errVoiceCongested`。
2. **256 并发 2km 时 tick/网络路径瓶颈**：
   - `server/internal/game/session.go` + `room.go`：每 session 增加有界 outbound 队列（1024）和独立 writer goroutine，`Room.dispatch` 改为非阻塞入队，避免 tickLoop 被 WS socket 写入阻塞，并去掉每帧 `context.WithTimeout` 分配；控制路径仍用 `sendReliableTimeout`。
   - `server/internal/aoi/aoi.go`：复用 grid/entities/always 缓存，candidates 改切片，新增 sorted subscriptions 缓存，减少每 tick map/slice 分配。
   - `server/internal/room/room.go` / `room_loadout.go` / `room_medical.go`：`sortedPlayersLocked`/`sortedRealPlayersLocked` 按 rosterVersion 缓存；MatchState 的 `SpawnContext` 基础数据每 tick 构建一次再按玩家个性化，消除 O(n²) 出生点选项构建；revive 扫描直接遍历 players。
   - 效果：256 并发从每秒大量重连（input rate limit）/tick p95 500–1000ms 改善到 0 重连/0 错误、tick p95 ~26–29ms、input→authority p95 ~78–85ms；但 CPU/出口带宽仍超预算（见 §4 差距分析）。
3. **占位实体在 2km 地图超出 AOI**：`server/internal/room/room.go` 原先按蓝方出生点均值 ×0.78 偏移，2km 出生区跨度约 200m，部分占位落在 128m AOI 外（浏览器只看到 21 个）。改为以出生区均值为中心并按最大出生半径收缩网格间距，保证 256 占位+玩家均在 AOI 内；补 `GAME_PLACEHOLDERS` 到 `docker-compose.yml` / `.env.example` 透传。
4. **客户端未回写服务器分配的房间 ID**：`client/src/net/game-client.ts` 在 `HandshakeAck` 后写回 `ack.roomId`，调试面板与 E2E 能拿到真实 `roomId`。
5. **E2E 视口遮挡**：`vehicles.spec.ts`、`helicopter.spec.ts` 在 480×300 viewport 下 `world-debug` 浮层遮挡登录按钮，已在 `page.goto` 后注入隐藏样式（与 apc/placeables/recon/special 一致）。
6. **loadtest 直方图越界 panic**：`server/internal/loadtest/histogram.go` 的 ring 在写满第 2048 个样本后 `idx` 未归零，长时运行会 `index out of range [2048]`；已修复并重跑 120s 256c 验证。
7. **loadtest 2km / 256 房支持**：
   - `server/cmd/loadtest/main.go`、`server/internal/loadtest/{runner,report}.go`：新增 `-preset`、`-auto-respawn`、`-map`、`-steer-objectives`，按地图碰撞/控制点生成全图均匀分散目标并驱动 headless 客户端移动，report 输出 `roomPreset`。
   - `scripts/loadtest.sh`：新增 `--preset debug-400m|conquest-256`、`--no-auto-respawn`；clients>32 或 30m/24h/sim 默认 `conquest-256`；debug 预设 >32 直接报错；本地 game 启动设 `GAME_ROOM_PRESET`、`ROOM_MAX_PLAYERS=256`；conquest-256 传 `-map saltline-2km -steer-objectives`。
   - `docs/dev/loadtest.md` 同步参数与 2km 说明。
8. **新增 M4 组合 E2E 与基准脚本**：`client/e2e/m4.spec.ts`、`client/playwright.m4.config.ts`、`test:e2e:m4`、`client/scripts/render-benchmark.mjs`（支持 map/quality/preset/entities/duration/破坏注入）。

## 3. 浏览器 E2E 验收

完整逐项清单与复现命令见 `docs/dev/m4-e2e-checklist.md`。总结：

- **18 个 spec 文件 / 26 个浏览器用例全部通过**，覆盖：认证(2)、OAuth(2)、服务器列表/排队(1)、音效 50 槽位(2)、语音三频道 6 用例、5 兵种/47 武器+附件(1)、8 人小队(1)、聊天+标记(1)、卡车(1)、直升机(1)、APC(1)、C4/破坏/工事(1)、特殊装备(1)、侦察无人机(1)、完整医疗(1)、小队信标(1)、旧 400m 完整对局(1)、2km 256 房组合联调(1)。
- 验收过程中为隔离并发 `test-results` 与视口/占位分布问题做了修复，最终重跑均为独立 Compose 栈 + 独立 `--output` 目录完成，非并发伪通过。

## 4. 256 并发压测（2km 新图）

原始归档（2026-12-28T18:14–18:17Z，即本地 2026-12-29 02:14–02:17）：

| 运行 | 命令关键参数 | 时长 | 关键结果 | 预算/稳定性 |
| --- | --- | --- | --- | --- |
| 2km 256c headless WS | `./scripts/loadtest.sh --clients 256 --duration 120s --ramp 10s --preset conquest-256 --out docs/dev/loadtest-reports --no-assert` | 120.06s | 256/256 入房；重连 0、连接/错误 0、解码错误 0；input→authority p95 77.95ms / p99 85.25ms；tick p95 27.87ms（末样本 25.95ms）；CPU 2.700 avg / 3.349 peak 核；内存 99.6 avg / 106.3 peak MB，增长 0.00MB；出口 114.21 avg / 158.35 peak Mbps；AOI snapshot avg 1526B；activeSessions 末值 0 | 稳定性 PASS；**预算 FAIL（CPU 2.70>1、出口 114.2>40）** |
| 2km 256c headless WT | 同上 `--transport wt --duration 30s --ramp 5s` | 30.06s | 256/256 入房；重连 0、错误 0；input p95 85.47ms；tick p95 29.23ms；CPU 3.526 avg / 4.283 peak 核；内存 141.8 avg / 160.3 peak MB，增长 34.09MB（<64MB）；出口 119.93 avg / 159.16 peak Mbps；activeSessions 末值 0 | 稳定性 PASS；**预算 FAIL（CPU 3.53>1、出口 119.9>40）** |
| 2km 256 bots room-sim（不联网） | `./scripts/loadtest.sh --mode room-sim --sim-bots 256 --preset conquest-256 --duration 60s --out docs/dev/loadtest-reports --no-assert` | 60.01s | 256 bots 单房；tick p95 49.84ms（末样本 42.99ms）；CPU 0.709 avg / 0.882 peak 核；内存 116.9 avg / 118.7 peak MB，增长 1.66MB；AOI avg 2666B；activeSessions 0 | **预算 PASS / 稳定性 PASS** |
| 旧 400m 32c WS smoke | `./scripts/loadtest.sh --profile smoke --preset debug-400m --out docs/dev/loadtest-reports` | 5.03s | 32/32 入房；重连 0、错误 0；input p95 48.79ms；tick p95 2.25ms；CPU 0.367 核；内存 peak 37.6MB；出口 4.38Mbps | **预算 PASS / 稳定性 PASS** |

归档文件：
- `loadtest-headless-256c-20261228T181408Z.{json,md}`（2km WS 120s）
- `loadtest-headless-256c-20261228T181610Z.{json,md}`（2km WT 30s）
- `loadtest-room-sim-32c-20261228T181750Z.{json,md}`（2km room-sim 256 bots 60s；文件名沿用脚本按客户端数命名）
- `loadtest-headless-32c-20261228T181743Z.{json,md}`（400m 32c smoke）

### 4.1 差距分析（如实保留 FAIL）

- `room-sim`（仅仿真+编码，不联网）CPU 0.71 核 / 内存 118.7MB 在每 Room 预算内，说明 2km 新图仿真本身可控。
- 加上 256 个真实 WS/WT 会话后 CPU 2.70–3.53 核、出口 114–120Mbps 大幅超预算。直接原因是每客户端 10–20Hz 仍广播多套权威状态（MatchState / Medical / Special / Recon / Squad / Beacon / Loadout / Vehicles）+ AOI 快照，2km 地图下即使分散，单客户端快照均值约 1.5KB、256 人合计 100Mbps+；WS 路径 CPU 显著高于 room-sim 也包含每连接协议编解码/写 goroutine 与网络栈成本。
- tick p95 27.9–29.2ms 大于 16.7ms，但相比修复前 500–1000ms 已大幅改善，且短时 0 重连/0 错误/内存稳定；本轮未再做状态节流/delta/降低广播频率等结构性优化，避免在验收任务里引入大规模协议行为变更。
- 建议后续：按玩家状态版本/脏标记减少低频状态全量广播、AOI 快照更激进裁剪/合批、控制/非关键状态降频、评估 WebTransport datagram 与多 room 分片；在 4C8G 基准机复测。

### 4.2 未完成项与复测方法

- **30 分钟 soak**：未跑满。复测：`./scripts/loadtest.sh --profile 30m --preset conquest-256 --out <dir>`（需在目标机运行，保持断言开启；关注 CPU/内存/出口预算与内存增长 ≤64MB、重连/错误 0、末值 activeSessions=0）。
- **24 小时 soak**：未跑。复测：`./scripts/loadtest.sh --profile 24h --preset conquest-256 --out <dir>`，中途抓 `/internal/debug/pprof/heap` 观察单调增长。
- **4C8G Docker Compose 基准**：未跑（本机为直跑二进制+本机 loopback）。
- **真 256 浏览器页面**：未跑；仅 1 浏览器 + 8 headless + 240 占位联调 + 256 headless 压测。

## 5. 渲染基准（256 实体 + 破坏压力 + 2km/400m）

- 工具：`client/scripts/render-benchmark.mjs`，headless Chromium 159 + SwiftShader 软件渲染，1280×720，DPR=1。
- 场景：256 实体（240 角色覆盖 5 兵种 + 16 载具覆盖 3 类型 + 武器层覆盖 47 武器）；破坏压力：80 个 `PartDestroyed` 事件注入（碎块池峰值 256/256）+ 坍塌废墟盒（2km 8 个、400m 1 个），2km 碎块峰值 spawned=345。
- 数据：`docs/dev/m4-render-benchmark.json`（12 组：2km/400m × high/medium/low × center/overview）；汇总表与复现命令见 `docs/dev/render-benchmark.md` §8。

关键实测：

| 地图/档位/机位 | draw calls max | 三角形 max | 后处理 p50/p95 (ms) | 预算 |
| --- | --- | --- | --- | --- |
| saltline-2km high center | 199 | 263,124 | 6.4 / 11.4 | draw/tri ✅，post ❌（SwiftShader） |
| saltline-2km high overview | 399 | 575,956 | 8.4 / 14.0 | draw/tri ✅，post ❌（SwiftShader） |
| saltline-2km medium center | 199 | 263,124 | 6.0 / 12.3 | draw/tri ✅，post ❌（SwiftShader） |
| saltline-2km medium overview | 399 | 575,956 | 7.4 / 16.8 | draw/tri ✅，post ❌（SwiftShader） |
| saltline-2km low center/overview | 199 / 399 | 263,124 / 575,956 | 关闭（0） | ✅ 全达标 |
| training-400m high center | 70 | 102,352 | 4.1 / 10.4 | draw/tri ✅，post ❌（SwiftShader） |
| training-400m medium/low center | 70 | 102,352 | 4.1 / 9.0；low 关闭 | draw/tri ✅；medium post ❌（SwiftShader），low ✅ |

- 全部 12 组页面错误 0、模型 `fallback=false`、5 兵种/3 载具/47 武器层齐全。
- **结论**：2km 256 实体 + 破坏压力下 draw calls 峰值 399（<400）、三角形 575,956（<600k）达标，但已接近预算上限；后处理在 SwiftShader 下 high/medium 超 ≤2ms，不能代表硬件实测结果；帧率 2.4–8.8fps 为纯软件渲染，不能参考。
- **未验证**：RTX 3060 high ≥60fps、GTX 1050 medium ≥60fps、核显 low ≥30fps 与真实 GPU 上后处理 ≤2ms。

### 5.1 真机复测方法

```bash
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4174
# 使用有真实 GPU 的 Chromium（不要 --disable-gpu / 不要 headless 强制 SwiftShader）
node client/scripts/render-benchmark.mjs \
  --base http://127.0.0.1:4174 --out /tmp/render-benchmark-gpu.json \
  --maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview \
  --entities 256 --duration 4000 --warmup 500
```

按输出报告的 `frameTime.fps`、`render.drawCalls.max`、`render.triangles.max`、`render.postProcess.p95Ms` 与 `budgets` 判定三档目标。

## 6. 旧 400m 调试房验证

- 池限制：`debug-400m` 预设 `MaxPlayers=32`；`scripts/loadtest.sh` 对 debug 预设 >32 clients 直接报错。
- 压测：32c smoke PASS（0 重连/0 错误/预算 PASS）。
- 浏览器 E2E：`playable.spec.ts` 完整对局（登录→列表→进房→移动/射击→占点→世界标记→32 人容量/第 33 人排队→短时限结算/战绩归档）PASS；`m4.spec.ts` 同时回归旧 `training-400m` 世界加载。
- 结论：旧调试房路径未被新图/256 改动破坏。

## 7. 最终检查记录

```bash
cd server && go test ./... && go build ./...          # PASS
cd .. && npm run typecheck && npm test -- run && npm run build   # PASS
npm run bake:models:check                              # PASS
cd server
go run ./cmd/model-gen -dir ../shared/models -check    # ok: 111 generated files up to date
go run ./cmd/model-import verify -dir ../shared/models # ok: shared/models verified
go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import # ok
```

## 8. 剩余风险与未验证项

1. 256 并发每 Room CPU/出口带宽预算未达标（已定位为状态广播频率/AOI 快照开销），30m/24h soak 未跑满；真实 4C8G 基准待测。
2. 三档真机帧率与真实 GPU 后处理耗时未验证（本机仅 SwiftShader）。
3. 浏览器 WebTransport 联机客户端与真浏览器语音 WebTransport 未接入/实测；由 Go 网关集成测试与 WT 压测覆盖协议路径。
4. 2km overview 场景 draw/tri 接近预算上限（399/400、576k/600k），后续新增模型/特效需注意合并与剔除。
5. 30s WT 运行内存增长 34MB（绝对峰值 160MB）仍在阈值内，但 WT 路径内存占用高于 WS，长时需观察。
