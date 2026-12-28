# battlebit

BattleBit Remastered 多人版 monorepo：Go 权威服务端（`server/`）、全新 Three.js 客户端（`client/`）、共享数据与工具（`shared/`、`tools/`），以及冻结的旧单人版（`legacy/`）。

## 目录结构

- `server/`：Go module，`cmd/api`（Gin，MySQL 唯一写者，`/api/health`、本地账号认证）、`cmd/game`（WebTransport/WebSocket 会话网关 + 最小 Room）、`cmd/headless-client`（Go headless 客户端占位）、`internal/`、`migrations/`（golang-migrate SQL，启动时自动执行）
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

## 客户端加载与包体预算（#164）

- 地图/模型/音频按需加载：`npm run build` 会先生成 `client/public/` 下紧凑地图/模型资产（BBT1 高度场 + gzip）并输出 `.br`/`.gz` 预压缩 sidecar；首屏不再包含 15 MB 地图或 50 个 WAV，匿名首屏不再触发 `/api/auth/refresh` 401 噪音。
- 门禁：`npm run perf:budget`（dist ≤15 MiB、入口关键传输 ≤1.5 MiB gzip 等，CI 执行）；运行时加载预算 `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run perf:loading -- --base <url>`。
- 数据格式、拆分/预压缩/Caddy 缓存、前后数据与未验证项见 `docs/dev/client-loading-budget.md`。

## 对局结算与战绩（T16）

- `game` 在对局结束时带服务令牌异步上报 `POST /internal/matches`（失败指数退避重试、`matchId` 幂等）；`api` 写入 `t_match_record`/`t_match_participant`（迁移 000002）。
- 查询：`GET /api/me/stats`（JWT，个人汇总+最近对局）、`GET /api/players/{id}/stats`（公开聚合，非法/不存在 id 404）。
- 客户端：结算浮层（`MatchSettlement`）与个人/玩家战绩页（`StatsPanel`）；详见 `docs/dev/match-records.md`。

## 语音客户端（T39）

