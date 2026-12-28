# 压测与稳定性报告归档（T10）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §3.4、§4.3、§9.2–9.3、§10
- 工具与用法：`docs/dev/loadtest.md`
- 报告原始文件（JSON + Markdown）：`docs/dev/loadtest-reports/`
- 说明：以下均为**本机短时实测**数据，直接由 `server/cmd/loadtest` + `scripts/loadtest.sh` 生成，未手工修改；30 分钟 / 24 小时 / 4C8G Compose 基准等长时验收项尚未在本环境跑满，见 §4。

## 1. 本机环境与限制

| 项 | 值 |
| --- | --- |
| 机器 | 开发机（AMD Ryzen 7 5700X，32GB 内存），非 4C8G 基准机 |
| 运行方式 | 本机直接启动临时 `game` 二进制 + `loadtest` 二进制（非 Docker Compose） |
| 传输 | 本机 loopback（WebSocket / WebTransport） |
| 地图/房间 | `training-400m` 小型调试图，单 `room-1` |
| 密钥 | 每次运行临时生成 Ed25519 密钥，真实握手验签路径 |
| 日期 | 2026-12-28 |

> 本机 CPU/内存/网络条件与规格的 4C8G Docker Compose 基准环境不同，绝对值不能直接当作 4C8G 验收结论。

## 2. 实测结果

所有报告均由脚本默认开启预算与稳定性断言生成；256 并发 headless 的预算断言如实失败（脚本退出码 1）。

| 运行 | 命令（脚本参数） | 时长 | 结果/关键指标 | 归档文件 |
| --- | --- | --- | --- | --- |
| 32 并发 smoke（WS） | `./scripts/loadtest.sh --profile smoke --out docs/dev/loadtest-reports` | 5.0s | 32/32 入房；输入 2862，快照 2862，解码错误 0，重连 0；input→authority p95/p99 50.8/52.5ms；tick p95/p99 4.6/5.3ms；CPU 平均 0.293 核；内存峰值 29.5MB；出口 1.60Mbps；**预算 PASS / 稳定性 PASS** | `loadtest-headless-32c-20261228T092717Z.{json,md}` |
| 32 并发（WebTransport） | `./scripts/loadtest.sh --clients 32 --duration 5s --transport wt --room room-1 --out docs/dev/loadtest-reports` | 5.0s | 32/32 入房；输入 3168，快照 3168，解码错误 0，重连 0；input→authority p95/p99 50.7/52.4ms；tick p95/p99 2.6/3.6ms；CPU 平均 0.403 核；内存峰值 39.8MB；出口 1.85Mbps；**预算 PASS / 稳定性 PASS** | `loadtest-headless-32c-20261228T092724Z.{json,md}` |
| 256 并发 headless 同 Room（WS） | `./scripts/loadtest.sh --clients 256 --duration 30s --ramp 5s --transport ws --room room-1 --out docs/dev/loadtest-reports` | 30.1s | 256/256 入房同一 `room-1`；输入 140,650，快照 97,792（keyframe 5,007/delta 92,785），解码错误 0，重连 0，连接/会话错误 0；input→authority p95/p99 101.5/115.5ms；快照间隔 p95/p99 95.3/111.6ms；tick p95/p99 58.5/70.5ms；CPU 平均/峰值 1.544/1.761 核；内存峰值 58.6MB，内存增长 16.3MB/39.2%；出口平均/峰值 66.36/83.1Mbps；goroutine 末值 13，会话末值 0；**稳定性 PASS，预算 FAIL（CPU 1.544 核 > 1、出口 66.36Mbps > 40）** | `loadtest-headless-256c-20261228T092731Z.{json,md}` |
| 256 bots Room 内模拟（不联网） | `./scripts/loadtest.sh --mode room-sim --clients 256 --duration 30s --out docs/dev/loadtest-reports --no-assert` | 30.0s | 单 Room 256 个本地 bots，无网络会话（末值 0）；tick p95/p99 55.6/66.9ms；CPU 平均/峰值 0.825/0.896 核；内存峰值 114.4MB，增长 4.4MB/3.7%；出口 0Mbps；AOI 快照 avg/max 3723B；goroutine 5~6；**预算 PASS / 稳定性 PASS** | `loadtest-room-sim-256c-20261228T092803Z.{json,md}` |

### 2.1 结果解读

