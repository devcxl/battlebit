# 上线安全清单与自动化检查（M5 / T42 / Issue #94）

- 日期：2026-12-29
- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §8.3、§8.4、§9.1 M5
- 自动化入口：`scripts/security-check.sh`、Go/TS 单测与集成测试（CI 执行）
- 运维手册：`docs/dev/ops-runbook.md`；密钥说明：`docs/dev/ops/secrets.md`
- 演练记录：`docs/dev/m5-rehearsals.md`

## 1. 结论

| 验收项 | 结果 | 依据 |
| --- | --- | --- |
| 安全基线（Argon2id / 限流 / OAuth+PKCE+state / redirect 白名单 / CORS / JWT / refresh cookie / 登出撤销） | ✅ 实现与测试通过 | `go test ./internal/auth ./internal/api` + `client/e2e/auth.spec.ts`、`oauth.spec.ts`（M4 记录） |
| 网关连接硬化（单账号并发限制、消息大小/速率/空闲超时、异常断开审计） | ✅ 实现与测试通过 | `go test ./internal/game`（含新增 `account_limit_test.go`） |
| 服务令牌/密钥生产硬化 | ✅ 实现与测试通过 | `servicetoken.ValidateForProduction` + 生产环境启动拒绝弱值、`docker-compose.prod.yml`、`scripts/deploy.sh` preflight |
| 安全响应头 / 内部端点不公开 / 日志脱敏 | ✅ 本地 Compose 演练实测通过 | `scripts/deploy.sh --rehearsal` curl 头检查、`/internal/*` 404、日志 JSON 抽检 |
| 安全静态检查 | ✅ `scripts/security-check.sh` 全 PASS（已接入 CI） | CI 新增 `Security checklist static + targeted checks` |
| 依赖漏洞扫描（govulncheck/CVE 自动门禁） | ⚠️ 未接入 CI（本机无工具/未联网） | 见 §4 剩余风险；quic-go/webtransport-go 版本见 `server/go.mod` |

## 2. 逐项确认

### 2.1 认证与会话

| 项 | 实现/配置 | 自动化验证 |
| --- | --- | --- |
| 密码哈希 | Argon2id PHC（默认 m=64MiB,t=3,p=min(4,CPU)），常时间比较 | `auth/argon2_test.go` |
| 登录失败统一文案 | 缺失/未知账号/错误密码统一 `invalid credentials`；未知账号执行 dummy Argon2 校验 | `api/auth_test.go`、`client/e2e/auth.spec.ts` |
| 认证限流 | IP + 账号（用户名哈希）令牌桶；`AUTH_RATE_*` 可配；429 + `Retry-After`；审计 `auth.rate_limited` | `api/auth_test.go` `TestAuthRateLimit*`、`auth/ratelimit_test.go` |
| OAuth state + PKCE | 随机 state（cookie 恒定时间比较 + 一次性消费）、S256 PKCE、一次性 code（60s TTL，内存删除防重放） | `api/oauth_test.go`、`auth/service_test.go`、M4 `oauth.spec.ts` |
| redirect_uri 白名单 | 仅允许 `OAUTH_REDIRECT_URIS` 中的 http/https host:port（默认端口归一化），拒绝不合法/未白名单 | `api/oauth_test.go` `TestOAuthAuthorizeRedirectWhitelistAndStateCookie` |
| OAuth 绑定/解绑/密码重设 | 显式绑定、身份唯一冲突拒绝、至少保留一种身份、仅近期 OAuth 登录 family 可免旧密码重设 | `api/oauth_test.go`、`auth/service_test.go` |
| JWT | EdDSA(Ed25519)，15m access token，校验 alg/typ/issuer/aud/exp/nbf、必填 `sub` (数字账号 id)/`sid`；网关仅持有公钥 | `auth/token_test.go`、`auth/verifier_test.go`、`game/gateway_test.go` |
| Refresh token | 30 天不透明随机串，DB 仅存 SHA-256；`HttpOnly` + `SameSite=Lax` + `Secure`（`COOKIE_SECURE`）；轮换链，复用旧 token 撤销整个 family；登出撤销 family | `auth/service_test.go`、`api/auth_test.go`、`client/e2e/auth.spec.ts` |
| 密钥仅环境变量 | `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY`/`GITHUB_OAUTH_CLIENT_SECRET`/`SERVICE_TOKEN` 等全部 env；仓库仅模板；`.gitignore` 忽略 `.env` | `scripts/security-check.sh`（未跟踪私有 env/私钥块检查） |
| 生产模式校验 | `APP_ENV=production` 时拒绝 dev 默认/短/占位 `SERVICE_TOKEN`、拒绝 `GITHUB_OAUTH_MOCK=true`、要求 `COOKIE_SECURE=true`、要求 `CORS_ALLOWED_ORIGINS` 非空；`deploy.sh --prod` 额外拒绝 localhost/占位值 | `servicetoken_test.go`、`cmd/api`/`cmd/game` 启动校验、`deploy.sh` preflight |