- 浏览器语音链路：麦克风 → AudioWorklet 48kHz 单声道 PCM → RNNoise WASM（默认开启可关，失败回退原生降噪）→ WebCodecs Opus 20ms 24–32kbps → 语音帧 / 每说话者自适应 jitter buffer（60–80ms 目标、150ms 上限）→ Web Audio 播放。当前使用本地 loopback / BroadcastChannel 模拟传输，服务端路由由 T40 接入。
- 实现与协议见 `docs/dev/voice-client.md`、`docs/dev/protocol.md` §4.6；页内「语音」面板可启用/测试，双标签页可互听。
- 真实浏览器 E2E：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:voice`（假麦克风设备）。
- RNNoise 许可：BSD-3-Clause，经 `@shiguredo/rnnoise-wasm`（Apache-2.0）分发并动态加载 WASM。

## 战斗系统（T13）

- 服务端权威闭环：`shared/data/weapons.json` 数据驱动武器参数（伤害/射速/弹药/换弹/ADS/切枪/初速/生命周期/重力/后坐散布/护甲与爆头倍率/距离衰减曲线）；`server/internal/combat` + `room` 实现射速/弹药/换弹/切枪/ADS/存活校验与审计、服务器投射物与地图/玩家碰撞、护甲先扣/爆头/距离衰减、按 RTT 回溯约 200ms 位姿历史的延迟补偿、击杀/伤害事件；死亡重生由 T14 规则化（见下节）。
- 客户端仅视觉回显（不预测弹道）：`client/src/combat/` 事件驱动开火/后坐/枪口/曳光/命中反馈与固定容量弹孔池，`client/src/render/combat-effects-view.ts` 提供 Three.js 池化表现层，`NetPanel` 显示武器/弹药/生命/护甲/命中/击杀 HUD，并复用 T37 音频引擎。
- 协议 append-only：输入按钮位追加武器槽位，`Event` 追加位置/方向字段与 `CombatDamage`/`BulletImpact`/`ReloadFinished` 事件，快照标志位追加 Dead/ADS/Reloading/Switching；详见 `docs/dev/combat.md`、`docs/dev/protocol.md`。

## 全 47 把武器数据表与附件参数化（T18 / Issue #70）

- `shared/data/weapons.json` 完整 47 把正式武器（9 大类：AR/Carbine/PDW/SMG/LSG/LMG/DMR/Sniper/Pistol，numericId 100–146）+ 2 把 T13 兼容试作武器，字段覆盖伤害/射速/弹匣备弹/换弹/ADS/切枪/初速/射程/重力/散布/后坐/护甲与爆头倍率/衰减曲线/来源与设计参数标注/schema；全部默认解锁，无等级/货币/库存；按 `classes.json` 兵种武器池限制并由校验器交叉核对。
- `shared/data/attachments.json` 定义 7 类附件槽位（瞄具/枪口/下挂/弹匣/枪托/握把/激光）与 25 个附件，修饰模型 `{stat, op(add|mul), value}` 可配置伤害/射速/后坐/散布/ADS/换弹/弹匣/初速/音效传播等；服务器按槽位顺序确定性计算有效参数并实际用于射击/伤害/换弹/ADS/切枪/投射物，非法附件组合（未知/重复槽位/不兼容/格式错误）被拒绝并审计。
- Go 严格 schema 校验 + 语义规则（测试覆盖 47 武器/附件/兵种交叉校验/有效参数），客户端 `LoadoutPanel` 支持按武器合法附件选择与有效参数预览（服务器权威）；协议 append-only 扩展 Handshake/ LoadoutRequest/LoadoutState 附件字段与 golden 向量。详见 `docs/dev/weapons.md`、`docs/dev/protocol.md`。

## Conquest 规则与基础死亡重生（T14）

- 服务端权威规则闭环（`server/internal/rules` + `room.capture_rules`）：地图驱动的 4–5 据点占点（敌方进入先回退到 0 再反转、多人加速封顶、争夺冻结）、敌方存活进入据点即 spawn lock/离开解除、每队默认 500 票/30 分钟/据点差 0.5 票每秒掉票、死亡扣 1 票、票尽或时限票高者胜、票同按配置 `tieRule`（默认平局 `draw`/可选加时 `overtime`）、5s 重生冷却与基地/己方据点出生点选择（锁定/非法/冷却拒绝并审计）。所有数值为可调设计参数，配置见 `shared/data/rules.json`（`GAME_RULES_PATH` 或环境变量覆盖），详见 `docs/dev/rules.md`。
- 协议 append-only：新增 `MatchState`（类型 10，个性化对局/据点/出生点/重生倒计时，默认 10Hz + 状态变化强制）与 `RespawnRequest`（类型 11），事件追加 `MatchEnded=17`/`RespawnDenied=18`；Go/TS 编解码与 `shared/protocol/golden.json` 同步，详见 `docs/dev/protocol.md`。
- 客户端：`NetPanel` 内嵌独立 `MatchHud` 组件显示票数/倒计时/据点进度与归属/重生锁定/对局结果/死亡倒计时/出生点按钮；Headless 客户端与 loadtest 支持重生请求与结算事件，真实网关集成测试驱动对局直到结算（`server/internal/game/conquest_test.go`）。

## 基础 HUD 与旧 400m 调试房可玩闭环（T15 / Issue #67）

- React 基础 HUD（`client/src/ui/BattleHud.tsx` + `hud-model.ts` + 既有 `MatchHud`）：血量/护甲条、武器名/弹药/换弹/切枪/开镜、动态准星与命中/爆头/击杀/受伤反馈、据点进度/归属/spawn lock、双方票数与计时、击杀/死亡/得分、击杀/占点/结算播报；全部经 `useThrottledSessionDebug` 以 10Hz 采样服务器快照/事件（React 不接高频快照），可隐藏/显示且不影响其他面板。
- Three.js 世界空间标记/名牌（`client/src/render/world-markers.ts`）：队友/敌人/载具名牌（队伍色/HP/护甲/阵亡）、据点标记（归属/进度/spawn lock/距离）与小队标记占位；使用 T12 插值后的实体位姿，AOI 增删同步创建/移除 Sprite，不写 React 状态；`window.__worldDebug.getMarkerDebug()` 可查。
- 调试房隔离：`debug-400m` 预设 `training-400m`/`conquest`/最多 32 人；官方 256 预设 `conquest-256` 仅允许 `saltline-2km`（配置校验拒绝旧图混入 256 池/调试房超 32 人，测试见 `server/internal/game/pool_validation_test.go`）；修复 `server/Dockerfile` 补齐 `shared/data`，Compose 栈可正常启动对局。
- E2E：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:playable`（真实 Compose 栈，需设置短对局时长如 `GAME_MATCH_DURATION_SECONDS=75`）覆盖登录→列表→进房→移动/射击→占点→世界标记→32 人容量/第 33 人排队→对局结算。详见 `docs/dev/playable-loop.md`。

