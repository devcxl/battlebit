# 压测与监控（T10）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.3、§3.4、§4.3、§9.2–9.3、§10
- 关联实现：`server/internal/loadtest`（压测 runner/指标/报告）、`server/internal/game/client`（字节计数扩展）、`server/internal/game`（`/internal/stats`、pprof、Room tick 统计、Room 内 bots）、`server/internal/room`（快照字节计数）、`server/cmd/loadtest`、`scripts/loadtest.sh`
- 实测归档：`docs/dev/loadtest-report.md`、`docs/dev/loadtest-reports/`

## 1. 组件

| 组件 | 说明 |
| --- | --- |
| `server/internal/game/client` | 现有 Go headless 协议客户端（WebSocket / WebTransport、握手、输入、快照/AuthorityState、`SnapshotAck`），新增 `BytesSent`/`BytesReceived` 帧字节计数 |
| `server/internal/loadtest` | 并发压测 runner：虚拟登录鉴权、进房/排队等待、移动/跳跃/射击/换弹/占点输入模拟、快照解码与确认、客户端 RTT/延迟/间隔/丢帧/重连/带宽采集、服务端 stats 采样、预算与内存增长断言、JSON/Markdown 报告 |
| `server/cmd/loadtest` | CLI 入口：`headless`（连接外部或脚本启动的网关）、`room-sim`（进程内启动 game + Room 内 bots）、`keygen`（生成 Ed25519 测试密钥） |
| `scripts/loadtest.sh` | 自动化脚本：本地拉起临时 `game`（为新 Ed25519 密钥签发 JWT）、按 profile 运行 32c smoke / 256c 30m / 24h soak / room-sim、输出报告并做预算/稳定性断言 |
| `game /internal/stats` | 服务令牌保护的 JSON 指标端点 |
| `game /internal/debug/pprof/*` | 服务令牌保护的 `net/http/pprof` 端点（不额外暴露公网端口） |
| Room 内模拟模式 | `GAME_SIM_BOTS=N`（`game` 环境变量）或 `cmd/loadtest -mode room-sim -sim-bots N`：Room 内直接生成 N 个本地 AI bot，不走网络，只测仿真与快照编码 CPU 成本；默认 `0` 不影响正常模式，显式 bots 的房间不会被空房回收；`GAME_SIM_BOTS>0` 时优先于 `GAME_BOTS_PER_TEAM` 自动填充；bots > 32 时自动使用 `conquest-256`/`saltline-2km` 预设（`-preset` 可显式指定）。官方 `conquest-256` 预设默认 `GAME_BOTS_PER_TEAM=6`（每队 6 个可玩 AI，见 `docs/dev/solo-bots.md`） |

## 2. 监控端点

### `/internal/stats`

要求 `X-Service-Token: <SERVICE_TOKEN>`（未配置时为开发默认值 `battlebit-dev-service-token`），未授权返回 401。返回 JSON（`game.ServerStats`）：

- 会话/房间：`activeSessions`、`totalAccepted`、`totalRejected`、`roomCount`、`totalPlayers`、`totalBots`、`rooms[]`（含 `players`、`bots`、`status`、`queue`、`tick`、`inputs`、`rejected`）
- tick 耗时：每房间 `tickMs.{avg,min,p50,p95,p99,max}`（4096 tick 滚动窗口，包含 Step + 下发耗时）以及顶层最大 p95/p99/max
- 运行时：`runtime.{goroutines,cpuSeconds,heapAllocBytes,heapInuseBytes,heapSysBytes,stackInuseBytes,sysBytes,rssBytes,memoryBytes,numGC}`（Linux 读取 `/proc/self/statm` 得 RSS；CPU 用 `getrusage` 进程累计 CPU 秒，统计接口按相邻采样差计算核心数）
- 带宽/消息：`txBytes/rxBytes` 累计、`txBytesPerSec/rxBytesPerSec`、`txMessagesPerSec/rxMessagesPerSec`（基于上次调用以来的差分）；每房间 `txBytes/txMessages`（成功下发的帧字节/条数）
- AOI 快照：每房间 `snapshotFrames/snapshotBytes/snapshotAvgBytes/snapshotMaxBytes`、`outboundFrames/outboundBytes`、`authorityFrames`
- 顶层聚合：`snapshotFrames/snapshotBytes/snapshotAvgBytes/snapshotMaxBytes`

采样建议 1s；报告 runner 每秒采样一次并计算峰值/均值/增长率。

### pprof

`/internal/debug/pprof/`、`cmdline`、`profile`、`symbol`、`trace` 挂在 `game` HTTP 监听（默认仅 Compose 内网 8081）的 `/internal` 组下，同样要求 `X-Service-Token`。示例：

