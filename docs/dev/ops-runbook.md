# 运维手册（M5 上线硬化 / 4C8G 单机 Docker Compose）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §8.3/§8.4/§9、§11
- 相关文档：`docs/dev/security-checklist.md`、`docs/dev/ops/secrets.md`、`docs/dev/ops/backup-restore.md`、`docs/dev/ops/soak-plan.md`、`docs/dev/release-checklist.md`、`docs/dev/m5-rehearsals.md`
- 脚本：`scripts/deploy.sh`、`scripts/backup.sh`、`scripts/restore.sh`、`scripts/loadtest.sh`、`scripts/security-check.sh`

## 1. 拓扑与端口

| 服务 | 容器/端口 | 对外 | 职责 |
| --- | --- | --- | --- |
| `caddy` | 80/443 tcp，管理 2019 不发布 | `HTTP_PORT=80`、`HTTPS_PORT=443` | 静态前端、TLS/ACME、`/api/*`→api、`/oauth2/*`→api、`/ws*`→game、`/internal/*` 返回 404 |
| `game` | 8081 tcp（仅内网）+ 4433/udp | `${WT_UDP_PORT}:4433/udp`（生产建议 443） | WebSocket 回退 + WebTransport（HTTP/3/QUIC），仅持有 `JWT_PUBLIC_KEY` 与 `SERVICE_TOKEN` |
| `api` | 8080 tcp（仅内网） | 无 | MySQL 唯一写者、认证/OAuth、战绩、内部 `/internal/matches`、`/internal/metrics|stats|debug/pprof` |
| `mysql` | 3306 tcp（仅内网） | 无 | 数据持久化卷 `mysql_data`；api 启动自动执行迁移（golang-migrate） |

- 基准环境：4C8G 单机、单 Room 起步；`GAME_ROOM_PRESET=conquest-256`（2km 新图 256 人房）或 `debug-400m`（旧 400m ≤32 调试房）。
- **不要套 Cloudflare 代理**：`SITE_ADDRESS` 使用 DNS-only（灰云）；橙色云代理只转 HTTP/HTTPS，不支持 WebTransport/QUIC UDP，会破坏 `https://<domain>/webtransport`。DNS A/AAAA 指向主机，防火墙放行 TCP 80/443 与 UDP 443（或配置的 `WT_UDP_PORT`），安全组同样放行。
- 证书：Caddy 通过 ACME 自动申请/续期，存于 `caddy_data` 卷；`game` 以只读方式挂载 `/caddy-data`，通过 `WT_CERT_FILE`/`WT_KEY_FILE` 指向 `.../certificates/acme-v02.api.letsencrypt.org-directory/<domain>/<domain>.{crt,key}`，`WT_CERT_RELOAD_INTERVAL` 周期/启动握手重读，`SIGHUP` 可强制重载。首次启动 game 可先于证书存在，握手会重试直至 Caddy 签发成功。

## 2. 干净主机首次部署（4C8G）

前置：Linux x86_64/arm64、Docker + Docker Compose v2、`openssl`、域名 DNS、开放端口；安装仓库与文档（可来自 release deploy 包）。

```bash
# 1) 准备生产 env（仓库外，600 权限）
sudo mkdir -p /etc/battlebit /opt/battlebit
sudo cp .env.production.example /etc/battlebit/app.env
sudo chmod 600 /etc/battlebit/app.env
# 编辑：SITE_ADDRESS/ACME_EMAIL/CORS_ALLOWED_ORIGINS/OAUTH_PUBLIC_URL/OAUTH_REDIRECT_URIS/
#      GITHUB_OAUTH_*/JWT_* /MYSQL_* /SERVICE_TOKEN /WT_CERT_FILE /WT_KEY_FILE；
#      生成命令见 docs/dev/ops/secrets.md

# 2) 预检 + 构建 + 启动 + 健康/响应头检查
./scripts/deploy.sh --prod --env-file /etc/battlebit/app.env --project battlebit
# deploy.sh 会：校验生产强密钥/域名/非 localhost origin → docker compose up -d --build
#   → 等待 https://<domain>/api/health 返回 ok → 检查 HSTS/CSP 等头
#   → 检查 /internal/metrics 不公开

# 3) 手动复核
curl -fsS https://<domain>/api/health            # {"mysql":"ok","status":"ok"}
curl -sSI https://<domain>/ | grep -iE 'strict-transport|content-security|x-frame|x-content|referrer|permissions'
docker compose -p battlebit --env-file /etc/battlebit/app.env -f docker-compose.yml -f docker-compose.prod.yml ps
```