## 小队基础系统（T27 / Issue #78）

- 服务端权威 8 人小队（蓝/红队内各自编号 `blue-1`/`red-1`…）：创建（创建者为队长，任意兵种可担任）、指定/自动加入、离开；队长离队时确定性转移给剩余最小玩家 id，空小队解散；断线/换队自动清理无残留；满员/跨队/不存在/重复/未在队离开均拒绝并写入房间审计 + `EventSquadRequestDenied`（不踢连接）。详见 `docs/dev/squad.md`。
- 协议 append-only：新增 `SquadState`（类型 15，按玩家个性化 10Hz + 强制刷新，包含本小队成员存活/倒地(预留)/血量/位置/朝向/兵种(预留)与本队小队列表）与 `SquadRequest`（类型 16）；事件追加 `SquadJoined=22`/`SquadLeft=23`/`SquadLeaderChanged=24`/`SquadRequestDenied=25`；Go/TS 编解码与 `shared/protocol/golden.json` 同步。
- 小队成员 `classId` 接入 T17 五兵种并显示兵种名。AOI 常发：小队成员自动加入 `Room` 的 AOI 常发集合，跨屏不会被快照裁剪；客户端 `SquadHud` 嵌入 `BattleHud`，以 10Hz 节流采样显示成员状态/位置/距离/兵种/队长标识与同队小队创建/加入/离开（满员禁用）及错误提示。
- 预留 T28/T29 接口：`Room.SquadOf`/`SquadMembers`/`TeamSquads` 暴露小队 id/成员/队长结构。
- E2E：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:squad`（真实 Compose 栈，覆盖创建/加入/满员拒绝/成员 HUD/离开与跨客户端一致）。

## 标记与文字聊天（T29 / Issue #80）

- 文字聊天三频道（All 所有人 / Team 仅同队 / Squad 仅同小队）走可靠流：`ChatSend`（类型 19）→ 服务端权威校验（发送者/队伍/小队/时间由服务端填充、非空/控制字符/UTF-8、默认 ≤200 字符超长拒绝、Squad 频道须在队）→ 按频道隔离投递 `ChatMessage`（类型 20）；每玩家每频道独立 token bucket 限流（默认突发 3 / 1 条每秒，可配）；拒绝写入有界审计并向请求者单发 `EventChatRejected`，不断开连接。详见 `docs/dev/social.md`、`docs/dev/protocol.md` §5.9。
- 世界标记：存活的队长与队员均可放置/删除标记（`MarkerRequest` 类型 21：类型敌情/地点/进攻/防守）、`MarkerState`（类型 22）按可见性个性化同步（Team 全队可见、Squad 仅同小队可见，敌方不可见）；服务端权威校验位置有限/地图范围/距玩家范围、默认 15s TTL、1s 冷却、每玩家 4 个上限（覆盖最旧）与房间总上限；离队/换队/断线/过期自动清理；`MarkerRejected`（类型 34）定向返回原因。
- 客户端：`GameSession` 10Hz 暴露聊天/标记状态；`ChatHud`（频道切换/输入/消息滚动/错误限流提示）与 `MarkerHud`（类型/范围/快捷标记键默认 Z 可改键与中键/列表倒计时/删除）嵌入 `BattleHud`；Three.js `world-markers` 扩展 `ping` 标记（类型/拥有者/范围/倒计时/距离/过期移除）并在 `__worldDebug.getMarkerDebug()` 暴露 `pings`。
- 测试：`server/internal/room/room_social_test.go`、`server/internal/game/social_test.go`、`client/src/ui/ChatHud.test.tsx`、`MarkerHud.test.tsx`、`client/src/render/world-markers.test.ts`、`client/src/protocol/social.test.ts`；真实 Compose 浏览器 E2E：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:social`（覆盖登录→创建/加入小队→标点/队伍与小队可见性/Three 层同步/删除→三频道聊天隔离→超长/限流错误→洪泛后主通道正常）。

