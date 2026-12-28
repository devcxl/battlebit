# 对局结算与战绩持久化（T16 / Issue #68）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §4.1（服务间接口）、§4.4（REST API 边界）、§8.2（MySQL 表）、§8.3（安全基线）、§9.1 M2
- 服务端实现：`server/internal/matches`（模型/校验/Service/MemoryStore/MySQLStore）、`server/internal/api/matches.go`（内部上报 + 战绩查询）、`server/internal/room`（参战者统计采集）、`server/internal/game`（结算上报重试队列）、`server/cmd/api`、`server/cmd/game`
- 数据库迁移：`server/migrations/000002_create_match_tables.up.sql` / `.down.sql`
- 客户端：`client/src/ui/MatchSettlement.tsx`（结算浮层）、`client/src/ui/StatsPanel.tsx`（个人/玩家战绩页）、`client/src/auth/api.ts`
- E2E：`client/e2e/playable.spec.ts`；Compose 集成：`server/internal/api/match_integration_test.go`

## 1. MySQL 表结构（迁移 000002）

遵循 §8.2 规范：`t_` 前缀、bigint 雪花 id、`status`/`deleted` tinyint、`create_time`/`update_time` timestamp(6)。

### `t_match_record` 对局记录

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | BIGINT PK | 雪花 id（API 生成） |
| `match_id` | VARCHAR(128) UNIQUE | 局号；`<roomId>-<startedAt UnixMillis>`，幂等唯一键 |
| `map_name` / `mode` | VARCHAR | 地图 / 模式（如 `training-400m` / `conquest`） |
| `winner` | TINYINT | 胜方：0=平局，1=蓝队，2=红队 |
| `reason` | VARCHAR(64) | 结算原因（`time_limit`/`tickets_depleted`/`time_limit_tie`/`overtime_tickets`） |
| `blue_tickets` / `red_tickets` | DOUBLE | 结算时双方票数 |
| `duration_ms` | BIGINT | 实际对局时长（毫秒，来自规则 `ElapsedSeconds`） |
| `start_time` / `end_time` | TIMESTAMP(6) | 对局开始/结束时间（UTC） |
| `status` / `deleted` | TINYINT | 固定规范字段（1/0 为有效） |
| `create_time` / `update_time` | TIMESTAMP(6) | 审计时间 |

索引：`uk_match_record_match_id (match_id)`、`idx_match_record_end_time (end_time)`。

### `t_match_participant` 参战者明细

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | BIGINT PK | 雪花 id |
| `match_record_id` | BIGINT | 关联 `t_match_record.id` |
| `match_id` | VARCHAR(128) | 关联局号 |
| `user_id` | BIGINT | 账号 id（JWT `sub`，仅真人账号，不含 bot/占位实体） |
| `team` | TINYINT | 队伍：1=蓝队，2=红队 |
| `class_name` | VARCHAR(32) | 兵种：取房间玩家实际 `ClassID`（T17 五兵种），未显式选择时默认 `assault` |
| `kills` / `deaths` / `score` / `captures` | INT | 击杀/死亡/得分/占点数 |
| `status` / `deleted` / `create_time` / `update_time` | — | 规范字段 |

唯一约束：`uk_match_participant_match_user (match_id, user_id)`；二级索引 `match_record_id`、`user_id`。

统计口径（确定性，服务端权威，客户端不参与计算）：

- `kills`：权威投射物首次造成目标死亡时记给击杀者（`+100` 分）。
- `deaths`：`capture_rules` 阶段检测到死亡状态转移时记给阵亡者（每死一次 +1；重生后再次死亡重新计数）。
- `captures`：规则产出 `EventPointCaptured` 时，在该据点半径内的存活占领方真人玩家各 +1（`+250` 分）；若半径内无人（合成测试等），退化为给占领方存活真人计入。
- `score = kills × 100 + captures × 250`（`matches.ScoreKill`/`ScoreCapture` 与 `room` 常量一致）。
- 中途离开的玩家仍保留在参战者快照中（room 按账号累计，不随 `Leave` 删除）；断线前/房间回收前的对局仍能完整上报。

## 2. 内部上报接口 `POST /internal/matches`

- 调用方：`game`（结算时自动）；鉴权：`X-Service-Token: <SERVICE_TOKEN>`，也接受 `Authorization: Bearer <SERVICE_TOKEN>`；缺失/错误返回 `401`。
- 未配置 match service 时返回 `503`；非法 JSON/参数不合法返回 `400`；成功创建返回 `201 {"status":"created","matchId":...,"recordId":...}`；重复 `matchId` 返回 `200 {"status":"exists",...}`。
- 请求体（`matches.MatchReport`）：