- api 启动时自动执行迁移（`000001`/`000002`）；`/api/health` 检查 MySQL `SELECT 1`，`game /healthz` 供 Compose healthcheck。
- 若需本地/内网演练（无法做公网 ACME）：使用 base compose + `GAME_MAX_SESSIONS_PER_ACCOUNT=1`、随机强密钥、`APP_ENV=production`，`./scripts/deploy.sh --rehearsal --env-file <file>`；Caddy 使用本地 `tls internal`（见 `docs/dev/m5-rehearsals.md`）。
- 日志：Docker `json-file` 驱动限制 `max-size=10m, max-file=3`；服务日志为 slog JSON 输出 stdout（`LOG_LEVEL=info|warn|error`、`LOG_FORMAT=json|text`），可用 `docker compose logs -f api game` 或接入 Loki/Promtail/Alloy。

## 3. 可观测性（metrics / logs / pprof / stats）

所有内部端点在 Compose 内网且要求 `X-Service-Token: $SERVICE_TOKEN`（API/Game 均支持 `Authorization: Bearer`），Caddy 对公网 `/internal/*` 返回 404。

| 端点 | 服务 | 内容/用途 |
| --- | --- | --- |
| `GET /healthz` | game | 进程存活（Compose healthcheck） |
| `GET /api/health` | api | 进程 + MySQL 可用性 |
| `GET /internal/metrics` | game | Prometheus 文本：会话 active/accepted/rejected、拒绝原因（rate_limited/message_too_large/invalid_message/idle_timeout/account_limit/server_full/auth_failed/protocol_mismatch/origin_rejected/service_token_denied/input_rate_limited）、rooms/players/bots、tick p95/p99/max、tx/rx bytes/messages/Mbps、snapshot avg、goroutines/memory/CPU、voice forwarded/dropped 各原因、match report enqueued/delivered/failed |
| `GET /internal/metrics` | api | Prometheus 文本：http_requests_total、errors、request duration sum、auth_failures、auth_rate_limited、oauth_failures、match_reports、service_token_denied、cors_rejected、goroutines、heap、uptime |
| `GET /internal/stats` | game/api | JSON 快照（game 含每房间 tick/带宽/AOI/Runtime RSS/CPU；api 含计数器/运行时） |
| `GET /internal/debug/pprof/*` | game/api | Go pprof（index/cmdline/profile/symbol/trace/heap 等），仅内网 + 令牌 |
| 结构化日志 | api/game | JSON stdout：`http.request` 含 `request_id`/method/path/status/duration_ms/client_ip；安全审计 `event`：`auth.login_failed`、`auth.rate_limited`、`oauth.state_rejected`、`oauth.code_rejected`、`oauth.*_rejected`、`cors.origin_rejected`、`service_token.rejected`、`gateway.session_rejected`（reason/account_limit 等）、`gateway.session_ended`（reason）、`gateway.cert_*`；不会输出密码/token/secret |

采集示例（在宿主机通过容器内或内网地址执行；不要把 8080/8081 发布到公网）：

```bash
TOKEN=$(sudo awk -F= '/^SERVICE_TOKEN=/{print $2}' /etc/battlebit/app.env)
# 在 api 容器内验证（或同网内网 curl）
docker compose -p battlebit --env-file /etc/battlebit/app.env -f docker-compose.yml -f docker-compose.prod.yml \
  exec -T api sh -c 'wget -qO- --header "X-Service-Token: $SERVICE_TOKEN" http://127.0.0.1:8080/internal/metrics' | head
docker compose ... exec -T game sh -c 'wget -qO- --header "X-Service-Token: $SERVICE_TOKEN" http://127.0.0.1:8081/internal/metrics'
# 抓堆
docker compose ... exec -T game sh -c 'wget -qO- --header "X-Service-Token: $SERVICE_TOKEN" http://127.0.0.1:8081/internal/debug/pprof/heap' > heap.pprof
go tool pprof -top heap.pprof | head -20
# 关键日志（审计事件）
docker compose ... logs --no-color api game | grep -E '"event":"(auth\.|oauth\.|service_token|cors\.|gateway\.session_|gateway\.cert)'
```

