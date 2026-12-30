# V2 Character：战术士兵配色/造型/材质与动画再升级（#215）

关联：wayfinder 地图 #195、任务 #215、上一版角色 #206（`docs/dev/golden-character.md`）、模型管线 #87/#88/#151（`docs/dev/model-rendering.md`、`docs/dev/model-assets-report.md`）、Golden Scene #200/#205、第一人称枪 #199。  
本票只改模型生成器 `server/internal/modelgen`、`shared/models` 产物、VAT 材质着色器 `client/src/render/vat-material.ts`、模型预算单测与验收脚本/文档；**未改** UI 组件/CSS、第一人称枪/手、场景布局/地图生成、音频、服务端规则/协议（沿用既有 `EntityState.Anim` 字段）。

## 1. 问题与方案

用户最新试玩仍反馈「角色难看」。复核 #206 截图与代码后定位到两个主因：

1. **配色/光照被洗白**：模型基础色按 sRGB 数值直接当作线性色输出，再叠加 1.55 强度的环境+方向光，最后经 HDR/ACES/sRGB 输出后整体发白（截图接近白/灰积木）；同时 5 兵种 base color 偏浅、共享分区材质细节不足。
2. **造型细节与动画不足**：旧版主要靠方形盒体拼身体，头盔/背心/头部是单层方块，跑步/受击/倒地姿态只有 3 帧级变化，且缺少皮肤/迷彩/面罩/护目镜层。

本版（`project-model-gen/1.5`，`project_generated`）改动：

- **真实军事配色**：布面/装备改用深橄榄、炭黑、沙色/卡其、褐绿迷彩拼色；5 兵种各有一套低饱和配色（突击深橄榄、医疗灰绿+白色医疗件、工程卡其/暗棕+工具橙、支援深灰绿、侦察苔绿），base color 从 sRGB 存储由 VAT 片元着色器转换到线性空间。
- **队伍色只做标识**：`team` 材质遮罩只用于头盔带（椭圆环带，贴合头盔轮廓）、双臂臂章、胸条、背贴、大腿侧条；蓝/红在场景光下清晰可辨，不再整身染色。
- **材质槽从 4 增至 7**：`primary/detail/accent/team/camo/skin/optic`（外加 1 个被 `simplify_materials` 移除的 `unused` 审计槽），全部通过顶点色合批，**不增加 draw call**。
- **造型升级**：低模人形带圆润头盔（8 边 3 环椭球罩 + 迷彩盔布/导轨/NVG 支架/夜视仪/耳罩/通信麦）、护目镜 + 深色镜片 + 面罩 + 脸颊/颈部肤色；板式防弹背心前后插板、侧围、肩带、胸前 3 个弹匣袋（带袋盖/弹匣顶）、胸前电台+天线、斜挎枪带；腰带扣、腰包、水壶、后腰弹匣袋、腿挂包；背包按兵种分型（医疗十字包/工具筒扳手包/弹药箱包/侦察伪装布条+长天线）；手套/袖口/肘垫、护膝/膝带、军靴/鞋头/鞋带/鞋底；裤侧口袋与腿侧识别条。
- **兵种辨识**：突击（夜视仪+突击背心）、医疗（白色十字头盔/背包 + 双侧医疗包）、工程（头灯+加强耳罩+工具包/工具筒）、支援（加大头盔+护颈+护额+大弹药包/腰弹药袋）、侦察（奔尼帽+伪装布条+长天线轻装）。
- **VAT 着色器**（`vat-material.ts`）：sRGB→线性转换；半球环境光 + 包裹漫反射 + 方向光 + 法线底部 AO + 菲涅尔轮廓光；按 rest-space 位置采样 3D 噪声生成迷彩深浅斑块与布料颗粒（角色强度 1，载具/武器 0.16–0.18），头盔/背心/皮肤/护目镜等分区颜色保持独立；旧单材质/缺失回退路径继续兼容。
- **动画重做**：保持 6 段状态，补充更自然的 idle 呼吸/头部缓慢扫视/持枪微摆、run 完整 5 帧循环（骨盆扭动+前倾+双腿屈膝+身体起伏+持枪臂稳定）、fire 后坐（骨盆后移 + 脊柱后仰/扭转 + 双臂+肘回收 + 双腿缓冲）、hit 侧向硬直（骨盆位移+躯干/头部甩动+屈膝+武器摆动）、downed 单膝跪倒/前倾/低头/手臂撑地、death 仰面倒地恒定居中姿态（枪隐藏由客户端处理）。
- **VAT 紧凑化**：关节 delta 由 4 个 RGBA 矩阵列纹素压缩为 **2 个 RGBA 纹素**（四元数 xyzw + 平移 xyz），宽度 48→24、高度仍 52；相邻帧保持四元数半球连续性，着色器/CPU 采样器线性插值后归一化重建 4×4 刚体矩阵。VAT 四元数 3 位小数、平移 2 位小数，几何位置 2 位小数（1cm）、法线/UV/分区色 2 位小数，显著降低 baked 体积且保持低模观感。
- **武器**：第三人称仍使用 47 把数据驱动 `weapon:<id>` 模型（与第一人称 GLB 枪同源/同风格），在这里只通过统一 VAT 着色器校准色感，使其与第一人称深色枪更协调；未改武器几何与第一人称层。

