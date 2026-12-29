# 手感重构 A：事件驱动输入、相机/灵敏度/按键设置与载具平滑相机（#153）

关联决策：`#143`（操作手感、相机与射击反馈方向）、调研 `#140 §6.3`、审计 `#141` C3/C4/C5/B6。  
关联后续：`#154`（可学习后坐/动态准星/分级打击反馈，本票提供相机公共偏移与设置接入点）、`#159`（手感验收）。  
本票不改服务端移动物理/协议、Bot、渲染场景/模型/音频资产与地图 `#139`。

## 1. 事件驱动输入链路

- 代码入口：`client/src/input/input-controller.ts`（纯逻辑，与 DOM 解耦）、`client/src/net/game-client.ts`（DOM 事件适配 + 60Hz 逻辑 tick）。
- 命名动作：`client/src/input/settings.ts` 集中定义 `GAME_ACTIONS` 与默认绑定；`GameSession` 不再散落读取原始键名（方向键保留为移动别名；`V` 保留既有 RPG 弹种切换行为，与语音 PTT 默认键共用）。
- 边沿队列与缓冲：
  - `keydown` / `mousedown` 立即写入 `pressedAt` 边沿时间并更新 held 集合；`keyup` / `mouseup` 只移除 held，不清除缓冲。
  - 逻辑 tick 固定 60Hz（`FIXED_DT`），每次推进 `InputController` 的游戏时钟；缓冲窗口 `ACTION_BUFFER_SECONDS = 0.15s`（游戏时间，暂停/菜单冻结时不会流逝）。
  - 离散动作（换弹/切枪/切槽/跳跃/交互/能力/医疗/信标/C4/引爆）在合法时消费一次；快速点按即使 keydown+keyup 落在同一渲染帧之间也会在下一逻辑 tick 产生一次按钮脉冲。
  - 持续动作（移动/冲刺/下蹲/开火/瞄准/载具跳跃）读取 held 状态；快速点按开火/瞄准同样通过缓冲保证至少一 tick。
  - 忽略 `event.repeat` 自动重复；重复按住 R 不会重复触发换弹。
  - 死亡/倒地/重生切换时清空缓冲；倒地/阵亡禁止移动与战斗按钮，仍允许医疗/支援离散请求（沿用既有规则）。
- 合法性（不改变服务器权威）：
  - 换弹在 `reloading/switching` 时继续保留缓冲（窗口内合法即触发）；切枪/切槽在 `switching` 时同理；跳跃在离地时缓冲，落地 0.15s 内自动触发。
  - `interact/gadget/bandage/dragOrRepair/medicKitPlace/giveUp/beacon/detonate/riding switch|slot` 由逻辑 tick 统一转为既有服务器请求（上下车/座位切换、医疗、放置物、信标等）。
  - 服务器权威移动参数未改：`DEFAULT_MOVE_CONFIG`（走 4.5 / 冲刺 7.0 / 跳跃 6.0 / 重力 18.0 等）、`MovementPredictor` 预测/和解逻辑、协议 `ClientInput/buttons` 位定义均保持不变。
- 焦点隔离与指针锁：
  - 复用 `GameSession.setInputBlocked(blocked)`（#157 设置弹窗/游戏菜单）清空全部 held 与缓冲；不新增第二套暂停机制。
  - 聊天/文本输入/可编辑元素（`input` 文本类、`textarea`、`select`、`contentEditable`）聚焦时不接收游戏输入；设置弹窗中的 checkbox/range 不误判为文本输入（弹窗本身已冻结输入）。
  - `pointerlockchange` 丢失（Esc/切窗）与 `window.blur` 立即释放 held 与缓冲并清零移动/按钮，避免粘键；`RoomView` 顶栏提示保持“按 Esc”语义：锁定时“按 Esc 释放鼠标”，丢失后“鼠标已释放 · 点击画面锁定视角（按 Esc 打开菜单）”。
- 客户端表现（仅本地）：
  - 冲刺视野：`SPRINT_FOV_SCALE = 1.05`（减少动态时关闭），指数平滑 rate `8/s`。
  - 落地镜头：落地时按落地垂直速度触发下沉（最大 `0.09m`，rate `9/s` 衰减；减少动态 ×0.25）。