### 告警建议（Prometheus/外部探针阈值）

- `/api/health` 非 200 或失败 >1min：P1；
- api/game 进程重启次数增加、`battlebit_game_uptime_seconds` 重置：P1；
- `battlebit_game_tick_p95_ms > 20` 持续 5min 或 `tick_p99 > 33`：P2（当前 256 人 2km 短测 tick p95 27–29ms 已超帧预算，需结合容量规划）；
- `battlebit_game_sessions_active` 持续接近 `GAME_MAX_SESSIONS`、`account_limit`/`server_full` 拒绝激增：P2；
- `battlebit_api_auth_rate_limited_total`/`auth_failures_total` 突增、`service_token_denied_total` >0：P2（检查是否泄露/攻击或配置不一致）；
- `battlebit_game_memory_bytes` 持续单调增长（7 天/24h soak 观察）或 goroutines 持续增长：P2；
- 磁盘使用率 >80%（`mysql_data`/日志/备份）、备份 cron 失败：P1/P2。

## 4. 容量规划与已知差距

- 规格目标：每 Room ≤1 vCPU / ≤256MB / ≤40Mbps；基准 4C8G 单机单 Room 起步。
- M4 实测（2km 新图、256 headless 并发，2026-12-29，本机直跑）：稳定性通过（0 重连/0 错误/0 崩溃，内存不稳定增长），但 CPU 2.70–3.53 核、出口 114–120Mbps 超每 Room 预算；`room-sim` 256 bots（不联网）0.71 核 / 118.7MB 在预算内。见 `docs/dev/m4-acceptance-report.md` §4。
- 当前容量建议（保守）：4C8G 单机先用 ≤32 人 `debug-400m` 调试房或单 Room ≤256 但预留 3–4 核与 150Mbps 出口；上线前在 4C8G 基准机复测 30m/24h soak（`docs/dev/ops/soak-plan.md`）。若需多 Room，按规格后续节点登记/Room 路由扩展；当前单机 pool 通过 `GAME_ROOM_*` 配置房间数与人数。
- MySQL 连接池 api 默认 MaxOpenConns=10；4C8G 单机足够，备份/恢复期间避免并发压测。
- 磁盘：MySQL 数据 + 日志（10m×3×4 服务）+ 备份（默认 14 天/20 份）；建议独立磁盘或定期清理，备份异地保存。

## 5. 常见故障排查

