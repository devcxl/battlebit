# 客户端架构与模块边界（#171 工程重构收口）

- 关联：决议 #148（渐进模块化路线）、审计 #141、已完成方向 #153（手感/设置）、#157（大厅/单一加入）、#158（HUD/设计系统）、#162（引导）、#164/#165（拆包/运行时性能）。
- 本票只做渐进模块化收口：抽取模块边界、统一 Session/Command API、集中持久化 key、文档化 10Hz 订阅规则与清理死样式；**不改变协议、预测、VAT 渲染内核语义、服务端、地图数据、模型/音频资产与既有玩家行为**。

## 1. 模块边界与目录

```mermaid
graph TD
  App["ui/App.tsx（组合根）"]
  Auth["ui/use-auth-controller.ts\n账号/登录/设置弹窗状态"]
  Session["session/use-session-lifecycle.ts\n唯一 GameSession 持有者"]
  Cmd["session/session-commands.ts\nSessionCommands 公共接口"]
  WorldHook["session/use-world-renderer.ts\n世界包加载/渲染器生命周期"]
  WorldUI["state/use-world-ui.ts\n世界状态细粒度选择器"]
  Store["state/world-store.ts\n10Hz 发布层"]
  Settings["state/use-game-settings.ts\n游戏设置订阅"]
  Lobby["ui/LobbyPanel.tsx\n登录/开始游戏/配装入口"]
  Room["ui/RoomView.tsx\n对局视图/游戏菜单"]
  Hud["ui/BattleHud.tsx + hud-model/\nMatch/Medical/Squad/Chat/Marker\nVoice/Beacon/Vehicle/Engineer\nPlaceables/Special/Recon"]
  Onboard["ui/OnboardingCard.tsx +\nonboarding-model.ts"]
  SettingsUI["ui/SettingsModal.tsx +\nGameSettingsPanel/AudioControls/VoicePanel/StatsPanel"]
  Debug["ui/WorldDebugPanel.tsx +\nNetPanel/DebugOverlayControls"]
  Core["net/game-client.ts（协议/预测/输入）\nrender/*（WorldRenderer/VAT/场景）\nprotocol/*、models/*、audio/*、voice/*、combat/*"]

  App --> Auth
  App --> Session
  App --> WorldHook
  App --> WorldUI
  App --> Settings
  App --> Lobby
  App --> Room
  App --> SettingsUI
  App --> Debug
  Session --> Cmd
  Room --> Cmd
  Lobby --> Cmd
  Session --> Core
  WorldHook --> Core
  WorldHook --> Store
  WorldUI --> Store
  Hud --> Core
  Debug --> Core
  Settings --> Core
```

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 组合根 | `client/src/ui/App.tsx` | 持有 `WorldStore`/`CommandBus`/`WorldRenderer`，组合大厅、对局、设置、引导、调试；只做编排与全局快捷键（F3/Esc）/减少动态 DOM 同步。 |
| 会话/命令 | `client/src/session/session-commands.ts`、`use-session-lifecycle.ts` | 唯一创建/连接/断开 `GameSession`、语音桥接、排队/断线同步与 10Hz 调试快照；对 UI 暴露统一 `SessionCommands`。 |
| 世界加载 | `client/src/session/use-world-renderer.ts` | 按 `renderMapId` 加载紧凑地图/模型包、创建/销毁 `WorldRenderer`、重挂载后重新 attach 会话与第一人称。 |
| 账号/设置弹窗 | `client/src/ui/use-auth-controller.ts`、`SettingsModal.tsx`、`GameSettingsPanel.tsx` | 登录/注册/OAuth 回调/绑定/密码/战绩入口与设置标签页状态；游戏设置 FOV/灵敏度/按键/减少动态。 |
| 大厅 | `client/src/ui/LobbyPanel.tsx`、`ServersPanel.tsx`、`LoadoutPanel.tsx` | 登录/注册、开始游戏（快速加入/训练场/服务器列表）、对局前配装、API/世界状态摘要。 |
| 对局视图/HUD | `client/src/ui/RoomView.tsx`、`BattleHud.tsx`、`hud-model.ts`、各场景 HUD、`OnboardingCard.tsx`、`MatchSettlement.tsx`、`KeyHelp.tsx` | 对局内顶栏/菜单/配装、核心常驻 HUD、渐进披露场景面板、新手任务卡、结算。HUD 数据来自 10Hz 节流的 `GameSessionDebug`，模型构建为纯函数。 |
| 调试 | `client/src/ui/WorldDebugPanel.tsx`、`NetPanel.tsx`、`DebugOverlayControls.tsx` | 仅 `?debug=1` 或 F3 显式路径可见；渲染统计/地图切换/调试图层/画质/基准/模型预览、联机调试数据。 |
| 通用状态 | `client/src/state/*` | `WorldStore` 10Hz 发布、`useWorldStoreSelector`、`useWorldUiSnapshot`、`CommandBus`、`useGameSettings`、`storage.ts` key 注册表。 |
| 保留内核 | `client/src/net/*`、`render/*`、`protocol/*`、`models/*`、`audio/*`、`voice/*`、`combat/*` | 协议编码/解码、预测和解、固定步长、输入控制、Three.js/VAT 渲染、音频/语音等既有语义未改。 |

