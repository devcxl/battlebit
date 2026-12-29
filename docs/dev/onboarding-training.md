# 新手引导、目标导航与训练场入口（#162）

关联：wayfinder 地图 #139、决议 #145、审计 #141 D1/D3/D4/G1/G2/G3、#153（按键设置）、#157（单一加入/场景态/大厅 IA）、#158（HUD 安全区/渐进披露/tokens）、#160（地图同步）、#161（Bot 自动填充）、#164（懒加载）。
本票不改协议/golden、不改权威武器数值/渲染场景/模型/音频资产、不修改地图布局，正式对局保持 **30 分钟 / 500 票 / 256 人**。

## 1. 三步渐进任务卡（不阻断）

实现：`client/src/ui/onboarding-model.ts`（纯状态机 + localStorage 存储）、`client/src/ui/OnboardingCard.tsx`、`client/src/ui/RoomView.tsx`。

- **自动显示**：首次进入对局（含训练场/正式房）时若本地无完成/跳过记录，自动显示；不弹窗、不抢焦点（无 `autoFocus`）、不调用 `setInputBlocked`、不暂停逻辑/输入；容器 `pointer-events: none`，仅“跳过”按钮可点且 `mousedown` 被识别为 UI 交互；位置固定在底部 HUD 上方的安全区，不覆盖中心 140×140 准星区域。
- **步骤与完成条件**（全部基于 10Hz 节流后的服务器权威 `GameSessionDebug`，不依赖本地推测伤害/弹道）：

| 步骤 | 标题 | 文案与完成条件 |
| --- | --- | --- |
| 1 / 3 | 移动与视角 | 用当前绑定的前进/左/后/右键移动、鼠标转视角；位移 ≥ 1m 或视角变化 ≥ 0.05 rad 自动推进到下一步 |
| 2 / 3 | 瞄准与开火 | 用当前绑定的开火/开镜/换弹键提示；服务器弹药数低于进入本步时的基线（完成一次开火）自动推进 |
| 3 / 3 | 前往并占领据点 | 显示当前推荐目标与距离；玩家位于据点半径内且己方正在占领（`progressTeam=己方 && progress>0.01`）或该据点由非己方翻转为己方时完成，自动收起并持久化完成 |

- **实时键位**：文案通过 `subscribeGameSettings` 订阅 #153 的 `battlebit.game.settings.v1`，改键后立即更新；不使用硬编码键名（鼠标键显示“鼠标左键/右键”）。
- **跳过/重看/持久化**：状态 `{completed, skipped}` 存 `localStorage['battlebit.onboarding.v1']`（损坏/不可用回退默认且不抛错）。跳过只收起并标记 `skipped`，下次进房不自动打扰；完成标记 `completed`。重看入口：
  - 大厅顶栏「新手引导」（进入下一次对局后重新显示，并有待生效提示）；
  - 局内菜单「重看新手引导」（立即从第 1 步重新显示）；
  - 设置 → 游戏设置「重看新手引导」（关闭设置弹窗并重新显示/待生效）。
  重看只重置本次步骤基线，不抹掉已完成状态；完成/跳过状态跨刷新保留。
- **重生提示**：`BattleHud` 将当前目标方向/距离传入 `MatchHud` 重生面板（`respawn-hint`）：`点击下方出生点按提示重生；重生后朝 X 方向前进（N m）`；无目标时提示跟随 HUD 目标方向。
- **文案**：移除开发者术语；步骤 2 明确包含换弹/ADS 提示，步骤 3 明确“留在圈内直到占领”。

## 2. 目标导航与推荐

实现：`client/src/ui/hud-model.ts`（`buildObjectiveDirection` / `buildHudModel`）、`BattleHud.tsx`、`MatchHud.tsx`。

- **方向与距离**：默认推荐最近的非己方据点（全部己方时退回最近据点），输出相对玩家朝向的顺时针角度、文字距离与箭头；即使目标在身后/不在视野内仍显示（不依赖看目标或纯颜色）；使用 `MatchState.points` 的权威世界坐标 `posX/posZ`，与 #160 地图同步一致（无 500m 错位）。
- **占点进度与“接下来做什么”**：方向条同时显示目标据点进度百分比（`hud-objective-progress`）和自解释动作（`hud-objective-next`）：`前往 X 并占领` / `留在圈内占领 X（N%）` / `继续前往 X 并留在圈内（N%）` / `已控制 X · 留在圈内守点` / `重生后前往 X 并占领` / 对局结束等；目标据点行高亮并标注“目标”（`data-target="true"`）。
- **切换/高亮**：多据点时方向条提供「切换目标」按钮（`hud-objective-cycle`），按据点顺序切换选中目标并立即更新方向/距离/进度/高亮；未手动选择时自动推荐最近目标。
- **模式与 Bot 说明**：`MatchHud` 状态行追加 `match-mode-note`：`saltline-2km` 显示“征服 2km · 占点削票 · 空房 Bot 补位”，`training-400m` 显示“训练场 · 占点削减票数”；服务端 `/internal/rooms`→`/api/servers` 透传 `bots`（向后兼容可选字段），大厅服务器列表在有 Bot 时显示 `Bot N`。
- **安全区兼容**：全部增量位于既有 `.hud-top` 内部行内（不新增多层堆叠高度），沿用 #158 的紧凑折叠/安全区/z-index/tokens；`ui-hud.spec.ts` 三视口无溢出/重叠/中心遮挡断言保持通过。