## 本地账号认证

- 密码：Argon2id（PHC 格式存 `t_user_identity.password_hash`）；本地用户名只存 SHA-256 哈希。
- Access token：EdDSA（Ed25519）JWT，15 分钟；Refresh token：30 天不透明随机串，`HttpOnly`/`SameSite=Lax`/可配 `Secure` cookie（`bb_refresh`，Path `/api/auth`），DB 仅存 SHA-256 哈希，登录按设备创建 token family，刷新时轮换（`replaced_by_id` 链），旧令牌复用会撤销整个 family。
- 密钥仅来自环境变量：`JWT_PRIVATE_KEY`（必需，base64 的 PKCS8 PEM 或 32 字节 seed）、`JWT_PUBLIC_KEY`（可选，`api` 可由私钥推导）。生成方式见 `.env.example`。
- 认证端点按 IP + 账号令牌桶限流；登录失败与非法/弱密码统一返回 `{"error":"invalid credentials"}`；昵称全局唯一（冲突返回 409 `nickname_taken`）；CORS/Origin 限定为 `CORS_ALLOWED_ORIGINS` 中的前端 origin。
- API：`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET /api/me`、`GET /api/servers`（均使用 `Authorization: Bearer <accessToken>`；`/api/servers` 带服务令牌查询 game `/internal/rooms` 并缓存 1.5s 可配）。
- GitHub OAuth2（provider 抽象，首版仅 GitHub）：`GET /oauth2/authorize/{provider}`、`GET /oauth2/callback/{provider}`（state + PKCE S256、state cookie 校验、`OAUTH_REDIRECT_URIS` host:port 白名单）、`POST /api/auth/oauth/exchange`（一次性 code，60s TTL，存 API 内存，重放/过期拒绝；回调只带 code，JWT 不进入 URL/历史）。回调成功后按 provider+subject（`t_user_identity` 中 `provider=github` + subject 哈希）匹配身份，不按邮箱自动合并。
- 登录态账号管理：`GET /api/me/identities`、`POST /api/me/identities/{provider}/bind`、`DELETE /api/me/identities/{provider}`（至少保留一种登录身份）、`POST /api/me/password`（修改密码）、`POST /api/auth/reset-password`（近期 OAuth 登录会话可免旧密码重设本地密码）。
- OAuth 配置仅来自环境变量（见 `.env.example`）：`GITHUB_OAUTH_CLIENT_ID`、`GITHUB_OAUTH_CLIENT_SECRET`、`GITHUB_OAUTH_CALLBACK_URL`、`OAUTH_PUBLIC_URL`、`OAUTH_REDIRECT_URIS`；本地开发/E2E 可设 `GITHUB_OAUTH_MOCK=true` 启用内置 mock GitHub provider（authorize/token/user 端点，校验 PKCE）。
- 迁移：`server/migrations/000001_create_auth_tables.{up,down}.sql` 通过 `go:embed` 编入 `api`，启动时自动执行并写入 golang-migrate 的 `schema_migrations` 表。

## 游戏会话网关