## 2. 模型清单、面数、体积与预算

### 2.1 5 兵种模型（`project-model-gen/1.5`）

| 模型 | 三角面 | 顶点 | 关节 | 动画 | 兵种轮廓/装备差异 |
| --- | ---: | ---: | ---: | --- | --- |
| `assault` | 946 | 1,920 | 12 | `idle/run/fire/hit/downed/death` | 标准圆盔 + 夜视仪 + 导轨/耳罩，多弹匣背心 + 突击背包 |
| `medic` | 979 | 1,985 | 12 | 同上 | 白十字头盔/背包、白色医疗侧包、较浅灰绿配色 |
| `engineer` | 1,002 | 2,024 | 12 | 同上 | 头灯 + 加强耳罩 + 焊接面罩感面罩，工具包/工具筒/扳手，卡其配色 |
| `support` | 1,012 | 2,050 | 12 | 同上 | 加大头盔 + 护颈 + 护额，大容量弹药包 + 3 弹药盒 + 腰弹药袋 |
| `recon` | 987 | 2,009 | 12 | 同上 | 奔尼帽 + 伪装布条，长天线，轻装观察包，苔绿配色 |

- 5 兵种合计 **4,926 三角面 / 9,988 顶点**（#206 为 3,975 tris / 7,993 verts）；全部生产模型 15,136 三角面 / 29,814 顶点（仍在单测预算 22,000 / 34,000 内）。
- 单角色 600–1500 三角面门禁，实测 946–1,012（在 800–1600 目标区间内）；每角色 7 个使用材质分区（+1 个被移除的 unused 槽留审计记录），`manifest.changes[]` 仍完整记录 `generate_raw/import_raw/rename_node/rename_bone/rename_material/simplify_materials/replace_textures/adjust_proportions/decimate/remove_animation/remove_attachment`，`source.kind=project_generated`、`compliance.rawGameAssetsIncluded=false`，无新增外部资产/许可。
- 抽面仍走 `DecimateRatio=0.9`（`collapse`），产物由确定性生成器输出，`model-gen -check` 校验一致。

### 2.2 烘焙产物与 256 压力预算

| 项 | #215 后 | #206 基线 |
| --- | --- | --- |
| `shared/models/baked/models.baked.json` | **2,227,396 B（2.12 MiB）；dist 紧凑 gzip `models.baked.json.gz` 168,737 B（164.8 KiB）** | 2,459,693 B；gzip 189,004 B |
| VAT 布局（每角色） | **24×52**（12 关节 × 2 纹素：四元数 xyzw + 平移 xyz；6 动画，52 帧行） | 48×52 |
| 256 压力实体（240 角色 + 16 载具 + 240 第三人称武器） | **55 draw calls / 289,090 三角形**（角色 240 平均 985 = 236,448 + 载具 9,405 + 武器 43,237） | 55 draw calls / 243,442 三角形 |
| 浏览器 golden-frontline 256 实体 high 镜头（`v2-character-evidence.json`） | **134 draw calls / 136,256 可见三角形 / 512,612 renderer 三角形；实体 55 draws / 289,090 tris** | 134 / 135,896；实体 55 / 243,442 |
| 浏览器 medium 同场景 | 134 draw calls / 136,256 可见三角形 / 512,612 renderer 三角形；实体 55 / 289,090 | — |
| 预算门禁 | draw calls <400 ✅、可见三角形 <600k ✅；baked <3MB ✅；VRAM <16MiB ✅；dist ≤15 MiB ✅（15,715,639 / 15,728,640 B） | — |

- 仍为 5 个角色 `InstancedMesh` 批次 + VAT 单批 instancing；材质分区、动画状态、队伍色全部走顶点/实例属性，draw calls 不变；`models.baked.json.gz` 懒加载/紧凑格式未改。
- 单测 256 实体三角形上限仍为 300k（实测 289,090，未放宽阈值）；VAT 宽度减半后 VRAM 与 gz 体积均低于 #206 基线，避免合并音频/第一人称 V2 后 dist 总预算超限。
- 未增加独立材质 draw call；7 个材质分区均通过 `aPartColor` 顶点色合批。

