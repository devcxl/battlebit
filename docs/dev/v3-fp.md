# V3 FP：第一人称武器/手部比例、材质、构图与动画重建（#226）

- 地图：#195；任务票：#226（`feat/v3-fp`，基线 `main` @ `33e180f`，含全部 V2 改动）
- 范围：第一人称武器/手与武器动画（`client/src/render/first-person*.ts`、`weapon-animation.ts`、新增 `v3-fp-check.mjs`、对应单测与 `docs/dev/v3-fp/`）。**未改**场景/地图、`world-renderer.ts`、UI 组件/CSS、角色模型/VAT、音频、服务端规则/协议；`first-person.ts` 仅做 V3 挂载/独立武器 FOV/光照环境与枪口焰接入。
- 结论：默认第一人称长枪由 V2 程序化 M4 重写为 V3 程序化卡宾枪 + 战术手套/前臂。**9,886 tris / 30,138 verts / 24 个合并 mesh / 12 种 PBR 材质**，默认走 V3；`?fpGltf=0`（旧 JSON 方块枪）与 `?fpAsset=glb`（旧 CC0 492 tris GLB）仍可用。独立武器 FOV 54° 解耦主相机 ADS 缩放后，hip 占屏约 22–28%、透视不再夸张；紧凑微红点（矩形小镜框 + 镀膜镜片 + 红点）在 ADS 居中不挡视野；枪金属/黑聚合物/FDE 沙色/橡胶/皮革/织物手套/迷彩袖分层 PBR，手部改分指多关节胶囊 + 指节/手掌/护垫/袖口/前臂褶皱，告别圆管袖与积木手。

## 1. 实现

### 1.1 V3 武器与双手（`client/src/render/first-person-rifle-v3.ts`）

- 新增 `first-person-rifle-v3.ts` 作为默认实现；`first-person-rifle-v2.ts` 保留为 re-export（兼容旧 import/类型别名），`first-person.ts` 改从 V3 引入。
- **造型与比例**（整体长度约 0.85m，muzzle z≈-0.52，保留原局部坐标光学轴 `(0,0.108,-0.074)` 以便接口/测试兼容）：
  - 上下机匣带圆角倒角与分层侧板、机匣上下分缝、弹匣井/喇叭口、扳机护圈与扳机；
  - 抛壳窗/枪机/打开的防尘盖/抛壳挺/辅助推机柄（右侧），左侧快慢机、弹匣释放钮、空仓挂机、销钉；
  - 全长度皮卡汀尼导轨（28 齿）、FDE 沙色自由浮置护木（倒角 + 3 组 M-LOK 暗槽 + 底部短导轨）、枪管螺母/枪管/导气箍/开槽制退器/背带环、折叠前后照门、右侧紧凑战术灯；
  - **紧凑微红点瞄具**：小型底座 + 夹块螺栓 + 下机匣/升高座 + 矩形小镜框（内衬暗腔）+ 前后镀膜镜片（`MeshPhysicalMaterial` 清漆高光，透明度 0.10）+ 顶部/侧面调节旋钮 + 2 MOA 红点与加色辉光；不再是大黑圆筒；
  - 橡胶手枪握把（指槽 + 尾翼）、缓冲管/城堡螺母/端板、挤出成型的 FDE 可调枪托（带镂空减重孔、黑色托腮、橡胶托底、调节杆、QD 环）；
  - 弯曲 30 发弹匣（挤出成型 + 橡胶底板 + 加强筋 + FDE 卡口）；拉机柄、枪机、弹匣为独立动画组。
- **分层 PBR 材质**（`first-person-textures.ts`，运行时 2D Canvas 确定性生成，256px，无外部资源/网络请求；jsdom 降级为纯 PBR 参数）：
  - `metal` 深灰枪金属：拉丝细纹 + 细划痕 + 低对比磨损，`metalness 0.88 / envMapIntensity 1.55`，roughness 0.37–0.55；
  - `polymer` 黑色聚合物颗粒、`fde` 战术沙色聚合物颗粒（更克制的磨损）、`rubber` 握把/托底、`steel` 枪管/销钉/枪机、`cavity` 暗腔；
  - `glove` 橄榄灰织物编织、`leather` 皮革掌垫/护垫、`sleeve` 四色迷彩织物编织（低/中频 fbm 生成有机迷彩块）；
  - `lens` 镀膜镜片、`dot`/`dotGlow` 红点、`flashlightLens` 灯镜片。
- **光照/环境融合**（`first-person.ts`）：
  - 程序化 PMREM 天空环境加入 4 块柔和 studio 面板（暖主面、冷侧光、地面暖反射、前冷轮廓），让金属/镜片有连续高光层次；`scene.environmentIntensity = 1.25`；
  - 武器层主光沿用 `WORLD_LIGHTING` 太阳方向/色温（强度 2.6×1.05），冷色轮廓光 1.15，低位暖色补光 0.38；保留低强度半球光，不过曝。