```json
{
  "matchId": "room-1-1798454465125",
  "map": "training-400m",
  "mode": "conquest",
  "winner": 1,
  "reason": "time_limit",
  "blueTickets": 500,
  "redTickets": 420,
  "durationMs": 75000,
  "startedAt": "2026-12-28T10:00:00Z",
  "endedAt": "2026-12-28T10:01:15Z",
  "participants": [
    { "userId": 123, "team": 1, "class": "assault", "kills": 5, "deaths": 2, "score": 750, "captures": 1 }
  ]
}
```

校验规则（`MatchReport.Normalize`）：`matchId`(<=128)/`map`(<=64)/`mode`(<=32) 必填；`winner ∈ {0,1,2}`；票数/时长/统计非负；`startedAt <= endedAt`；参战者最多 512 人、`userId > 0`、`team ∈ {1,2}`、同一上报内 `userId` 不重复；`class` 为空默认 `assault`。

幂等与事务：

- `matchId` 唯一约束；`SaveMatch` 在单个事务内写入对局 + 全部参战者。若 `matchId` 已存在，直接返回既有记录（不修改参战者、不新增行）。
- 并发重复上报由 MySQL 唯一键 `uk_match_record_match_id` 兜底：插入冲突时回滚并查询既有记录返回 `exists`；参战者插入额外使用 `ON DUPLICATE KEY UPDATE id = id` 忽略重复 `match+user`。

## 3. Game 端结算上报与重试

- 集成点：`game.Room.tickLoop` 每 tick 在 `sim.Step()` 后调用 `checkMatchReport()`；当 `MatchResult().Status == StatusFinished` 时只入队一次（`matchReported`），不阻塞 tick。
- 参战者来源：`room.Room` 通过 `JoinWithUser(userID)` 绑定账号；`Server.reserve` 从会话 JWT `sub` 解析账号 id；`Room.MatchParticipants()` 输出按 `userId` 排序的快照。
- 上报队列：`game.matchReporter` 独立 goroutine 串行发送（payload 深拷贝入队，房间关闭/回收不影响已入队上报）。失败重试：网络错误/5xx/429 指数退避（默认 6 次尝试、base 100ms、max 2s、单次 HTTP 超时 3s）；4xx 非法令牌等立即放弃并记录日志；计数器 `enqueued/delivered/retries/failed` 通过 `Server.MatchReportStats()` 暴露并打日志。
- 配置（`game.Config` / 环境变量）：
  - `MATCH_REPORT_URL` 或 `API_INTERNAL_URL`（Compose 默认 `http://api:8080`，最终 `POST /internal/matches`）；为空则关闭上报（单元测试默认）。
  - `MATCH_REPORT_ATTEMPTS`（默认 6）、`MATCH_REPORT_RETRY_BASE`（100ms）、`MATCH_REPORT_RETRY_MAX`（2s）、`MATCH_REPORT_HTTP_TIMEOUT`（3s）。
  - 鉴权令牌复用 `SERVICE_TOKEN`。
- `Server.Close()` 先关闭会话与房间，再等待 reporter 队列处理完毕（受尝试次数上限约束）。

## 4. 查询 API

权限选择：

- `GET /api/me/stats`：必须携带有效 JWT Bearer；缺失/非法/过期返回 `401`（私有个人战绩）。
- `GET /api/players/{id}/stats`：公开聚合资料（仅昵称、汇总统计与最近对局明细，不含账号身份/令牌等私有信息）；`id` 非正整数或账号不存在返回 `404`。
- 二者返回结构一致（`userId` 为字符串避免 JS 64 位精度丢失）：

```json
{
  "userId": "123",
  "nickname": "Player",
  "summary": {
    "matches": 3, "wins": 2, "losses": 1, "draws": 0, "winRate": 0.6667,
    "kills": 15, "deaths": 4, "kd": 3.75, "score": 2300, "captures": 5
  },
  "recentMatches": [
    {
      "matchId": "room-1-...", "map": "training-400m", "mode": "conquest",
      "winner": 1, "reason": "time_limit", "result": "win",
      "blueTickets": 500, "redTickets": 420, "durationMs": 75000,
      "startedAt": "...", "endedAt": "...", "team": 1, "class": "assault",
      "kills": 5, "deaths": 2, "score": 750, "captures": 1
    }
  ]
}
```

- `result`：`win`（队伍=胜方）、`loss`（队伍≠非平局胜方）、`draw`（winner=0）。
- `recentMatches` 默认最近 10 场，按 `end_time` 倒序；`summary` 聚合全部已入库对局。

