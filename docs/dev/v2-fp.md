# V2 FP：高细节第一人称 M4 + 战术手套与 ADS/换弹/开火动画重做（#213）

- 地图：#195；任务票：#213（`feat/v2-fp`，基线 `main` @ `5d52905`）
- 范围：第一人称武器/手与武器动画（`client/src/render/first-person*.ts`、`weapon-animation.ts`、`v2-fp-check.mjs`、对应单测与文档）；`world-renderer.ts` 仅加 3 行 `?fpAsset=glb` 资产选择开关；**未改** UI 组件/CSS、场景/地图、角色、音频、服务端规则/协议。
- 结论：第一人称长枪默认由 492 tris 的低模 GLB 切换为自建程序化高细节 M4 风格步枪 + 战术手套/前臂/分指（**9,502 tris / 28,506 verts / 20 个合并 mesh**，PBR 程序化贴图、红点瞄具、枪口焰、抛壳、换弹/拉机柄/枪栓动画），旧 JSON 程序化枪与 CC0 GLB 仍保留为回退/对照路径；截图中已明显区别于方块玩具枪。

## 1. 实现

### 1.1 程序化高细节武器 + 手（`client/src/render/first-person-rifle-v2.ts`）

- **多部件倒角/平滑几何**（按材质合并为 20 个 draw call，独立动画组 `magazine` / `charging` / `bolt` / `leftHand` / `rightHand`）：
  - 上/下机匣、弹匣井、弹匣释放钮、销钉、空仓挂机、快慢机、扳机与护圈、抛壳窗与打开的防尘盖、抛壳挺、辅助推机柄；
  - 护木（圆角 + 两侧散热孔、侧/底战术导轨）、枪管/枪管螺母、导气箍、消焰器开槽、折叠前照门与后照门、背带环、右侧战术手电（含镜片）；
  - 红点瞄具：镜筒外壳 + 黑色内壁 + 前后镜片（透明高光）、两端圆环、顶部/两侧护耳、红点发光球 + 加色发光片；
  - 手枪握把（指槽）、缓冲管 + 可调枪托 + 托腮板 + 橡胶托底 + 调节杆、T 形拉机柄、钢色枪机；
  - 右手握持手枪握把（手掌、指节护甲、4 指分段包裹 + 扳机指、拇指、袖口、前臂）；左手托护木（手掌/指节护垫、4 指环绕护木底部到右侧、拇指、袖口、前臂）；手套/袖口/织物袖套分材质。
- **PBR 程序化贴图**（`client/src/render/first-person-textures.ts`）：运行时 2D Canvas 确定性生成（无外部资源/网络请求，jsdom 下自动降级为纯 PBR 参数）：阳极氧化金属（细划痕 + roughness/normal）、聚合物颗粒、手套/袖口织物编织、迷彩袖套、橡胶；每套含 color / roughnessMap / normalMap，避免“灰黑板”；`MeshStandardMaterial`（metal metalness 0.82、polymer 0.05、glove/sleeve 低金属高粗糙 + 法线细节）。
- **光照协调**：`WeaponLayer` 在首次挂载 V2 时懒构建 PMREM 程序化天空环境（与 `WORLD_LIGHTING` 天顶/地平线/地面色一致）+ 定向主光/半球光/冷色轮廓光；`render()` 渲染前应用，失败自动退回方向光/半球光；金属/镜片有环境反射层次。
- **三角形预算**：`getAnimationDebug().gltf` 实测 `triangleCount=9502`（4k–10k 目标内）、`meshCount=20`、`vertexCount=28506`、`assetKind='v2'`。

### 1.2 构图与动画

