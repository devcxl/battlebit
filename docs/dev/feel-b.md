# 手感重构 B：可学习后坐、动态准星、第一人称动画与分级打击反馈（#154）

- 关联决策：#143（操作手感、相机与射击反馈方向）、调研 #140 §6.3/§6.6、审计 #141 A4/C4/F2。
- 上游/并行接口：#153 相机与设置中心（`docs/dev/feel-a.md`）、#151 第一人称武器/手部/动画基线（`docs/dev/visual-b.md`）、#158 HUD 安全区（`docs/dev/ui-hud.md`）、#168 音频槽位/事件映射（`docs/dev/sound-events.md`）。
- 范围：本票不改动 `shared/data/weapons.json` 权威数值、服务端命中/弹道/延迟补偿/协议、Bot、渲染场景/模型或音频资产；换弹/切枪/武器/弹药/生命的权威仍来自服务器快照与事件。

## 1. 可学习后坐、散布与动态准星

代码入口：

- `client/src/combat/weapon-feel.ts`：纯逻辑 `WeaponFeelController`（无 Three.js 依赖），组合
  - **开火节奏模拟**：与服务端自动射击语义一致（按住连发、间隔 `1/fireRate`、按时间累计进位）；只驱动本地表现与瞄准后坐输入偏移，不扣减 HUD 弹药、不预测命中。
  - **可学习后坐模式**：固定模板 `RECOIL_PATTERN`（16 发循环：`0, +0.35, -0.55, +0.7, -0.35, +0.55, -0.7, +0.4, -0.25, +0.6, -0.5, +0.3, -0.45, +0.65, -0.55, +0.2`，单位 `× weapon.recoil.yaw`）。
  - 垂直上抬使用武器权威 `recoil.pitch` × 线性递增系数（第 1 发 0.85 → 第 5 发起 1.15，可预测）；ADS 后坐 ×0.82。首发**无水平漂移**且无 bloom（首发精度高）。
  - 瞄准后坐通过合法 `ClientInput.yaw/pitch` 发送（`GameSession` 在 `this.input` 上叠加偏移并按 ±89° 夹紧）；服务器仍用既有 yaw/pitch 做权威命中与延迟补偿。没有修改服务器弹道/命中判定。
  - **停火复位**：停火 0.22s 后后坐偏移按 `1-exp(-12·dt)` 指数归零并清空连发序号；下一段连发重新从同一模式开始。换弹/切枪/切武器重置模式。
  - **动态散布与准星**：基础散布取服务器权威有效武器 `spread.hip/ads`（含附件后的 `resolveServerEffectiveWeapon`），随本地 ADS 混合/移动/冲刺/下蹲/腾空修正，并叠加连发 bloom（每发 `base × 0.28`，上限 `base × 1.6`，停火 0.1s 后按 `5.5/s` 收紧）。首发 bloom 为 0，静止腰射时准星间距与旧公式 `round(11 + spread.hip×500)` 完全一致（ADS 为 `round(5 + spread.ads×500)`，兼容既有 `loadout` E2E 断言）。
  - 散布/准星状态写入 `CombatEffects` 的 `feel` 镜像（`spreadRad/ads/bloom/shotIndex/...`），HUD `buildCrosshair` 优先使用它，`data-gap` 随移动/连发扩散、ADS 收紧；准星中心保持 2px 点与四线，不新增中心遮挡。
  - 视觉镜头后坐 `cameraKickPitch/Yaw` 独立于瞄准后坐，由 `WeaponFeelController` 指数衰减并通过 `FirstPersonCameraRig` 的震动偏移接口最后叠加；减少动态模式下视觉镜头后坐 ×0.25（瞄准后坐保持公平一致）。

### 1.1 关键参数表（`createDefaultWeaponFeelConfig`）

| 分区 | 参数 | 默认值 | 说明 |
| --- | --- | --- | --- |
| recoil | `resetDelaySeconds` | `0.22` | 停火后开始复位延迟 |
| recoil | `recoveryRate` | `12 /s` | 指数复位速率 |
| recoil | `verticalRampStart/End` | `0.85 / 1.15`（5 发） | 垂直上抬可预测递增 |
| recoil | `horizontalScale` | `1.0` | 水平漂移整体倍率 |
| recoil | `adsScale` | `0.82` | 开镜后坐缩放 |
| recoil | `cameraKickScale` / `cameraKickDecay` | `0.35` / `18 /s` | 视觉镜头后坐及衰减 |
| recoil | `reducedMotionScale` | `0.25` | 视觉后坐减少动态缩放 |
| spread | `bloomPerShot` / `maxBloomFactor` | `0.28` / `1.6` | 连发扩散及上限 |
| spread | `bloomDelaySeconds` / `bloomRecoveryRate` | `0.1s` / `5.5 /s` | 停火收紧 |
| spread | `moveSpreadScale` | `1.1`（ADS ×0.45） | 移动扩散 |
| spread | `sprintSpreadScale` / `airborneSpreadScale` | `0.45` / `2.4` | 冲刺/腾空扩散 |
| spread | `crouchSpreadScale` | `0.75` | 下蹲收紧 |
| spread | `crosshairGapScale` | `500` | 与既有准星公式一致 |
| ads | `adsBlendRate` | `18 /s` | 本地 ADS 散布混合 |