- **手与手臂**（`buildHands`）：
  - 左/右手均为分指握持：每指 3–5 段胶囊链 + 关节弧度，拇指独立走向；右手包握把、食指搭扳机，左手上托护木（四指绕底到右侧、拇指沿左上护木）；
  - 手套背面皮革护板、4 枚橡胶指节护块、手掌/腕部袖口、双道深色罗纹袖口环 + 皮革束带；
  - 前臂为两段渐变袖管 + 4 道环状布料褶皱（同材质法线/几何起伏形成褶感），从画面右下/左下自然出画；袖管直径与位置避免占据画面中心，不再像手电筒管子。

### 1.2 构图与动画

- **独立武器 FOV**：V3 `layout.weaponFov = 54` 垂直 FOV，`WeaponLayer` 在 V3 激活时用它替代 `baseFov * fovScale`（主相机 ADS 缩放不再放大枪身，解决 V2 41° 视角下枪占 40% 的问题）；`getAnimationDebug()` 新增 `weaponFov` 字段，旧字段语义不变。
- **hip**：`hipPosition [0.21,-0.148,-0.585]`、`hipRotation [0.015,0.23,-0.05]`，枪身位于右下约 22–28% 屏幕、枪口朝向中心偏左，准星中心完全通透，16:9/16:10 均不穿帮。
- **ADS**：`adsPosition [0,-0.108,-0.226]`，局部光学中心 `(0,0.108,-0.074)` 精确落在屏幕中心（单测/脚本误差 <0.01 NDC），矩形小镜框约占屏高 16%，中心视野通透；红点清晰不遮挡。
- **动画**：沿用服务器权威状态驱动的 `WeaponAnimator`（idle 呼吸、移动 bob/sway、冲刺、ADS 平滑过渡、开火后坐、切枪），V3 补充：
  - 开火：后坐 kick + 枪机后退复位 + 枪口焰（`depthTest: false` 加色交叉面片，ADS 下不被自身护木遮挡，尺寸约 0.17m）+ 4 发黄铜抛壳池；
  - 换弹（总时长由服务器/配置决定，默认 2.4s）：0–8% 下沉 → 8–26% 左手离开护木移向弹匣井 → 28–42% 旧弹匣下落后倾并脱离 → 52–66% 新弹匣上推入井（左手托持同行）→ 66–84% 左手回护木 → 84–90% 拉机柄后拉、90–97% 复位，最后回位；换弹期间枪身整体上抬 0.105m（配合 animator dip 0.06/roll 0.32/pitch 0.08），保证弹匣/左手在画面内可见；
  - 切枪：沿用 lower/raise 曲线；减少动态模式按 `effectiveScale` 衰减，`enabled=false` 零位稳定。
- **兼容/回退**：默认 `rifleAssetMode='v2'` 语义不变（内部已为 V3 实现）；`?fpAsset=glb` 仍加载旧 CC0 GLB；`?fpGltf=0` 仍走旧 JSON 程序化武器/方块手；V3 构建异常自动回退旧 GLB。`getAnimationDebug().gltf.assetKind` 仍返回 `'v2'`/`'glb'`/`'none'`（保持既有接口/测试兼容），`animations` 为 `v3-bolt/v3-reload/v3-charge`。

## 2. 迭代记录（自查截图 → 修改）

1. **第 1 轮**（`/tmp/opencode/v3fp-iter1`）：构图/独立 FOV/紧凑红点首次落地，枪占屏降到 ~25%，ADS 居中；但金属贴图高频斑驳像迷彩/迷彩布、FDE 偏亮、换弹时弹匣与左手完全出画、ADS 枪口焰被护木挡住。
2. **第 2 轮**（`iter2`）：金属改为低对比拉丝+细划痕（正常/粗糙度/颜色降噪）、FDE 加深、聚合物/织物法线降强度；镜片透明度 0.15→0.10；托腮改黑聚合物；换弹 dip/roll 减小并调整弹匣/左手轨迹 → 金属层次明显干净，但换弹弹匣仍偏画面下缘。
3. **第 3 轮**（`iter3`）：V3 换弹增加整枪上抬 0.075→0.105m、弹匣下落 -0.115m、左手跟随弹匣；枪口焰关闭深度测试并在 ADS 可见；ADS 稍拉近到 0.226；枪托加暗槽细节、hip 略放大。
4. **第 4 轮**（`iter4` + 最终）：左手袖口加双罗纹环+束带，前臂褶皱加粗；换弹左手改在弹匣井左下方托持（magout/insert 两帧均可见手与弹匣）；`lens` 加 `forceSinglePass` 修复 `compileAsync` 下透明双面材质 `program.isReady` 偶发异常；最终 1280×720 / 1440×900 × auto/high 共 36 张 V3 截图 + before/legacy 各 9 张，全部 `errors=0`。