- WebTransport：`game` 直出 UDP（默认 `:4433`，路径 `/webtransport`），可靠双向流 + datagram；WebSocket 回退：Caddy `443/tcp` `/ws` → `game:8081`。
- 连接首帧发送 `Handshake`（EdDSA access token，不放 URL）；网关用 `JWT_PUBLIC_KEY` 验签，严格校验协议版本，成功后返回 `HandshakeAck` 并进入最小房间（广播 `PlayerJoined`）。
- 心跳（空帧）、空闲超时、单帧大小上限（默认可靠 4096B / datagram 1024B）、每连接速率限制（默认 240 突发 / 120 条每秒）均可在 `game` 环境变量配置；错误码与帧格式见 `docs/dev/gateway.md`、`docs/dev/protocol.md`。
- 本地/测试无证书时 `cmd/game` 使用自签 ECDSA P-256 证书；生产用 `WT_CERT_FILE`/`WT_KEY_FILE`，Compose 暴露 `WT_UDP_PORT`（默认 4433/udp）。
- 权威仿真：`server/internal/room` 每 Room 独立 goroutine、60Hz 固定阶段、确定性 RNG、稳定实体槽位、服务端移动/碰撞（消费地图碰撞包、≤0.4m 台阶上步、输入校验），向客户端发送 `AuthorityState`（已处理 seq + 权威状态）与按 AOI 裁剪的 `Snapshot`（64m 网格、128m+16m 滞回、近距 20Hz/远距 10Hz、基于客户端确认基线的 delta + 周期关键帧、常发实体不裁剪；`server/internal/aoi`）；`SnapshotAck` 与协议 7/8 号消息见 `docs/dev/protocol.md`、`docs/dev/aoi.md`、`docs/dev/aoi-report.md`。
- 渲染性能基座（T12）：按快照插值渲染 256 占位角色/载具（`InstancedMesh` 单批）、三档画质（low/medium/high + 自动检测/覆盖，像素预算 1M/1.5M/2.3M、DPR≤2、动态分辨率 0.6–1.0、降档顺序 Bloom→阴影→粒子→分辨率→关阴影）、第一人称相机/独立武器层、`?benchmark=1&quality=high&entities=256` 基准报告与 draw calls/三角形/后处理预算统计；`GAME_PLACEHOLDERS=256` 可在真实 Room 中生成占位实体供联调，详见 `docs/dev/render-benchmark.md`。
- 数据驱动模型与 VAT 渲染（T35）：`shared/models/registry.json` → manifest → 模型 JSON 经 `npm run bake:models`（`npm run build` 自动执行）烘焙为 `shared/models/baked/models.baked.json`；客户端加载烘焙几何 + 浮点 VAT 纹理，实例属性含位置/朝向/动画状态/时间偏移，顶点着色器按皮肤权重/索引采样 VAT 播放 idle/run；第一人称武器独立层加载武器模型；模型缺失/校验失败自动回退程序化占位。详见 `docs/dev/model-rendering.md`。
- 完整模型集（T36 / Issue #88）：5 兵种人物 + 47 武器（9 类）+ 3 载具（装甲车/卡车/直升机），由 `server/internal/modelgen` 确定性生成后走 `modelimport` 改形管线产出 JSON + manifest（`source.kind=project_generated`，本机无原版游戏资源，如实记录不伪造；原始游戏文件永不入库）；`registry.json` 58 条并兼容旧 synthetic 键；对局内角色按兵种、载具按类型、第一/第三人称武器按武器 id 使用对应模型，缺失/损坏回退占位；模型体积/VRAM/256 压力/视觉检查报告见 `docs/dev/model-assets-report.md`。
- 客户端预测：`client/src/net/`（碰撞/移动物理与 Go 对齐、预测器回滚重放与平滑校正、WebSocket 会话）；登录后可在 UI「联机移动」面板加入房间并用 WASD/Shift/Space 移动，面板显示本地/权威位置、延迟与未确认输入。
- 官方房间池：预设 `GAME_ROOM_PRESET=debug-400m`（默认，`training-400m` / `conquest` / 32 人调试房）或 `conquest-256`（`saltline-2km` 2km 新图 / `conquest-256` / 256 人；默认每队 6 个服务端权威 AI Bot，`GAME_BOTS_PER_TEAM` 可调/置 0 关闭，真人加入自动让位，详见 `docs/dev/solo-bots.md`），单项参数仍可用 `GAME_ROOM_*` 覆盖；空房 30s 延迟回收（可配），满员可排队或自动开新房（`GAME_ROOM_FULL_POLICY=queue|new_room`）；`/internal/rooms` 返回实时房间列表并要求 `X-Service-Token`（`SERVICE_TOKEN`，开发默认 `battlebit-dev-service-token`）。
- 地图与渲染：`shared/maps/training-400m`（旧 400m 调试图）与 `shared/maps/saltline-2km`（2km 新图）统一烘焙；客户端默认加载旧图，`?map=saltline-2km` 切换新图，`?debug=1` 或 F3/右侧面板开启调试叠加层（碰撞盒/高度场/据点/出生区/载具点）；详见 `docs/dev/new-map.md`、`docs/dev/render-check-2km.md`。
- Headless 客户端：`server/internal/game/client`（`DialWebSocket` / `DialWebTransport`、`Options.RoomID`、`ListServers`），CLI 示例 `cd server && go run ./cmd/headless-client -transport ws -url ws://localhost:8081/ws -token "$TOKEN" -room room-1`；`-list-servers -api-url https://localhost -token "$TOKEN" -insecure` 查询服务器列表；`-wait-room 10s` 排队等待分配。
- M4 / T41 验收（Issue #93）：2km 新图 + 256 人房完整内容联调通过——浏览器 E2E 18 spec/26 用例全过（含视口遮挡、占位 AOI、roomId 回写修复），详见 `docs/dev/m4-e2e-checklist.md`；验收总报告 `docs/dev/m4-acceptance-report.md`。256c 2km 压测 120s/60s/30s 稳定无错误，但每 Room CPU/出口带宽预算未达标、30m/24h soak 与三档真机 GPU 帧率未验证（如实标注）；2km 256 实体+破坏压力基准 draw calls 399 / 三角形 575,956 在预算内，后处理/帧率需真机复测（`docs/dev/m4-render-benchmark.json`、`docs/dev/render-benchmark.md` §8）。新图/旧 400m 压测命令：`./scripts/loadtest.sh --clients 256 --preset conquest-256 --out docs/dev/loadtest-reports`、`./scripts/loadtest.sh --profile smoke --preset debug-400m`。
- 压测与监控（T10）：`server/cmd/loadtest` + `scripts/loadtest.sh` 支持 32 并发 CI smoke、256 并发 30 分钟 / 24h soak、多机分片（同一 `-room` + `-client-offset`）与 Room 内不联网模拟（`-mode room-sim` / `GAME_SIM_BOTS`）；`game` 内建 `/internal/stats`（服务令牌保护，房间/玩家/tick p95/p99/CPU/内存/带宽/AOI 快照/goroutine）与 `/internal/debug/pprof/*`（服务令牌保护）。报告 JSON/Markdown 与预算/内存增长断言见 `docs/dev/loadtest.md`，实测归档见 `docs/dev/loadtest-report.md`、`docs/dev/loadtest-reports/`。