约定：

- 只有 `useSessionLifecycle` 创建 `new GameSession(...)`；`RoomView`/`LobbyPanel`/HUD 不直接持有 `GameSession`，只接收 `SessionCommands` 或派生只读 `debug` 快照。
- 渲染/世界层只通过 `CommandBus` 接收 UI 离散命令（`camera.setPreset`、`camera.setFirstPerson`、`debug.toggle*`、`quality.set`、`benchmark.run`）；UI 不直接触碰 Three.js 对象。
- 纯逻辑模型（`hud-model.ts`、`social-model.ts`、`squad-model.ts`、`onboarding-model.ts`）保持可单测，不依赖 React 或 Three.js 实例。

## 2. Session/Command 公共接口

定义在 `client/src/session/session-commands.ts`：

```ts
export interface SessionCommands {
  // 生命周期/UI 开关
  join(roomId: string): Promise<void>;   // ''=快速加入，'training'=训练场，其余=服务器房间 id
  leave(): void;                         // 离开房间并回大厅/恢复预选地图
  cancelQueue(): void;                   // 排队取消（等价 leave）
  setInputBlocked(blocked: boolean): void;
  disconnect(): void;
  // 对局内玩家指令
  sendLoadout(loadout: PlayerLoadout): boolean;
  requestRespawn(spawnId: string): boolean;
  sendSquadRequest(action: number, squadId?: string): boolean;
  sendBeaconRequest(action: number): boolean;
  sendMedicalRequest(action: number, targetId?: number): boolean;
  sendChat(channel: number, text: string): boolean;
  placeMarker(markerType: number, scope: number): boolean;
  deleteMarker(markerId: number): boolean;
  // 载具/工兵/放置物/特殊/侦察
  requestVehicleEnter / requestVehicleExit / requestSeat / requestCycleSeat /
  triggerVehicleHorn / requestRepairVehicle / selectRPGVariant / ...
}
```

- `createSessionCommands(session, { join, leave })` 是适配器：有活动会话时转发到 `GameSession`，无会话（大厅/排队）时对局指令安全降级为 `false`/no-op，生命周期动作 `join/leave` 始终有效。
- `useSessionLifecycle` 负责：先清理旧会话再连接（防重入）、排队/远程断线状态同步、语音桥接 setup/teardown、加入后第一人称与地图切换、离开恢复 `?map` 预选地图与 overview 机位、卸载时断开唯一会话。
- 当前唯一调用路径：
  - 大厅“快速加入/训练场/服务器列表” → `LobbyPanel` → `commands.join(roomId)`；取消排队 → `commands.cancelQueue()`。
  - 对局顶栏/游戏菜单/HUD/场景面板 → `RoomView` → `commands.*`；离开房间 → `commands.leave()`。
  - 设置弹窗/游戏菜单打开冻结输入：`App` 的 effect 统一调用 `commands.setInputBlocked(settingsOpen || gameMenuOpen)`，沿用 #157/#153 的 `setInputBlocked` 语义，不新增暂停机制。
- 设置/面板动作仍由 `useAuthController` 统一持有并按标签页分发（`openSettings(tab)`、`closeSettings()`、`setSettingsTab`）；设置项本身由 `GameSettingsStore` 写入持久化存储。

## 3. 10Hz 订阅与渲染边界

### 3.1 数据流

```mermaid
sequenceDiagram
  participant Loop as Render/逻辑循环（60Hz/帧）
  participant GC as GameSession
  participant WS as WorldStore
  participant UI as React（App/HUD/Debug）
  participant Cmd as SessionCommands/CommandBus

  Loop->>WS: update(latest)（高频，不通知 React）
  WS-->>UI: 100ms 尾沿发布 published（默认 10Hz）
  UI->>UI: useWorldUiSnapshot 细粒度选择器
  GC-->>GC: 每逻辑步更新权威/预测/事件/反馈
  UI->>GC: useThrottledSessionDebug 每 100ms 采样 getDebug()
  UI->>UI: 深比较去重（数据不变保留旧引用；后台标签暂停；恢复立即补采）
  UI->>Cmd: 离散事件（点击/技能/配装/设置）
  Cmd->>GC: GameSession 请求/连接生命周期
  Cmd->>Loop: CommandBus 渲染器命令（离散）
```

