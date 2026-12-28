# battlebit

BattleBit Remastered 多人版 monorepo：Go 权威服务端（`server/`）、全新 Three.js 客户端（`client/`）、共享数据与工具（`shared/`、`tools/`），以及冻结的旧单人版（`legacy/`）。

## 目录结构

- `server/`：Go module，`cmd/api`（Gin，MySQL 唯一写者，`/api/health`）、`cmd/game`（占位健康/会话/房间入口）、`internal/`、`migrations/`
- `client/`：React + Three.js + Vite 新工程（占位页）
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

## Docker Compose 部署

```bash
cp .env.example .env   # 可选，使用默认值即可
docker compose up -d --build
curl -k https://localhost/api/health   # {"mysql":"ok","status":"ok"}
# 浏览器打开 https://localhost（Caddy 自签内部 CA；首次访问需信任/跳过证书告警）
docker compose down -v
```

四服务：`api`、`game`、`mysql`、`caddy`。`api`/`game`/`mysql` 端口仅 Compose 内网可达；公网只暴露 Caddy 的 80/443。Caddy 使用 `tls internal` 为本地提供 HTTPS，可用 `curl -k` 或临时信任 Caddy 内部根证书验证。

## Legacy 单人版

```bash
cd legacy
npm install
npm run dev
npm test -- run
```
