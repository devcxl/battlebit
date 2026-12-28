# 基础 HUD 与旧 400m 调试房可玩闭环（T15 / Issue #67）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §5.1（React/3D 边界）、§5.2、§4.2（Room 池）、§6.1（旧 400m 图纸定位）、§7.5–7.6（Conquest/重生）、§9.1 M2、§10
- 服务端：`server/internal/game/pool.go`（官方房间池与调试房隔离校验）、`server/Dockerfile`（Compose `game` 镜像补齐 `shared/data`）
- 客户端 HUD：`client/src/ui/BattleHud.tsx`、`client/src/ui/hud-model.ts`、`client/src/ui/use-throttled-debug.ts`、`client/src/ui/MatchHud.tsx`、`client/src/ui/NetPanel.tsx`
- 事件播报：`client/src/net/event-feed.ts`、`client/src/net/game-client.ts`
- Three.js 世界标记/名牌：`client/src/render/world-markers.ts`、`client/src/render/world-renderer.ts`
- E2E：`client/e2e/playable.spec.ts`、`client/playwright.playable.config.ts`

## 1. React 基础 HUD

React 仍只做 UI 壳，不接触高频快照：

- `GameSession` 解码所有服务器消息；`NetPanel` 通过 `useThrottledSessionDebug` 以 **100ms（10Hz）** 采样 `session.getDebug()`，React 状态树不会随 60Hz tick/每帧插值更新。
- `hud-model.ts` 是纯映射层（可单测）：
  - 生命/护甲：来自快照实体的 `health/armor` 与 `AuthorityFlags.Dead`（`CombatEffects.syncSnapshot`）。
  - 弹药/武器/换弹/切枪/开镜：来自服务器 `ShotFired`/`ReloadStarted`/`ReloadFinished`/`WeaponSwitched` 事件与快照标志位，武器名称/弹匣来自 `shared/data/weapons.json`。
  - 准星：按服务器 ADS 状态与武器 `spread.hip/ads` 计算动态间距；命中/爆头/击杀/受伤反馈来自服务器 `CombatDamage`/`PlayerDied` 事件计时状态。
  - 据点列表：归属、占领中队伍、进度百分比/进度条、spawn lock 均来自 `MatchState.points`；双方票数、计时、对局结果来自 `MatchState`。
  - 击杀/死亡/得分：击杀/死亡来自服务器 `PlayerDied` 事件计数；得分暂按 `kills × 100` 派生（服务端完整积分表接入前的占位显示）。
  - 播报/击杀信息流：`EventFeed`（客户端有界环形缓冲，最多 8 条）映射服务器 `PlayerDied`（击杀/爆头）、`CaptureProgress`（占点）、`MatchEnded`（结算）、`RespawnDenied`（重生拒绝）与本地 `PlayerSpawned`；最新重要条目作为顶部播报。
- `BattleHud` 覆盖完整 HUD：血量/护甲条、武器名/弹药/换弹/开镜状态、动态准星与命中反馈、据点进度/归属/spawn lock、票数/计时/结果、击杀/死亡/得分、击杀/占点播报；内嵌既有 `MatchHud` 显示死亡重生倒计时与出生点按钮。
- `NetPanel` 提供「隐藏 HUD/显示 HUD」开关，隐藏只移除 DOM 覆盖层，不影响登录、服务器列表、世界渲染、音频、语音与调试面板；`BattleHud` 通过 Portal 挂载到 `document.body`，避免被左侧滚动面板裁剪。

## 2. Three.js 世界空间标记与名牌

- 规格要求「世界空间标记/名牌由 Three.js 层处理，HUD/菜单用 DOM」，实现位于 `client/src/render/world-markers.ts`：
  - `computeWorldMarkers` 是纯模型层：输入 T12 `SnapshotInterpolator.sampleAt` 的插值实体、`MatchState`、本地玩家 id/队伍与本地位置，输出名牌（队友/敌人/载具、队伍色、HP/护甲/阵亡、距离）、据点标记（图标/名称/归属/进度/spawn lock/距离）与小队标记占位数据。
  - 隐藏本地玩家名牌；AOI 实体进入/离开随插值实体集合增删，标记位置直接使用插值后实体位姿（与实体渲染同一帧采样），不会每帧写 React 状态。
  - `WorldMarkersView` 使用 `THREE.Sprite` + CanvasTexture（不可用 Canvas 2D 时回退 DataTexture）管理世界空间名牌/标记；按 key 复用 Sprite，文本/血量签名变化才重建纹理；实体离开时移除 Sprite 并释放纹理。
- `WorldRenderer` 每帧调用 `syncWorldMarkers`，同时提供 `window.__worldDebug.getMarkerDebug()` 供调试/E2E 断言（active/nameplates/controlPoints/squads/entries 位置）。

## 3. 旧 400m 调试房与官方 256 池隔离

