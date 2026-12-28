# 256 并发 30 分钟与 24 小时 soak 报告归档说明（M5）

- 脚本：`scripts/loadtest.sh`（`--profile smoke|30m|24h|sim`）、`server/cmd/loadtest`
- 详细指标定义：`docs/dev/loadtest.md`；历史短测：`docs/dev/loadtest-report.md`、`docs/dev/loadtest-reports/`
- 演练记录与如实状态：`docs/dev/m5-rehearsals.md`

## 1. 运行命令（在 4C8G 基准机或目标网关执行）

```bash
# 256 并发同 Room 连续 30 分钟（2km 新图 conquest-256，默认开启预算/稳定性断言）
./scripts/loadtest.sh --profile 30m --preset conquest-256 --out reports/loadtest-30m

# 24 小时 soak（10s 采样，内存增长阈值 128MB，默认开启断言）
./scripts/loadtest.sh --profile 24h --preset conquest-256 --out reports/loadtest-24h

# 仅仿真（不联网）256 bots 30 分钟
./scripts/loadtest.sh --mode room-sim --sim-bots 256 --preset conquest-256 --duration 30m --out reports/room-sim-30m

# 针对已部署的远程网关（多机分片时每台设置不同 --client-offset）
./scripts/loadtest.sh --target wss://game.example.com/ws \
  --stats-url http://<internal-game>:8081/internal/stats --service-token "$SERVICE_TOKEN" \
  --clients 64 --client-offset 0 --room room-1 --duration 30m --out reports/shard-0
```

长时间运行建议：

- 使用 `tmux`/`systemd-run` 或 CI 手动 workflow 托管，避免 SSH 断开中断；保证磁盘空间可存放 10s 采样报告（JSON 为单文件，Markdown 较小）；
- 4C8G 机器上同时保留 `docker stats`/宿主机监控采样作为旁证；server stats 的 CPU/RSS 来自 game 进程自身；
- 中途抓取堆：`curl -H "X-Service-Token: $SERVICE_TOKEN" -o heap.pprof http://127.0.0.1:8081/internal/debug/pprof/heap`（仅 Compose 内网），对比多时间点 `go tool pprof -top` 确认无单调增长。

## 2. 归档结构

每次运行输出到 `--out` 目录：

- `loadtest-<mode>-<clients>c-<UTC时间戳>.json`：完整结构化报告；
- `loadtest-<mode>-<clients>c-<UTC时间戳>.md`：可读报告（客户端/服务端/预算/稳定性）；
- `loadtest-<mode>-<clients>c-<UTC时间戳>.meta.txt`：开始/结束 UTC、profile、mode/transport/clients/duration/ramp/input_hz/preset/room、sim_bots、repo commit、host kernel/cpus/mem、预算阈值、完整命令、exit_code；
- `game-<UTC时间戳>.log`（本地临时 game 模式）：game 结构化日志（stdout）。

报告必含字段（`server/internal/loadtest/report.go`）：`mode/transport/url/roomPreset/authMode/clientsTarget/clientsPeak/simBots/inputHz/rampSeconds/startedAt/endedAt/durationSeconds`；客户端指标（input latency p50/p95/p99、snapshot interval、decodeErrors、reconnects、connectErrors/disconnects/errors、bandwidth）；服务端指标（tick p95/p99/max、CPU avg/peak、内存 avg/peak/first/last/growth、tx/rx Mbps、AOI snapshot avg/max、goroutines last/max、activeSessionsLast）；`budget` 与 `stability` 断言结果与失败原因。

归档时将本次目录内 JSON/MD/meta（以及可选的 `game.log`/`heap.pprof` 摘要）放入 `docs/dev/loadtest-reports/` 或发布工单附件，并在 `docs/dev/m5-rehearsals.md` 记录一行命令/主机/结果/文件路径。

## 3. 验收判定

- 稳定性：无崩溃、`client.reconnects=0`、`client.errors=0`、`client.decodeErrors=0`、`activeSessionsLast=0`；内存增长 `stability.pass=true`（30m ≤64MB，24h ≤128MB），goroutine 无持续单调增长。
- 预算（规格 §9.2）：`budget.pass=true`：CPU avg ≤1 vCore、内存 peak ≤256MB、服务端 tx avg ≤40Mbps。**当前 M4 2km 256 并发短测实测 CPU 2.70–3.53 核、出口 114–120Mbps 超预算**，属已知差距；30m/24h 报告即使稳定性通过，也需在报告中如实保留 budget FAIL 并附差距分析，不得改阈值伪造通过。
- 退出码：脚本开启断言，任一断言失败退出 1；报告仍会生成并保留。

## 4. 本环境状态

本机（开发机，非 4C8G、无真实 4C8G 网络/负载条件）未在 M5 收尾时跑满 30 分钟/24 小时；已完成脚本/报告字段/元数据归档可行性验证（`--profile smoke` 5s），并保留 M4 短时实测记录。长测需在 4C8G 基准机执行上述命令并归档，不得把短测或计划写成已通过。详见 `docs/dev/m5-rehearsals.md`。
