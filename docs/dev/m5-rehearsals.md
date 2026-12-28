# M5 上线硬化演练与验收记录（T42 / Issue #94）

- 日期：2026-12-29（本机时区；UTC 记录见各步骤）
- 环境：Manjaro Linux，AMD Ryzen 7 5700X，Docker 29.10.2 / Docker Compose v5.8.1，Chromium 159（headless，`/usr/bin/chromium`，`--use-fake-device-for-media-stream`），Go 1.27.5，Node 22。
- 关联：`docs/dev/security-checklist.md`、`docs/dev/ops-runbook.md`、`docs/dev/ops/backup-restore.md`、`docs/dev/ops/soak-plan.md`、`docs/dev/release-notes.md`。
- **诚实声明**：本机不是 4C8G 基准主机，无法验证真实公网 DNS/ACME/443、Cloudflare 关闭代理、真实 4C8G 容量、30 分钟/24 小时 soak、GitHub 真实 tag 推送/ghcr 多架构推送。以下均为本机实际执行结果；未执行项明确列出，不伪造通过。

## 1. 本地生产硬化 Compose 部署演练

- 项目：干净项目名 `t42-rehearsal`、全新 compose 卷/网络（`docker compose down -v` 状态起步，无旧数据）。
- compose：`docker-compose.yml`（本地 Caddy `tls internal`，UTF-8 端口 80/443 TCP；game `443:4433/udp`）+ 生产硬化 env（仓库外 `/tmp/opencode/t42-rehearsal.conf`，权限 600）：
  - `APP_ENV=production`；
  - 新生成 Ed25519 JWT 密钥对（`JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY`）；
  - 随机 `MYSQL_ROOT_PASSWORD`/`MYSQL_PASSWORD`（`openssl` 等价随机 48 hex）；
  - 随机 64 hex `SERVICE_TOKEN`（非开发默认）；
  - `COOKIE_SECURE=true`、`GITHUB_OAUTH_MOCK=false`、`CORS_ALLOWED_ORIGINS=https://localhost,https://127.0.0.1`、`OAUTH_PUBLIC_URL=https://localhost`；
  - `GAME_MAX_SESSIONS_PER_ACCOUNT=1`（生产默认单账号并发 1）；
  - `GAME_ROOM_PRESET=debug-400m`、`GAME_MATCH_DURATION_SECONDS=75`、`AUTH_RATE_IP_BURST=1000`（仅为避免大量 E2E 账号注册触发共享代理 IP 限流；账号上限保持默认 5）、`GIN_MODE=release`。
- 命令：

```bash
./scripts/deploy.sh --rehearsal --env-file /tmp/opencode/t42-rehearsal.conf --project t42-rehearsal
```

结果（实际输出）：

- 构建 client + Go api/game 镜像与 Caddy 镜像成功；四容器 healthy：mysql / api / game / caddy；
- `GET https://localhost/api/health` → `{"mysql":"ok","status":"ok"}`；
- 端口：Caddy `0.0.0.0:80->80/tcp`、`0.0.0.0:443->443/tcp`；game `0.0.0.0:443->4433/udp`；api/game HTTP 8080/8081 与 mysql 3306 未发布到宿主机；
- curl `-I https://localhost/` 实际响应头包含：`strict-transport-security: max-age=31536000; includeSubDomains`、`content-security-policy: ...`、`x-content-type-options: nosniff`、`x-frame-options: DENY`、`referrer-policy: strict-origin-when-cross-origin`、`permissions-policy: camera=(), microphone=(self), ...`、`cross-origin-opener-policy: same-origin`、`cross-origin-resource-policy: same-origin`，无 `Server` 头；
- 公网路径 `GET https://localhost/internal/metrics` → **404**（Caddy 阻断）；
- 容器内带 `X-Service-Token` 访问：api `/internal/metrics` 200 返回 Prometheus 文本（`battlebit_api_up`、`battlebit_api_http_requests_total` 等）；game `/internal/metrics` 200（`battlebit_game_up`、`battlebit_game_sessions_active`、`battlebit_game_tick_p95_ms`、`battlebit_game_voice_forwarded_total` 等）；
- game `/internal/debug/pprof/` 无令牌 → **401 Unauthorized**；
- 日志抽检：api/game 为 JSON 行（含 `time/level/msg/service`）；请求日志含 `event=http.request` 与 `request_id`；服务令牌拒绝记录 `service_token.rejected`；无 token/密码明文；Docker json-file 日志轮转 10m×3 已配置。

