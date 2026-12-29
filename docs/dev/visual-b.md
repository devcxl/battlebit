# 视觉重构 B — 程序化模型细节、第一人称手部/武器 ADS 与动画基线（#151）

- 关联决策：#142（BattleBit 低模战术精修）、#150（场景/光照/后处理，本票沿用其 `lighting.ts`）、#139 地图
- 关联后续：#152（视觉验收）、#153/#154（手感/反馈参数）
- 代码入口：
  - 模型生成：`server/internal/modelgen/{geometry.go,detail.go,generate.go,inventory.go}`（`project-model-gen/1.3`）
  - 烘焙/校验：`client/scripts/bake-models.ts`、`client/src/models/{vat-baker.ts,types.ts,validate.ts,runtime.ts,report.ts}`
  - 渲染：`client/src/render/vat-material.ts`、`client/src/render/first-person.ts`、`client/src/render/first-person-hands.ts`、`client/src/render/weapon-animation.ts`、`client/src/render/world-renderer.ts`、`client/src/net/game-client.ts`、`client/src/combat/effects.ts`
  - 视觉检查脚本：`client/scripts/visual-b-check.mjs`；证据：`docs/dev/visual-b/`

## 1. 程序化模型管线（`project-model-gen/1.3`）

仍使用自有确定性生成器 → `battlebit.raw-unpack/v1` 内存文档 → `modelimport` 导入/改形/减面（`collapse`）→ manifest（`source.kind=project_generated`）→ schema/SHA-256 校验。未引入外部/未授权资源，raw 文档不落盘。`manifest.changes[]` 继续记录 `generate_raw / import_raw / rename_node / rename_bone / rename_material / simplify_materials / replace_textures / adjust_proportions / decimate / remove_animation / remove_attachment`；`simplify_materials` 仍真实丢弃未用槽位（`orig_unused_mat`）并留痕。

### 1.1 材质分区与队伍标识（不再整身队伍色覆盖）

- 生成器保留独立材质槽（改形阶段不再 merge 成单槽）：
  - 角色/载具：`primary / detail / accent / team`（4 槽）；武器：`primary / detail / accent`（3 槽）。
  - `team` 槽是**队伍标识**：角色臂章（双上臂）、头盔环带、胸/肩贴片、背部标识板；载具侧面识别条与前后徽标。
- 烘焙时把每个顶点的材质颜色写入 `baked.colors[]`（RGBA）：RGB = 对应分区基础色，A = 队伍色遮罩（`team` 槽为 1，其余为 0）。
  - `Models` 兼容：旧 synthetic fixture 仍为单材质、无 `colors` 字段，走旧的 `uBaseColor × instanceColor` 行为。
  - VAT 着色器通过 `USE_PART_COLOR` 分支使用顶点分区色；仅 A=1 的标识顶点乘 `instanceColor` 队伍色，身体/装备/载具主体保持自身配色。
  - 第一人称武器材质使用 Three `vertexColors=true`（`color` 属性），展示机匣/金属/弹匣与瞄具的材质区分。
- 烘焙产物：几何坐标/法线/UV 量化到 4 位小数、颜色 3 位小数；JSON 数值数组紧凑序列化，避免精度尾数导致包体膨胀。

### 1.2 细节升级

| 类型 | 细节 | 三角形范围（最终改形后） |
| --- | --- | --- |
| 5 兵种角色 | 收腰躯干、独立头盔/帽檐/兜帽、护目镜/焊接面罩/耳机/十字标记、肩垫、背心/弹匣包/医疗包/工具包/弹药包/侦察斗篷+天线、膝垫、靴子、队伍标识 | 374–413（合计 1,947；旧 86/个） |
| 47 武器 | 分类比例与 id 哈希微调；收窄机匣、握把、扳机护圈、枪托+托底板、弹匣（盒/鼓）、弹匣/枪管/枪口/消音器、导气箍/护木、导轨、机械准星、瞄具（反射框+镜片 / 瞄准镜筒+镜片+底座）、两脚架、前握把、侧附件；木制/战术配色分区 | 140–222（合计 8,468；旧 4,549） |
| 3 载具 | 倾斜车体/装甲板、炮塔+25mm 炮管+炮口制退器、舱盖/观察窗/挡风玻璃、8 轮 APC / 6 轮卡车（轮胎+轮毂，随轮关节旋转）、车灯/保险杠/格栅/后视镜/货斗/篷布肋条、直升机座舱/尾梁/主旋翼 4 叶+尾桨/滑橇/侧 M134 吊舱/天线、队伍识别条/徽标 | 397 / 650 / 695（合计 1,742；旧 276） |