## 3. 训练场/靶场入口与实现方式

### 客户端

- 大厅「开始游戏」卡片新增清晰入口 **「训练场 / 靶场」**（`data-testid="training-enter"`），点击走 #157 唯一 `joinRoom('training')`；下方说明“可立即练枪（移动 / 开火 / 换弹 / 开镜 / 命中与受击反馈），随时离开回大厅；不影响正式 256 人 / 30 分钟 / 500 票对局”。不强制先看教程。
- 进训练场后顶栏显示“训练场 · 随时可离开回大厅”（`training-badge`）；离开仍走既有游戏菜单「离开房间」→ 回大厅并恢复初始预选地图。
- 握手返回 `mapId=training-400m` 时复用 #160 动态碰撞加载与 #164 紧凑按需加载，世界自动切到 `training-400m` 并保持第一人称，无 500m 错位。

### 服务端（最小改动、向后兼容）

- `RoomPoolConfig` 新增可选 `Training RoomTemplate`（`Map==""` 即禁用）；两个预设默认配置 `DefaultTrainingRoomTemplate()`：`training-400m` 地图、`conquest` 规则（复用既有占点/票数/武器/医疗/结算逻辑）、最多 8 人、`queue` 满员策略、**2 Bot/队**（共 4，真人加入让位，立即有可射击目标/受击反馈）。
- **按需创建**：仅当客户端握手 `roomId="training"`（`game.TrainingRoomID`）时惰性创建名为 `training` 的房间；不加入 `Quick Join` 的 `order`，快速加入只会进入正式房（256 人官方池不受影响）；空房仍按 `EmptyReclaimDelay`（默认 30s，可配置）回收，下次请求再按需重建。
- 训练房出现在 `/internal/rooms` 与 `/api/servers`（仅在已创建后），带有 `map=training-400m`、`mode=conquest`、`maxPlayers=8`、`bots`。
- **地图正确性**：`reserveSession` 改用 `RoomPool.MapIDForRoom(roomID)` 返回实际房间地图（`training` → `training-400m`，排队/普通房回退主池地图），避免客户端按 256 房地图加载碰撞；不修改协议字段/golden。
- **开关**：默认开启；`GAME_TRAINING_ROOM=0`（或 `off/false`）禁用后请求 `training` 返回 `RoomNotFound`。Compose 已透传该变量，`.env.example` 记录；训练房 Bot 数/配置可通过 `RoomPoolConfig.Training` 编程覆盖。

### 不变量与限制

- **正式模式不变**：`conquest-256` / `saltline-2km` / 256 人 / 30 分钟 / 500 票、Bot 默认 6/队、地图布局和协议 golden 均未修改；训练场是复用现有 400m 调试地图的独立按需练习房，不新增正式小规模模式、不写独立计分/排行。
- 训练场沿用征服规则（3 个据点、倒计时/票数同正式规则），不是无票计时/无限靶子模式；Bot 会还击，所以也能验证受击/重生；Bot 不驾驶载具/不用技能（沿用 #161 限制）。
- 所有玩家共享同一个按需 `training` 房间（上限 8 人），不按账号隔离；若满员走排队策略。
- 训练房未创建时不占列表/容量；创建后进入大厅服务器列表（可直接加入同一训练房）。
- 未改地图 #139 与渲染/模型/音频资产。

## 4. 测试与验证

新增/更新测试：

- `client/src/ui/onboarding-model.test.ts`：存储持久化/损坏回退、三步文案按当前键位生成、状态机移动/视角→开火→占点完成、死亡/结束不推进、Debug 信号提取。
- `client/src/ui/OnboardingCard.test.tsx`：卡片按步骤推进/自动完成、跳过、隐藏、切换键位实时更新、重看 `resetKey` 重置。
- `client/src/ui/hud-model-disclosure.test.ts`：目标背对仍显示方向/距离、进度文本/下一步动作、圈内提示、显式切换目标、死亡重生建议。
- `client/src/ui/BattleHud.test.tsx`：模式/Bot 说明、目标进度/下一步/切换高亮、重生提示。
- `client/src/ui/App.test.tsx`：大厅训练场入口调用 `joinRoom('training')`；首次进房任务卡、跳过持久化、菜单/设置/大厅重看入口。
- `client/src/ui/ServersPanel.test.tsx`：Bot 计数可选展示（旧服务端无字段不渲染）。
- `server/internal/game/training_room_test.go`：官方 `conquest-256` 池按需创建 `training` 房、握手 `mapId=training-400m`、3 个练习 Bot、不抢占快速加入、列表可见、可禁用返回 `RoomNotFound`。
- `server/internal/api/servers_test.go`：`bots` 字段透传。
- `client/e2e/onboarding.spec.ts`：真实浏览器首次玩家路径（见下）。