## 5. 客户端

- **结算页** `MatchSettlement`（嵌入 `NetPanel`，不阻塞现有 HUD）：`MatchState.status=Finished` 时弹出浮层，立即显示胜方/平局、原因、比分、时长、队伍、击杀/死亡；同时轮询 `/api/me/stats`（500ms 间隔，最多 40 次）按 `winner/reason/tickets/elapsedMs` 匹配刚入库记录，命中后以入库数据展示地图/模式/击杀/死亡/得分/占点/兵种并显示「战绩已入库 · matchId」；失败/超时给出明确状态文案。可关闭浮层。
- **战绩页** `StatsPanel`（登录后显示在 `App` 主面板）：自动加载 `/api/me/stats` 展示汇总（局数/胜平负/胜率/击杀/死亡/K-D/得分/占点）与最近对局列表，含空状态/错误/刷新按钮；提供「查看玩家战绩」输入玩家 ID 调用 `/api/players/{id}/stats` 展示公开战绩与错误状态。
- 新增 `client/src/auth/api.ts`：`fetchMyStats()`、`fetchPlayerStats(id)` 及 `PlayerStats` 类型；401 自动 refresh。

## 6. 测试与验证

- Go 单测：
  - `internal/matches/matches_test.go`：参数校验、重复上报幂等、胜/负/平聚合、胜率/K-D、最近对局排序、非法 ID。
  - `internal/matches/mysql_store_test.go`：设置 `BATTLEBIT_TEST_MYSQL_DSN` 时对真实 MySQL 跑迁移 + 幂等 + 行数断言。
  - `internal/api/matches_test.go`：`/internal/matches` 缺失/错误令牌 401、非法参数 400、创建 201、重复 200 且不重复行；`/api/me/stats` 401/聚合正确；`/api/players/{id}/stats` 公开聚合、无私有字段、非法/不存在 404。
  - `internal/room/room_stats_test.go`：占点/死亡/离开保留/击杀归属与得分口径。
  - `internal/game/matchreport_test.go`：真实网关短时限对局结束 → 模拟 API 前两次 500 后成功；断言服务令牌头、路径、重试计数、相同 `matchId` 载荷、参战者统计。
- Compose 集成（真实 api+mysql+game+Caddy）：
  1. 启动短时限栈（如 `GAME_MATCH_DURATION_SECONDS=8`），等待 healthy；
  2. `BATTLEBIT_API_URL=https://localhost BATTLEBIT_MATCH_WAIT=60s go test ./internal/api -run TestMatchRecordsIntegrationFlow -v`（Caddy 需已就绪；测试注册登录 → 连接 `/ws` → 等对局结算与 game→api 上报 → 校验个人/公开战绩与权限/404）；
  3. 可附加 `BATTLEBIT_TEST_MYSQL_DSN` 或在容器内跑 MySQL store 测试。
- Playwright E2E（真实 Compose + Chromium，扩展 `client/e2e/playable.spec.ts`）：
  ```bash
  # 启动短时限栈（可复用 /tmp/bb-e2e.env 并追加 GAME_MATCH_DURATION_SECONDS=75 或更短）
  docker compose --env-file /tmp/bb-e2e.env up -d --build
  PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:playable
  ```
  用例在原有登录→服务器→可玩闭环→结算基础上追加：等待结算浮层「战绩已入库」；轮询 `/api/me/stats` 获取最新入库记录并与结算页比对胜方/地图模式/比分/击杀/死亡/得分/占点/兵种/时长；校验 `/api/me/stats` 未登录 401、`/api/players/{id}/stats` 公开与非法 id 404；关闭结算后刷新战绩页并比对汇总与最近一条对局；通过玩家查询输入 ID 验证玩家战绩页数据一致。
- 门禁命令：`cd server && go test ./... && go build ./...`；根目录 `npm run typecheck && npm test -- run && npm run build`。

## 7. 已知边界

- 兵种字段取房间玩家实际 `ClassID`（T17 五兵种接入后）；未显式选择兵种或旧客户端（legacy loadout）记录 `assault`。
- 得分公式为当前阶段设计参数（击杀 100 / 占点 250），仅计入参战者个人统计，不含胜负奖励；后续积分扩展需同步更新 `matches` 与 `room` 常量及文档。
- 每房间当前只运行一局（房间回收后重建），`matchId` 使用房间名 + 开始毫秒，跨重启极端同毫秒冲突概率可忽略；如需多局复用同一 Room，需在开始新局时重置 `matchReported`/参战者并生成新局号。