```bash
curl -H "X-Service-Token: $SERVICE_TOKEN" http://127.0.0.1:8081/internal/stats
curl -H "X-Service-Token: $SERVICE_TOKEN" -o heap.pprof 'http://127.0.0.1:8081/internal/debug/pprof/heap'
```

## 3. Headless 压测客户端

### 鉴权方式

1. **本地 Ed25519 JWT 签发（默认/推荐自动化）**：`-jwt-private-key` 或 `JWT_PRIVATE_KEY`；客户端为每个虚拟用户（`1000000+index`）签发符合 `auth.TokenManager` 的 EdDSA JWT，走真实网关验签路径。`scripts/loadtest.sh` 自动生成临时密钥并通过 `JWT_PUBLIC_KEY` 启动 `game`。
2. **真实 REST API 注册/登录**：`-api-url https://... -api-prefix loadtest -api-password ...`，每个虚拟客户端先 `POST /api/auth/register`（幂等，409 视为已存在）再 `POST /api/auth/login` 取 access token；重连时重新登录刷新。注意 API 默认认证限流（IP/账号令牌桶），大规模并发前需调高 `AUTH_RATE_*`。
3. **Room 内模拟（room-sim）**：不联网、不需要 token。

### 连接/进房/输入

- `-clients N`（默认 32，压测脚本 256 profile）、`-room room-1` 固定同一官方房间；若服务器满员进入排队，会等待 `RoomAssigned` 事件。
- `-duration 30m` / `24h`、`-ramp 10s` 将 N 个连接均匀铺开（进房速率/分布）。
- 多机模式：每台机器运行同一 `cmd/loadtest`（或 `scripts/loadtest.sh --target ... --stats-url ...`），设置相同 `-room`、不同 `-client-offset`（避免虚拟用户重复），各自连接同一网关/房间；无需分布式协调。
- `-input-hz 20`（默认 20Hz/客户端，满足 Room 输入限流 75/s），输入循环模拟移动/冲刺/跳跃/射击/交互占点/换弹/ADS；`clientTick` 按 60Hz 推进。
- 客户端收到快照后维护最近 64 帧基线，解码 keyframe/delta 并回 `SnapshotAck`（缺少基线时发 `KeyframeRequest`）；收到心跳自动回应；断线默认重连并计数（`-disable-reconnect` 可禁用）。

### 客户端指标定义

| 指标 | 定义 |
| --- | --- |
| `inputLatencyMs` | 从发送 `ClientInput{seq}` 到收到 `AuthorityState.lastProcessedSeq >= seq` 的时间（含服务端 tick 排队与往返，作为 RTT/消息延迟代理）的 avg/p50/p95/p99/max |
| `snapshotIntervalMs` | 相邻解码成功快照的墙钟间隔 avg/p50/p95/p99/max |
| `missedSnapshotsApprox` | 根据快照 tick 间隔推断的丢帧（tick 差 > 6 时按 `(delta-1)/6` 估算；WS/当前 WT 快照走可靠通道，正常应为 0），`snapshotLossPct` 为估算丢帧占比 |
| `reconnects` / `connectErrors` / `disconnects` | 连接断开后成功重连次数、拨号/握手前错误、断开次数 |
| 带宽 | 客户端帧字节计数总和 / 运行时长，输出 B/s 与 Mbps |
| `decodeErrors` / `errors` / `firstError` | 快照解码失败、会话错误汇总与首个错误文本 |

服务端不测量真实 UDP 丢包（WebTransport 可靠流/WS 本身可靠）；如需统计底层丢包可结合 QUIC metrics 扩展。

## 4. 报告与断言

`scripts/loadtest.sh` 每次运行还会在同目录写 `.meta.txt`（开始/结束 UTC、profile/参数/预设、git commit、主机内核/CPU/内存、预算阈值、完整命令、exit_code）便于归档溯源；30m/24h 执行与归档细则见 `docs/dev/ops/soak-plan.md`。

`cmd/loadtest` 支持 `-report-json`、`-report-md`，内容包含：

- 压测配置（模式、传输、URL、房间、鉴权、客户端数、input Hz、ramp、时长）
- 客户端侧指标（上表）
- 服务端侧指标（tick p95/p99/max、CPU avg/peak 核心数、内存 avg/peak/first/last、内存增长、服务端 tx/rx 带宽、Room dispatch 带宽、AOI 快照 avg/max 字节、goroutine last/max、最后 active sessions）
- **预算断言**（每 Room 目标 ≤1 vCPU / ≤256MB / ≤40 Mbps）：CPU 用运行期平均核心数、内存用峰值、出口带宽用服务端 tx 平均 Mbps；`-assert-budget` 失败退出非 0
- **稳定性断言**（内存增长）：以运行前 10%（避开建连 ramp）的采样为基线，比较最后一次采样，`-max-memory-growth-mb` 默认 64MB（24h profile 为 128MB）；`-assert-stability` 失败退出非 0

