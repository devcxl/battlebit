# battlebit

BattleBit Remastered 多人版 monorepo：Go 权威服务端（`server/`）、全新 Three.js 客户端（`client/`）、共享数据与工具（`shared/`、`tools/`），以及冻结的旧单人版（`legacy/`）。

## 目录结构

- `server/`：Go module，`cmd/api`（Gin，MySQL 唯一写者，`/api/health`、本地账号认证）、`cmd/game`（占位健康/会话/房间入口）、`internal/`、`migrations/`（golang-migrate SQL，启动时自动执行）
- `client/`：React + Three.js + Vite 新工程（占位页 + 登录/注册/退出 UI）
- `shared/`、`tools/`：协议、地图、模型、音频与导入工具（后续里程碑填充）
- `legacy/`：原单人版，独立运行，不参与根构建与部署

## 本地开发

```bash
npm install
npm test -- run      # 新客户端单测
npm run build        # 新客户端构建
npm run typecheck    # 新客户端类型检查

cd server
go test ./...
go build ./...
```

## 本地账号认证

- 密码：Argon2id（PHC 格式存 `t_user_identity.password_hash`）；本地用户名只存 SHA-256 哈希。
- Access token：EdDSA（Ed25519）JWT，15 分钟；Refresh token：30 天不透明随机串，`HttpOnly`/`SameSite=Lax`/可配 `Secure` cookie（`bb_refresh`，Path `/api/auth`），DB 仅存 SHA-256 哈希，登录按设备创建 token family，刷新时轮换（`replaced_by_id` 链），旧令牌复用会撤销整个 family。
- 密钥仅来自环境变量：`JWT_PRIVATE_KEY`（必需，base64 的 PKCS8 PEM 或 32 字节 seed）、`JWT_PUBLIC_KEY`（可选，`api` 可由私钥推导）。生成方式见 `.env.example`。
- 认证端点按 IP + 账号令牌桶限流；登录失败与非法/弱密码统一返回 `{"error":"invalid credentials"}`；昵称全局唯一（冲突返回 409 `nickname_taken`）；CORS/Origin 限定为 `CORS_ALLOWED_ORIGINS` 中的前端 origin。
- API：`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET /api/me`（`Authorization: Bearer <accessToken>`）。
- GitHub OAuth2（provider 抽象，首版仅 GitHub）：`GET /oauth2/authorize/{provider}`、`GET /oauth2/callback/{provider}`（state + PKCE S256、state cookie 校验、`OAUTH_REDIRECT_URIS` host:port 白名单）、`POST /api/auth/oauth/exchange`（一次性 code，60s TTL，存 API 内存，重放/过期拒绝；回调只带 code，JWT 不进入 URL/历史）。回调成功后按 provider+subject（`t_user_identity` 中 `provider=github` + subject 哈希）匹配身份，不按邮箱自动合并。
- 登录态账号管理：`GET /api/me/identities`、`POST /api/me/identities/{provider}/bind`、`DELETE /api/me/identities/{provider}`（至少保留一种登录身份）、`POST /api/me/password`（修改密码）、`POST /api/auth/reset-password`（近期 OAuth 登录会话可免旧密码重设本地密码）。
- OAuth 配置仅来自环境变量（见 `.env.example`）：`GITHUB_OAUTH_CLIENT_ID`、`GITHUB_OAUTH_CLIENT_SECRET`、`GITHUB_OAUTH_CALLBACK_URL`、`OAUTH_PUBLIC_URL`、`OAUTH_REDIRECT_URIS`；本地开发/E2E 可设 `GITHUB_OAUTH_MOCK=true` 启用内置 mock GitHub provider（authorize/token/user 端点，校验 PKCE）。
- 迁移：`server/migrations/000001_create_auth_tables.{up,down}.sql` 通过 `go:embed` 编入 `api`，启动时自动执行并写入 golang-migrate 的 `schema_migrations` 表。

## Docker Compose 部署

```bash
cp .env.example .env   # 必需：含本地开发用 JWT 密钥占位，生产请按注释重新生成
docker compose up -d --build
curl -k https://localhost/api/health   # {"mysql":"ok","status":"ok"}
# 浏览器打开 https://localhost（Caddy 自签内部 CA；首次访问需信任/跳过证书告警）
docker compose down -v
```

四服务：`api`、`game`、`mysql`、`caddy`。`api`/`game`/`mysql` 端口仅 Compose 内网可达；公网只暴露 Caddy 的 80/443。Caddy 使用 `tls internal` 为本地提供 HTTPS，可用 `curl -k` 或临时信任 Caddy 内部根证书验证。

### 认证集成测试 / E2E

```bash
# 针对本地 Compose 栈的真实 api+mysql+Caddy 集成测试（Go）
cd server
BATTLEBIT_API_URL=https://localhost go test ./internal/api -run TestAuthIntegrationFlow -v

# Playwright 浏览器 E2E（需先启动 Compose 栈；OAuth E2E 依赖 GITHUB_OAUTH_MOCK=true；配置见 client/playwright.config.ts）
cd ..
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e
```

无 `BATTLEBIT_API_URL` 时 Go 集成测试自动跳过，CI 只跑单测/构建，不依赖 Docker 或浏览器。Playwright 用例位于 `client/e2e/`，同样不进入 CI 的 `npm test`。

## Legacy 单人版

```bash
cd legacy
npm install
npm run dev
npm test -- run
```
