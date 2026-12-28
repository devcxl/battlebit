# awesome-gamedev-agent-skills 选型与项目引入方案

- 票：#140（wayfinder 地图 #139）
- 调研日期：2026-12-29
- 对象：[gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)，`main` @ `07bce98d05ba2a91b191a1e5fc543d9ea53dc6d1`（2026-12-27）
- 项目：BattleBit 浏览器多人 FPS（Three.js `^0.185.1` + React 19 + Vite，桌面 Chromium 优先，Go 60Hz 权威服务端，`client/` 为主）
- 用途：决定首批引入哪些 gamedev skills、放哪里、如何写进 `AGENTS.md`、许可如何合规、每个体验方向如何落地验收；供后续 Task ticket 直接执行。

> 标记约定：**【事实】** 有来源或本地实测支持；**【判断】** 基于事实的工程取舍；**【待验证】** 需实施后实测。

## 1. 结论摘要

1. **首批引入 13 个 gamedev skills + 上游 `router`**，放在项目级目录 `.opencode/skills/gamedev/`，**不复制全部 82 个**：
   - 画面/渲染：`threejs-scene-setup`、`threejs-materials-lighting`、`game-visuals`、`shader-programming`
   - 射击/手感/相机/输入：`fps-shooter`、`game-feel`、`camera-systems`、`input-systems`
   - HUD/引导/关卡：`game-ui-ux`、`level-design`
   - 音频：`audio-design`
   - 性能：`performance-optimization`
   - 浏览器试玩验收：`web-game-playtest`
   - 路由：`router`