## M5 上线硬化与发布（T42 / Issue #94）

- 安全硬化：gateway 按账号（JWT `sub`）限制并发会话（`GAME_MAX_SESSIONS_PER_ACCOUNT`，默认 1，超限错误码 `TooManySessions=10` 并审计）；生产模式（`APP_ENV=production`）拒绝弱/默认 `SERVICE_TOKEN`、OAuth mock、非安全 cookie/空 CORS；Caddy 统一安全响应头（HSTS/nosniff/X-Frame-Options/Referrer-Policy/Permissions-Policy/COOP/CORP/CSP、移除 Server）并阻断公网 `/internal/*`；结构化 JSON 审计日志（登录失败/限流、OAuth state/code、CORS/Origin、服务令牌、连接拒绝/踢出原因）。
- 可观测性：受服务令牌保护的 `/internal/metrics`（api/game，Prometheus 文本）、`/internal/stats`（game/api JSON）、`/internal/debug/pprof/*`；Docker json-file 日志轮转 10m×3。
- 生产部署：`docker-compose.prod.yml` + `caddy/Caddyfile.prod`（Caddy ACME HTTPS 80/443 TCP，game UDP 443/4433 WebTransport，只读共享 Caddy 证书卷并周期/SIGHUP 热重载；不使用 Cloudflare 代理）；`scripts/deploy.sh --prod` 预检/启动/健康与安全头/内部端点校验；`.env.production.example`、`docs/dev/ops/secrets.md`。
- 备份恢复：`scripts/backup.sh`（mysqldump gzip + SHA-256 + manifest + 600 权限 + 保留策略）与 `scripts/restore.sh`（校验/维护窗口停启服务/核心表校验）；本地真实 Compose 栈删库恢复演练通过（账号/战绩/迁移数据一致）。
- 发布：`.github/workflows/release.yml` 以 `v{version}` tag 触发，校验根/client `package.json` 版本，跑测试构建，产出客户端/Go 双架构二进制/部署包 + `SHA256SUMS`、推送多架构 ghcr 镜像并创建 GitHub Release；版本 0.3.0。
- 文档：`docs/dev/security-checklist.md`、`docs/dev/ops-runbook.md`、`docs/dev/ops/secrets.md`、`docs/dev/ops/backup-restore.md`、`docs/dev/ops/soak-plan.md`、`docs/dev/release-checklist.md`、`docs/dev/release-notes.md`、`docs/dev/m5-rehearsals.md`；`scripts/security-check.sh` 已入 CI。
- M5 本地演练实际通过：强密钥生产模式 Compose 四服务部署、curl 安全头/内部端点、auth/audio/playable 浏览器 E2E（生产单账号并发 1）、备份恢复、发布配置校验与产物本地构建。**未在本机验证**：真实 4C8G 主机、公网 ACME/DNS/443、30 分钟/24 小时 soak（`docs/dev/ops/soak-plan.md` 命令与验收判定；M4 2km 256c 短测显示 CPU/出口带宽超每 Room 预算）、真实 GitHub Release 推送，详见 `docs/dev/m5-rehearsals.md`。