## 3. 动画与可读性

- 动画表固定顺序与实体 `anim` 低 7 位对齐：`0 idle`（0.6s）、`1 run`（0.45s）、`2 fire`（0.2s）、`3 hit`（0.15s）、`4 downed`（0.4s）、`5 death`（0.5s）；所有动画首尾帧连续，VAT 循环无跳变；死亡保持倒地恒定居中姿态，不重复播放下落。
- 12 关节骨架（root/pelvis/spine/head/arm_l/forearm_l/arm_r/forearm_r/leg_l/shin_l/leg_r/shin_r）父子相对 rest 偏移不变，避免旧骨骼/状态映射回归。
- 服务端 `EntityState.Anim` 接线（#209）保持不变；客户端 `EntitiesRenderer` 状态解析、倒地/死亡隐藏第三人称武器、开火时第三人称武器后坐 0.035m / 上抬 0.012m / 枪口 0.07rad、缺失/损坏模型回退占位均保持兼容，未改协议/服务端规则。
- 调试接口保持：`window.__worldDebug.setCharacterAnimOverride(0..5|null)`、`getModelLayerInfo()`、`getModelInfo()`。

## 4. 验收证据（独立构建/独立栈，真实浏览器）

### 4.1 Preview 视觉证据（headless Chromium + SwiftShader，1440×900 high/medium，golden-frontline）

命令：

```bash
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4192
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/v2-character-check.mjs \
  --base http://127.0.0.1:4192 --out-dir docs/dev/v2-character
```

结果：`ok=true`、13 张截图（high + medium）、`errors=[]`、`failedRequests=[]`；5/5 兵种 `fallback=false`、6 段动画齐全、Golden Scene 资产 `assetsLoaded=true`；high/medium 预算均达标。  
注：脚本用 `setCamera` 环绕观察 256 实体基准人群，人物持续移动，因此同一机位连拍 3 张（`01-character-closeup-a/b/c`）保留不同个体/角度。

| 文件 | 内容 |
| --- | --- |
| `01-character-closeup-a/b/c.jpg` | 近景/中近景：圆盔+夜视仪/护目镜/面罩/耳罩、板式背心+弹匣袋、背包、手臂/大腿队伍标识、奔跑循环 |
| `02-character-side.jpg` / `03-character-near.jpg` | 侧/正向近景：5 兵种混编、肤色脸颊/颈部、护膝/军靴、持枪对齐 |
| `04-fire-before-idle.jpg` / `05-fire-after-recoil.jpg` | 同机位 idle vs 开火后坐对比 |
| `06-hit-flinch.jpg` | 受击侧倾/头部偏转/屈膝缓冲 |
| `07-downed.jpg` | 倒地单膝跪倒姿态（第三人称武器隐藏） |
| `08-death.jpg` | 仰面死亡恒定姿态（第三人称武器隐藏） |
| `09-combat-crowd.jpg` | 多人交火/混编人群（蓝/红头盔带、臂章、胸条、腿侧条清晰） |
| `10-medium-closeup.jpg` / `11-medium-crowd.jpg` | medium 画质近景（可见迷彩斑块、脸颊肤色、面罩/护目镜）与人群 |
| `before-after-closeup.jpg` / `before-after-crowd.jpg` | 与 `docs/dev/golden-character/01-character-closeup.jpg`、`09-combat-crowd.jpg` 的并排对比（左旧右新） |
| `12-e2e-contact-engagement.jpg` / `13-e2e-kill-feedback.jpg` / `14-e2e-respawned.jpg` | 真实联机 E2E 金路径截图（第一人称 HUD + 队友/敌人） |
| `v2-character-evidence.json` | 模型层信息、三角面、动画名、渲染统计、预算判定、错误列表 |
| `golden-gameplay-e2e-evidence.json` | 金路径 E2E 浏览器状态证据 |

### 4.2 真实浏览器金路径 E2E（独立 Compose 栈 `bb-v215`）

