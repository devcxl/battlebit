# M4 完整内容浏览器 E2E 验收清单（T41 / Issue #93）

- 日期：2026-12-29
- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7（玩法内容）、§9.1/§9.2（M4 与统一验收）、§10（测试分层）
- 环境：本机真实 Docker Compose（api / game / mysql / caddy）+ headless Chromium 159（`/usr/bin/chromium`，软件 WebGL / SwiftShader，`--use-fake-device-for-media-stream`）
- 运行方式：每类用例使用独立 Compose 项目与独立 host 端口 + 独立 `E2E_BASE_URL` + 独立 Playwright `--output` 目录；不再并行复用同一个 `client/test-results` 目录。`m4` 新图验收在 `GAME_ROOM_PRESET=conquest-256`、`GAME_PLACEHOLDERS=240` 的独立栈运行，其余既有 E2E 在默认 `debug-400m` 栈运行。
- 结果：**18 个 spec 文件、26 个浏览器用例全部通过**（含 2 个因并发/视口问题修复后重跑通过，详见 §3）。

## 1. 完整内容 E2E 清单

| 内容域 | 覆盖要点 | 用例 / spec | 结果 |
| --- | --- | --- | --- |
| 账号 / 认证 | 注册、登录、refresh 轮换、登出撤销、冲突/弱密码/错误凭据 | `auth.spec.ts`（`playwright.config.ts`）2 用例 | ✅ 2 passed（33.3s） |
| GitHub OAuth | OAuth 一次性 code 登录、JWT 不进 URL、绑定/解绑、拒绝未认证、GitHub 重设密码 | `oauth.spec.ts`（`playwright.config.ts`）2 用例 | ✅ 2 passed（42.4s） |
| 服务器列表 / 排队 | 登录 → `/api/servers` → 加入 → 填满 32 人房 → 排队 → 释放槽位后晋升 | `servers.spec.ts`（`playwright.config.ts`）1 用例 | ✅ 1 passed（21.3s） |
| 音效 50 槽位 | 用户手势解锁 AudioContext、关键槽位优先加载、事件映射（开火/爆炸/占点/脚步）、主音量/静音控件 | `audio.spec.ts`（`playwright.audio.config.ts`）2 用例 | ✅ 2 passed（13.4s） |
| 语音客户端三频道链路 | 假麦克风 → AudioWorklet 48k → RNNoise WASM → WebCodecs Opus 20ms → jitter buffer → 播放；双标签页 loopback 与 ws-fallback 传输、说话指示/单玩家静音持久化；RNNoise 失败回退、WebCodecs 不支持禁用、麦克风拒绝仅听不说 | `voice.spec.ts`（`playwright.voice.config.ts`）6 用例 | ✅ 6 passed（54.3s） |
| 5 兵种 / 47 武器 + 附件 | 47 武器与 7 类附件 UI 浏览、服务器权威有效参数一致、切枪/切附件、非法附件拒绝、侦察兵切换 | `loadout.spec.ts`（`playwright.loadout.config.ts`）1 用例 | ✅ 1 passed（1.9m，隔离 output 重跑） |
| 8 人小队 | 创建/加入/离开、成员 HUD 状态、满员拒绝、跨客户端一致 | `squad.spec.ts`（`playwright.squad.config.ts`）1 用例 | ✅ 1 passed（30.3s） |
| 文字聊天 / 标记 | All/Team/Squad 三频道隔离、超长/限流错误、洪泛后主通道正常；队长/队员标点、队伍/小队可见性、Three.js 世界标记同步与删除 | `social.spec.ts`（`playwright.social.config.ts`）1 用例 | ✅ 1 passed（51.7s） |
| 载具：卡车 | 加入→找到卡车→上车/驾驶/切座/下车，headless 乘客同步 | `vehicles.spec.ts`（`playwright.vehicles.config.ts`）1 用例 | ✅ 1 passed（58.5s） |
| 载具：直升机 | 起飞→机枪手登机→M134 开火→降落与插值 | `helicopter.spec.ts`（`playwright.helicopter.config.ts`）1 用例 | ✅ 1 passed（42.2s） |
| 载具：装甲车 | 驾驶→25mm 开火→地雷/C4 摧毁 APC | `apc.spec.ts`（`playwright.apc.config.ts`）1 用例 | ✅ 1 passed（33.9s） |
| 破坏 / 工事 / 医疗包 | C4 放置与引爆、建筑破坏/坍塌碎块、工事放置/摧毁/修复 | `placeables.spec.ts`（`playwright.placeables.config.ts`）1 用例 | ✅ 1 passed（1.5m） |
| 特殊装备（Assault/Support） | 防爆盾 HUD、大锤破坏 prefab、抓钩拉拽、弹药包补给、大型 Hesco 工事 | `special.spec.ts`（`playwright.special.config.ts`）1 用例 | ✅ 1 passed（1.8m，重跑通过） |
| 侦察兵 Air Drone | 浏览器部署/操控/扫描/标记加成/引爆 + headless 侦察路径 | `recon.spec.ts`（`playwright.recon.config.ts`）1 用例 | ✅ 1 passed（5.5s） |
| 完整医疗 | 倒地→拖拽→救起→自疗 +40→Medic Kit/治疗包→放弃扣票→完整重生点（基地/小队成员/信标/载具）与 5s 倒计时 | `medical.spec.ts`（`playwright.medical.config.ts`）1 用例 | ✅ 1 passed（2.5m） |
| 小队信标 | 队长放置→队员信标重生→敌方摧毁→冷却结束后重放 | `beacon.spec.ts`（`playwright.beacon.config.ts`）1 用例 | ✅ 1 passed（2.1m） |
| 旧 400m 调试房完整对局 | 登录→列表（training-400m，≤32）→进房→移动/射击→占点→世界标记→32 人容量/第 33 人排队→短时限结算/战绩归档 | `playable.spec.ts`（`playwright.playable.config.ts`）1 用例 | ✅ 1 passed（2.0m） |
| 2km 新图 + 256 人房 + 模型/旧图回归 | `saltline-2km` / `conquest-256` / `maxPlayers=256` 元数据；2km 世界 256 chunk、261 碰撞盒/202 可破坏、5 据点、2 出生区、8 载具点；模型无 fallback；浏览器加入并收到 ≥240 占位 + 5 据点 + 8 载具；8 个 headless 混合同房；旧 `training-400m` 世界回归 | `m4.spec.ts`（`playwright.m4.config.ts`，独立征服 256 栈 + `GAME_PLACEHOLDERS=240`）1 用例 | ✅ 1 passed（55.2s） |

