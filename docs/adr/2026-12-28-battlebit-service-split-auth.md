# ADR-5：API / Game 服务拆分与账号鉴权

- 状态：Accepted
- 日期：2026-12-28
- 关联：多人版规格 §2、§8；票 #44（账号/持久化/部署）、#42（WebTransport 部署调研）

## 背景

多人版需要在单机 Docker Compose 上部署包含 REST API、OAuth2/本地登录、MySQL 持久化、WebTransport/WS 游戏网关与多 Room 仿真的服务。备选方案有：单 Go 二进制包含全部职责、API 与游戏网关拆为两个服务、共享对称 JWT 密钥或非对称 JWT。部署约束：Caddy 稳定版（v2.11.9）不代理 WebTransport，Nginx 不支持，Cloudflare 橙云/Tunnel 不向源站转发 WebTransport；因此必须由 Go 源站直接对外提供 UDP WebTransport。

## 决策

1. **服务拆分**：拆为两个 Go 服务（两个容器）——`api`（Gin + sqlc + golang-migrate，REST/OAuth/账号/档案/战绩）与 `game`（WebTransport/WS 网关、Room 池、权威仿真）。`api` 是 MySQL **唯一写入者**，拥有 schema 与迁移；`game` 不直连数据库。
2. **数据与内部接口**：`/api/servers` 由 `api` 带服务令牌查询 `game` 的 `/internal/rooms`（1–2s 缓存）；对局结束 `game` 用服务令牌调用 `POST /internal/matches` 上报战绩，失败重试。
3. **鉴权**：JWT 采用非对称 **EdDSA（Ed25519）** access token（15 分钟），`api` 持私钥签发、`game` 只持公钥验签；opaque refresh token（30 天，HttpOnly/Secure/SameSite=Lax cookie，DB 存哈希，轮换链 + 可撤销，每设备会话）。游戏连接建立后首帧携带 access token 认证，不把 token 放在 URL。
4. **账号模型**：首版第三方 OAuth2 仅 GitHub（provider 抽象）；本地用户名 + 密码（Argon2id），不强制邮箱验证、不做邮件找回（可通过已绑定 OAuth 重设密码）；显式绑定/解绑，按 provider+subject 匹配，不按邮箱自动合并；OAuth 回调 302 带一次性 code 回前端（60s TTL，存 API 内存），前端用 code 换 token。
5. **MySQL 表**：`t_user`、`t_user_identity`、`t_player_profile`（全局唯一昵称）、`t_match_record`、`t_match_participant`、`t_refresh_token`；遵循 `t_` 前缀、bigint 雪花 id、`deleted`/`status` tinyint、`create_time`/`update_time` timestamp(6) 规范。武器/附件/载具/规则配置存 `shared/data`，不入库。
6. **部署拓扑**：Docker Compose 四服务 `api`/`game`/`mysql`/`caddy`。Caddy 443/TCP 负责静态前端 + `/api`→api + `/ws`→game（WS 回退），**不代理 WebTransport**；`game` 直出 UDP 443（或 4433）WebTransport，挂载 Caddy ACME 证书只读卷并监听重载；不套 Cloudflare 代理；MySQL 与内部端口仅内网；密钥走 `.env` / Docker secrets。
7. **安全基线**：认证端点 IP+账号令牌桶限流；OAuth state + PKCE；redirect_uri 白名单（host:port）；CORS 限定前端 origin；统一登录失败文案；JWT 密钥/OAuth secret 仅环境变量；登出撤销 refresh token。

## 否决的理由

| 方案 | 否决原因 |
| --- | --- |
| 单 Go 二进制（含 API + 游戏） | 职责与扩缩混在一起；游戏进程出问题时账号与战绩查询一并受影响 |
| `game` 直连 MySQL 双写 | 数据边界与权限面扩大，schema 耦合，迁移与故障隔离困难 |
| 共享 HS256 对称密钥 | 两服务共用签名密钥；任一服务泄漏即可伪造任意用户令牌 |
| 自建用户名密码之外先不做 OAuth | 用户明确要求双登录；OAuth 与本地显式绑定可覆盖两类用户 |
| 邮箱自动合并账号 | 依赖 provider 邮箱可信度，存在账号劫持风险 |
| Caddy 代理/终结 WebTransport | Caddy 稳定版无 WebTransport 支持（仅 master 实验特性）；Nginx 不支持；Cloudflare 不向源站透传 |

## 后果

- **收益**：账号/数据面与游戏实时面独立部署与扩展；游戏服务无 DB 凭证；非对称 JWT 使验签不需要共享密钥；WebTransport 直连规避代理不支持问题。
- **代价**：多一个服务与内部接口契约（`/internal/rooms`、`/internal/matches`）；OAuth 一次性 code 在 API 重启时会丢失（用户重试即可）；Caddy 与 game 需共享证书卷并做重载；`api` 重启导致刷新会话表仍持久化，但内存 code 未持久化。
- **限制**：首版单机部署、不做蓝绿/滚动升级；多节点前需给 game 增加节点注册与 Room 路由（未决项）。

## 备注

- WebTransport 库版本需锁定并与 `quic-go` 配套；安全公告跟踪列入 M1/M5 风险。
- 前端与 `game` 的鉴权连接细节见规格 §3.1。