| 现象 | 排查/处理 |
| --- | --- |
| `api` 启动即退出：`production config: SERVICE_TOKEN...` / `COOKIE_SECURE` / `GITHUB_OAUTH_MOCK` / `CORS_ALLOWED_ORIGINS` | 按 `docs/dev/ops/secrets.md` 修正 env；`deploy.sh --prod` 预检也会拦截 |
| `api` 启动失败 `migrate database` | 检查 `DB_DSN` 用户名密码/数据库与 mysql health；查看 `docker compose logs mysql api` |
| `/api/health` 503 `mysql unavailable` | mysql 容器未健康、磁盘满或凭据不一致；`docker compose ps`、`logs mysql` |
| 浏览器登录后 API 403 `forbidden origin` | `CORS_ALLOWED_ORIGINS` 未包含实际前端 origin（含端口/协议）；检查并重启 api |
| OAuth 回调 400 `invalid_state` / 401 `invalid_code` | state cookie 域/时间窗/跨站；code 仅一次性 60s，确认前端 exchange 调用；查看 `oauth.*` 审计日志 |
| game 连接被拒 `TooManySessions(10)` | 同账号已有活跃会话（默认 1）；关闭旧会话/等待超时；若误伤测试可在非生产调大 `GAME_MAX_SESSIONS_PER_ACCOUNT` |
| game 连接被拒 `AuthenticationFailed` | access token 过期（15m）或 `JWT_PUBLIC_KEY` 与 api 私钥不匹配/issuer 不一致；重新登录刷新并核对密钥 |
| game 被 `RateLimited` / `MessageTooLarge` 断开 | 客户端超速/异常帧；查 `gateway.session_ended` audit reason 与计数器；不要盲目调大上限 |
| WebTransport 失败/WT 握手无证书 | 确认 UDP 443/对应端口在防火墙/安全组开放、未套 Cloudflare 代理；`WT_CERT_FILE/KEY` 指向 Caddy ACME 实际路径；看 game 日志 `gateway.cert_*`；Caddy 首次签发完成前会失败重试 |
| 浏览器能打开静态页但 WS 失败 | Caddy `/ws*`→game:8081；检查 `CORS_ALLOWED_ORIGINS`/Origin 是否允许、game health、`origin.rejected` 审计 |
| 内部端点 401 | `X-Service-Token` 不一致（api/game 同一 `SERVICE_TOKEN`）或未带 header；查 `service_token.rejected` 审计 |
| 公网访问 `/internal/metrics` 看到 404 | 预期安全行为；仅 Compose 内网 + 令牌可访问 |
| 端口冲突（80/443 已占用） | `.env` 可临时改 `HTTP_PORT`/`HTTPS_PORT`/`WT_UDP_PORT`，但生产 ACME/浏览器默认需 80/443；清理占用进程 |
| 备份脚本失败 | 确认 compose 项目名/`--env-file`/mysql healthy；检查磁盘空间与容器 mysqldump |
| 恢复后服务异常 | 确认 6 张核心表存在、`docker compose logs api`；必要时重新执行恢复并核对 sha256；恢复后旧 access token 仍可能有效（JWT 15m），refresh 数据随备份回滚需提示用户重新登录 |
| 高负载 tick 超时/带宽高 | 查 `/internal/stats` 房间 tick/快照大小/CPU/RSS；按容量规划降人数或后续做状态节流/分片；保留 `scripts/loadtest.sh` 报告 |

## 6. 维护窗口、发布与回滚

- 首版接受短维护窗口，不做蓝绿/滚动升级（规格 §8.4/§9.4）。
- 发布前：按 `docs/dev/release-checklist.md` 检查；执行安全/测试门禁；确认备份完成。
- 发布步骤（示例）：

```bash
# 0) 备份数据库（并确认 sha256）
/opt/battlebit/scripts/backup.sh --env-file /etc/battlebit/app.env --project battlebit ... --out /var/backups/battlebit
# 1) 获取新版本镜像（release 产物 ghcr.io/<repo>-{api,game,caddy}:<version>）或更新仓库代码
#    在 env 中固定镜像 tag（或使用发布包中的 compose + 构建），拉取/构建
# 2) 维护窗口：停止写入入口（可选先停 caddy 或公告），升级并启动
docker compose ... pull
docker compose ... up -d --remove-orphans
# 3) 验收：/api/health、内部 metrics、浏览器登录→服务器列表→进入对局→结算/战绩、日志无异常
```

- 回滚：将镜像 tag/代码切回上一个已知良好版本，`docker compose ... up -d` 重启；若迁移不兼容或数据需回退，按 `docs/dev/ops/backup-restore.md` 在维护窗口恢复发布前备份（api 启动迁移只向前；避免对已升级库直接运行旧 schema 代码）。当前迁移仅 000001/000002 且向后兼容新增表。
- 证书轮换：Caddy 自动续期写入 `caddy_data`；game 自动重载，必要时 `docker kill -s HUP <game>` 并查看 `gateway.cert_reloaded`。
- 密钥轮换：见 `docs/dev/ops/secrets.md` §4（先更新 env → 同时重启 api/game → 验证 → 销毁旧值）。

## 7. 演练与未验证项

见 `docs/dev/m5-rehearsals.md`：本地干净 Compose 栈（强密钥、生产模式、单账号并发 1）完成四服务部署、curl 安全头/内部端点、结构化日志、metrics/pprof、浏览器 auth/audio/playable E2E、备份/恢复、发布配置校验与产物本地构建。真实 4C8G 主机、公网 DNS/ACME/443、真实 GitHub Release 推送、30m/24h soak 尚未在本环境完成，上线前按对应手册在目标环境补齐。