补充：Caddy 配置与生产 compose 配置校验：

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file <prod-like-env> config --quiet   # rc=0
docker run --rm -e SITE_ADDRESS=game.example.com -e ACME_EMAIL=ops@example.com \
  -v "$PWD/caddy/Caddyfile.prod:/etc/caddy/Caddyfile:ro" caddy:2.10-alpine caddy validate ...   # Valid configuration
```

## 2. 浏览器 E2E（本地生产硬化栈，`GAME_MAX_SESSIONS_PER_ACCOUNT=1`）

说明：playable spec 已调整为每个 headless 客户端使用独立测试账号（避免生产单账号并发限制与测试同账号冲突），并完整走真实注册/登录/WS 握手。运行命令均在 `client/`：

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost \
  npx playwright test --config playwright.config.ts --output /tmp/t42-e2e-auth e2e/auth.spec.ts
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost \
  npx playwright test --config playwright.audio.config.ts --output /tmp/t42-e2e-audio
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost \
  npx playwright test --config playwright.playable.config.ts --output /tmp/t42-e2e-playable
```

实际结果：

| 用例 | 结果 | 耗时 | 覆盖 |
| --- | --- | --- | --- |
| `auth.spec.ts`（2 用例） | ✅ 2 passed | 28.7s | 注册/登录/refresh 轮换/登出撤销、cookie HttpOnly/Lax/Secure、昵称冲突、弱密码、错误凭据、账号限流 429 |
| `audio.spec.ts`（2 用例） | ✅ 2 passed | 11.6s | 用户手势解锁音频、关键槽位加载、事件映射/音量静音（CSP 下 WASM/Worker 正常） |
| `playable.spec.ts`（1 用例） | ✅ 1 passed | 1.6m | 浏览器 UI 登录→`/api/servers`→加入房间→移动→射击→占点→世界标记→32 人容量/第 33 人排队→短时限结算→`/api/me/stats` 战绩归档；真实 WS + 32 个独立账号 headless 混合 |

说明：CSP 未阻断页面、Three/Vite 产物、WASM（RNNoise）、音频/worker；未观察到 CSP 导致的流程失败。OAuth mock/真实 GitHub 未在此生产硬化栈（`GITHUB_OAUTH_MOCK=false`）运行；OAuth 流程由 `api/oauth_test.go` 与 M4 `oauth.spec.ts`（mock dev 栈）覆盖。

单账号并发限制的自动化测试：`go test ./internal/game -run TestAccountSessionLimitRejectAndReconnect -count=1` PASS（同账号第二个连接收到 `TooManySessions(10)`，不同账号不受影响，关闭旧连接后重连成功）。本次未在浏览器里重复验证超限提示 UI（协议层错误码由客户端展示 `HandshakeError`）。

## 3. 备份与恢复演练（真实 Compose 栈）

在 §1 栈上（已有 E2E 用户与对局数据；另通过真实 API 注册账号 `t42bak_f04d77`、登录并伪造一次真实 `POST /internal/matches` 上报，`/api/me/stats` 显示 `matches=1, kills=2`）：

- 备份：`./scripts/backup.sh --env-file ... --project t42-rehearsal --out /tmp/opencode/t42-backups`
  - 产物 `battlebit-db-20261228T184542Z.sql.gz`（11,437 bytes）、`.sha256`、`.manifest.txt`；
  - 目录 700，文件 600；`sha256sum -c` 通过；manifest 标记 `includes_secrets=false`。
- 备份前关键数据（实际查询）：

| 表/聚合 | 值 |
| --- | --- |
| 行数（user / match_record / match_participant / refresh_token / schema_migrations） | 36 / 2 / 33 / 37 / 1 |
| `t_player_profile` MD5 聚合 | `80f81d01a0629ff37380852f51d5572f` |
| `t_match_record` MD5 聚合 | `f60cd75a0aaa8b0926b433b10e1b874b` |
| `t_match_participant` MD5 聚合 | `50ebf0c505342e0013fd095f5871f212` |