### 2.2 网关安全硬化

| 项 | 实现/配置 | 自动化验证 |
| --- | --- | --- |
| 单账号并发连接限制 | `game.Config.MaxSessionsPerAccount` / `GAME_MAX_SESSIONS_PER_ACCOUNT`（默认 1）；超限回 `HandshakeAck{errorCode=TooManySessions(10)}` 并写结构化审计 `gateway.session_rejected reason=account_session_limit`；关闭后释放槽位可重连 | `server/internal/game/account_limit_test.go`（同账号拒绝、不同账号不受影响、关闭后重连成功） |
| 连接消息大小上限 | 可靠/WS 4096B、WT datagram 1024B 可配；超限回 `MessageTooLarge` 并断开 | `game/gateway_test.go` |
| 连接消息速率限制 | 令牌桶默认 240 burst / 120 条每秒，超限 `RateLimited` 断开；输入层另有每玩家限制 | `game/gateway_test.go`、`room` 测试 |
| 心跳/空闲/握手超时 | 5s 心跳、30s 空闲、5s 握手超时；异常断开有 reason 审计 | `game/gateway_test.go` |
| 协议与 token 拒绝 | 版本不匹配、缺失/非法/过期 token、非法 `sub` 均拒绝并审计（不记录 token 明文） | `game/gateway_test.go`、`protocol_test.go` |
| Origin / CORS | API CORS 仅允许 `CORS_ALLOWED_ORIGINS`（不允许返回 403 + 审计）；gateway WS/WebTransport 仅同源或白名单 Origin | `api/auth_test.go` `TestCORSRestrictsOrigins`、`game/gateway_test.go` |
| 语音/社交/配装非法请求 | 语音独立限额、伪造 speaker 丢弃；非法配装/聊天/标记/医疗等审计并定向拒绝，不泄露内部错误 | `game/voice_test.go`、`social_test.go`、`classes_test.go` 等 |
| 服务间令牌 | `X-Service-Token` 或 `Authorization: Bearer`，恒定时间比较；API/Game 内部端点未授权 401 + 审计 `service_token.rejected` | `servicetoken_test.go`、`api/router_test.go`、`game/router_test.go` |

### 2.3 Web/部署安全