- 32 并发 WS/WT 均稳定、无解码错误/重连/会话残留，预算与内存增长断言通过；CI smoke 门禁与本次本地结果一致。
- 256 bots 不联网模拟（单 Room 仿真 + 快照编码成本）CPU 平均 0.825 核、内存 114.4MB，处于每 Room ≤1 vCPU/≤256MB 预算内，说明当前实现下**仿真本身**未超 CPU 预算。
- 256 并发 headless 在 `training-400m` 400m 小图上不满足每 Room 预算：原因是 256 个玩家集中在调试房出生区附近，AOI（128m 半径）内实体密度远高于规格 §3.4 的 2km 地图稀疏假设，单客户端平均快照约 2.5KB、20Hz 下发，出口达到约 66Mbps、CPU 约 1.54 核（另叠加 WebSocket 传输/会话成本），tick p95 也升至约 58ms。该失败为实测结果，未修改阈值或伪造为通过；需在 2km 正式地图（稀疏分布，M4）或降低单 Room 人数/调整 AOI 后复测，或进一步优化广播/编码路径。
- 30 秒 256 并发运行期间无崩溃、无解码错误/重连，会话结束后 `activeSessions=0`、goroutine 回落（末值 13）；但 30 秒不能替代 30 分钟/24 小时稳定性验收。

## 3. CI smoke 门禁（本地）

- 单测命令：`cd server && BATTLEBIT_SMOKE_DURATION=5s go test ./internal/loadtest -run '^TestSmoke32ConcurrentClients$' -v -count=1`
- 覆盖：真实 `game` 网关（`httptest` WebSocket） + 32 headless 客户端同 `room-1` 约 5s；断言 32 连接入房、输入/快照/AuthorityState、无解码错误/重连、tick p95 ≤50ms、AOI 快照 >0、内存/出口带宽/稳定性断言、会话与 goroutine 清理；并验证 `/internal/stats` 401/200 与 `/internal/debug/pprof/` 服务令牌鉴权。
- 本地执行结果：`go test ./internal/loadtest` 通过（见 §5 验证记录）；CI 已接入 `.github/workflows/ci.yml` 独立步骤。

## 4. 尚未在本环境验证的验收项（必须如实补齐）

| 验收项（Issue #62 / 规格 §9.2） | 状态 | 如何运行与判定 |
| --- | --- | --- |
| 256 headless 同 Room 连续 30 分钟无崩溃、无持续内存增长 | **未跑满**（仅 30 秒短测） | 在目标/基准机执行 `./scripts/loadtest.sh --profile 30m --out reports/loadtest-30m`；脚本断言预算（≤1 vCPU/≤256MB/≤40Mbps）与内存增长 ≤64MB，报告 JSON/MD 归档 `reports/loadtest-30m/`；同时观察 `reconnects/errors/decodeErrors=0`、退场后 `activeSessions=0` |
| 24 小时 soak 无崩溃、无明显内存泄漏 | **未跑** | `./scripts/loadtest.sh --profile 24h --out reports/loadtest-24h`（256 并发，10s 采样、增长阈值 128MB、断言开启）；结束后检查报告 `duration≈24h`、`activeSessionsLast=0`、内存增长与 goroutine 无单调增长；建议分段查看 JSON 或中途抓 `/internal/debug/pprof/heap` |
| 4C8G 基准环境每 Room ≤1 vCPU/≤256MB/≤40Mbps 实测报告 | **未在 4C8G Docker Compose 运行**（本机为 Ryzen 7 5700X 直跑） | 在 4C8G 单机 Docker Compose（api/game/mysql/caddy）环境运行 30m profile 或 `--target` 指向基准机网关，`--stats-url` 抓取 game 进程 CPU/内存/带宽；或直接运行 30m profile；用报告中的 `budget.pass` 与 CPU/RSS/tx 指标判定 |
| 2km 新图 / 稀疏分布下 256 并发预算 | **未验证**（当前仅有 400m 调试图；新图属于 M4） | 待 2km 地图合并后按相同 30m 命令复测；判定标准不变（≤1 vCPU/≤256MB/≤40Mbps，tick 正常） |
| 256 并发 WebTransport 长时验证 | **未跑满**（仅 32c/5s WT 验证协议路径） | 同上命令加 `--transport wt --insecure`；注意本机/基准机 UDP 端口与证书（基准机生产用 `WT_CERT_FILE`/`WT_KEY_FILE`，本地脚本自签） |
| 多机分布式组合 256 并发 | **未在真实多机验证** | 每台机器运行同一 `./scripts/loadtest.sh --target <gateway> --stats-url <game内部stats> --clients <分片> --client-offset <偏移> --room room-1 --duration 30m`，各机报告汇总检查总连接数 256 同 Room、错误/重连与服务端预算 |