- 破坏：`DROP DATABASE battlebit;` 后确认数据库不存在（查询返回 0 行）。
- 恢复：`./scripts/restore.sh --env-file ... --project t42-rehearsal --file <backup> --yes`
  - 校验 checksum/gzip 通过；自动停止 `caddy/game/api`；导入；校验 6 张核心表存在；自动重启并等待 health；
  - 恢复日志：`restore: ok (t_user=36 t_refresh_token=37 t_match_record=2 t_match_participant=33 schema_migrations=1)`；
- 恢复后：行数与三个 MD5 聚合值与备份前 **完全一致**（`diff` 无差异）；`/api/health` ok；`t42bak_f04d77` 账号登录成功且 `/api/me/stats` 返回 `matches=1, kills=2`；原有 E2E 对局数据保持一致。

## 4. 压测/soak 可行性验证

- M4 有效报告见 `docs/dev/m4-acceptance-report.md`（2km 256 并发 120s WS/30s WT 稳定但 CPU/出口带宽预算 FAIL；room-sim 60s PASS；旧 400m 32c smoke PASS）。
- 本次验证 `scripts/loadtest.sh` 元数据归档改动：`--profile smoke --preset debug-400m --out /tmp/opencode/t42-loadtest` 5s 运行通过：32/32 入房、重连/错误 0、tick p95 低、预算/稳定性 PASS；生成 JSON + Markdown + `.meta.txt`（记录时间/profile/参数/commit/主机/命令/exit_code）。
- **30 分钟 / 24 小时 soak 未在本机执行**（时间/环境限制）；命令、报告字段与判定标准见 `docs/dev/ops/soak-plan.md`，必须在 4C8G 基准机/目标网关执行后归档，不得以短测替代。已知 2km 256c 预算差距（CPU 2.70–3.53 核、出口 114–120Mbps）需在长测报告中如实保留。

## 5. 发布 workflow 本地校验

- `./scripts/release-version-check.sh v0.3.0` → OK（tag 与根 `package.json`/`client/package.json` 0.3.0 一致）；不匹配/非 v*/非 semver 拒绝（脚本逻辑）。
- `.github/workflows/ci.yml`、`.github/workflows/release.yml`、`docker-compose.yml`、`docker-compose.prod.yml` YAML 解析通过（本机无 `actionlint`，未运行 actionlint）。
- 本地按 release.yml 步骤模拟构建：客户端 `dist` tar、Go `linux/amd64` 与 `linux/arm64` 二进制（`file` 校验 ELF x86-64 与 ARM aarch64，静态链接 stripped）、部署包 tar、`SHA256SUMS` 生成均成功。
- 生产 compose 配置合并与 `caddy/Caddyfile.prod` `caddy validate` 通过（见 §1）。
- **未执行**：GitHub tag 推送真实触发 workflow、GHCR login/多架构 buildx push、GitHub Release 创建（本地无远端发布权限/不推送）；首次正式发布需按 `docs/dev/release-checklist.md` 在 GitHub Actions 验证。

## 6. 仍未验证 / 上线前必须在目标环境补齐

1. 真实 4C8G 主机干净部署与容量/性能（§9.2 每 Room 预算，M4 已知超预算；30m/24h soak）。
2. 真实公网域名 DNS + ACME 签发 + 443/TCP + UDP 443/4433 + 无 Cloudflare 代理的真实浏览器/WebTransport 握手；共享 ACME 证书文件在 game 的实际热重载（单元测试已覆盖文件轮换/缺失容错；本机 rehearsal 用 Caddy `tls internal` 自签 dev 证书，game 未挂共享 ACME 卷）。
3. 真实 GitHub OAuth App 登录/绑定（本地无真实凭据；mock 流程 M4 已过）。
4. 真实 GPU 三档帧率/真实 256 浏览器并发（沿用 M4 未验证项）。
5. `govulncheck`/依赖 CVE 自动扫描（未安装/未入 CI）。
6. 备份异地/加密副本与 4C8G 磁盘/大数据量恢复耗时（本地仅小库演练）。
