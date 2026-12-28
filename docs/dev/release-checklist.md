# 发布验收清单（M5 / v{version}）

## 1. 发布前门禁

- [ ] 工作区干净，版本按 `breaking→major, feature→minor, fix→patch` 递增：根 `package.json`、`client/package.json`、`package-lock.json` 一致。
- [ ] `bash scripts/security-check.sh` 全 PASS。
- [ ] `cd server && go test ./... && go build ./...` PASS。
- [ ] 根 `npm run typecheck && npm test -- run && npm run build` PASS。
- [ ] CI（`.github/workflows/ci.yml`）check 通过（含 32 并发 smoke、模型/音效/地图校验、安全静态检查）。
- [ ] 安全清单（`docs/dev/security-checklist.md`）逐项确认，无未解释失败。
- [ ] 256 并发 30 分钟与 24 小时 soak 在 4C8G 基准机执行并归档（`docs/dev/ops/soak-plan.md`；报告放 `docs/dev/loadtest-reports/` 并在 `m5-rehearsals.md` 记录）。未执行不得标记通过，且预算 FAIL 必须如实保留。
- [ ] 渲染三档真机帧率/真实 256 浏览器按 M4 报告在目标硬件复测（如发版声明需要）。

## 2. 部署演练（干净 4C8G 目标机）

- [ ] 准备 `/etc/battlebit/app.env`（600，全部强随机密钥，`APP_ENV=production`，`GAME_MAX_SESSIONS_PER_ACCOUNT=1`，`SITE_ADDRESS` 为真实域名，`GITHUB_OAUTH_MOCK=false`，`COOKIE_SECURE=true`，`CORS_ALLOWED_ORIGINS`/`OAUTH_REDIRECT_URIS` 仅公网 HTTPS origin）。
- [ ] DNS A/AAAA 指向主机，Cloudflare 等关闭代理（DNS-only），防火墙/安全组开放 TCP 80/443 与 UDP 443（`WT_UDP_PORT`）。
- [ ] `./scripts/deploy.sh --prod --env-file /etc/battlebit/app.env --project battlebit` 成功：四服务 healthy；`/api/health` ok；安全响应头齐全；公网 `/internal/metrics` 非 200。
- [ ] `docker compose ... ps` 确认 mysql/api/game HTTP 未发布到公网，仅 Caddy 80/443 与 game UDP 443/4433。
- [ ] 浏览器完整游玩（真实域名 HTTPS）：注册/登录→服务器列表→进入房间（WS；WebTransport 如启用需验证 UDP/证书/Origin）→移动/射击/占点→文字/语音/社交→结算→战绩/个人统计→音频正常；控制台无 CSP 阻断错误。
- [ ] OAuth 真实 GitHub App 登录/绑定（如启用）；无真实凭据时记录未验证。
- [ ] 观测：`/internal/metrics`（api/game 200 含 Prometheus 指标）、`/internal/stats`、`/internal/debug/pprof/`（无令牌 401、带令牌 200）；日志 JSON 含 request_id，审计事件可见且不含密钥/token。
- [ ] `./scripts/backup.sh` 成功，权限 600、校验通过；按 `docs/dev/ops/backup-restore.md` 演练恢复（可用独立测试项目），确认账号/战绩/迁移数据完整、服务恢复健康。
- [ ] 证书：Caddy 成功签发 ACME，game `WT_CERT_FILE/KEY` 能读取并热重载（`gateway.cert_reloaded`，或 SIGHUP 验证）；WebTransport 客户端可握手。
- [ ] 维护窗口与回滚方案确认（备份完成、上一版本镜像 tag 可用、停止/恢复步骤明确）。

## 3. 发布执行

- [ ] 提交并合并到 main，确认 `package.json` 版本与目标 tag 一致。
- [ ] 创建并推送语义化 tag `v{version}`（如 `v0.3.0`）。
- [ ] GitHub Actions `Release` workflow 通过：
  - `scripts/release-version-check.sh` 校验 tag 与根/client 版本一致；
  - 测试/构建通过；
  - 产出 `battlebit-client-<version>.tar.gz`、`battlebit-server-linux-{amd64,arm64}-<version>.tar.gz`、`battlebit-deploy-<version>.tar.gz`、`SHA256SUMS`；
  - 多架构镜像 `ghcr.io/<repo>-{api,game,caddy}:<version>` 推送成功；
  - GitHub Release 创建，包含产物、校验和与 `docs/dev/release-notes.md`。
- [ ] 下载 Release 产物校验 `sha256sum -c SHA256SUMS`；使用部署包/镜像按本节 §2 验收生产部署。
- [ ] 记录发布结果（版本、commit、tag、workflow 运行链接、部署验收结果、未验证项）。

## 4. 本地可验证项（CI/开发机）

```bash
bash scripts/security-check.sh
./scripts/release-version-check.sh v0.3.0
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file <prod-env> config --quiet
docker run --rm -e SITE_ADDRESS=game.example.com -e ACME_EMAIL=ops@example.com \
  -v "$PWD/caddy/Caddyfile.prod:/etc/caddy/Caddyfile:ro" caddy:2.10-alpine \
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
# 产物构建命令与 release.yml 对齐；本地模拟见 docs/dev/m5-rehearsals.md
```