## 5. 复现与验证命令记录

```bash
# 以上归档报告的实际生成命令（working directory: 仓库根）
./scripts/loadtest.sh --profile smoke --out docs/dev/loadtest-reports
./scripts/loadtest.sh --clients 32 --duration 5s --transport wt --room room-1 --out docs/dev/loadtest-reports
./scripts/loadtest.sh --clients 256 --duration 30s --ramp 5s --transport ws --room room-1 --out docs/dev/loadtest-reports
./scripts/loadtest.sh --mode room-sim --clients 256 --duration 30s --out docs/dev/loadtest-reports --no-assert

# Go 全量（含 32 并发 smoke 与 room-sim 单测）
cd server && go test ./... && go build ./...

# 根前端检查
npm run typecheck && npm test -- run && npm run build
```

已知本机短测结论：32c WS/WT 与 256c room-sim 预算/稳定性断言 PASS；256c WS 30s 在 400m 小图上预算断言 FAIL（CPU/出口带宽），报告已保留原始数据并在此说明原因，未伪造为通过。

## 6. M4 2km 新图 / 256 人房复测（T41 / Issue #93，2026-12-29）

环境同 §1（本机 Ryzen 7 5700X，直跑临时 game/loadtest 二进制）。新图房为 `conquest-256`（`saltline-2km` / 256 人），headless 默认 `-auto-respawn -steer-objectives` 按全图控制点分散移动。原始报告均归档在 `docs/dev/loadtest-reports/`，未手工修改。

| 运行 | 命令关键参数 | 时长 | 结果/关键指标 | 归档文件 |
| --- | --- | --- | --- | --- |
| 旧 400m 32c smoke | `--profile smoke --preset debug-400m` | 5.03s | 32/32 入房；重连/错误 0；tick p95 2.25ms；CPU 0.367 核；内存 peak 37.6MB；出口 4.38Mbps；**预算/稳定性 PASS** | `loadtest-headless-32c-20261228T181743Z.{json,md}` |
| 2km 256c headless WS | `--clients 256 --duration 120s --ramp 10s --preset conquest-256` | 120.06s | 256/256；重连/连接/错误/解码错误 0；input p95 77.95ms；tick p95 27.87ms；CPU 2.700 avg / 3.349 peak 核；内存 106.3MB peak，增长 0.00MB；出口 114.21 / 158.35Mbps；AOI avg 1526B；activeSessions 末值 0；**稳定性 PASS，预算 FAIL（CPU/出口）** | `loadtest-headless-256c-20261228T181408Z.{json,md}` |
| 2km 256c headless WT | 同上 `--transport wt --duration 30s --ramp 5s` | 30.06s | 256/256；重连/错误 0；input p95 85.47ms；tick p95 29.23ms；CPU 3.526 avg / 4.283 peak 核；内存 160.3MB peak，增长 34.09MB（<64MB）；出口 119.93 / 159.16Mbps；**稳定性 PASS，预算 FAIL（CPU/出口）** | `loadtest-headless-256c-20261228T181610Z.{json,md}` |
| 2km 256 bots room-sim | `--mode room-sim --sim-bots 256 --preset conquest-256 --duration 60s` | 60.01s | 单房 256 bots；tick p95 49.84ms；CPU 0.709 / 0.882 核；内存 118.7MB peak，增长 1.66MB；AOI avg 2666B；**预算/稳定性 PASS** | `loadtest-room-sim-32c-20261228T181750Z.{json,md}`（文件名沿用脚本按客户端数命名） |

结论：2km 新图下 256 并发短时稳定（0 崩溃/0 错误/0 重连/内存稳定），`room-sim` 仿真成本在预算内；但含真实会话的 CPU 与出口带宽仍超每 Room 预算（直接原因为每客户端 10–20Hz 多状态广播 + AOI 快照）。30 分钟/24 小时/4C8G 与真 256 浏览器仍未跑满，完整分析与复测命令见 `docs/dev/m4-acceptance-report.md` §4。