开火节奏验收：`simulateBurstShots(weapon, fps, 10s)` 在 30/60/144 FPS 下对 m4a1（11.67）、ak15（10.83）、mp5（13.33）、m200（0.75）均满足 `|shots - fireRate*10| ≤ 1`（单元测试 `client/src/combat/weapon-feel.test.ts`）。

## 2. 第一人称动画与 #151/#153 整合

保持 `WeaponAnimator`/`WeaponLayer` 既有接口与视觉结构（#151），仅做兼容扩展与调参：

- **按武器权威时长/后坐调参**：`weaponAnimationTuning(weapon)` 生成 `WeaponAnimationConfigPatch`：
  - `ads.transitionSeconds = weapon.adsTime`（主相机 `FirstPersonCameraRig` 同步使用 `adsDurationSeconds` → `rate = 4/duration`，与武器层平滑step ADS 过渡对齐，复用 #153 FOV/灵敏度/ADS 灵敏度比）；
  - `reload.duration = weapon.reloadTime`、`switch.duration = weapon.switchTime`；换弹/切枪进度仍由服务器 `hud.reloading/switching` 与快照标志驱动，服务器结束/取消时曲线 18/s 归零；
  - `recoil.pitch/roll/yaw/back/up` 按武器 `recoil.pitch/0.014` 比例（0.55–1.8×）缩放视觉 kick。
  - `WorldRenderer` 在本地武器 id/有效配置变化时调用 `setWeaponId()` 与 `setAnimationConfig(tuning)`。
- **开火 kick 与枪口闪光**：`GameSession` 本地模拟每次射击调用 `CombatEffects.onLocalFire()`（+`fireCount`），`WorldRenderer` 检测计数差逐个 `weaponLayer.notifyFire()`，触发后坐、枪口闪光、手部/武器层曲线。
- **冲刺姿态曲线**（兼容扩展）：`WeaponAnimator` 新增 `sprint { lower, roll, pitch, rate }` 配置与 `sprintBlend` 输出，默认 `lower=0.05m, roll=0.16rad, pitch=0.09rad, rate=9/s`，非 ADS/非换弹时平滑进入，减少动态 ×0.25。
- **bob/sway/ADS/reload/switch** 已实际接入：速度/冲刺/鼠标 delta/服务器换弹切枪状态逐帧传入；鼠标 delta 保持不乘 dt。
- **减少动态**：#153 设置中心 `reducedMotion` 与 `?reducedMotion=1` 经 `WorldRenderer.applyGameSettingsIfChanged` → `WeaponLayer.setReducedMotion`，并同步到 `WeaponFeelController` 与 `CombatFeedbackController`；`WeaponAnimator` 对 bob/sway/recoil/reload/switch/sprint 统一 ×0.25。
- **hit-stop 只影响本地表现**：`WorldRenderer` 把 `WeaponLayer.update` 的动画 dt 乘以 `CombatEffects.getHitStopTimeScale()`（hit-stop 期间 0 冻结武器动画）；`GameSession` 固定 60Hz 输入/预测/网络 tick 与 `CombatEffects.update()` 始终保持真实时间，不阻塞输入、不产生预测/网络错位。

## 3. 分级打击反馈

代码入口：`client/src/combat/feedback.ts`（纯逻辑 `CombatFeedbackController`）、`client/src/combat/effects.ts`（事件接线）、`client/src/render/world-renderer.ts`（相机 shake/合并/调试）、`client/src/ui/BattleHud.tsx` + `hud-model.ts` + `app.css`（HUD 红弧/暗角）。

| 档位 | 事件 | 本地表现 | 音效（现有 53 槽映射） |
| --- | --- | --- | --- |
| 小 | 开火 / 命中 / 爆头标记 | 第一人称后坐 kick、枪口闪光、本地 tracer、HUD 命中 marker（白/橙/红区分） | `weapon_fire_*`、`hit_marker`、`headshot_marker`、`bullet_impact_flesh` |
| 中 | 本地受击 / 击杀确认 / 爆炸远震 | 受击方向红弧（准星外圈 132px，按来源角度旋转）+ 边缘暗角（不遮中心）+ 短震；击杀确认 + 轻震；远爆炸（8–45m）随距离衰减震动 | `damage_taken`、`kill_confirm`、`explosion` |
| 大 | 击杀/爆头击杀 / 本地倒地/阵亡 / 近爆炸（≤8m） | hit-stop 0.06/0.08/0.12/0.12/0.14s（可配置，限制在 0.04–0.15s）+ 轻/强震屏 | 现有 `kill_confirm`、`player_downed`、`player_death`、`explosion` |