| 项 | 实现/配置 | 验证 |
| --- | --- | --- |
| 安全响应头 | Caddy `Caddyfile` 与 `caddy/Caddyfile.prod` 设置 HSTS、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy`（麦克风仅 self）、COOP/CORP、CSP（兼容 Vite 产物、Three、WebCodecs、Worker/WASM、WebTransport 的 https/wss/ws connect-src）、移除 `Server` | `scripts/security-check.sh` 静态检查；`scripts/deploy.sh` curl 实测；本地浏览器 E2E（auth/audio/playable）在 CSP 下通过 |
| 内部端点不公开 | Caddy `handle /internal/* { respond 404 }`；`/internal/metrics`、`/internal/stats`、`/internal/debug/pprof/*`、`/internal/rooms`、`/internal/matches` 仅 Compose 内网 + 服务令牌 | `deploy.sh` 检查 `/internal/metrics` 非 200；API/Game router 测试 401/200 |
| 端口暴露 | 仅 Caddy `80/443/tcp`、game `${WT_UDP_PORT}/udp`；MySQL/API/Game HTTP 不发布到宿主机 | `docker-compose.yml`、`docker-compose.prod.yml`（MySQL ports 清空） |
| 无 Cloudflare 代理 | 文档与 `.env.production.example` 明确禁止橙色云代理（WebTransport/QUIC 需直连 UDP）；DNS-only | `docs/dev/ops-runbook.md` §2 |
| 证书 | 本地 `tls internal`；生产 `Caddyfile.prod` ACME；`game` 只读挂载 Caddy 数据卷并用 `ReloadingCert` 周期/启动握手重载证书（支持 SIGHUP） | `game/certs_test.go`（文件轮换 + 缺失启动容错）；`caddy validate` + `docker compose config` 校验通过 |
| 日志 | slog JSON 到 stdout；含 `service/level/event/request_id`；不记录 token/password/secret；Docker json-file 日志轮转 10m×3 | 演练日志抽检（`auditLog`/`gateway.*`/`http.request`）；`scripts/security-check.sh` 静态密钥检查 |
| 备份安全 | 备份仅 DB dump + manifest，`umask 077`、目录 700、文件 600、SHA-256 校验；不包含 env/私钥/证书；文档要求另行加密备份密钥 | `docs/dev/ops/backup-restore.md`、`m5-rehearsals.md` |

## 3. 本次补充/修复的问题

1. **缺失单账号并发连接限制**：gateway 原仅限制全局 `MaxSessions`；现新增按 JWT `sub` 的 `MaxSessionsPerAccount`（默认 1）、协议追加错误码 `TooManySessions=10`（Go/TS 同步）、审计与指标，并覆盖重连释放测试。
2. **生产弱默认值风险**：`SERVICE_TOKEN` 原先任何环境都可回退 `battlebit-dev-service-token`；现生产模式启动校验拒绝默认/短值/占位值，`deploy.sh` 与生产 compose 同时强制。
3. **结构化日志缺失**：原日志为 `log.Printf` 文本；现新增 `internal/logging`（JSON/text、级别），API 增加 request id 与访问日志，关键安全事件（登录失败/限流、OAuth state/code 拒绝、CORS/Origin 拒绝、服务令牌失败、连接拒绝/结束原因、账号并发超限）输出结构化事件。
4. **安全响应头缺失**：Caddy 原仅做反代/静态；现补齐 HSTS 等头、CSP、禁止公开 `/internal/*`。
5. **可观测端点缺口**：新增 API/Game 受保护 Prometheus `/internal/metrics` 与 API `/internal/stats`、pprof；内部端点统一服务令牌保护。
6. **证书不重载**：game 原启动时加载一次 TLS 证书；现支持共享 ACME 证书文件热重载（周期检查/SIGHUP）并在证书尚未生成时容错启动。
7. **OAuth/redirect/CORS 等审计**：确认既有测试覆盖完整，新增结构化审计事件与指标；redirect 白名单仍按规格校验 host:port。

## 4. 复现命令与剩余风险

```bash
bash scripts/security-check.sh           # 静态检查 + 定向 Go 安全测试
cd server && go test ./... && go build ./...
cd .. && npm run typecheck && npm test -- run && npm run build
```

剩余风险/未验证：

- `govulncheck` 未安装/未联网，依赖 CVE 自动扫描未纳入 CI；建议在 CI 增加 `govulncheck ./...` 并跟踪 quic-go/webtransport-go 安全公告（规格 §11.1）。
- 真实公网 ACME 签发、Let's Encrypt 证书目录与 game 共享文件热重载未在公网演练（本机用 `tls internal`；证书重载由单元测试覆盖，生产 compose/Caddyfile 经配置校验）。
- 真实 GitHub OAuth（非 mock）未在本地演练（无真实 OAuth App 凭据；mock 流程由 M4 E2E 与 Go 测试覆盖）。
- CSP 采用保守配置并已在本地 Chromium 的登录/音频/完整对局流程验证；如未来引入新资源域（CDN/外链），需同步更新 CSP 并回归 E2E。
- 单账号限制默认 1；本地 E2E 旧规格通过 `.env.example` 的 `GAME_MAX_SESSIONS_PER_ACCOUNT=64` 兼容（部分 spec 用同一测试账号启动多 headless），生产模板固定为 1。