### 1.3 体积、VRAM 与 256 实体预算

| 指标 | #151 后 | 旧 T36 基线 |
| --- | --- | --- |
| 生产模型几何（55 个） | 23,759 顶点 / 12,157 三角形 | 10,577 顶点 / 5,255 三角形 |
| 全部 58 模型（含 synthetic） | 23,791 顶点 / 12,181 三角形 | — |
| `shared/models/baked/models.baked.json` | **1,991,844 B（1.90 MiB）；gzip 141,260 B** | 3,273,324 B（3.12 MiB）；gzip 133,407 B |
| 生产模型 JSON + manifest | 7,189,951 B（约 6.86 MiB，含完整精度 JSON） | 2,949,771 B |
| `shared/models/` 总计 | 9,222,534 B（约 8.80 MiB） | 6,262,147 B |
| VRAM 估算（几何含颜色 + VAT + 实例缓冲） | 4,519,404 B（约 4.31 MiB）：几何 2,048,940 + VAT 201,792 + 实例 2,268,672 | 3,204,596 B（约 3.06 MiB） |
| 256 压力实体（240 角色 + 16 载具 + 240 第三人称武器） | **55 draw calls / 146,098 三角形**（角色 93,456 + 载具 9,405 + 武器 43,237） | 55 draw calls / 45,332 三角形 |
| 叠加 training-400m 世界（高画质截图时） | 69 draw calls / 202,602 三角形 | 71 / 101,836 |
| 预算 | draw calls <400 ✅、可见三角形 <600k ✅ | — |

- 实体批次层数/实例容量/每实例属性未变，仍走单批 `InstancedMesh` + VAT；draw calls 不随材质分区增加。
- 烘焙产物原始 JSON 反而比旧版小 ~39%（量化 + 紧凑数组抵消了几何增加）；`model-assets.test.ts` 增加 baked 体积 <3MB、实体 <400k、VRAM <16MiB 门禁。

## 2. 第一人称手部/武器与 ADS

- **手部/手臂**：`first-person-hands.ts` 程序化生成低模手套（双手/手指/拇指，10 盒 120 tris）与袖口/前臂（4 盒 48 tris，合计 168 tris）；按武器包围盒自动贴合握把与护木，手枪切换为双手握持；随武器网格一起运动并接收同一武器层光照。
- **材质/光照**：武器层沿用 #150 `WORLD_LIGHTING`（方向光 0.9×、半球光 0.95×，主光方向取 `sunOffset` 归一化），手部 `MeshStandardMaterial` 同场受光；不修改主世界光照。
- **FOV**：`FIRST_PERSON_HORIZONTAL_FOV_DEG = 90` 为基线（16:9 下垂直 FOV 58.72°），由 `verticalFovForHorizontal / horizontalFovForVertical` 做水平↔垂直换算；第一人称启用/窗口尺寸变化时主相机同步该基线。ADS 使用 `fovScale=0.7`（16:9 水平约 67.4°）。
- **hip / ADS 位置**：hip `(0.235, -0.20, -0.44)`，微转 `(0.02, 0.09, -0.02)`；ADS 水平居中 `x=0`，`z=-0.34`，`y = -bounds.maxY - 0.008`（按模型自动贴到画面中心下方，中心区域无遮挡）。`first-person.test.ts` 用投影断言 ADS 所有武器顶点 NDC y < -0.02（不覆盖屏幕中心），hip 位于右下。
- 武器缺失仍回退 `buildFallbackWeaponGeometry()` 占位枪模（手部/动画仍可用），`getModelInfo()` 语义不变；`isWeaponLayerIsolated()` 保持独立场景 + `near=0.01` + `clearDepth`。