## Docker Compose 部署

```bash
cp .env.example .env   # 必需：含本地开发用 JWT 密钥占位，生产请按注释重新生成
docker compose up -d --build
curl -k https://localhost/api/health   # {"mysql":"ok","status":"ok"}
# 浏览器打开 https://localhost（Caddy 自签内部 CA；首次访问需信任/跳过证书告警）
docker compose down -v
```

四服务：`api`、`game`、`mysql`、`caddy`。`api`/`game` HTTP 与 `mysql` 端口仅 Compose 内网可达；对外暴露 Caddy 的 80/443（TCP）与 `game` 的 `4433/udp`（WebTransport，可用 `WT_UDP_PORT` 覆盖宿主机端口；生产建议 443）。Caddy 本地使用 `tls internal`，可用 `curl -k` 或临时信任 Caddy 内部根证书验证。

生产部署（干净 4C8G 主机、真实域名/ACME、无 Cloudflare 代理）：

```bash
cp .env.production.example /etc/battlebit/app.env && chmod 600 /etc/battlebit/app.env
# 填写强随机密钥/域名/邮箱/OAuth 凭据，详见 docs/dev/ops/secrets.md
./scripts/deploy.sh --prod --env-file /etc/battlebit/app.env --project battlebit
# 备份/恢复
./scripts/backup.sh --env-file /etc/battlebit/app.env --project battlebit --compose-file docker-compose.yml --compose-file docker-compose.prod.yml
./scripts/restore.sh --env-file /etc/battlebit/app.env --project battlebit --file <backup.sql.gz>
```

运维/可观测/告警/维护窗口/回滚/密钥轮换见 `docs/dev/ops-runbook.md`；安全清单 `docs/dev/security-checklist.md`；备份恢复 `docs/dev/ops/backup-restore.md`；soak 与发布清单 `docs/dev/ops/soak-plan.md`、`docs/dev/release-checklist.md`。

### 认证集成测试 / E2E

```bash
# 针对本地 Compose 栈的真实 api+mysql+Caddy 集成测试（Go）
cd server
BATTLEBIT_API_URL=https://localhost go test ./internal/api -run TestAuthIntegrationFlow -v

# Playwright 浏览器 E2E（需先启动 Compose 栈；OAuth E2E 依赖 GITHUB_OAUTH_MOCK=true；配置见 client/playwright.config.ts）
# 覆盖本地账号认证、OAuth 与 登录→服务器列表→加入/排队（servers.spec.ts）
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