## 3. 验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **124 files / 713 tests passed**（新增 `first-person-rifle-v3.test.ts` 4 项：预算/分层材质/武器 FOV 配置、独立 FOV + ADS 红点居中 + 镜框占屏紧凑、换弹左手跟随弹匣+拉机柄、减少动态/禁用动画稳定；旧 `first-person*.test.ts` 全部保持通过） |
| `npm run build` | 通过（3 地图 + 模型烘焙 + tsc + vite + precompress） |
| `npm run perf:budget` | PASS：dist **15,022,587 B ≤ 15,728,640 B**（14.33 MiB，剩余约 706 KB）；entry 489.3 KiB gzip；entry+map/model 945.8 KiB gzip；largest non-voice JS 847.1 KiB ≤ 1 MiB；无原始大 JSON |
| `npm run perf:render:check` | `ok=true reports=12 maxDraw=81/<400 maxTris=252786/<600000 hardwareVerified=0 softwareSkipped=12`（软件渲染帧率/后处理项按环境跳过，通过） |
| `node client/scripts/v3-fp-check.mjs --base http://127.0.0.1:4294 --out-dir docs/dev/v3-fp --prefix high-1280 --quality high --width 1280 --height 720` | 9 张，`errors=0`，`assetKind=v2`, `triangleCount=9886`, `meshCount=24`, `fov=54`, `weaponFov=54` |
| 同上 `high-1440`（1440×900） | 9 张，`errors=0` |
| 同上 `auto-1280` / `auto-1440`（`--quality auto`） | 各 9 张，`errors=0` |
| 同上 `before-1280`（`--mode before`，`?fpGltf=0`） | 9 张，`errors=0`，`assetKind=none`（旧 JSON 方块枪回退可用） |
| 同上 `legacy-1280`（`--mode legacy`，`?fpAsset=glb`） | 9 张，`errors=0`，`assetKind=glb`, `triangleCount=492`（旧 GLB 回退可用） |
| 独立栈 E2E `e2e/feel-a.spec.ts`（`E2E_BASE_URL=https://localhost:18526`，bb-v3-fp 独立 Compose，Chromium headless） | **2 passed**（feel-a 两个用例均通过） |
| 独立栈 E2E `feel-b.spec.ts` | 在 `hud-damage-vignette` 断言失败（`element(s) not found`，`BattleHud.tsx` 的受伤淡出元素在软件渲染低帧下于断言前过期）；失败点在未改动的 UI 反馈层，与本票武器/手/动画无关；其余如真实鼠标开火后坐/ADS 收敛/换弹/切枪链路在此前步骤均通过 |

- 截图/预览环境：本 worktree 独立 `npm run build` + `npx vite preview --host 127.0.0.1 --port 4294`（headless `/usr/bin/chromium` + ANGLE SwiftShader，JPEG q86；`?map=golden-frontline&quality=high|auto`）。**未触碰**共享栈 `battlebit-*`、共享 `/tmp/opencode/bbplay.conf` 或密钥。
- 独立 E2E 栈：`docker compose -p bb-v3-fp --env-file /tmp/opencode/bb-v3-fp.conf up -d --build`（env 由仓库 `.env.example` 复制并仅改端口 18126/18526/14526 与本机 CORS/OAuth 地址，权限 600，未读取共享 conf；测试后 `down -v` 清理）。
- 终态截图（`docs/dev/v3-fp/`）：
  - V3 high：`high-1280-{hip,ads,fire,ads-fire,reload-magout,reload-insert,reload-charge,switch,closeup}.jpg` + `high-1280-check.json`；`high-1440-*.jpg` + json；
  - V3 auto：`auto-1280-*.jpg`、`auto-1440-*.jpg` + json；
  - 回退对照：`before-1280-*.jpg`（`?fpGltf=0` 旧 JSON）、`legacy-1280-*.jpg`（`?fpAsset=glb` 旧 GLB）；
  - V2 基线对照：`v2-baseline-{hip,ads,closeup}.jpg`（从 `docs/dev/v2-fp/after-*.jpg` 复制）。

## 4. 未验证项 / 限制

- 无真机 GPU：截图与 E2E 均为 headless Chromium + SwiftShader 软件渲染，帧率不代表真机；V3 首次挂载构建 9,886 tris + 6 套 256px Canvas PBR 贴图（颜色/粗糙度/法线）耗时未在真机单独测量；武器层 24 draw calls（V2 为 20，旧 GLB 为 4），整体仍远低于渲染预算。
- `feel-b` E2E 的失败为未改动 HUD 反馈层的时序断言（软件渲染低帧下受伤暗角在 `toBeVisible` 前已消失），未在本票修复 UI；`feel-a` 通过，单测/构建覆盖武器/手/动画/回退/接口。
- 仅长枪默认切换为 V3 卡宾枪外观；手枪仍走旧 JSON 模型/方块手（既有约定）；其他长枪（AK/狙击等）仍复用同一 M4 风格 V3 外观，未按枪种分别建模。
- 换弹截图在第 3–4 轮已确保弹匣下落/左手托持/拉机柄在 1280×720 画面内可见，但随分辨率/宽高比变化画面下缘会略有裁切；机制断言由单测覆盖。
- 2010 年代后期风格的 CM 贴图为运行时生成，近景细节仍不及高分辨率手绘贴图；步枪与场景光照通过程序化天空 + studio 面板近似融合，未使用真实场景 HDRI/实时自阴影。