## 2. 第一人称相机与视角默认参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| 水平 FOV | `90°` | 设置可调 `80–110°`；垂直 FOV 按宽高比换算（16:9 下 90° → 58.72°） |
| 俯仰限制 | `±89°` | 与协议 `MAX_PITCH` 一致 |
| 眼高 | `1.62m` | 载具座位 `0.95m` |
| 鼠标灵敏度 | 倍率 `1.0`（范围 `0.2–3`） | 基础 `0.0022 rad/px × 倍率` |
| 开镜灵敏度倍率 | `1.0`（范围 `0.2–2`） | 叠加在 FOV 比例换算之上 |
| ADS FOV 缩放 | `0.7` | 16:9 下水平约 `67.4°`（与 `WeaponAnimator.ads.fovScale` 一致） |
| ADS 灵敏度比例 | `tan(ads_fov/2) / tan(hip_fov/2)` | 16:9 下约 `0.667`；同一轴、同一宽高比 |
| Y 轴反转 | 关 | 设置可调 |
| 减少动态 | 关 | 也可由 `?reducedMotion=1` 或系统 `prefers-reduced-motion` 生效 |
| 震屏强度 | `1.0`（`0–1`） | `0` 完全关闭；减少动态下外部震屏 ×0.25 |
| 输入缓冲窗口 | `0.15s` | 游戏逻辑时间 |
| 相机 FOV 平滑 | `1-exp(-rate·dt)` | 冲刺 `8/s`、ADS `18/s` |
| 载具相机平滑 | `1-exp(-rate·dt)` | rate `18/s`（位置/偏航/俯仰/横滚统一） |

- 鼠标 delta 是位移量，**不乘 dt**；同一鼠标位移在 30/60/144 FPS 下视角变化一致。
- 主相机负责 ADS/冲刺 FOV；武器层使用 hip FOV 基准再应用自身 ADS `fovScale`，避免双重缩放。
- 所有平滑使用 `1 - exp(-rate * dt)`，不使用固定 `lerp(a,b,c)` 系数。
- 硬切并重置平滑（`FirstPersonCameraRig.reset(reason)`）的触发：
  - 启用/退出第一人称、会话 attach/detach（地图重挂载）；
  - 死亡↔重生（`getLocalLifeState()` 状态切换）；
  - 进/出载具（`riding` 变化）、切换座位（`vehicleId:seat` 变化）；
  - 第一人称脚部位移单帧 > `1.5m`（传送/强制位移）。
- 公共相机偏移接口（供 `#154` 写后坐/受击/爆炸震动/镜头上抬曲线，本票不实现具体曲线）：
  - `FirstPersonCameraRig.setShakeOffset({x,y,z,pitch,yaw,roll})` / `clearCameraShake()`
  - `window.__worldDebug.setCameraShakeOffset(offset | null)` / `clearCameraShake()` / `triggerCameraLanding(strength)` / `getCameraFeelDebug()`
  - 偏移在平滑跟随之后最后叠加，并按 `shakeIntensity` 与减少动态缩放；准星遮挡约束由 `#154` 曲线控制。
- 调试/验收：`__worldDebug.getCameraFeelDebug()` 返回 `mode/position/yaw/pitch/roll/horizontalFov/verticalFov/targetHorizontalFov/eyeHeight/eyeOffset/landingDip/sprintBlend/adsBlend/shake/hardCutCount/lastHardCutReason/reducedMotion/shakeIntensity/fovSetting`。

## 3. 载具与特殊状态

- 载具/炮塔/机枪相机统一在 `FirstPersonCameraRig` 中按 `mode:'vehicle'` 指数平滑（位置/偏航角差/俯仰/横滚），进出载具/落座硬切并经既有 `vehicleNotice` / `VehicleHud` 提示（“已进入…/已离开载具/已切换到座位 N”）。
- 炮塔/机枪与第一人称共用鼠标灵敏度、Y 轴反转与 ADS FOV 比例设置。
- 特殊状态输入限制（全部本地表现，不改变服务器权威裁决；`GameSessionDebug.input.restriction` 供 HUD/验收）：
  - 倒地/阵亡：移动与战斗输入清零，允许医疗/支援请求；HUD 底部提示 `hud-input-restriction`，医疗面板保留原有倒地/放弃/被救提示。
  - 抓钩牵引：位置由服务器驱动，本地移动清零并清除冲刺位，仅保留视角；提示“抓钩牵引中：移动由抓钩决定，可调整视角”。
  - 拖拽/被拖拽/救起/防暴盾：分别提示拖拽减速、被拖拽、救起中、盾牌收起武器等状态。

## 4. 设置中心（#157 `SettingsModal` 游戏设置插槽）

- 组件：`client/src/ui/GameSettingsPanel.tsx`（替换 #157 占位插槽）；按键帮助 `KeyHelp.tsx` 改为按当前绑定实时渲染。
- 持久化：`localStorage['battlebit.game.settings.v1']`（`GameSettingsStore`，含数值 clamp 与损坏数据回退默认）；语音 PTT 同步写入 `battlebit.voice.settings.v1` 并通知活动 `VoiceClient`。
- 设置项：
  - 视野 FOV `80–110°`、鼠标灵敏度 `0.2–3`、开镜灵敏度倍率 `0.2–2`、Y 轴反转；
  - 减少动态效果、震屏强度 `0–1`（0 关闭）；
  - 按键重绑定：移动（前进/后退/左/右/跳跃/冲刺/下蹲）、战斗（开火/瞄准/换弹/切枪/主副武器）、战地与支援（交互/兵种装备/绷带/拖拽修复/治疗包/放弃/信标/C4）、语音 PTT（空间/小队，默认 V/B）；
  - 冲突提示（显示已占用动作，可“交换按键”或保留原键）、恢复默认按键、恢复全部默认设置；捕获下一个键盘/鼠标键，Esc 取消；支持鼠标键绑定。