## 3. 程序化动画接口与默认曲线

> 本票只提供**可配置/可关闭的本地表现基线与接口**。后坐/散布/相机震动/hit-stop 等具体手感参数仍由 #153/#154 决定；相机位置/预测/开火原点/协议均未改动。

### 3.1 接口

- `WeaponAnimator`（`client/src/render/weapon-animation.ts`，纯逻辑无 Three 依赖）：
  - `setConfig(patch)` / `setReducedMotion(bool)` / `setAiming(bool, immediate)` / `snapAiming(bool)`
  - `triggerFire(strength = 1)`、`notifyWeaponChanged(durationSeconds?)`、`debugTriggerReload(durationSeconds?)`、`reset()`
  - `update(input: WeaponAnimationInput): WeaponAnimationPose`、`getPose()`、`getDebug()`
  - `WeaponAnimationInput = { dt, speed?, sprinting?, lookDeltaYaw?, lookDeltaPitch?, reloading?, reloadDuration?, switching?, switchDuration?, reducedMotion? }`
  - `WeaponAnimationPose = { fovScale, adsBlend, position{x,y,z}, rotation{x,y,z}, bobPhase, bobAmount, recoil{back,up,pitch,roll,yaw}, sway{yaw,pitch}, reloadProgress, reloadBlend, switchProgress, switchBlend, muzzleFlash, effectiveScale }`
- `WeaponLayer` 集成：`setAiming(aiming, {immediate?})`、`update(dt, input)` / `updateAnimation`、`notifyFire(strength)`、`notifyWeaponChanged(duration?)`、`setAnimationConfig(patch)`、`setReducedMotion(bool)`、`resetAnimation()`、`getAnimationDebug()`；`debugTriggerReload(duration?)` 仅供视觉检查。
- **服务器权威同步**：`GameSession.getLocalWeaponAnimationState()` 从 `CombatHudState`/快照 `AuthorityFlags.Reloading/Switching` 读取 `reloading/switching` 与武器 `reloadTime/switchTime`，并附带本地开火计数 `CombatEffects.getFireCount()`；`WorldRenderer` 每帧读取并传给 `WeaponLayer.update()`，检测到本地开火计数增加时调用 `notifyFire()`，武器 id 变化时 `setWeaponId()` 触发切枪曲线。动画完全不回写协议/服务器状态。
- **调试/验收 API**：`window.__worldDebug.getWeaponAnimation()`、`triggerWeaponFire(strength?)`、`triggerWeaponReload(duration?)`、`triggerWeaponSwitch(duration?)`、`setWeaponAnimationConfig(patch)`、`setReducedMotion(bool)`、`resetWeaponAnimation()`。
- **低动态/减少动态**：默认读取 `prefers-reduced-motion: reduce`；支持 URL `?reducedMotion=1` 与调试/设置 API `setReducedMotion(bool)`；`reducedMotion` 将 bob/sway/recoil/reload/switch/ADS 过渡曲线按 `reducedMotionScale=0.25` 衰减（ADS 目标/命中判定不变）。`enabled=false` 可完全关闭程序化位移/后坐/枪口火光并让 ADS 立即贴合。设置中心集成留给后续票。

### 3.2 默认参数（可整体/分区覆盖）

