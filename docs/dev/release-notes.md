# BattleBit v0.3.0 — M5 上线硬化与发布

- 日期：2026-12-29
- 对应里程碑：M5 上线硬化（T42 / Issue #94），包含 T1–T41（M0–M4）既有内容与本次硬化。
- 部署文档：`docs/dev/ops-runbook.md`、`docs/dev/security-checklist.md`、`docs/dev/ops/secrets.md`、`docs/dev/ops/backup-restore.md`、`docs/dev/ops/soak-plan.md`。
- 验收演练：`docs/dev/m5-rehearsals.md`。

## 安全硬化

- 网关按 JWT `sub` 限制单账号并发会话（`GAME_MAX_SESSIONS_PER_ACCOUNT`，默认 1），超限返回协议错误 `TooManySessions(10)` 并写结构化审计；关闭后槽位释放可重连。
- 生产模式（`APP_ENV=production`）拒绝默认/短/占位 `SERVICE_TOKEN`、拒绝 OAuth mock、要求安全 cookie 与非空 CORS；`scripts/deploy.sh --prod` 增加预检。
- 结构化 JSON 日志（级别/服务/事件/request id），关键安全审计事件覆盖登录失败/限流、OAuth state/code/redirect 拒绝、CORS/Origin 拒绝、服务令牌失败、连接拒绝与异常结束原因（不泄露 token/密码）。
- Caddy 统一安全响应头（HSTS、nosniff、X-Frame-Options、Referrer-Policy、Permissions-Policy、COOP/CORP、兼容客户端/WebCodecs/WebTransport 的 CSP、移除 Server），公网 `/internal/*` 返回 404。
- 自动安全静态检查脚本 `scripts/security-check.sh` 接入 CI。

## 可观测性

- 新增 API/Game 服务令牌保护的 Prometheus `/internal/metrics`，API 新增 `/internal/stats` 与 `/internal/debug/pprof/*`；Game 既有 `/internal/stats` 与 pprof 继续保留。
- 指标覆盖请求/错误/限流/OAuth/服务令牌拒绝、连接与会话、拒绝原因、房间/玩家/tick p95/p99、带宽、AOI 快照、运行时内存/CPU/goroutine、语音转发/丢弃、战绩上报队列等。
- 日志输出 stdout + Docker json-file 轮转（10m×3）。

## 部署与发布

- 新增 `docker-compose.prod.yml` 与 `caddy/Caddyfile.prod`：四服务生产 profile，Caddy 自动 ACME HTTPS；game 只读挂载 Caddy 数据卷并支持证书周期/握手/SIGHUP 热重载（可共享 ACME 证书）；生产映射 TCP 80/443 与 UDP 443；文档明确不使用 Cloudflare 代理（DNS-only）。
- 新增 `scripts/deploy.sh`（`--prod` / `--rehearsal`）部署预检、构建启动、健康与安全头/内部端点检查；`.env.production.example` 与密钥清单/轮换手册。
- `.github/workflows/release.yml` 完整实现：`v*` tag 触发、校验语义化 tag 与根/client `package.json` 版本一致、跑全量测试构建、产出客户端/Go 双架构二进制/部署包 tar + SHA256SUMS、多架构（amd64/arm64）Docker 镜像推送 ghcr、创建 GitHub Release 并附带产物与发布说明。
- 版本号升级 0.2.0 → 0.3.0（root/client/package-lock）。

## 备份与恢复

- 新增 `scripts/backup.sh`（mysqldump gzip、SHA-256、manifest、600 权限、保留策略、不包含 env/密钥）与 `scripts/restore.sh`（校验、维护窗口自动停/启服务、恢复后核心表校验）。
- 本地真实 Compose 栈演练通过：备份→删库→恢复→行数与表数据校验一致，账号登录与战绩读取正常。

## 文档

- 新增 `docs/dev/security-checklist.md`、`docs/dev/ops-runbook.md`、`docs/dev/ops/secrets.md`、`docs/dev/ops/backup-restore.md`、`docs/dev/ops/soak-plan.md`、`docs/dev/release-checklist.md`、`docs/dev/m5-rehearsals.md`；更新 README、loadtest 归档元数据。

## 已知限制 / 未验证项（如实保留）

- 256 并发 30 分钟与 24 小时 soak 未在本机跑满；已提供命令/归档模板/元数据输出与验收判定，需在 4C8G 基准机执行并归档。M4 2km 256 并发短测稳定性通过但每 Room CPU/出口带宽超预算（见 `docs/dev/m4-acceptance-report.md`）。
- 本地部署演练为同机 Compose（未在真实 4C8G 主机、真实公网 DNS/ACME/443、Cloudflare 关闭代理环境验证）；使用 Caddy `tls internal`，共享 ACME 证书热重载由单元测试与生产配置校验覆盖，真实 ACME 证书路径需上线时确认。
- GitHub Release workflow 未在本地触发真实 tag 推送/镜像推送（本地完成版本校验、产物构建、YAML/Compose/Caddy 配置校验）；首次正式发布需在 GitHub Actions 验证并确认 ghcr 包名权限。
- 三档真机 GPU 帧率与真实 256 浏览器并发未在 M5 本机复测（沿用 M4 未验证项）。
- 依赖 CVE 自动扫描（govulncheck）未接入 CI。