- **hip**：`hipPosition [0.17, -0.095, -0.46]`，`hipRotation [0.03, 0.12, -0.055]`；右下自然占位、枪口朝前左、准星中心（屏幕中心）完全无遮挡，双手/前臂/枪托进入画面；不是巨大近景，不穿墙（沿用独立武器层 + `clearDepth` + near 0.01）。
- **ADS**：`adsPosition [0, -0.108, -0.285]`，`adsRotation 0`；把红点光学轴（局部 `(0,0.108,-0.074)`）精确放到屏幕中心（单测误差 < 0.02 NDC），镜筒圆环围住中心但不遮挡视野；沿用 `fovScale 0.7`。
- **idle 呼吸**：`WeaponLayer` 在启用状态下叠加极小的呼吸旋转（约 0.002–0.004 rad，ADS 下减弱 60%，减少动态按 `reducedMotionScale` 衰减，`enabled=false` 归零），不改变 `WeaponAnimator` 单测零位断言。
- **移动 bob / 鼠标 sway / 冲刺姿态 / ADS 过渡 / 切枪 / 后坐**：沿用并保留服务器权威状态驱动（`reloading/switching/aiming`），仅本地表现。
  - 换弹曲线调整：`reload { dip 0.06, back 0.01, roll 0.55, pitch 0.12 }`，避免长枪/前臂在换弹时贴近相机穿帮；V2 骨架同步驱动弹匣下移前倾、左手跟随、拉机柄在 84–96% 行程后拉复位。
  - 开火：后坐 kick + 双面十字加色枪口焰（Canvas 星芒贴图）+ 枪机后退复位 + 相机空间黄铜抛壳（4 发对象池，重力/自旋/寿命）。
  - 切枪：lower/raise 曲线保留（截图中可见下沉）。
  - 减少动态/关闭动画：沿用 `effectiveScale` 与 `enabled=false` 零位逻辑；新增动画均受控于同一开关。
- **回退与兼容**：
  - 默认 `rifleAssetMode='v2'`（仅 `enableGltf=true` 时按需懒加载，与 #199 一致；`?fpGltf=0` 仍完全退回旧 JSON 程序化武器/方块手，`?fpAsset=glb` 使用旧 CC0 `rifle_hands.glb` 492 tris 路径）。
  - V2 构建异常时自动回退旧 GLB，GLB 失败再回退 JSON 模型；`gltfSource` 测试钩子仍走旧 GLB 准备逻辑；`getAnimationDebug().gltf` 仅新增 `assetKind` 字段，旧字段/接口语义保持。
  - 旧单测（`first-person.test.ts`、`first-person-gltf.test.ts`）未改动且全部通过。

## 2. 验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **123 files / 701 tests passed**（新增 `first-person-rifle-v2.test.ts` 5 项：三角面 4k–10k/材质角色/动画组、换弹弹匣+拉机柄+枪机动画、V2 默认挂载与 ADS 红点居中/hip 右下、开火抛壳与服务器 reload 状态驱动、`rifleAssetMode='glb'` 兼容） |
| `npm run build` | 通过（3 地图 + 模型烘焙 + tsc + vite + precompress） |
| `npm run perf:budget` | 5/5 PASS：dist **15.00 MiB ≤ 15 MiB**（15725339 / 15728640 B，rebase 含 #218 音频后余量较紧）、entry **475.4 KiB gzip**、entry+map/model **946.4 KiB gzip**、largest non-voice JS **806.8 KiB ≤ 1 MiB**、无原始大 JSON |
| `npm run perf:render:check` | `ok=true reports=12 maxDraw=81/<400 maxTris=252786/<600000 hardwareVerified=0 softwareSkipped=12`（默认基准仓库数据，通过） |
| `node client/scripts/v2-fp-check.mjs --base http://127.0.0.1:4193 --out-dir docs/dev/v2-fp --prefix after --mode v2` | 7 张截图，`errors=[]`；`assetKind=v2, triangleCount=9502, meshCount=20`，ADS `adsBlend=1`，开火 `muzzleFlash>0`，换弹/切枪进度曲线工作 |
| 同脚本 `--prefix before --mode before`（`?fpGltf=0`） | 7 张截图，`errors=[]`；`assetKind=none`（旧 JSON 程序化方块枪基线） |
| 同脚本 `--prefix legacy --mode legacy`（`?fpAsset=glb`） | 7 张截图，`errors=[]`；`assetKind=glb, triangleCount=492`（旧 CC0 GLB 对照） |
| 同脚本 `--prefix medium-after --mode v2 --quality medium` | 7 张截图，`errors=[]`；high/medium 一致 |