- **重叠取最长截止**：hit-stop 与闪屏都使用 `max(remaining, newDuration)`；受击方向红弧取最新方向并重置 1.3s；震动包络取最大包络。
- **闪白 ≤3 次/秒**：`CombatFeedbackController` 维持 1s 滑动窗口，超过 3 次直接丢弃闪屏（不延长），HUD 仅显示 `damageFlash`/暗角。
- **不遮挡视野/准星**：HUD 新增元素全部 `pointer-events: none`；红弧/暗角位于中心外圈与屏幕边缘，中心准星保持原样。
- **设置与减少动态**：#153 设置中心新增“命中停顿强度 0–100%”（`hitStopScale`，持久化于 `battlebit.game.settings.v1`，默认 1，0 关闭）；`shakeIntensity=0` 经 `FirstPersonCameraRig` 完全关闭屏幕震动（含 feedback shake 与武器镜头 kick），`reducedMotion` 将外部震动/hit-stop ×0.25（并作用于武器动画/冲刺姿态/FOV/落地镜头）。HUD 布局保持 #158 安全区与中心 140×140 无遮挡。
- **调试/验收 API**（`window.__worldDebug`）：`getWeaponFeelDebug()`、`setWeaponFeelConfig(patch)`、`getCombatFeedbackDebug()`、`triggerCombatFeedback(kind, opts)`、`applyCombatFeedbackConfig(patch)`；`GameSession.getWeaponFeelDebug()`/`setWeaponFeelConfig()`；`GameSessionDebug.weaponFeel` 与 `CombatEffectsState` 扩展字段（`feel/damageDirection/hitStopRemaining/timeScale/shake`）。
- 相机叠加：`WorldRenderer` 每帧合并 外部调试 shake (`setCameraShakeOffset`) + 反馈震动 + 武器视觉后坐，再经 `FirstPersonCameraRig.setShakeOffset` 在平滑跟随之后最后叠加；#153 原有接口与 `clearCameraShake()` 保持兼容。

## 4. TTK 表（验收/设计基线）

生成命令：`node client/scripts/ttk-report.mjs > docs/dev/feel-b-ttk.md`（按服务器 `FalloffMultiplier` 分段线性与四舍五入、无护甲 HP 100，0/20/50/100/150/300m 距离带，47 把正式武器全表见 `docs/dev/feel-b-ttk.md`）。

设计选择（对照 BattleBit fast tactical 带，标注为设计参数而非原版数值）：

| 类别 | 50m 身体 TTK 断言带 | 说明 |
| --- | --- | --- |
| ar / carbine / pdw / smg / lsg / lmg | 0.15–0.65s | CQB 快节奏（m4a1 约 0.257s @50m，150m 0.343s，300m 0.514s） |
| dmr | 0.20–1.50s | 2 发 100HP 但射速慢（0.21–0.23s @50m），中远距离衰减小 |
| sniper | 0.30–1.50s | 2 发 100HP / 低射速，远距离伤害提升 |
| pistol | 0.15–0.75s | 随伤害 3–5 发，mp443 最慢约 0.714s |

单元测试 `client/src/combat/ttk.test.ts` 断言：与服务器衰减/取整一致、47 武器 × 距离带全部有限、各类别 50m 落在设计带内、爆头 TTK ≤ 身体 TTK、中距离衰减后 TTK 不更短、支持备用目标 HP 参数。

## 5. 测试与验证结果

新增/更新单元测试：