已运行命令/结果（本机，SwiftShader 无独立 GPU）：

```bash
npm run typecheck                              # 通过
npm test -- run                                # 110 files / 632 tests 通过（rebase #154/#169 后，含本票新增）
npm run build                                  # 通过
cd server && go test ./... && go build ./...   # 通过
```

真实浏览器证据（独立 Compose `bb-t162`，`https://localhost:18445`，`conquest-256`/`saltline-2km` 官方栈 + Chromium headless + SwiftShader；未触碰共享栈，未输出 `.env`/`/tmp/opencode/bbplay.conf` 密钥）：

- `client/e2e/onboarding.spec.ts`：**1 passed（3.6m，rebase `#154/#169` 后最终构建复跑）**（Chromium，1280×720）：
  1. 首次玩家登录 → 大厅看到「训练场 / 靶场」入口与说明；
  2. 点击进入训练场：`training` / `training-400m`、自动第一人称、Bot 3（2/队让位），无错位；
  3. 三步任务卡：第 1 步真实 `KeyW` 移动 → 第 2 步真实鼠标左键开火（服务器扣弹）→ 第 3 步跟随目标箭头前往据点并占领 → 自动收起且 `localStorage['battlebit.onboarding.v1'].completed=true`；卡片不遮中心准星、不溢出；
  4. HUD 显示目标方向/距离/进度/下一步、训练场模式说明，可切换推荐目标；
  5. 离开训练场回大厅；快速加入进入正式 `saltline-2km` 房（非 training，30 分钟/500 票，Bot 说明），已完成不再自动弹卡；菜单重看/跳过、大厅重看待生效入口正常；
  6. 页面/控制台错误为 0。
  - 说明：真实鼠标左键开火后 headless Chromium 获得了 Pointer Lock，测试按桌面玩家按 Esc 释放鼠标的等价路径调用 `document.exitPointerLock()` 后再点击顶部菜单按钮。
- 截图（`docs/dev/onboarding-training/`，JPEG 压缩，约 375 KB）：`onboarding-01-lobby-training.jpg`（大厅训练场入口）、`onboarding-02-card-and-objective.jpg`（任务卡+目标导航）、`onboarding-03-step3-capture.jpg`（第 3 步）、`onboarding-04-completed.jpg`（完成态/占点中）、`onboarding-05-official-room.jpg`（正式 2km 房）。
- 回归（同一独立栈最终构建）：
  - `ui-hud.spec.ts`：2 passed（三视口无溢出/重叠/中心遮挡、紧凑折叠；首次复跑发现紧凑档顶部因新增模式/目标指引增高 7px 与右侧 feed 重叠，已在紧凑媒体查询收紧间距/内边距后复跑通过）；
  - `ui-lobby.spec.ts`：2 passed；`feel-a.spec.ts`：2 passed（以上三项为 rebase `#154/#169` 后最终构建复跑：共 6 passed / 2.2m）；
  - 切换同一独立栈 `GAME_ROOM_PRESET=debug-400m`（32 人/75s/600s 回收测试配置）后 `playable.spec.ts`：1 passed（2.4m，最终构建），旧 400m 调试房完整可玩循环与 32 容量/结算无回归。

## 5. 未验证项 / 环境限制

- 本机无独立 GPU（Chromium + SwiftShader），SwiftShader 下渲染/逻辑循环帧率很低（移动速度显著低于真实 60Hz），E2E 中第 3 步前往据点使用 `__netDebug.setVirtualInput` 自动寻路以在合理时间完成，真实键鼠 WASD/开火与目标方向显示已经由真实输入验证；真机 60fps 手感与帧率未验证。
- 真实多人玩家共享训练房的同时进入/满员排队只由单测/服务端测试与逻辑覆盖，未做多浏览器同时训练场交互验收。
- 训练场没有独立靶子/无限弹药/不计票计时模式，沿用征服规则与 Bot AI；Bot 不会主动使用载具/技能（#161 限制）。
- 真实浏览器中 Bot 击杀玩家后的“重生提示”面板尚未在 E2E 中稳定触发（Bot 交火时机不确定），当前由 `BattleHud.test.tsx` 单测与 `MatchHud` 渲染覆盖；完整 5 分钟首次体验与重生/结算路径由 #163 验收票补充。
- 未做真实屏幕阅读器/键盘全导航验收（任务卡按钮为原生 `<button>`，但未自动聚焦，符合不抢焦点要求）。
- 未修改协议/golden、服务端权威武器数值、渲染场景/模型/音频资产或地图 #139；未合并/关闭 #162/#139。