### 3.2 规则

- **世界状态**：`WorldStore.update()` 只写 `latest`，100ms 尾沿发布一次；`useWorldStoreSelector` 只在选中切片按 `Object.is` 变化时触发组件重渲染。
  - 大厅/全局摘要：`useWorldUiSnapshot(store, debugVisible)` 在调试面板关闭时只订阅 `status`/`error` 字符串与 `qualityNotice`，不订阅 10Hz `stats`/破坏汇总；调试面板开启后才订阅完整 `WorldUiState`。
  - 不要新增直接对 `WorldStore.getLatest()` 做 React 状态同步的组件；需要新切片请添加 `useWorldStoreSelector` 并保持选择器返回原始值/稳定引用。
- **会话调试/HUD**：`useThrottledSessionDebug` 以 `HUD_UPDATE_INTERVAL_MS`（100ms）采样 `GameSession.getDebug()`，深比较去重；`document.visibilityState === 'hidden'` 时暂停采样，恢复可见立即补采；对 `damageFlash` 保留 400ms 展示窗口避免低帧调度漏采。HUD/新手/NetPanel/MatchSettlement 只消费该 10Hz 快照，不订阅每帧数据。
- **React 层禁止每帧整树刷新**：渲染层（`WorldRenderer.publishState`）内部按 10Hz 构造 UI 状态；HUD 模型构建为纯函数（`buildHudModel`/`buildHudDisclosure`）；React 组件不注册每帧 `requestAnimationFrame` 更新。
- **调试显式路径**：调试面板/联机调试/世界渲染统计默认不渲染或 `hidden`，仅 `?debug=1`（或 `?debug=true`）或非输入框聚焦时按 F3 切换显示；世界调试面板还用 `DebugOverlayControls` 控制调试图层。`__worldDebug`/`__netDebug` 仅作为既有 E2E/调试诊断窗口对象保留，不暴露额外 UI 调试入口。

## 4. 持久化 key 与读取入口

`client/src/state/storage.ts` 是唯一 key 注册表，各模块继续导出原常量名以兼容既有调用/测试；所有 key 字符串保持不变（已有本地数据兼容）：

| 逻辑项 | key | 读取/写入入口 |
| --- | --- | --- |
| 登录提示 | `battlebit.auth.hasSession` | `client/src/auth/api.ts`（`AUTH_SESSION_HINT_KEY`） |
| 游戏/输入设置 | `battlebit.game.settings.v1` | `input/settings.ts` `GameSettingsStore`；React 通过 `state/use-game-settings.ts` `useGameSettings()` 订阅 |
| 音频混音 | `battlebit.audio.settings.v1` | `audio/settings.ts` `AudioSettingsStore` / `AudioControls` |
| 语音设置/PTT | `battlebit.voice.settings.v1` | `voice/settings.ts`；PTT 与游戏键位同步由 `GameSettingsStore` 处理 |
| 画质偏好 | `battlebit.quality` | `render/quality.ts`（URL `?quality=` 优先） |
| 配装 | `battlebit.loadout.v1` | `classes/loadout.ts` `loadLoadout/saveLoadout` |
| 新手引导状态 | `battlebit.onboarding.v1` | `ui/onboarding-model.ts` |
| 标记快捷键 | `bb_marker_shortcut` | `ui/social-model.ts` |

- `getBrowserStorage()` 对禁用存储/隐私模式/SSR 安全返回 `null`；各 store 在损坏 JSON/不可写时回退默认值。
- 不再在新组件中直接拼 localStorage key；新增持久化数据请先在 `storage.ts` 注册。

## 5. 样式与可访问性边界

- `client/src/ui/app.css` 顶部 `:root` tokens（#158）为唯一设计变量来源：背景/面板/边框/文本/强调/敌我/警告/成功/危险、`--bb-space-*`、`--bb-font-*`、`--bb-radius-*`、`--bb-z-*`、`--bb-panel*`。组件优先复用 tokens 与 `.btn` / `.tab` / `.hud-panel` / `.hud-collapse-btn` / `.keycap` / `.preset` 等约定类。
- HUD 容器使用固定安全区变量（`--hud-gutter`/`--hud-top-offset`/`--hud-side-w`/`--hud-right-w`）与既有权重分层（HUD 20 / 场景 22 / 结算 30 / debug 35 / NetPanel 36 / 顶栏 45 / 按键帮助 46 / 游戏菜单 80 / 设置弹窗 110）。
- 本票清理了已无引用的死样式 `.battle-hud .hud-debug-meta` 与 `.net-actions`；未重命名/搬迁既有组件类，避免与验收分支冲突。