| 分区 | 默认值（`createDefaultWeaponAnimationConfig()`） |
| --- | --- |
| ADS | `transitionSeconds=0.18`（smoothstep）、`fovScale=0.7` |
| bob | `frequency=7.5`、`lateral=0.005m`、`vertical=0.0035m`、`roll=0.012rad`、`maxSpeed=5.2m/s`、`sprintScale=1.35`；ADS 下 ×0.35 |
| sway | `maxYaw=0.05rad`、`maxPitch=0.04rad`、`maxRate=4.5rad/s`、`smoothing=14/s`、`positionX=0.12`、`positionY=0.10`、`rotation=1`；鼠标 delta 不乘 dt；ADS 下 ×0.45 |
| recoil kick | `back=0.014m`、`up=0.008m`、`pitch=0.022rad`、`roll=0.03rad`、`yaw=0.012rad`、`recovery=10/s`（指数衰减）、`maxBack=0.05`、`maxPitch=0.09`；左右交替；`muzzleFlashSeconds=0.055` |
| reload 曲线 | 归一化进度 p：下沉 `sin(πp)·0.12m`、后移 `sin(πp)·0.045m`、俯仰 `sin(πp)·0.22rad`、侧翻 `sin(2πp)·0.45rad`；服务端结束/取消时 18/s 权重归零 |
| switch 曲线 | 归一化进度 p：`sin(πp)` 包络；下沉 `0.20m`、后移 `0.04m`、侧翻 `0.35rad`；默认时长回退 `0.35s` |
| 低动态 | `reducedMotionScale=0.25` |

后续 #153/#154 接入方式：按武器/状态调用 `weaponLayer.setAnimationConfig({ recoil: { ... }, ... })` 覆盖参数；用 `notifyFire(strength)` 的 `strength` 传递按武器校准的开火强度；相机震动、准星扩散、hit-stop 由它们自己的模块处理（本票不改相机姿态与开火原点）。

## 4. 视觉检查（同机位同曝光 before/after）

脚本：`node client/scripts/visual-b-check.mjs --base <preview> --out-dir docs/dev/visual-b --prefix before|after`；使用 headless Chromium + SwiftShader、`?map=training-400m&quality=high`、960×540 JPEG（80 质量），隐藏 DOM 面板。状态快照：`visual-b-check-before.json` / `visual-b-check-after.json`（均 `errors=[]`）。

| 机位/状态 | 改造前 | 改造后 | 检查项与结论 |
| --- | --- | --- | --- |
| M4A1 hip | `before-fp-hip-m4a1.jpg`（99 tri 灰色块、无手部） | `after-fp-hip-m4a1.jpg`（178 tri、分区材质、瞄具/枪管/护木/弹匣，双手+袖口） | 武器/手部清晰；水平 FOV 90°；状态 `m4a1 354 verts/178 tris`，hands 168 tris |
| M4A1 ADS | `before-fp-ads-m4a1.jpg`（灰色枪身占画面中心） | `after-fp-ads-m4a1.jpg`（瞄具位于中心下方，中心留空；FOV×0.7） | 投影断言全部武器顶点 NDC y < -0.02；ADS 水平 FOV ≈67.4° |
| M200 / Desert Eagle hip | `before-fp-hip-m200.jpg` / `before-fp-hip-desert_eagle.jpg` | `after-fp-hip-m200.jpg` / `after-fp-hip-desert_eagle.jpg` | 狙击枪长枪管/脚架/镜筒；手枪双手握持与握把比例 |
| 开火 kick + 枪口火光 | 旧版无第一人称动画 | `after-fp-fire-m4a1.jpg` | 枪口闪光网格 + 局部后坐位移/俯仰（SwiftShader 帧间隔大，截图时将 decay/flash 临时调慢以捕捉静帧，默认值由单测覆盖） |
| 换弹曲线 | 旧版无 | `after-fp-reload-m4a1.jpg` | 服务端换弹状态驱动下沉/侧翻曲线（进度 40–62% 截图） |
| 切枪曲线 | 旧版无 | `after-fp-switch-m4a1.jpg` | lower/raise 包络（`switchBlend≥0.75` 截图） |
| 256 实体角色近景 | `before-character-closeup.jpg`（整身红/蓝方块人） | `after-character-closeup.jpg`（分区配色/头盔装备/臂章-头盔带-胸背队伍标识） | 5 兵种可辨；避免整身队伍色；240 角色 5 批 |
| 256 实体载具近景 | `before-vehicle-closeup.jpg`（整身红/蓝方块车） | `after-vehicle-closeup.jpg`（APC/卡车/直升机轮廓、轮/旋翼/舱/炮塔、侧面识别条与徽标） | 3 载具可辨；轮/旋翼动画关节保留 |
| 256 压力统计（脚本运行时） | 45,332 tris / 55 draws（实体） | 146,098 tris / 55 draws（实体）；训练图总计 202,602 tris / 69 draws | draw <400 ✅ tri <600k ✅；无 pageerror/console error |