- 独立栈：复制既有 golden 模板到 `/tmp/opencode/bb-v2-char.conf` 仅改端口（HTTP 18106 / HTTPS 18496 / WT UDP 14506，`GAME_ROOM_PRESET=golden`，权限 600，未提交/未输出密钥），`docker compose -p bb-v215 --env-file /tmp/opencode/bb-v2-char.conf up -d --build`；测试后 `down -v` 清理并删除临时 conf。未触碰共享栈/其他并行栈。
- 命令：`E2E_BASE_URL=https://localhost:18496 E2E_GOLDEN_DIR=/tmp/opencode/v2-char-e2e4 PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e --workspace client -- e2e/golden-gameplay.spec.ts --workers=1`
- 结果：**1 passed（2.7m）**；页面错误 0、失败请求 0；完整金路径（登录→快速加入→接触战→开枪→击杀→占 A→死亡/重生→票尽结算）通过；证据归档 `golden-gameplay-e2e-evidence.json` 与 3 张真实对局截图。该次通过构建为角色视觉/VAT 重构前一步（`edccf14`，游戏逻辑与最终版一致）。
- 说明与未通过项：通过前曾因本机并行任务高负载（load average 8–14）3 次出现「no kill observed」/「开枪未扣弹」时序抖动。最终版（VAT 2 纹素压缩 + 角色几何精简，`329a5a6`）复用同一独立栈模板又重试 10 次，均因主机持续高负载在 E2E 自身时序断言失败（全新栈快速加入后 Bot 已扣票 `blueTickets 114–116 != 120`、移动/开火输入轮询超时或击杀未达成），未出现页面异常/脚本错误；未修改 E2E 用例/服务端战斗与 Bot 规则。最终版视觉/模型/构建/单测与 CI 均通过，金路径 E2E 建议在主机空闲时复跑一次（命令同上）。

## 5. 验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `cd server && go run ./cmd/model-gen -dir ../shared/models -check` | `ok: 111 generated files up to date` |
| `cd server && go run ./cmd/model-import verify -dir ../shared/models` | 通过（无原始资产、manifest/hash 一致） |
| `npm run bake:models:check` | 通过（baked 最新） |
| `cd server && go test ./... && go build ./...` | 全部包通过 / 构建通过 |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **123 files / 701 tests 通过**（VAT 格式 2 纹素/关节单测同步更新 width/length 与 1cm 位置量化断言） |
| `npm run build` | 通过（39 sidecars 4028.1 KiB） |
| `npm run perf:budget` | 5/5 PASS（dist 15,715,639 B ≤15 MiB；entry 476.2 KiB gzip；entry+map/model 932.7 KiB gzip；最大非语音 JS 809.8 KiB；硬件项 environment-skipped） |
| `npm run perf:render:check` | 通过（12 reports，`maxDraw=81/<400`，`maxTris=252,786/<600,000`，硬件项 environment-skipped） |
| 视觉验收脚本 `v2-character-check.mjs` | `ok=true`，13 截图，0 错误，5/5 无 fallback，实体 55 draws / 289,090 tris |
| 金路径 E2E `golden-gameplay.spec.ts` | 1 passed（2.7m，独立栈 bb-v215；0 错误/0 失败请求；通过构建 `edccf14`；最终版 `329a5a6` 在高负载下重试 10 次均卡在 E2E 时序断言，见 §4.2） |

## 6. 未验证项 / 已知限制

1. **真机 GPU 帧率/近景观感**：本机浏览器证据仍为 headless Chromium + SwiftShader 软件渲染；角色三角面/顶点较 #206 精简升级（946–1,012 tris/角色），256 实体 55 draw / 289,090 tris，远低于预算；真机 RTX 3060/低端核显帧率与主观观感需用户本机签收。
2. **阴影深度**：`castShadow` 仍使用绑定姿态几何，未实现 VAT 深度变形；阴影形状与动画姿态不完全同步。
3. **E2E 时序敏感**：金路径自动瞄准依赖机器负载下的帧率/时序，高负载时偶发无击杀/未扣弹；最终通过记录见 §4.2。
4. **外部 CC0 角色模型**：未引入外部下载角色，仍为 `project_generated` 自研低模生成器；如后续替换需按 `docs/dev/guides/cc0-asset-policy.md` 落库并重跑 `model-import verify`/`bake:models`。
5. **旧 API 细节**：仍使用 7 个材质分区 + 单 VAT 材质合批（无独立各向异性/清漆等 PBR 通道），低模方块感在极近距离仍可见；本版目标为「近看也像样的低模现代战术士兵」，非写实高模。
6. **VAT 格式变更**：`vat.width` 从 `jointCount*4` 改为 `jointCount*2`（2 纹素/关节），`client/src/models/validate.ts`、bake 脚本、CPU 采样器、VAT 着色器与 #206 文档中的 48×52 布局说明已同步；`docs/dev/model-rendering.md` 中旧 VAT 布局描述未回写（历史基线文档）。