`scripts/loadtest.sh` 默认开启两个断言，可用 `--no-assert` 关闭；预算/阈值可通过 `--max-cpu-cores`、`--max-memory-mb`、`--max-egress-mbps`、`--max-memory-growth-mb` 调整。

## 5. 常用命令

> 2km 新图（`saltline-2km` / `conquest-256`）：`--preset conquest-256` 会让脚本以 `GAME_ROOM_PRESET=conquest-256` 启动本地/房内模拟（256 人房，地图 `saltline-2km`），不再使用 `training-400m`（旧图硬限制 ≤32 人）。clients > 32 或使用 `30m`/`24h`/`sim` profile 时自动选择该预设；`--preset debug-400m` 保留旧 400m ≤32 调试房回归。headless 客户端默认 `-auto-respawn`，并在 2km 预设下启用 `-map saltline-2km -steer-objectives`（按全图网格分散移动模拟 256 人稀疏分布）。

```bash
# 2km 新图 256 并发 30 分钟（M4 验收/里程碑）
./scripts/loadtest.sh --profile 30m --preset conquest-256 --out reports/loadtest-2km-30m

# 2km 新图 256 并发短时验证（60s）
./scripts/loadtest.sh --clients 256 --duration 60s --ramp 10s --preset conquest-256 --out reports/loadtest-2km-60s

# 旧 400m ≤32 调试房 smoke 回归
./scripts/loadtest.sh --profile smoke --preset debug-400m --out reports/loadtest-400m-smoke

# CI 32 并发 smoke（5s，跑真实 game 网关 + 32 headless 同 Room，断言 tick/无泄漏/会话清理）
cd server && BATTLEBIT_SMOKE_DURATION=5s go test ./internal/loadtest -run '^TestSmoke32ConcurrentClients$' -v -count=1

# 脚本 smoke（本地临时 game + 报告）
./scripts/loadtest.sh --profile smoke --out reports/loadtest

# 256 并发 30 分钟（发版前/里程碑验收，4C8G 基准机运行）
./scripts/loadtest.sh --profile 30m --out reports/loadtest-30m

# 256 并发 24 小时 soak
./scripts/loadtest.sh --profile 24h --out reports/loadtest-24h

# Room 内不联网模拟 256 bots（单独测仿真 CPU）
./scripts/loadtest.sh --mode room-sim --sim-bots 256 --duration 30m

# 或直接启动 game 的 Room bots 模式
cd server && GAME_SIM_BOTS=256 GAME_ROOM_MAX_PLAYERS=256 go run ./cmd/game

# 外部已运行网关（多机时每台机器设置不同 --client-offset）
./scripts/loadtest.sh --target ws://game-host:8081/ws \
  --stats-url http://game-host:8081/internal/stats --service-token "$SERVICE_TOKEN" \
  --clients 64 --client-offset 0 --room room-1 --duration 30m

# 直接使用 CLI（API 登录模式）
JWT_PRIVATE_KEY=... go run ./server/cmd/loadtest -mode headless -clients 32 -duration 5s \
  -url ws://127.0.0.1:8081/ws -room room-1 \
  -stats-url http://127.0.0.1:8081/internal/stats -service-token "$SERVICE_TOKEN" \
  -report-json report.json -report-md report.md -assert-budget -assert-stability
```

## 6. CI 门禁

`.github/workflows/ci.yml` 在 `go test ./...` 与 `go build ./...` 之后增加独立步骤：

```yaml
- name: 32-client load smoke performance gate
  env:
    BATTLEBIT_SMOKE_DURATION: 5s
  run: go test ./internal/loadtest -run '^TestSmoke32ConcurrentClients$' -v -count=1
  working-directory: server
```

`TestSmoke32ConcurrentClients` 启动真实 `game` 网关（`httptest` WebSocket）与 32 个 headless 客户端进入同一 `room-1`（约 5s），断言：32 连接全部入房、输入/快照/AuthorityState 正常、无解码错误/重连、tick p95 ≤ 50ms、AOI 快照字节 >0、内存/出口带宽/稳定性断言通过（同进程 CPU 含客户端开销，smoke 关闭 CPU 预算断言，CPU 预算由独立进程脚本/报告验证）、断开后会话/房间人数归零且 goroutine 无泄漏。另含 `/internal/stats` 401/200 与 pprof 鉴权探测。

## 7. 注意事项

- 默认 32 人调试房地图为 `training-400m`（400m 小图）。256 人全部挤在小图出生区附近时 AOI 订阅密度远高于规格的 2km 地图假设，会明显推高带宽与 tick 耗时；在 2km 正式地图/稀疏分布上线前，256 在小图上不保证满足 ≤40Mbps。报告会如实反映预算结果。
- 30 分钟/24h 长时验收需在 4C8G 基准机运行（见 `docs/dev/loadtest-report.md` 的待验证项）；短时本地验证与阈值判定方法相同。