### 4.1 256 实体压力基准（含破坏/废墟，SwiftShader）

`docs/dev/visual-b/visual-b-render-benchmark.json`（`client/scripts/render-benchmark.mjs`，256 实体 + 80 破坏部件/坍塌 + 碎块池，1200ms/300ms，center 机位）：

| 地图 | 画质 | draw calls max | 可见三角形 max | 后处理 p95 (ms) | draw/tri 预算 |
| --- | --- | ---: | ---: | ---: | --- |
| saltline-2km | high / medium / low | 74 | 246,642 | 539 / 721 / — | ✅ / ✅（后处理软件下超 2ms） |
| training-400m | high / medium / low | 70 | 203,118 | 190 / 17 / — | ✅ / ✅（low 达标；中高后处理软件下超 2ms） |

- 与 #150 基线（2km center 145,876 tris / 74 draws；400m center 101,872 / 70）相比：实体细节升级后增加约 10 万三角形，draw calls 不增（55 实体批次不变），仍远低于 400 / 600k 预算；low 档后处理关闭达标。
- 6 组运行 `withinBudget` 除 SwiftShader 后处理外均满足；页面错误 0、无模型 fallback。

环境限制：本机无独立 GPU，上述画面与统计来自 headless Chromium SwiftShader；帧率/后处理 p95（软件下仍 >2ms）不代表真机目标，需 #152 在真实 GPU 上复测。

## 5. 验证命令与结果

```bash
cd server && go test ./... && go build ./...
cd server && go run ./cmd/model-gen -dir ../shared/models -check
cd server && go run ./cmd/model-import verify -dir ../shared/models
npm run bake:models:check
npm run typecheck && npm test -- run && npm run build
bash scripts/security-check.sh
```

本次结果：Go 全量测试/构建通过（含 protocol golden、modelgen/modelimport/loadtest）；model-gen 111 文件一致；model-import verify 通过；bake check 通过；client typecheck 通过、89 个测试文件 / 496 tests 通过、build 通过；安全静态检查通过。协议、服务端 Bot、音频资产、地图/碰撞烘焙源均未改动。

## 6. 未验证项 / 后续

- **真实 GPU 帧率与后处理 ≤2ms**：本机仅 SwiftShader，需在 RTX 3060 / GTX 1050 / 核显复测（#152 验收已归档 SwiftShader 结果，真机 GPU 未验证，见 `docs/dev/visual-acceptance.md`）。
- **真实联机对局中的第一人称动作**：服务器 `Reloading/Switching` 状态接线与本地开火计数已由 `GameSession.getLocalWeaponAnimationState()` + 单测覆盖；#152 已在独立 Compose 栈真实浏览器（SwiftShader）走通快速加入后的 hip/ADS/真实开火/换弹/切枪与菜单配装（`docs/dev/visual-acceptance/play-02..07`），真机观感仍待用户签收（未修改协议）。
- **多材质分区仍合并为单批**：分区通过顶点色实现（不增加 draw call）；金属度/粗糙度仍取首材质因子，若后续需要金属高光差异可在 VAT 着色器加分区参数。
- **LOD1 运行时切换**：保持现状（baked 仅 LOD0，模型 JSON 保留 LOD 元数据）。
- **动作手感调参**：bob/sway/recoil/reload/switch 默认曲线为基线；相机震动、准星扩散、hit-stop、武器专属手感参数由 #153/#154 接续。
- **模型 JSON 体积**：`shared/models/` 由 6.0MiB 增至约 8.8MiB（完整精度 JSON 用于改形审计）；客户端产物 baked bundle 反而更小（1.90MiB raw / 141KB gzip）。
