# UI 重构 A：单一加入流程、场景态切换与大厅信息架构（#157）

## 范围与行为

- **单一加入流程**：`App` 持有唯一 `GameSession`，大厅“快速加入”与服务器列表“加入/排队”都走 `joinRoom(roomId)`。
  - 不再使用 `GatewayClient` 裸连接；`ServersPanel` 只负责列表与回调，快速加入只有一个入口（`net-connect`），删除 `join-auto` 重复入口与占位元数据。
  - 加入前先清理旧会话；连接中禁用按钮并用 ref 防重入，保证生产 `GAME_MAX_SESSIONS_PER_ACCOUNT=1` 下不会出现两个并发连接。
  - 满员房间排队：`GameSession` 在 `HandshakeAck(queued=true)` 时保持 `connecting` 并记录 `queued/queuePosition`，等待 `EventRoomAssigned` 后再加载房间地图碰撞并完成握手；排队可在“开始游戏”卡片取消。
  - 加入成功自动切换第一人称并退出鸟瞰/轨道相机；保留 #160 的“按握手 mapId 重新挂载渲染包/碰撞并重新 attach 会话”逻辑（地图切换重挂载后由 `wantFirstPersonRef` 再应用第一人称）。
  - 离开房间/断线/退出登录都会断开唯一会话、释放语音桥接、回大厅并恢复 `?map` 初始预选地图与 overview 机位。
- **场景态**：
  - 大厅：仅渲染大厅工作台（开始游戏优先 + 配装）；不渲染任何战斗 HUD。
  - 对局内：隐藏左侧大厅工作台；`world-debug` 渲染统计默认不渲染，仅 `?debug=1` 或 F3 显式开启；`NetPanel` 诊断数据默认 `hidden`，F3 才显示；顶部提供“菜单 (Esc) / 设置 / 隐藏 HUD / 释放鼠标提示”。
  - 局内菜单包含配装（`LoadoutPanel`，改动即发送 `sendLoadout`）、设置入口与离开房间。
- **大厅信息架构**：
  - 首屏顺序：登录/注册（未登录）→ 开始游戏（快速加入 + 服务器列表 + 加入/排队）→ 配装（对局前）。
  - 账号/绑定/密码/战绩/音频/语音/游戏设置插槽收纳进 `SettingsModal` 标签页；设置弹窗在关闭时保持组件挂载但隐藏（保证语音 PTT、音频引擎、战绩等在局内持续可用）。
  - 清理开发者/过时文案：移除“联机玩法将在后续里程碑接入”、`T8/T12/T15/T28`、`占位实体` 等；`loadout.isCaptain` 显示为“房间队长”，小队 HUD 使用“小队队长”。
- **交互/焦点**：
  - 设置/菜单打开时调用 `GameSession.setInputBlocked(true)` 清空真实键鼠状态并屏蔽键盘/鼠标输入；虚拟输入（测试/自动试玩）不受影响。
  - 鼠标按下仅在非交互区触发开火/ADS，避免点击 HUD/聊天按钮误触；弹窗内 Tab 焦点循环，Esc 优先关闭设置弹窗，其次开关游戏菜单；指针锁定时顶部显示“按 Esc 释放鼠标”。
  - 标记 HUD 在弹窗/输入控件上不触发快捷键与中键标记。

## 与 #153 / #158 的接口约定

- **#153（手感 A / 设置与输入链路）**：
  - `SettingsModal` 的 `settings-tab-game` / `settings-game` 已保留 FOV、鼠标灵敏度、按键绑定、减少动态四类输入插槽，后续直接替换为受控设置并接入 `GameSession` 输入/相机参数。
  - 输入屏蔽接口：`GameSession.setInputBlocked(blocked)`；菜单/弹窗状态由 `App` 的 `settingsOpen`、`gameMenuOpen` 驱动；聊天输入框聚焦仍由 `GameSession` 的目标元素过滤处理。后续键位/FOV 接入请复用 `setInputBlocked` 而不是新增第二套暂停机制。
  - 相机：加入成功统一调用 `renderer.setFirstPerson(true)`；离开调用 `setFirstPerson(false)` + `camera.setPreset('overview')`。后续手感参数不要改变这两个场景态开关时机。
- **#158（HUD 渐进披露 / 响应式 / 设计系统）**：
  - 对局内 HUD 由 `RoomView` 承载：`BattleHud`（核心/社交）与 `.room-extra-hud`（载具/工兵/放置物/特殊/侦察场景化面板）分离；顶部条 `.game-topbar` 与菜单/设置弹窗 z-index 分层（HUD 20/22，debug 35/36，topbar 45，游戏菜单 80，设置弹窗 110）。
  - 测试锚点保留：`battle-hud`、`hud-toggle`、`loadout-class-label`、`game-menu-button`、`net-disconnect`、`join-joined`、`pointer-lock-hint`。
  - #158 可继续将 `.room-extra-hud` 子面板改为按状态渐进披露，并统一 `.battle-hud` 与 `.game-topbar` 在 1024×600/1280×720/1920×1080 的避让。

## 测试与验证

已运行：

- `npm run typecheck`
- `npm test -- run`（88 files / 483 tests）
- `npm run build`
- `cd server && go test ./... && go build ./...`
- 新增/更新单测：`App.test.tsx`、`ServersPanel.test.tsx`、`NetPanel.test.tsx`、`game-client-map-sync.test.ts`（排队握手 → RoomAssigned → 地图完成）
- 真实浏览器（本地 Compose 重建 caddy 最新构建，Chromium + SwiftShader，`https://localhost`，`GAME_MAX_SESSIONS_PER_ACCOUNT=4` 本地栈）：
  - `client/e2e/ui-lobby.spec.ts` 2 passed（大厅开始优先/设置弹窗/Esc/debug 默认隐藏/F3；快速加入双击只建一条连接、自动第一人称、隐藏工作台、局内菜单配装发送到服务器、离开回大厅并恢复 `?map=training-400m`、服务器列表加入同流程）
  - `auth.spec.ts` 2 passed（单独运行）
  - `oauth.spec.ts` 2 passed（单独运行，含绑定回调自动打开账号设置）
  - `audio.spec.ts` 2 passed（`E2E_AUDIO_URL=http://127.0.0.1:4273` 避开被其他 worktree 占用的 4173）
  - `voice.spec.ts` 4 passed + 2 passed 单独运行（`playwright.voice.config.ts` 超时 45s→90s：SwiftShader 下两标签页语音链路接近 45s 上限）

未验证 / 环境限制：

- 全量 `loadout.spec.ts` 在本机 SwiftShader + 2km 地图下超过 180s 测试上限（大量逐项 UI 断言导致超时，未观察到应用报错；内存核对局内菜单配装已由 `ui-lobby.spec.ts` 覆盖）。建议在有硬件 GPU 或更宽松超时的环境跑一次完整 loadout E2E。
- `servers.spec.ts`（256 人排队填充需要建立 256 条 headless WS）与 `playable.spec.ts`（期望 training-400m 调试房配置）依赖不同本地房间配置，本次未跑；本地栈为 `conquest-256` / `saltline-2km`。
- 未做真实多玩家、真实 GPU 帧率、真实扬声器/麦克风主观验收。
- 本地栈 `GAME_MAX_SESSIONS_PER_ACCOUNT=4`，生产单会话约束由代码（单会话持有 + 重入保护 + 先断开再连接）与单测/浏览器双击断言覆盖，未在生产 `=1` 配置下重启共享栈验证。