- 兼容性：
  - 复用 #157 `setInputBlocked` 与 Esc/焦点规则，不破坏大厅/弹窗焦点循环；设置面板 z-index/样式沿用 #158 tokens。
  - 减少动态同时作用于：`document.documentElement[data-reduced-motion='true']` CSS（与 `@media (prefers-reduced-motion: reduce)` 并列）、`WeaponLayer.setReducedMotion`（#151 接口）、相机冲刺 FOV/落地/震屏缩放。
  - `?reducedMotion=1` URL 仍可强制减少动态（与设置取或）。

## 5. 测试与验证

新增/更新单测：

- `client/src/input/input-controller.test.ts`：边沿队列/快速点按、repeat 忽略、缓冲消费/过期、跳跃缓冲、倒地/阵亡限制、重绑定、离散动作优先级。
- `client/src/input/settings.test.ts`：默认值、持久化、clamp/损坏回退、冲突拒绝/交换、重置、PTT 同步与订阅。
- `client/src/input/fps-consistency.test.ts`：30/60/144 FPS 同输入移动/视角一致、快速点按按逻辑时间一致、6 tick 延迟 + 周期性丢包下预测和解稳定。
- `client/src/render/camera-feel.test.ts`：FOV 换算、ADS 比例公式、灵敏度/反转/±89°、`1-exp(-rate*dt)` 帧率无关、载具平滑/硬切、落地/减少动态/震屏偏移。
- `client/src/net/game-client-input.test.ts`：真实 DOM 事件接入 GameSession 的快速点按 R、repeat/可编辑目标隔离、`setInputBlocked`/指针锁丢失释放、鼠标灵敏度/ADS 比例/Y 反转、离散请求、倒地/拖拽限制。
- `client/src/ui/GameSettingsPanel.test.tsx`：滑块/复选框持久化、按键捕获/冲突/交换/重置、鼠标键绑定、PTT 同步。

已运行命令与结果：

- `npm run typecheck`：通过
- `npm test -- run`：100 files / 558 tests 通过（已 rebase 最新 main，含 #164；本票新增 6 个测试文件）
- `npm run build`：通过（bake:models + tsc + vite build）
- `cd server && go test ./... && go build ./...`：通过（含协议 golden，服务端未改动）
- 真实浏览器（Chromium + SwiftShader，本地栈 `https://localhost`，将本分支 `client/dist` 拷入共享栈 `battlebit-caddy-1:/srv`，未 down 共享栈、未读取/输出密钥）：
  - `client/e2e/feel-a.spec.ts`：2 passed
    - 设置中心真实点击改 FOV/灵敏度/ADS/Y 反转/减少动态/震屏强度，刷新后仍保留；按键捕获改 R→T、冲突提示与交换、恢复默认按键/全部默认；`html[data-reduced-motion]` 生效。
    - 进局后相机调试 FOV=105、reducedMotion=true、shakeIntensity=0.4、外部 shake 偏移叠加与清空；真实鼠标开火消耗弹药后快速点按 `KeyR` 触发换弹（等结束）再快速点按 `KeyQ` 切换武器（低帧 SwiftShader 下不丢点按）。
  - 回归：`client/e2e/ui-lobby.spec.ts` 2 passed、`client/e2e/ui-hud.spec.ts` 2 passed（真实点击、设置弹窗/Esc、HUD 三视口布局无回归）。

## 6. 未验证项 / 后续

- 本机无独立 GPU（Chromium + SwiftShader），真实硬件下的帧率/操作观感与高刷新率手感需在真机复测（`#159` 验收）。
- 真实浏览器 headless 无法获得 Pointer Lock（`requestPointerLock` 未生效），指针锁丢失释放与提示切换由 `game-client-input.test.ts` 的 `pointerlockchange` 模拟覆盖；需在桌面浏览器真实 Esc/切窗复测（含指针锁定时按 Esc 是否同时触发菜单的行为）。
- 未在真实多客户端对局中实测载具进出/换座/炮塔机枪连续瞄准的相机观感；载具平滑/硬切/进退规则由 `camera-feel.test.ts` 覆盖，真实驾驶体验留待 `#159`。
- 后坐/受击方向弧/爆炸远近震/ hit-stop / 动态准星 / 换弹切枪曲线由 `#154` 实现；本票只提供 `setShakeOffset`/设置接口与 `reducedMotion`/`shakeIntensity` 缩放，未实现具体曲线。
- 未修改协议、服务端物理/Bot、渲染场景/模型/音频资产与地图 `#139`；未合并/关闭 `#153`/`#139`。