## 2. 非浏览器分层覆盖（与浏览器 E2E 互补）

| 内容域 | 自动化覆盖 | 结果 |
| --- | --- | --- |
| 5 兵种 / 47 武器 + 25 附件 / 规则 / 载具 / 破坏 / 医疗 / 小队 / 信标 / 社交 / 侦察 / 特殊装备 / 语音服务端 | `cd server && go test ./...`（含 gateway 集成测试、真实 WebTransport/WS、room 单元测试） | ✅ 全过 |
| 模型 55 个（5 兵种 + 47 武器 + 3 载具）+ registry 58 + VAT 烘焙 | `npm run bake:models:check`、`go run ./cmd/model-gen -dir ../shared/models -check`、`go run ./cmd/model-import verify -dir ../shared/models` | ✅ 通过（CI 同命令） |
| 音效 50 槽位 manifest/哈希/合规 | `go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import` | ✅ 通过（CI 同命令） |
| 地图双图烘焙 / 2km 确定性哈希 | `map-tool verify` 两张图 + `internal/mapbake` 固定哈希测试 | ✅ 通过 |
| 客户端单元/类型/构建 | `npm run typecheck && npm test -- run && npm run build` | ✅ 通过 |
| 渲染预算/性能 | `client/scripts/render-benchmark.mjs`（三档 × 2km/400m × center/overview + 破坏/废墟/碎块峰值） | ✅ 预算数据达标（draw/tri/低档后处理；软件渲染帧率与高档后处理未达 2ms，详见 `docs/dev/m4-acceptance-report.md`） |
| 256 并发压测 | `scripts/loadtest.sh`（2km 256 headless 120s、2km 256 room-sim 60s、2km WT 30s、旧 400m 32c smoke） | ⚠️ 短时稳定性通过；CPU/出口带宽预算未达标，30m/24h 未跑满（详见 `docs/dev/m4-acceptance-report.md`） |