- 官方池预设保持不变：`debug-400m` = `training-400m` / `conquest` / **32 人** / `queue`；`conquest-256` = `saltline-2km` / `conquest-256` / 256 人 / `new_room`。
- `RoomPoolConfig.normalize()` 新增硬校验（`server/internal/game/pool.go`）：
  - `conquest-256` 模式必须使用 `saltline-2km`，否则拒绝配置；
  - `training-400m` 调试房容量不得超过 32；
  - 超过 32 人的房间只能使用 `saltline-2km`（禁止官方 128v128 池混入旧图）。
- 新增 Go 测试 `server/internal/game/pool_validation_test.go` 覆盖旧图混入 256 池、调试房超 32 人、预设互不污染。
- Compose 修复：`server/Dockerfile` 原仅复制 `shared/maps`，导致 `game` 容器找不到 `shared/data/weapons.json`/`rules.json` 而无法启动；现同时复制 `shared/data`，真实 Compose 栈可完整启动调试房对局。

## 4. 可玩闭环串联

- 浏览器登录 → `/api/servers` 服务器列表 → 加入 `training-400m` 调试房 → `GameSession`（`/ws` WebSocket 回退）连接、移动预测/和解、快照插值渲染。
- 新增/修复：GameSession 支持指定 `roomId` 握手、鼠标指针锁定视角（yaw/pitch）、虚拟输入与键鼠输入合并（便于自动化/E2E）、服务器事件进入 HUD 播报流；`BattleHud` 与 Three.js 标记同步展示；重生/占点/结算沿用 T14 `MatchState`/`RespawnRequest`/事件链路。
- 修复扼杀可玩闭环的 Compose 依赖文件缺失（见上）。

## 5. 测试

- 客户端 vitest：
  - `client/src/ui/BattleHud.test.tsx`：HUD 字段映射、血量/护甲条、弹药/换弹/ADS、据点进度/归属/spawn lock、票数/计时、准星动态间距/命中/击杀/受伤、隐藏 HUD、死亡隐藏准星、结算状态。
  - `client/src/ui/use-throttled-debug.test.ts`：100ms（10Hz）节流采样，验证每秒最多约 10 次而非每帧/每快照。
  - `client/src/net/event-feed.test.ts`：击杀/占点/结算/重生拒绝/本地重生播报映射、环形上限与重置。
  - `client/src/render/world-markers.test.ts`：世界名牌/据点/小队占位模型、本地实体隐藏、标记位置跟随 T12 插值位置、Sprite 创建/位置更新/AOI 离开移除/纹理刷新。
- Go：`server/internal/game/pool_validation_test.go` + 既有 `roompool_test.go`。

## 6. Playwright E2E（真实 Compose 栈）

默认 CI 不运行 Compose E2E；默认 `npm run test:e2e` 也通过 `testIgnore` 排除本长流程用例。运行方式：

```bash
# 1) 启动真实 Compose 栈（为 E2E 使用较短对局时长，如 75 秒；其余生产默认不变）
cp .env.example /tmp/bb-e2e.env
printf '\nGAME_MATCH_DURATION_SECONDS=75\n' >> /tmp/bb-e2e.env
docker compose --env-file /tmp/bb-e2e.env up -d --build

# 2) 运行可玩闭环 E2E（真实 Chromium，本地已安装 /usr/bin/chromium）
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:playable

# 3) 回收
docker compose --env-file /tmp/bb-e2e.env down -v
```

用例 `client/e2e/playable.spec.ts` 覆盖：

- 浏览器注册/登录 UI → 服务器列表断言仅 `training-400m` 且 `maxPlayers ≤ 32` → 列表加入/离开 → `NetPanel` 加入实际对局房间。
- 1 个浏览器 + 8 个 Node headless WebSocket 客户端（共 9 客户端，属于 8–16 混合对局）按队伍自动寻路/冲刺/开火/换弹/占点。
- 移动位移、服务器判定开火（弹药减少，客户端不本地预测弹药）、据点占领进度/归属与 HUD 播报条一致。
- HUD 字段与 10Hz 节流后的会话快照/MatchState 字段一致（允许一个节流窗口的差值）。
- `window.__worldDebug.getMarkerDebug()` 验证 Three.js 世界标记/名牌存在、含 3 个据点标记、不含本地玩家名牌，且与最新快照实体位置同步。
- 容量限制：填满 32 人后第 33 个连接被 `HandshakeAck{queued:true, queuePosition:1}` 排队，服务器列表为 `32/32/full`。
- 短时限到达后对局结算：`MatchState.status=Finished`、`MatchEnded` 事件广播（含 headless 接收）、HUD 显示结算结果/原因/0:00；HUD 隐藏/显示开关有效。

实测（本地真实 Compose 栈）：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:playable` 通过（1 passed，约 1.4 分钟，短时限 75s）。

## 7. 已知限制/后续

- 玩家昵称尚未随协议广播，名牌/击杀播报暂以 `#玩家id` 显示，待后续选手/昵称同步接入。
- 小队标记为占位数据结构，待小队系统实现后填充；得分暂由击杀数派生，待服务端完整积分/战绩字段下发。
- HUD 的 10Hz 采样不包含语音说话指示/计分板扩展（M4 完整内容再接入）。