## 6. 测试与验证

新增/补充单测：

- `client/src/session/session-commands.test.ts`：生命周期动作路由、无会话降级、对局指令转发参数与返回值。
- `client/src/state/storage.test.ts`：key 字符串兼容、模块常量一致、无重复 key、存储不可用回退。
- `client/src/state/use-world-ui.test.tsx`：调试隐藏时 10Hz 画面更新不触发大厅重渲染、调试开启才订阅完整快照、错误摘要 key。
- `client/src/ui/App.test.tsx`：通过统一 `SessionCommands` 冻结/解冻输入（设置弹窗/Esc/游戏菜单）；既有单一加入/排队取消/离开/新手引导/训练场入口用例保持通过。
- 既有 `use-throttled-debug.test.ts`、`world-store.test.tsx`、`input/settings.test.ts` 等 10Hz/选择器/设置存储测试保持通过。

已运行命令（本机，本分支）：

```bash
npm run typecheck                              # 通过
npm test -- run                                # 120 files / 670 tests passed
npm run build                                  # 通过（含 bake:models + data:build + tsc + vite build + precompress）
npm run perf:budget                            # 5/5 PASS（体积/懒加载预算不变）
npm run perf:render:check                      # ok=true；12 组报告 draw max 81/400，tris max 252,786/600,000；SwiftShader 硬件阈值按环境跳过
cd server && go test ./... && go build ./...   # 全部通过（协议 golden/服务端未改）
```

真实浏览器回归（独立 Compose 项目 `bb-t171`，Chromium + SwiftShader，`https://localhost:18453`，未触碰共享栈/未输出密钥）：

- `client/e2e/ui-lobby.spec.ts` + `ui-hud.spec.ts`：**4 passed（2.9m）**（大厅 IA/设置弹窗/F3 显式调试/单一加入/队列/菜单配装/离开恢复地图/HUD 三视口安全区与真实点击）。
- `client/e2e/feel-a.spec.ts`：**2 passed（1.6m）**（设置持久化/改键冲突/减少动态/震屏与快速点按 R/Q）。
- `client/e2e/onboarding.spec.ts`：**1 passed（3.8m）**。补充了测试稳定性处理：SwiftShader 下 Bot 可能击杀固定路线测试玩家，测试自动寻路在阵亡时点击出生点重生后继续；业务代码未改。
- `client/e2e/audio.spec.ts`（本地 preview `http://127.0.0.1:4191`，`--timeout=120000`）：**6 passed（3.4m）**。
- `client/e2e/feel-b.spec.ts`：单独运行 **1 passed（1.1m）**；与 onboarding/feel-a 同批并发运行时曾在 `hud-damage-vignette` 5s 等待处失败（SwiftShader 低帧下 10Hz 瞬态采样窗口偶发错过，重跑通过；未改动该路径逻辑）。

## 7. 遗留项与未验证项

- 未修改协议/golden、服务端权威逻辑/配置、渲染场景/模型/VAT/地图数据、音频资产或既有功能行为；未合并/关闭 #171/#139。
- 本机无独立 GPU，WebGL 走 Chromium + SwiftShader 软件渲染：真机帧率、后处理 p95≤2ms、真实扬声器/麦克风、Pointer Lock 真实 Esc 行为与高刷手感仍由真机/#159/#166/#172 验收确认。
- 本票未运行依赖不同房间配置的其余 E2E（`playable`/`loadout`/`servers`/`medical`/`squad`/`vehicles` 等）；`ui-lobby`/`ui-hud`/`feel-a`/`feel-b`/`onboarding`/`audio` 为本次真实浏览器回归范围。
- `feel-b` 在 SwiftShader 并发负载下的瞬态反馈采样偶发超时已如实记录，重跑通过；真机低帧/高帧下如需更稳健可继续增大 `HUD_TRANSIENT_HOLD_MS` 或由 HUD 侧直接订阅反馈事件（超出本票范围）。
- `onboarding.spec.ts` 的阵亡重生处理是测试侧稳定性修复，未改引导状态机或训练场 Bot 行为；若后续 #163 验收重写该用例可保留或合并。