- `client/src/combat/weapon-feel.test.ts`：30/60/144 FPS 10s 弹数 = `fireRate*10 ±1`、开火/换弹/切枪阻断、首发水平漂移 0 且垂直递增、模式确定性、停火复位与下段连发复现、减少动态只减弱视觉后坐、动态散布/bloom/ADS/移动/腾空/准星间距、配置合并、`weaponAnimationTuning` 与冲刺姿态曲线。
- `client/src/combat/feedback.test.ts`：小/中/大分级、hit-stop 0.04–0.15 clamp、重叠取最长截止、scale 0 关闭与减少动态 ×0.25、闪屏 ≤3 次/秒与最长截止、受击方向角/过期、近/远爆炸分级、震屏衰减确定性、`CombatEffects` 事件接线与复活清理。
- `client/src/combat/ttk.test.ts`：TTK 表生成/衰减公式/设计带断言。
- `client/src/net/game-client-feel.test.ts`：真实 GameSession 固定 tick 下按住开火自动射速 + 合法 recoil 输入偏移 + 不扣服务器弹药；ADS 收窄散布；hit-stop 不阻塞输入/网络 tick；设置（reduce motion/hitStopScale）传播。
- `client/src/ui/hud-feel.test.tsx`：动态准星使用 feel 散布、静止基线与旧公式一致、受击红弧/暗角渲染、过期隐藏。
- `client/src/input/settings.test.ts` / `client/src/ui/GameSettingsPanel.test.tsx`：`hitStopScale` 默认/持久化/ clamp/设置面板滑块。

已运行命令与结果：

- `cd client && npm run typecheck`：通过
- `cd client && npm test -- run`：105 files / 589 tests 通过
- `cd client && npm run build`：通过
- `cd server && go test ./... && go build ./...`：通过（服务端未改动，含协议 golden）
- 真实浏览器（Chromium + SwiftShader，本地栈 `https://localhost`，将本分支 `client/dist` 拷入共享栈 `battlebit-caddy-1:/srv`，未 down 共享栈、未读取/输出密钥）：
  - `client/e2e/feel-b.spec.ts`：1 passed
    - 设置中心真实操作 `settings-hit-stop-scale` 0.5 持久化并恢复 1；
    - 进局后真实鼠标按住左键：`getWeaponFeelDebug().totalShots > 1`、`shotIndex > 0`、`aimOffsetPitch > 0`、`spreadRad > 0.012`，停火后 `shotIndex` 复位 0；
    - 真实鼠标右键 ADS：`adsBlend > 0.9`、散布收窄、HUD 准星 `data-gap` 变小；
    - 受击方向红弧/暗角（`hud-damage-arc` `data-angle=90`）、击杀爆头 hit-stop（`timeScale=0` 后恢复 1）、近爆炸大 hit-stop + 非零 shake；
    - 真实点按 R 换弹：服务器 `reloading=true` 期间 `reloadBlend > 0.05`（服务器结束归零）；真实点按 Q 切枪：武器 numericId 变化且动画 `switchCount` 增加。
  - 回归：`client/e2e/feel-a.spec.ts` 2 passed、`client/e2e/ui-hud.spec.ts` 2 passed（设置/相机/震屏接口、快速点按、HUD 安全区无回归）。

截图证据（`docs/dev/feel-b/`，Chromium + SwiftShader JPEG 72 质量）：

| 文件 | 状态 |
| --- | --- |
| `fire-hip.jpg` | 腰射连发：第一人称后坐 kick、枪口/准星扩散状态（HUD 显示） |
| `ads.jpg` | 右键 ADS：武器居中下方/不遮中心、HUD 准星收紧 |
| `damage-direction.jpg` | 中档受击：右方红弧（`hud-damage-arc`）+ 边缘暗角 + 命中/受击状态 |
| `reload.jpg` | 服务器换弹状态驱动的武器下沉/侧翻曲线 |
| `switch.jpg` | 切枪 lower/raise 曲线（真实 Q 以 `switchCount` 断言；静态截图用 `triggerWeaponSwitch(1.2)` 拉长曲线捕捉，不改变服务器状态） |

## 6. 未验证项 / 限制

- 本机无独立 GPU，Chromium 为 SwiftShader 软件渲染（第一人称帧率远低于真机），动画/后坐/ADS 的实际帧率手感与高刷新率体验需在真机复测（#155/#159）。
- 浏览器 E2E 的受击/击杀/近爆炸反馈通过 `__worldDebug.triggerCombatFeedback` 与 debug 开关触发；真实多人交火下服务器 `CombatDamage/PlayerDied/RPGExploded` 事件驱动路径由 `feedback.test.ts` 单测覆盖，未做双客户端实机对射录制。
- 盲射/命中音效与反馈的主观听感/打击感需真人试听；本票只验证事件触发与槽位映射兼容，未新增或改动 53 槽音频资产。
- 低帧（SwiftShader）下逻辑 tick 墙钟慢于真实时间，E2E 的停火复位/换弹恢复用了较长超时；真机 60fps 下应即时复位。
- 后坐输入偏移在服务器高延迟下可能与服务器拒绝的开火（换弹/切枪瞬间）短暂多模拟 1 发视觉表现；服务器仍拒绝并权威裁决，未修改协议或预测逻辑。
- 未修改 `shared/data/weapons.json`、服务端（协议/命中/延迟补偿/Bot）、渲染场景/模型、音频资产或地图 #139；未合并/关闭 #154/#139。
