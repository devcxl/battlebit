# 密钥与配置清单（M5 上线硬化）

- 关联：`docs/dev/security-checklist.md`、`docs/dev/ops-runbook.md`
- 原则：密钥只放环境变量/生产 env 文件（chmod 600，仓库外保存），不入库、不进日志、不进备份 dump、不写进镜像。
- 模板：本地开发 `.env.example`；生产 `.env.production.example`（复制到宿主机 `/etc/battlebit/app.env` 并修改）。
- 仓库 `.gitignore` 已忽略 `.env`；`scripts/security-check.sh` 检查未跟踪私有 env/私钥块。

## 1. 清单与生成

| 变量 | 用途 | 生产要求/生成方式 | 轮换影响 |
| --- | --- | --- | --- |
| `SERVICE_TOKEN` | api↔game 内部 `X-Service-Token` | 必须 ≥32 字符随机值，禁止默认/占位；`openssl rand -hex 32` | 重启 api+game 同时替换；轮换期间旧令牌失效（短暂内部调用 401） |
| `JWT_PRIVATE_KEY` | api 签发 EdDSA access token | base64(PKCS8 PEM Ed25519) 或 base64 32 字节 seed；见下 | 旧 access token 立即失效（15m 内用户需重新登录/刷新）；api 需重启 |
| `JWT_PUBLIC_KEY` | api 推导校验 & game 验签 | base64(PKIX PEM Ed25519) 或 base64 raw 32 字节公钥；必须与私钥匹配 | 与私钥一起轮换并重启 api+game |
| `JWT_ISSUER` | JWT iss 校验 | 默认 `battlebit-api`，改动需 api/game 一致 | 会使旧 token 失效 |
| `MYSQL_ROOT_PASSWORD` | MySQL root | ≥12 随机；`openssl rand -base64 32` | MySQL 用户密码修改后需更新 api `DB_DSN` 并重启 |
| `MYSQL_PASSWORD` / `MYSQL_USER` / `MYSQL_DATABASE` | 业务 DB 账号 | 随机强密码；不要用默认 `battlebit` | 更新 mysql 用户并重启 api |
| `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` | GitHub OAuth App | 在 GitHub OAuth App 配置；生产 `GITHUB_OAUTH_MOCK=false`；secret 仅 env | 在 GitHub 重新生成 secret 后更新 api env 并重启 |
| `GITHUB_OAUTH_CALLBACK_URL` | 回调地址 | `https://<domain>/oauth2/callback/github`，与 OAuth App 登记一致 | 修改需同步 GitHub OAuth App |
| `CORS_ALLOWED_ORIGINS` | 前端 origin 白名单 | 生产仅 `https://<domain>`，不含 localhost | 修改后重启 api |
| `OAUTH_REDIRECT_URIS` / `OAUTH_PUBLIC_URL` | OAuth 登录后跳转白名单（host:port）与公开 URL | 生产仅 `https://<domain>` | 重启 api |
| `COOKIE_SECURE` | refresh cookie Secure | 生产必须 `true`（启动强校验） | 改后重启 api，浏览器需重新登录 |
| TLS/ACME 证书与账号私钥 | Caddy 自动 HTTPS / WebTransport | Caddy 数据卷（`caddy_data`）内 ACME 证书/账号密钥；game 只读挂载 `/caddy-data`；不要在 env 写入证书内容 | Caddy 自动续期；game 周期/SIGHUP 重载证书文件 |
| Caddy 数据卷 / backup 加密口令 | 备份加密（可选） | 若额外备份 env/证书/ACME 卷，使用 age/gpg 等加密并离线保存口令 | 按备份策略 |

## 2. 生成 Ed25519 JWT 密钥对

```bash
openssl genpkey -algorithm Ed25519 -out /tmp/bb-jwt.key
chmod 600 /tmp/bb-jwt.key
base64 -w0 /tmp/bb-jwt.key > /tmp/bb-jwt.priv.b64           # -> JWT_PRIVATE_KEY
openssl pkey -in /tmp/bb-jwt.key -pubout | base64 -w0 > /tmp/bb-jwt.pub.b64   # -> JWT_PUBLIC_KEY
```

不要把生成结果写入仓库或聊天记录；写入 `/etc/battlebit/app.env` 后删除临时文件。

## 3. 生产 env 文件与权限

```bash
sudo mkdir -p /etc/battlebit
sudo cp .env.production.example /etc/battlebit/app.env
sudo chmod 600 /etc/battlebit/app.env
sudo chown root:root /etc/battlebit/app.env
# 编辑 /etc/battlebit/app.env：替换所有 REPLACE_WITH_*、域名、邮箱、密码、密钥
./scripts/deploy.sh --prod --env-file /etc/battlebit/app.env
```

`APP_ENV=production` 下：

- api：拒绝 `GITHUB_OAUTH_MOCK=true`、`COOKIE_SECURE=false`、空 `CORS_ALLOWED_ORIGINS`、弱/默认 `SERVICE_TOKEN`；
- game：拒绝弱/默认 `SERVICE_TOKEN`；
- `deploy.sh --prod` 预检：拒绝 localhost 前端/回调 origin、占位域名/邮箱/密码/密钥，校验不通过直接退出；
- 生产 compose 对关键变量使用 `${VAR:?required}`，缺失即拒绝启动。

## 4. 轮换步骤

1. 先生成新密钥/令牌并更新 `/etc/battlebit/app.env`（保留旧值以便回滚）。
2. 在维护窗口重启受影响服务：`docker compose ... up -d --force-recreate api game`（JWT/SERVICE_TOKEN 需同时重启 api+game；只轮换 DB 密码时同步 `ALTER USER`）。
3. 验证：`/api/health` 正常、登录/刷新可用、`/api/servers` 可访问（服务令牌通路）、game `/internal/metrics` 用新令牌 200。
4. 确认稳定后销毁旧密钥；若怀疑泄露，立即轮换 JWT 密钥（撤销全部旧 access token）并考虑撤销 refresh family（数据库清理/登出）。
5. 证书：Caddy 自动续期并写 `caddy_data`；game 自动重载或 `docker kill -s HUP <game容器>` 强制重载；查看 game 日志 `gateway.cert_reloaded` / `gateway.cert_reload_failed`。

## 5. 备份与泄露响应

- 数据库备份脚本不保存 env/密钥/证书；如需灾备请单独加密备份 `/etc/battlebit/app.env`、JWT 密钥、`caddy_data` 卷，并离线保存恢复口令。
- 发现密钥泄露：立即按 §4 轮换、检查审计日志（`auth.login_failed`/`auth.rate_limited`/`oauth.*`/`service_token.rejected`/`gateway.session_rejected`）、必要时封禁来源并轮换 DB 密码。
- 不要把 `.env`、私钥、腾讯/Cloudflare API 令牌等提交到 git；CI `scripts/security-check.sh` 会检查未跟踪私有 env 与私钥块。