## 3. 本次发现并修复的集成问题

1. **WS 语音偶发丢帧**：`wsTransport.SendVoice` 用单次 `TryLock`，与游戏态写入瞬时冲突时直接丢弃，导致 `TestGatewayVoiceSquadOnlyMembersAnyDistanceBothTransports/websocket` 偶发超时。改为 2ms 有界重试（游戏态仍优先，持续拥塞仍返回 `errVoiceCongested`）。
2. **480×300 视口 E2E 被调试面板遮挡**：`vehicles.spec.ts` / `helicopter.spec.ts` 未像 apc/placeables/recon/special 一样隐藏 `world-debug` 覆盖层，登录按钮被拦截。已在 `page.goto` 后注入隐藏样式修复并实测通过。
3. **新 2km 图占位实体分布超出 AOI**：`spawnPlaceholdersLocked` 原按蓝方出生点均值 ×0.78 偏移，在 2km 地图（出生区跨度约 200m）导致部分占位落在 128m AOI 外（浏览器只看到 21 个）。改为以出生点均值为中心、按出生区最大半径自动收缩网格间距，保证 256 占位 + 玩家全部处于 AOI 内（`room/placeholders_test.go` 覆盖）；同时 Compose 补齐 `GAME_PLACEHOLDERS` 透传。
4. **`GameSession` 未回写服务器分配的 `roomId`**：调试面板/测试拿到的 `roomId` 恒为空。握手 ack 后回写 `ack.roomId`。
5. **测试并发隔离**：多 Playwright 进程共用 `client/test-results` 会产生 trace teardown ENOENT 假失败；最终验收统一给每个用例进程独立 `--output` 目录。

## 4. 复现命令

```bash
# 默认 400m 调试房栈（大部分 E2E）
cp .env.example /tmp/bb-e2e.env
printf '\nGAME_MATCH_DURATION_SECONDS=3600\n' >> /tmp/bb-e2e.env
docker compose -p t41-main --env-file /tmp/bb-e2e.env up -d --build
cd client
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npx playwright test --config playwright.config.ts --output /tmp/e2e-auth e2e/auth.spec.ts
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npx playwright test --config playwright.vehicles.config.ts --output /tmp/e2e-vehicles
# ...其余 playwright.*.config.ts（loadout/vehicles/helicopter/apc/placeables/special/recon/squad/social/medical/beacon/voice/audio）
docker compose -p t41-main --env-file /tmp/bb-e2e.env down -v

# playable：GAME_MATCH_DURATION_SECONDS=75 + E2E_BASE_URL=https://localhost:18443
# medical：GAME_MEDICAL_BEACON_DEMO=true GAME_MEDICAL_VEHICLE_DEMO=true
# beacon：GAME_RESPAWN_DELAY_SECONDS=1 GAME_SQUAD_BEACON_COOLDOWN_SECONDS=5
# m4：GAME_ROOM_PRESET=conquest-256 GAME_PLACEHOLDERS=240 + E2E_BASE_URL=https://localhost:18444
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost:18444 \
  npx playwright test --config playwright.m4.config.ts --output /tmp/e2e-m4
```

## 5. 未覆盖 / 限制

- 浏览器端语音仍走 WS 回退/本地 loopback 传输（真实 WebTransport 浏览器语音路径未接入）；服务端 WS/WT 语音路由由 Go 网关集成测试覆盖。
- 浏览器 WebTransport 联机客户端未在浏览器 E2E 中实测（客户端 `GameSession` 当前使用 WS 回退；WebTransport 协议路径由 Go headless/WT 压测覆盖）。
- 2km 256 人真浏览器并发（256 个真实页面）未跑；当前用 1 浏览器 + 8 headless + 240 占位验证新图/256 房/多系统联调，256 并发由 Go headless 压测覆盖。
- 真实 GPU 三档帧率与 30 分钟/24 小时长时稳定性未在本机完成，见 `docs/dev/m4-acceptance-report.md`。