2. **暂不首批引入 / 不适用**：`threejs-gltf-loading`（当前是自有 JSON 模型 + VAT 管线，未用 glTF/GLB；改资产路线时再加）、`physics-tuning`（无客户端刚体物理引擎；做载具/高速弹道/预测一致性时再加）、`game-loop`（自治迭代模型与 wayfinder 票据/验收流程冲突，不引入）。Godot / Unity / Unreal / Roblox / Phaser / PixiJS 等其它引擎 skills 全部不适用。
3. **不需要把 `router` 的 82 个技能全量复制**：OpenCode 只为每个 skill 加载 `SKILL.md` 正文于按需调用，但**每一步都会把已发现技能的 ID/名称/描述注入模型上下文**（见 [OpenCode Skills 文档](https://opencode.ai/docs/skills/)，2026-12-29 访问）。13 个技能描述合计约 4,948 字符（约 1.2k tokens，加上 router 约 1.5k tokens/步）；全量 82 个约为其 5 倍。`router` 自带的「Use what's available」和 `AGENTS.md` 白名单足以处理“指向未安装技能”的情况。
4. **版本差异必须显式约束**：上游 three.js skills 以 **r188** 为基准并注明“已有项目保持原版本、先读 `package.json`”；本项目是 `three@^0.185.1`。引入功能用法，但不因 skill 示例升级 three；r188 的 ambient/hemisphere 变化、移除的 addon 等不适用于当前版本。
5. **许可**：上游为 **Apache-2.0**（GitHub API 元数据 + 仓库 `LICENSE` 确认，NOTICE 署名 “Copyright 2026 Abhishek Barali and the awesome-gamedev-agent-skills contributors”）。复制时需随附 `LICENSE`、保留 `NOTICE`、写来源/commit/文件清单/SHA-256 的 `PROVENANCE.md`；未修改文件无需逐文件改动声明，若修改必须在文件中显著标明改动。建议**原样复制、不改上游文件内容**。
6. **与现有工作流 skills 共存**：`grilling` / `domain-modeling` / `to-spec` / `to-tickets` / `implement` / `tdd` / `code-review` / `research` / `playwright-cli` 继续负责“想清楚—拆票—实现—验证”的流程；gamedev skills 只在具体游戏问题被触发时加载（见 §4），`web-game-playtest` 作为验收口径补充，实际驱动仍沿用项目既有 Chromium 9222 + `playwright-cli` 与 `client/e2e` Playwright 配置。

## 2. 上游盘点（证据）

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 仓库/许可 | `gamedev-skills/awesome-gamedev-agent-skills`，Apache-2.0 | GitHub API；仓库 `LICENSE`（11,395 B）、`NOTICE`（883 B） |
| 快照 commit | `07bce98d05ba2a91b191a1e5fc543d9ea53dc6d1`（committer date 2026-12-27T18:47:32Z） | GitHub commits API |
| 规模 | 596 个 blob，**82 个 skills + 1 个 router** | Git tree API（`recursive=1`，`truncated=false`） |
| 分层 | `skills/<group>/<name>/SKILL.md`（group：godot 16、unity 9、unreal 5、roblox 8、web-engines 8、other-engines 8、disciplines 16、genres 9、workflows 7，含少量差异）；router 独立在 `router/` | Git tree API |
| 形态 | 每个 skill 目录含 `SKILL.md`，多数带 `references/`，少数带 `scripts/`、`assets/`、`agents/openai.yaml` | Git tree API |
| three.js 目标版本 | 3 个 threejs skills 均写明针对 r188（2026-12-21 发布），先读已装版本 | 各 `SKILL.md` Version notes |
| 与本项目直接相关 | 候选 17 个（见 §3）；另有 `game-ai`、`create-game-assets`、`game-docs`、`save-systems` 等相邻领域，不属于本次候选/首批 | tree + `routing-table.md` |

## 3. 选型清单（17 个候选全覆盖）

### 3.1 分类总表

| Skill | 分类 | 解决什么 | 何时加载（本项目触发） | 怎么用在 BattleBit |
| --- | --- | --- | --- | --- |
| `threejs-scene-setup` | **必要（首批）** | Scene/PerspectiveCamera/WebGLRenderer、渲染循环 `setAnimationLoop` + `Timer`、resize、DPR、`OrbitControls`、WebGL context loss | 改 `client/src/render/world-renderer.ts` 启动/循环/画布/窗口/上下文恢复；黑屏、resize 拉伸、切标签页后 delta 异常 | 保留现有 `WebGLRenderer`（不用 WebGPURenderer）；引入 `Timer`/`setAnimationLoop`、`WEBGL_lose_context` 恢复检查；DPR 仍走已有效像素预算 `computeRenderPixelRatio`，不用 skill 的静态 `min(dpr,1.5)` 覆盖现有动态分辨率 |
| `threejs-materials-lighting` | **必要（首批）** | PBR 材质、灯光强度（PBR 自 r155）、三点阴影开关、阴影相机贴合、sRGB 纹理、tone mapping、`OutputPass`、IBL | 调 `first-person.ts` 灯光、`vat-material.ts`/`world-renderer` 光照、后处理变暗/发灰、阴影 acne 或缺失 | 用 `MeshStandardMaterial` 作为标准表面；主光 2–3 强度起步、阴影三处开关；后处理链末尾 `OutputPass`；按 r185 现状核对（r188 灯光反射变化不适用）；用 skill 的 Playwright 探针查 lights/shadowMap/sRGB |
| `game-visuals` | **必要（首批）** | 把“更湿/更亮/电影感/有氛围”等观感需求翻成具体效果、技术选型与成本判断 | 美术风格/光照氛围/天气/特效需求（如盐线 2km 荒凉感、爆炸烟尘、枪口火光） | 先写可观察目标再选实现，配 `threejs-materials-lighting` 落地；改前后同机位/同曝光/同 seed 对比；与 `performance-optimization` 一起守帧时间预算 |
| `shader-programming` | **推荐（首批）** | GLSL 效果数学：dissolve、outline、fresnel rim、vignette、post、UV/time、GLSL ES 精度；与 HLSL 对照 | 改 `client/src/render/vat-material.ts` 或新增瞄准描边/受击闪白/溶解/后处理 GLSL 时 | 用 WebGL2 GLSL ES 3.00（`precision highp float`、无 uniform 默认值）；端点数值自检；保持 `WebGLRenderer`（不用 WebGPURenderer/TSL）；配 `threejs-materials-lighting` 查接线 |
| `fps-shooter` | **必要（首批）** | 命中模型（hitscan/弹道）、TTK 表、衰减、射速时钟、后坐/扩散、ADS 灵敏度、BOT 反应延迟、lag compensation | 改 `shared/data/weapons.json`、`client/src/combat/*`、服务端 `internal/combat`、射击手感/命中反馈时 | 已有 47 武器数据（damage/fireRate/headshot/falloff/spread/recoil 等）；用它规范 TTK 表（按目标 HP/部位/距离带）与射速在 30/60/144 FPS 下开火数一致测试；ADS 灵敏度按 `tan(ads_fov/2)/tan(hip_fov/2)`；服务端权威下明确 lag comp 上限（≤1s）不擅自客户端定生死 |
| `game-feel` | **必要（首批）** | 反馈分级（trauma 震屏、hit-stop、缓动、squash/stretch、闪白、击退、数字跳）、可访问性开关、不破坏输入 | 枪感/受击/击杀/换弹/落地/爆炸“平、轻、无反馈”时 | 给每种事件定 small/medium/large bundle；客户端本地表现优先（不拖慢服务端模拟）；hit-stop ≤0.15s 且只做视觉/本地，受伤/爆炸用中/大档；提供 shake/flash 开关，闪白 ≤3 次/秒；用真实事件（命中事件/本地状态变化）触发，禁止轮询 |
| `game-ui-ux` | **必要（首批）** | HUD 布局锚点、参考分辨率缩放、安全区、事件驱动 HUD、屏幕栈、焦点/可访问性/文本尺寸对比度 | 改 `BattleHud`/`MatchHud`/`MedicalHud`/`SquadHud`/`LoadoutPanel`/`ServersPanel` 等 DOM overlay；分屏/多分辨率裁切；菜单状态管理 | 现有 React DOM overlay + 10Hz 快照节流；保持事件/快照驱动，不逐帧 poll；1920×1080 参考坐标 + 边缘锚定；检查 1280×720、2560×1080、1080×2340 与 1024×600；PC 文本 ≥18px@1080p、可放大 200%、对比度 4.5:1（大字 3:1）；击杀/据点状态不只靠颜色区分 |
| `camera-systems` | **必要（首批）** | 第一/第三人称相机、俯仰钳制、指数平滑（帧率无关）、死区/前瞻、遮挡拉近、重生/传送硬切、shake 偏移接口 | 改 `client/src/render/first-person.ts`、`camera-presets.ts`、`client/src/net/game-client.ts` 视角控制、车/机镜头 | 第一人称已眼高 1.62m、俯仰 ±89°；平滑统一 `1 - exp(-rate*dt)`；鼠标 delta 不做 `*dt`；ADS 按 FOV 缩放灵敏度；重生/切换载具时 reset 平滑状态；camera 不挂到物理/预测实体上；shake 偏移由 `game-feel` 提供、相机最后叠加；30 vs 144 FPS 路径对比 |
| `input-systems` | **必要（首批）** | 动作映射（action）、边沿/长按区分、输入缓冲、径向死区、按键物理位置重绑定、冲突检测、设备提示切换 | 改 WASD/鼠标/指针锁、`game-client.ts` 输入、将来重绑定/手柄支持、聊天/语音焦点抢占时 | 把 `keydown`/`mousemove` 原始读取收敛到命名 actions；忽略 `event.repeat`；缓冲窗口 0.1–0.2s 且用游戏时间、死亡/暂停/重生清空；指针锁与聊天/语音输入隔离（`VoicePanel`、聊天框聚焦不触发开火）；若支持手柄用径向死区与独立响应曲线；灵敏度/反向上设置 |
| `audio-design` | **必要（首批）** | 总线（Master/Music/SFX/UI/Voice/Ambience）、滑块 dB 映射、响度/真峰值目标、ducking、自适应音乐、重复音效变化 | 改 `client/src/audio/engine.ts`、`event-mapping.ts`、`synthesis.ts`、`shared/audio` 槽位、音量设置/打击音 | 现有 Web Audio 引擎与 50 槽位/manifest 合规门禁保留；滑块 `gain²` 转 dB、0 静音；总线分组；重复脚步/枪声加采样池与 ±1 半音/±2dB 随机；真峰值 ≤ -1 dBTP，PC/TV 综合响度约 -24±2 LUFS；检查 AudioContext 解锁、切标签页静音恢复、重开重复播放；`AnalyserNode` 数字路径自检 + e2e audio |
| `performance-optimization` | **必要（首批）** | 设预算→测量→找单一瓶颈→修→复测→报告；CPU/GPU 区分、池化、减少分配/GC、draw call/overdraw、首用 hitch | 掉帧/卡顿/首用卡顿/加载慢/大战场爆炸；调画质档位或后处理时 | 已有三档画质、动态分辨率、基准场景与预算（draw calls <400、三角形 <600k、后处理 ≤2ms）；补“先测后改”：固定 seed/路线、release 构建、目标硬件、每项至少 3 次取 p95/p99；60fps=16.67ms 拆分预算；热循环复用 `Vector3/Matrix4` 与数组、特效池化；首用 shader/材质预热；报告写硬件/commit/场景/前后数值 |
| `web-game-playtest` | **必要（首批）** | 真实输入驱动浏览器游戏，before→input→after 验证 + 截图 + 状态 + 浏览器错误；可访问性/多视口；不篡改被测状态 | 所有客户端体验变更的验收；`client/e2e/*.spec.ts` 扩展前；手动 Chromium 验收时 | 作为验收清单使用：启动本地 loopback 构建、真实键鼠/点击、等待可交互态、抓开局/操作中/结果整屏截图、检查 console/pageerror/失败请求、检查 1024×600 类小窗口与桌面；与项目 `playwright-cli` + Chromium 9222、`client/e2e` 并用；其 `scripts/playtest.mjs` 可选不强制（项目已有 Playwright 配置），不要装进生产依赖 |
| `level-design` | **推荐（首批）** | 关卡结构、先方块灰盒实测角色度量、可达性/软锁检查、节奏数据（teach/combat/rest/climax）、引导视线/地标 | 重做/新建地图（含 `saltline-2km` 可玩区）、新手流程/出生点/据点路线、玩家迷路/节奏平 | 按实际移动参数测跳跃/移动度量（不要套 Godot 代码，改用共享/服务端移动常量与浏览器实测）；灰盒先于模型美化；把节奏写成 beats（教学→交战→喘息→高潮，高潮前有休息、连续高强度 ≤2）；检查出生→据点→目标可达性与重生/卡死恢复；冷启动试玩记录首个迷路/反复失败点 |
| `router` | **推荐（首批）** | 从玩法/美术/UI/音频/引擎/发布需求路由到具体 skill | 不确定该用哪个 gamedev skill，或新会话要做游戏体验改动时 | 原样复制 `router/`；与 `AGENTS.md` 的项目白名单配合；它列出未安装的其它引擎技能时按“Use what's available”跳过，不凭空假设存在 |
| `threejs-gltf-loading` | **可选（暂缓）** | GLTFLoader/DRACO/Meshopt/KTX2、AnimationMixer、SkeletonUtils、gltf-transform validate/optimize | 引入 `.gltf/.glb` 角色/武器/载具或动画、改 CC0 3D 资产路线时 | **当前不用**：项目采用自有 JSON 模型 + VAT 烘焙（`shared/models`、`client/scripts/bake-models.ts`）。若后续资产路线改为 glTF/GLB，再复制并配 `threejs-materials-lighting`；注意 r185 已有 bundled DRACO/KTX2 默认路径与 `DRACO_GLTF_CONFIG` |
| `physics-tuning` | **可选（暂缓）** | 固定步长与渲染插值、CCD/防隧穿、阻尼/质量/层矩阵、帧率无关探针、传送重置插值 | 加客户端刚体/载具碰撞、高速弹道穿墙、预测与插值抖动/浮空 | **当前不用**：权威模拟在 Go 60Hz，客户端只做预测/快照插值（`SnapshotInterpolator`、`vehicle-interpolation.ts`）。若做载具物理/客户端碰撞/子弹 CCD 再加；届时把 tunnel test/rate probe 翻成 Go/Vitest + 浏览器 30 vs 144 FPS 实测 |
| `game-loop` | **不适用（本图）** | 从一句话 IDea 自治构建/试玩/打磨循环（含 pass 预算、journal 脚本、方向选择） | 仅“无约束地自主做一个游戏/多轮打磨”会话 | 与 wayfinder map/ticket、PR 验收、已有测试门禁冲突；其 `references/playtesting.md` 可在需要限定轮次打磨时**人工参考**，但**不复制其脚本、不引入自动 journal**，避免绕过票据/验收流程 |

### 3.2 其余 66 个 skills 的处理

82 = 首批 13 + 暂缓/不适用候选 3（`threejs-gltf-loading`、`physics-tuning`、`game-loop`）+ 其余 66。

| 组 | 数量 | 处理原因 |
| --- | --- | --- |
| Godot 16 + Unity 9 + Unreal 6 + other-engines 12（Bevy/Defold/LÖVE/pygame/Roblox）+ Ebitengine 1 | 44 | 项目不使用这些引擎，不引入 |
| Web：`phaser-core`、`phaser-arcade-physics`、`pixijs-rendering` | 3 | 项目是 Three.js，不引入 |
| 其它 disciplines（`game-ai`、`create-game-assets`、`procedural-gen`、`dialogue-systems`、`save-systems`、`ai-behavior-trees-utility-ai`） | 6 | 非本次痛点直接所需；`game-ai` 若后续重做 Bot 行为可单独评估（服务端确定性 AI 为主，skills 偏引擎实现）；`create-game-assets` 与 ADR-8/9 资产管线、CC0 政策有重叠，暂不引入 |
| 其它 genres（`platformer`、`roguelike`、`rpg`、`tower-defense`、`card-game`、`visual-novel`、`survival-crafting`、`puzzle`） | 8 | 类型不匹配（本项目是多人 FPS 体验重构） |
| 其它 workflows（`game-docs`、`game-jam`、`prototype-fast`、`steam-publish`、`itch-publish`） | 5 | 已有文档/发布/票据流程，且非本图交付形态 |

（上游实际分组：disciplines 16、godot 16、other-engines 12、unity 9、genres 9、web-engines 7、unreal 6、workflows 6、ebitengine 1，共 82 + router。）

## 4. 与现有工作流 skills 的共存方式

| 阶段 | 现有 skill/流程 | gamedev skill |
| --- | --- | --- |
| 需求澄清 / 方案取舍 | `grilling`、`domain-modeling`、`research`、`to-spec`、`to-tickets` | 仅在需要游戏技法依据时加载对应 1–2 个（如 `game-ui-ux`、`fps-shooter`），不替代需求澄清 |
| 实现 | `implement`、`tdd`、`code-cleanliness`、`code-review` | 实现时按 §3 触发表加载；测试仍遵循仓库 `src/**/*.test.ts`、`npm test -- run`、Go 测试/协议 golden |
| 浏览器调试/试玩 | `playwright-cli` + Chromium `--remote-debugging-port 9222`（AGENTS.md 约定）、`client/e2e` Playwright | `web-game-playtest` 提供验收清单/证据格式（before→input→after、整屏截图、console/network 错误、多视口）；不替换现有工具链 |
| 资产/音频合规 | ADR-8/9、`docs/dev/guides/cc0-asset-policy.md`、`docs/dev/audio-pipeline.md`、`./tools/audio-import/audio-import.sh verify` | `audio-design` 只调混音/素材变化；`create-game-assets` 暂不引入；所有音效/模型仍走既有 manifest/LICENSE 校验 |
| 实施路径管理 | wayfinder 地图/tickets、PR/CI | `router` 只做技能导航；`game-loop` 不引入，避免自治循环绕过票据与验收 |

建议在 `AGENTS.md` 明确：“同一任务一次最多加载 1–2 个 gamedev skill；先读完对应 `SKILL.md` 再动手；Godot/Unity 的代码片段只当技法参考，不当作本项目 API。”

## 5. 引入方式（OpenCode / AGENTS.md 兼容布局）

### 5.1 加载规则（已验证）

依据 [OpenCode Skills 文档](https://opencode.ai/docs/skills/)（2026-12-29 访问，本机 `opencode v2.6.1`）：

- 项目级自动发现目录：`.opencode/skills`、兼容 `.claude/skills`、`.agents/skills`；全局：`~/.config/opencode/skills`（本机已有）、`~/.claude/skills`、`~/.agents/skills`。从当前目录向上搜索到根。
- 目录形式：`skills/<name>/SKILL.md` 或嵌套分组 `skills/<group>/<name>/SKILL.md`（最多 6 层，组目录内不能再含 `SKILL.md`）；**skill ID 由 `SKILL.md` 所在目录名决定**，与 frontmatter `name` 无关；隐藏目录和 `node_modules` 跳过。
- 每个模型步骤只注入允许加载且有 `description` 的 skill 的 ID/名称/描述，**不注入正文**；正文仅通过 `skill` 工具按 ID 加载。因此控制复制数量就是控制每步上下文。
- 优先级（低→高）：内置 < `.claude/skills` < `.agents/skills` < `~/.config/opencode/skills` < 项目 `.opencode/skills`（由远到近） < `opencode.json` 显式 `skills` 数组。
- 可选：`metadata.opencode/autoinvoke: false`（或 `disable-model-invocation: true`）可隐藏发现但保留按 ID 加载；不推荐对首批常规技能使用。

### 5.2 推荐目录与文件

```text
.opencode/skills/gamedev/
├── LICENSE                         # 上游 Apache-2.0 原文（11,395 B，必须）
├── NOTICE                          # 上游 NOTICE 原文（883 B，必须保留）
├── PROVENANCE.md                   # 来源仓库/commit/日期/文件清单/SHA-256/未修改声明（项目新增）
├── router/
│   ├── SKILL.md
│   └── references/{custom-engines.md,engine-detection.md,routing-table.md}
├── web-engines/
│   ├── threejs-scene-setup/{SKILL.md,references/scene-graph.md}
│   ├── threejs-materials-lighting/{SKILL.md,references/materials-lights-table.md}
│   └── web-game-playtest/{SKILL.md,references/browser-plans.md,scripts/playtest.mjs,agents/openai.yaml}
├── genres/fps-shooter/{SKILL.md,references/shooting-and-feel.md}
├── disciplines/
│   ├── game-feel/{SKILL.md,references/feedback-recipes.md}
│   ├── game-ui-ux/{SKILL.md,references/layout-and-flow.md}
│   ├── camera-systems/{SKILL.md,references/follow-and-framing.md}
│   ├── input-systems/{SKILL.md,references/buffering-and-accessibility.md}
│   ├── audio-design/{SKILL.md,references/adaptive-music.md}
│   ├── performance-optimization/{SKILL.md,references/profiling-and-budgets.md,assets/frame_stats.gd}
│   ├── game-visuals/{SKILL.md,references/looks.md,references/renderers.md,agents/openai.yaml}
│   ├── shader-programming/{SKILL.md,references/effects.md}
│   └── level-design/{SKILL.md,references/pacing-and-flow.md}
```

说明：

- 保留上游 `skills/<group>/<name>/` 的相对分组（OpenCode 支持嵌套），目录名即 ID（如 `threejs-scene-setup`），与 router 引用名称一致；不扁平化也可，减少同步与 provenance 成本。
- `router/agents/openai.yaml`、`web-game-playtest/agents/openai.yaml`、`game-visuals/agents/openai.yaml` 是 OpenAI 宿主元数据，OpenCode 不读取；可原样复制（保持全量镜像，仅 740 B），也可标注后省略。
- `performance-optimization/assets/frame_stats.gd` 是 Godot 脚本，仅随原技能保留作参考，不会在项目执行；也可在 PROVENANCE 中注明省略。**建议原样复制**以免相对引用断裂。
- `web-game-playtest/scripts/playtest.mjs` 需要 Node 22+ 与 `playwright`/`@playwright/test`；项目 `client/` 已装 Playwright，可用但非强制，不要加入生产依赖。
- 不放在 `.claude/skills`/`.agents/skills`（避免其它代理重复发现与优先级歧义）；不放全局 `~/.config/opencode/skills`（仅本项目有效，保持个人环境干净）。

### 5.3 需复制的文件与体积（基于上游 commit 07bce98）

| Skill | 文件（相对 skill 目录） | 字节 |
| --- | --- | ---: |
| `router` | `SKILL.md`、`agents/openai.yaml`、`references/custom-engines.md`、`references/engine-detection.md`、`references/routing-table.md` | 45,362 |
| `threejs-scene-setup` | `SKILL.md`、`references/scene-graph.md` | 19,251 |
| `threejs-materials-lighting` | `SKILL.md`、`references/materials-lights-table.md` | 17,635 |
| `fps-shooter` | `SKILL.md`、`references/shooting-and-feel.md` | 14,098 |
| `game-feel` | `SKILL.md`、`references/feedback-recipes.md` | 17,382 |
| `game-ui-ux` | `SKILL.md`、`references/layout-and-flow.md` | 19,588 |
| `camera-systems` | `SKILL.md`、`references/follow-and-framing.md` | 16,113 |
| `input-systems` | `SKILL.md`、`references/buffering-and-accessibility.md` | 17,998 |
| `audio-design` | `SKILL.md`、`references/adaptive-music.md` | 17,975 |
| `performance-optimization` | `SKILL.md`、`references/profiling-and-budgets.md`、`assets/frame_stats.gd` | 23,350 |
| `web-game-playtest` | `SKILL.md`、`references/browser-plans.md`、`scripts/playtest.mjs`、`agents/openai.yaml` | 26,653 |
| `game-visuals` | `SKILL.md`、`references/looks.md`、`references/renderers.md`、`agents/openai.yaml` | 17,577 |
| `shader-programming` | `SKILL.md`、`references/effects.md` | 18,089 |
| `level-design` | `SKILL.md`、`references/pacing-and-flow.md` | 16,628 |
| **合计（13 skills + router）** |  | **287,699 B（约 281 KiB）** |
| 另加 `LICENSE` + `NOTICE` | 11,395 + 883 | 12,278 B |
| 后续可选（暂不复制） | `threejs-gltf-loading` 15,749 B；`physics-tuning` 17,848 B | 33,597 B |

来源校验（实施 ticket 执行）：从固定 commit `07bce98d05ba2a91b191a1e5fc543d9ea53dc6d1` 的 GitHub raw/tarball 拉取上述路径，写入 `PROVENANCE.md` 记录每个文件 SHA-256 与上游路径；不要从 `main` 浮动拉取，不要改上游文件；升级时整组更新并 diff。

### 5.4 AGENTS.md 路由草稿（实施时写入，本研究分支不改）

```markdown
## Gamedev Skills（项目级）
项目内 gamedev skills 位于 `.opencode/skills/gamedev/`（来源 commit 与许可见该目录 `PROVENANCE.md`、`LICENSE`、`NOTICE`）。仅安装以下技能 + `router`，上游其余技能未安装，不要假设存在：
- 画面/渲染：`threejs-scene-setup`、`threejs-materials-lighting`、`game-visuals`、`shader-programming`
- 射击/手感/相机/输入：`fps-shooter`、`game-feel`、`camera-systems`、`input-systems`
- HUD/引导/关卡：`game-ui-ux`、`level-design`
- 音频：`audio-design`
- 性能：`performance-optimization`
- 浏览器试玩验收：`web-game-playtest`
- 不确定选哪个时先加载 `router`

使用规则：
- 只在任务命中对应领域时加载当前 1–2 个 skill；先用现有工作流（grilling/domain-modeling/to-tickets/implement/tdd/code-review/research）推进，gamedev skill 只提供领域技法与检查清单。
- 浏览器试玩/验收以 `web-game-playtest` 的 before→input→after + 截图/状态/错误证据为准，工具仍用项目 Chromium 9222 + `playwright-cli` 与 `client/e2e`；不要引入生产依赖。
- 上游 three.js 示例以 r188 为基准，本项目 `three@^0.185.1`：先读已装版本，只采用不要求升级的写法；不切换到 WebGPURenderer。
- skill 中的 Godot/Unity 代码与检查脚本只作技法参考；本项目用 TS/React/Three.js/Go 对应实现。
- 资产/音频变更仍遵守 ADR-8/9、`docs/dev/guides/cc0-asset-policy.md`、`docs/dev/audio-pipeline.md` 与 `audio-import verify`。
```

许可/来源记录建议写入 `.opencode/skills/gamedev/PROVENANCE.md`，至少包含：上游仓库 URL、commit SHA、抓取日期、Apache-2.0 声明、`LICENSE`/`NOTICE` 位置、逐文件路径+字节+SHA-256、未修改声明（`files copied unmodified`）、若后续裁剪/修改的变更说明。`PROVENANCE.md` 属项目自有元数据，可使用中文。

## 6. 各体验方向落地工作流与验收点

> 所有方向共通门槛：`npm run typecheck && npm test -- run && npm run build` 通过（根目录；改 Go 时另跑 `cd server && go test ./... && go build ./...` 与协议 golden）；浏览器证据用真实输入与整屏截图/状态/错误；不破坏既有 e2e 配置与协议兼容。

### 6.1 画面 / 模型 / 动画 / 光照

- **加载技能**：`threejs-scene-setup` + `threejs-materials-lighting`；观感目标加 `game-visuals`；自定义效果加 `shader-programming`；仅当引入 glTF 时加 `threejs-gltf-loading`。
- **工作流**：先复现问题（截图/探针）→ 确认几何/相机/材质哪层问题（`MeshNormalMaterial` 排查法）→ 只改一个因素 → 同机位同曝光对比 → 跑渲染基准确认无预算回退。
- **检查清单/门槛**：
  - 场景至少一个光源或 `scene.environment`；需要阴影时 `renderer.shadowMap.enabled`、光源 `castShadow`、网格 `castShadow/receiveShadow` 三者齐全；阴影相机覆盖玩家附近区域（不是整张 2km 地图）。
  - 颜色贴图 `colorSpace = SRGBColorSpace`，数据贴图 linear；后处理链末尾 `OutputPass`，tone mapping 只选一套。
  - 3 个 threejs skills 的 r188 差异不直接套用（例如 r188 的 ambient/hemisphere 反射变化、已移除 addon）；项目保留 `WebGLRenderer` 与现有 `ShaderMaterial`/VAT。
  - 画布：有 resize 处理（aspect + `updateProjectionMatrix` + `setSize`）；实测 `WEBGL_lose_context` 后仍能恢复出画面；`?quality=low|medium|high` 三档截图与回退均正常。
  - 视觉验收：改前后同 seed/机位/曝光，查静帧 + 慢速转动 + 繁忙画面；不因特效牺牲可读性（玩家轮廓/敌方/准星清晰）；提供减少闪烁/减少动态选项（与 `game-feel` 对齐）。
  - 性能联动：`?benchmark=1` 报告 draw calls <400、可见三角形 <600k、后处理 ≤2ms；真实 GPU 需在目标机复测（当前仓库基线仅有 SwiftShader 数据）。

### 6.2 HUD / UI / 信息与交互

- **加载技能**：`game-ui-ux`（必要时加 `game-visuals`/`game-feel` 做视觉与反馈）。
- **工作流**：盘点现有组件（`BattleHud`、`MatchHud`、`MedicalHud`、`SquadHud`、`LoadoutPanel`、`ServersPanel`、`StatsPanel`）→ 定义参考分辨率与屏幕栈 → 事件/快照驱动改造 → 多视口截图与无鼠标焦点测试。
- **检查清单/门槛**：
  - 参考分辨率 1920×1080；边角锚定而非固定像素；不用逐帧轮询游戏状态（沿用 10Hz 快照/事件订阅）。
  - 视口扫查：1280×720、2560×1080（超宽）、1024×600（矮屏）、桌面窄窗；文字/血条/准星/倒计时不被裁切、不互相遮挡、不挡玩家视野。
  - 安全区：桌面/刘海/任务栏/窗口化安全区留白；resize 后重新计算。
  - 可读性：PC 文本默认 ≥18px@1080p 且可放大至 200%；信息文字对比度 ≥4.5:1（大字 ≥3:1）；队伍/据点/危险状态不能只靠颜色（加图标/图形/文字）。
  - 屏幕栈：标题/游戏/暂停/设置/确认用栈而非多个布尔；顶层模态只接收输入，关闭后焦点恢复；打开时至少有焦点项（键盘可达）。
  - 验收：Playwright 截图 + DOM 状态断言（仓库已有 `*.test.tsx`）；模态可 Esc/返回关闭且不误触开火。

### 6.3 操作手感与相机

- **加载技能**：`camera-systems` + `input-systems` + `game-feel`；射击手感加 `fps-shooter`。
- **工作流**：先梳理当前输入/视角链路（`game-client.ts` 指针锁、`first-person.ts` 相机、`weapon` 开火）→ 实现/调参 → 30 vs 144 FPS 对比 + 真实浏览器试玩。
- **检查清单/门槛**：
  - 第一人称俯仰 ±89°、眼高 1.62m 保持；相机平滑用 `1 - exp(-rate*dt)`（禁止固定 lerp 系数）；鼠标 delta 不乘 `dt`；ADS 灵敏度可按 FOV 比例（`tan(ads_fov/2)/tan(hip_fov/2)`）。
  - 重生/切换载具/传送后硬切并重置平滑，不出现滑屏；相机不挂在会抖动的预测实体下；`game-feel` 的 shake 偏移最后叠加、按真实时间衰减。
  - 输入：命名 action 取代散落原始键读取；禁用 `event.repeat` 误触发；聊天/语音/菜单焦点时不向游戏透传；开火/换弹/冲刺缓冲 0.1–0.2s 且死亡/重生清空；指针锁丢失（Esc/切窗）释放输入并显示提示。
  - 反馈分级：小/中/大事件分别有轻量反馈；hit-stop 0.04–0.06s（中）/0.10–0.15s（大）且只影响本地表现，不阻塞输入；重叠命中取最长截止、恢复进入前速度；闪白 ≤3 次/秒；提供 shake/flash/减少动态设置。
  - 可验证：30/60/144 FPS 下移动距离与视角一致（同输入同时间误差在测试容差内）；开火 10s 的弹数等于 `fireRate * 10` ±1；TTK 表与目标 HP 区间可打印；准星/命中/受击反馈在真实按键下有状态与截图证据。

### 6.4 新手流程与可玩引导

- **加载技能**：`level-design` + `game-ui-ux`（必要时 `game-feel` 做引导反馈；不引入 `game-loop`）。
- **工作流**：定义首个可玩闭环（进入→出生→移动/瞄准/射击→占点/击杀→重生/结算）→ 把教学点写进 beats/UI 流程 → 在真实浏览器走一遍冷启动（不看代码/调试）→ 记录迷路/误解点并迭代。
- **检查清单/门槛**：
  - 首局 30–60s 内玩家能完成移动、瞄准、开火、换弹、占点/治疗中的核心动作；首个危险/交火前有廉价失败或提示（teach beat 开局）。
  - 引导可被忽略/可重看，不阻塞输入；操作提示随实际设备/焦点切换；失败/死亡后有清晰下一步（重生点、倒计时、目标）。
  - 可读性：据点/目标/方向/敌友有稳定地标与视线引导，不仅靠小地图；关键提示符合 `game-ui-ux` 对比度/字号要求。
  - 节奏（若涉及关卡/路线）：beats 数据通过检查（高潮前有休息、连续高强度 ≤2、开局有教学）；地图路线可达性检查无软锁（用现有地图数据/出生点实测，不照搬 Godot 脚本）。
  - 验收：一次冷启动通关/完成目标路线的真实输入截图序列 + 关键状态断言；记录首个困惑点与改进前后耗时。

### 6.5 性能 / 帧率 / 加载

- **加载技能**：`performance-optimization` + `threejs-scene-setup`（look 优化时加 `game-visuals`）。
- **工作流**：把抱怨变成数字（目标 60 FPS=16.67ms / low 档 30 FPS=33.3ms）→ 固定基准场景/seed 采基线（release build、目标硬件、同机至少 3 次）→ 定位 CPU/GPU 单一瓶颈 → 一次只改一项 → 复测同路线 → 报告并固化为预算/CI 门禁。
- **检查清单/门槛**：
  - 已有预算不能退化：draw calls <400、可见三角形 <600k、后处理 p50/p95 ≤2ms；三档画质（low/medium/high）与自动降档阶梯正常。
  - 帧时间看 p50/p95/p99 与最差场景，不只看平均 FPS 或固定帧率；记录 GPU renderer、DPR、分辨率比例、commit、场景实体数（256 占位/真实对局）。
  - 热循环零/低新分配（复用 `Vector3`/`Matrix4`/数组、事件/特效池化）；避免每帧字符串拼接/遍历大对象；首用材质/着色器/特效预热或预编译，避免首次交火 hitch。
  - 加载：资源/模型/音频按需与并行加载，加载过程有进度/可失败回退；首屏到可操作的时间纳入报告；不新增未压缩大资源。
  - 当前限制：仓库基线是 SwiftShader 软件渲染（三档帧率远低于硬件目标、后处理 p95 超预算），不能拿它当硬件绝对门槛；Task ticket 应在 RTX 3060/GTX 1050/核显等真实 GPU 上补测并归档 JSON 报告（参考 `docs/dev/render-benchmark.md`、`docs/dev/model-rendering.md`）。

### 6.6 音效 / 反馈 / 打击感

- **加载技能**：`audio-design` + `game-feel`（命中音/受击音）；验收用 `web-game-playtest`。
- **工作流**：盘点现有 `shared/audio/slots.json` 50 槽与 `client/src/audio` 总线/事件映射 → 定总线与响度目标 → 补事件反馈 bundle → 真实手势试听 + 自动化信号检查。
- **检查清单/门槛**：
  - 总线拆分 Master/Music/SFX/UI/Voice/Ambience（按现有架构映射）；音量滑块 `gain²` 后转 dB，0 为静音；ducking 不覆盖玩家滑块（独立 duck 总线或压缩器）。
  - 响度目标：真峰值 ≤ -1 dBTP；PC/TV 综合响度约 -24±2 LUFS（若明确面向移动端/掌机再按 -18±2）；主输出留 headroom。
  - 重复音效变化：脚步/命中/枪声使用采样池与小幅 pitch/volume 变化（如 ±1 半音、±2dB），避免“机关枪重复”；并发上限/优先级已有配置保持。
  - 浏览器音频：首个声音在用户手势后解锁；切标签页恢复不静音/不重复叠播；静音后无声、恢复后再次发声；`AnalyserNode` 检查数字信号（非零→静音→恢复非零）。
  - 反馈一致性：每类事件对应 `game-feel` 小/中/大档，音画同步误差不刺耳；hit marker、受击红屏/方向、击杀确认可同时被视觉与听觉识别；提供减少闪烁/震动选项。
  - 合规：新增/改音效仍走 `shared/audio/manifest.json` 来源/许可/SHA-256，`./tools/audio-import/audio-import.sh verify -dir shared/audio -tools tools/audio-import` 通过；`npm run test:e2e:audio`（或对应 config）通过。

### 6.7 玩法内容与节奏

- **加载技能**：`fps-shooter`（战斗数值/节奏）+ `level-design`（空间/遭遇节奏）；若做 Bot 体验可单独评估 `game-ai`（暂未引入）。
- **工作流**：定参考射击手感与 TTK 带 → 把武器/模式/地图节奏写成数据表 → 生成 TTK/节奏检查输出 → 真实对局/试玩验证。
- **检查清单/门槛**：
  - 每把武器（`shared/data/weapons.json` 47 把 + 职业装备）有按距离带/部位/目标 HP 的 TTK 表；落在选定 TTK 带外需标注为设计选择；射速在 30/60/144 FPS 模拟下一致；扩散圆盘采样而非方形；后坐偏移可恢复。
  - 玩法节奏：一局内目标推进（据点/票数/死亡重生/结算）有清晰峰谷；`saltline-2km` 256 人 / 2km 新图与旧 400m 调试房都验证出生→交战→占点循环；避免长时间无事可做或纯刷人头。
  - 节奏作为数据检查（如 beats/强度表：连续高强度 ≤2、高潮前有喘息/教学）并与音乐强度/重生波次联动可实现；数据不 New 写死在 UI。
  - 多人权威：客户端表现反馈不改变服务端规则/协议 golden；任何服务端数值/协议变更必须更新 golden 并跑 Go 全量测试与 e2e playable。

## 7. 后续 Task ticket 执行清单（建议）

1. 创建分支（非 main）：复制 §5.2 的 13 skills + `router` 自 commit `07bce98...`，加 `LICENSE`、`NOTICE`、`PROVENANCE.md`（逐文件 SHA-256）。
2. 更新 `AGENTS.md` 加入 §5.4 路由章节（只列已安装 ID，写清 three 0.185.1/r188 差异、与现有工作流共存、音频/资产合规）。
3. 验证：
   - `git ls-files .opencode/skills/gamedev` 清单与 §5.2 一致、无缺文件/无额外 82 个；
   - 启动一次 OpenCode 会话确认 skill 列表包含预期 14 个 ID（`router` + 13），加载如 `game-feel` 的正文成功、无重复 ID 覆盖全局；
   - `npm run typecheck && npm test -- run && npm run build` 仍通过（仅文档/技能文件变更不应影响构建）；
   - `git diff` 确认未改上游技能文件内容、未引入 `.env`/密钥、未触碰 `main`。
4. 之后按 map 子票逐方向建立实施任务；每个实施任务引用本文件对应 §6 清单并在 PR 附真实浏览器证据/性能报告。

## 8. 未验证 / 风险

- **真实硬件性能**：仓库现有基准为 SwiftShader 软件渲染，无法代表 RTX 3060/GTX 1050/核显；三种画质档的硬件通过门槛需在真实 GPU 机器上实测归档（【待验证】）。
- **OpenCode 加载形态**：目录发现规则来自官方文档（2026-12-29 访问），本项目尚未实际写入 `.opencode/skills/gamedev`；实施 ticket 需用真实 OpenCode 会话验证嵌套分组与 ID 发现（【待验证】）。
- **上游演进**：`main` 会变动；本方案以 commit `07bce98...` 为准，升级需重新 diff 与校验许可/体积。
- **技能引擎偏向**：多数 discipline skills 的示例/检查脚本以 Godot 为主，需按本项目改写为 TS/React/Three.js/Go；不要把 Godot API 或脚本直接跑进仓库。
- **r188 vs r185**：上游 three.js 示例针对 r188，本项目 `three@^0.185.1`；若未来升级 three，需要按上游 Migration Guide 单独评估（尤其后处理/composer 与 addon 变动）。
- **许可边界**：Apache-2.0 允许复制与修改但要求保留许可/声明与改动标注；上游 skills 仅作工程指导，不改变项目既有 CC0/原版资产与音乐/音效政策。