- 截图环境：独立 `vite preview`（端口 4193，构建后 `dist`），`/usr/bin/chromium` headless + ANGLE/SwiftShader，1280×720 JPEG q84，`?map=golden-frontline&quality=high|medium`（`golden-frontline` 即 golden 预设地图；未触碰任何共享栈、`.env` 或 `/tmp/opencode/bbplay.conf`，截图进程已关闭）。无后端故仅以 preview 驱动 `__worldDebug.setFirstPerson/setLocalPose/setWeaponId`；未启动 Compose 栈、未改共享栈。
- 由于 SwiftShader 仅数 fps 且动画器 `dt` 上限 0.1s/帧，脚本以实际动画状态（`waitAnim`：`switchBlend/adsBlend/reloadProgress`）等待而非墙钟时间，开火截图临时放慢 `recoil.recovery/muzzleFlashSeconds` 后恢复默认。

### 截图清单（`docs/dev/v2-fp/`，共 31 张 JPEG + 4 份 check JSON）

| 组 | 文件 | 内容 |
| --- | --- | --- |
| V2 after（high） | `after-hip.jpg`、`after-ads.jpg`、`after-fire.jpg`、`after-ads-fire.jpg`、`after-reload.jpg`、`after-switch.jpg`、`after-closeup.jpg` + `after-check.json` | 高细节 M4 + 手套 hip/ADS/开火(枪口焰+抛壳)/ADS 开火/换弹/切枪/近景 |
| 基线 before（high，`?fpGltf=0`） | `before-*.jpg` + `before-check.json` | 同地图同机位旧 JSON 方块枪基线对照 |
| 旧 GLB legacy（high，`?fpAsset=glb`） | `legacy-*.jpg` + `legacy-check.json` | 旧 492 tris CC0 GLB 对照（回退能力仍可用） |
| V2 medium | `medium-after-*.jpg` + `medium-after-check.json` | medium 档 hip/ADS/开火/换弹/切枪/近景 |

- 观感对照：`legacy-hip.jpg` 仍为灰蓝板状步枪 + 土黄方块手；`after-hip.jpg` 可见上下机匣/护木散热孔/长导轨/红点镜筒/缓冲管枪托/弹匣井/握持分指手套/迷彩袖套与袖口；`after-ads.jpg` 圆环瞄具居中、红点对准屏幕中心且准星区通透；`after-fire.jpg` 枪口焰与黄铜抛壳；`after-reload.jpg` 枪身倾转、左手下落至弹匣井、拉机柄动作；`after-switch.jpg` 切枪下沉。

## 3. 未验证项 / 限制

- 无真机 GPU：截图为 headless Chromium + SwiftShader 软件渲染，帧率不代表真机；新增 20 个武器层 draw call（旧 GLB 为 4），仍远低于预算（基准 `maxDraw=81/<400`）；V2 首次挂载同步构建约 9.5k tris + 4 套 128px Canvas 贴图，耗时未在真机单独测量。
- 未执行依赖完整后端的 E2E（`feel-b`/`golden-gameplay`/`playable` 需独立 Compose 栈与密钥文件）；本票只改第一人称渲染/动画且未触碰协议/服务端，CI 不跑这些 E2E；单测与构建覆盖旧接口/回退/动画状态。
- 仅 M4 风格长枪替换为 V2 几何；手枪仍走旧 JSON 程序化模型/方块手（原有约定）；其他长枪（ak74/狙击等）也复用该 M4 风格 V2 外观（与 #199 长枪共用 GLB 的行为一致），未按枪种分别建模。
- 换弹截图中弹匣下落位于画面下缘附近，主要可见手部/枪身倾转与拉机柄动作；弹匣几何动画在单测中断言（`magazine.position.y < -0.05`）。
- 程序化贴图为 128px 轻量纹理（保体积与首屏），近景细节不及高分辨率美术贴图；环境反射为程序化天空 PMREM，非场景 HDRI 纹理本身（颜色/方向与 `WORLD_LIGHTING` 对齐）。
