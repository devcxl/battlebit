# Golden Character：Bot/玩家低模战术士兵外观与动画升级（#206）

关联：wayfinder 地图 #195、任务 #206、Golden Scene #200（`docs/dev/golden-scene.md`）、Golden Gameplay #198（`docs/dev/golden-gameplay.md`）、Golden FP/Audio #199、模型管线 #87/#88/#151（`docs/dev/model-rendering.md`、`docs/dev/model-assets-report.md`）。  
本票只改模型生成器 `server/internal/modelgen`、`shared/models` 产物、客户端 VAT/角色状态渲染（`entities-renderer.ts`、`world-renderer.ts` 调试接口）、测试、验收脚本与文档；**未改** UI 组件/CSS、第一人称枪/手/音频、地图场景布局/烘焙包/哈希、协议字段、服务端 Bot/规则。

## 1. 方案结论

- **采用自有确定性生成器升级（`project-model-gen/1.4`，`project_generated`）**，未引入外部角色 GLB/CC0 下载。原因：外部低模士兵/带骨骼动画角色即使 CC0 也需整包重烘焙、重定向骨骼并保持 VAT 单批 instancing 的 256 实体预算，且本仓库现有生成/烘焙/来源审计链路已完整；本次直接把 5 兵种从「绿色方块人」升级为可近看的低模战术士兵，来源记录/许可/审计仍为 `project_generated` + `compliance.rawGameAssetsIncluded=false`，无新增外部许可/NOTICE 条目。
- 5 兵种保持人类比例（约 1.75–1.83m 身高比例）与 5 套可辨别轮廓/装备/配色：头盔 + 护目镜 + 面罩 + 耳罩/通信，防弹背心 + 前后插板 + 3 个前置弹匣袋 + 肩带 + 腰包，背包 + 无线电 + 天线，带肘垫/手套/臂章的双臂（右手扳机位、左手托护木的持枪姿态），骨盆/大腿/护膝/小腿/靴子/鞋头/腿侧包，背部/肩部兵种专属包与装饰。
- **队伍色只用于标识件**（臂章、头盔带、胸条、背贴、腿侧条、载具同规则），通过独立 `team` 材质槽烘焙为顶点色 A=1 队伍遮罩；身体/背心/背包/武器保持各自材质配色，不再整身染蓝/红。
- 手持步枪仍使用既有第三人称 `weapon:<id>` 数据驱动模型层（47 把枪、与 #199 风格一致），角色动画/手臂姿态与新持枪锚点对齐；开火时武器后坐位移 + 枪口上抬，倒地/死亡时隐藏掉枪。
- 页面截图/证据：`docs/dev/golden-character/`；验收脚本：`client/scripts/golden-character-check.mjs`。

## 2. 模型清单、面数、体积与预算

### 2.1 5 兵种模型（`project-model-gen/1.4`）

| 模型 | 三角面 | 顶点 | 关节 | 动画 | 兵种轮廓/装备差异 |
| --- | ---: | ---: | ---: | --- | --- |
| `assault` | 742 | 1,492 | 12 | `idle/run/fire/hit/downed/death` | 标准头盔导轨、胸挂弹匣袋、突击背包、无线电 |
| `medic` | 785 | 1,585 | 12 | 同上 | 白色十字头盔/医疗包、双医疗侧包、较浅配色 |
| `engineer` | 807 | 1,617 | 12 | 同上 | 焊接面罩/护目镜、工具包 + 工具筒/扳手、耳罩 |
| `support` | 828 | 1,666 | 12 | 同上 | 加宽厚头盔 + 护颈、大容量弹药包 + 3 弹药盒、腰弹药袋 |
| `recon` | 813 | 1,633 | 12 | 同上 | 奔尼帽、长天线、胸挂轻装、背/肩伪装布条、观察包 |

- 5 兵种合计 **3,975 三角面 / 7,993 顶点**（旧版 5 兵种合计 1,947 tris）；全部生产模型从 12,157 增至 **14,209 三角面 / 27,851 顶点**（仍在单测预算 22,000 / 34,000 内）。
- 每角色 4 材质分区（`primary/detail/accent/team`），`manifest.changes[]` 仍含 `generate_raw/import_raw/rename_node/rename_bone/rename_material/simplify_materials/replace_textures/adjust_proportions/decimate/remove_animation/remove_attachment`；未用动画 `unused_reload` 仍被真实移除留痕。
- 三角面控制：`DecimateRatio=0.9`（`collapse` 减面）；单角色 600–1500 预算门禁，实测 742–828。

### 2.2 烘焙产物与 256 压力预算

| 项 | #206 后 | #151 旧基线 |
| --- | --- | --- |
| `shared/models/baked/models.baked.json` | **2,459,693 B（2.35 MiB）；gzip 189,004 B（184.6 KiB）** | 1,991,844 B（1.90 MiB）；gzip 141,260 B |
| 5 兵种 JSON（完整精度） | 3,343,729 B | 1,599,000 B 左右 |
| VAT 布局（每角色） | 48×52（12 关节，6 动画，52 帧行） | 28×34（7 关节，2 动画） |
| 256 压力实体（240 角色 + 16 载具 + 240 第三人称武器） | **55 draw calls / 243,442 三角形**（角色 240×742–828 = 190,800 + 载具 9,405 + 武器 43,237） | 55 draw calls / 146,098 三角形 |
| 浏览器 golden-frontline `quality=high` 256 实体近景帧（`golden-character-evidence.json`） | **134 draw calls / 135,896 总可见三角形；实体 55 draws / 243,442 tris** | 69 / 202,602（training-400m） |
| 预算门禁 | draw calls <400 ✅、可见三角形 <600k ✅；baked <3MB ✅；VRAM <16MiB ✅ | — |

- 仍为 5 个角色 `InstancedMesh` 批次 + VAT 单批 instancing；材质分区、动画状态、队伍色全部走顶点/实例属性，draw calls 不变；`#164` 懒加载/紧凑 `models.baked.json.gz` 格式未改，baked 体积仍远低于 3MB 单测上限。
- 未引入骨骼 GLB 每实例 skinning / 额外 draw；VAT 宽度 48 = 12 关节×4 纹素，纹理 `RGBA32F` 成本仍小。

## 3. 动画与可读性

- 角色动画表固定顺序与实体 `anim` 低 7 位对齐：`0 idle`（0.6s）、`1 run`（0.45s 走跑摆腿/屈膝/躯干前倾/持枪手稳定）、`2 fire`（0.2s 后坐躯干后仰 + 双臂回收，同时第三人称武器后移 0.035m / 上抬 0.012m / 枪口上抬 0.07rad）、`3 hit`（0.15s 侧向硬直 + 头部偏转）、`4 downed`（0.4s 单膝跪倒 + 前倾）、`5 death`（0.5s 仰面倒地恒定姿态）。
- 12 关节骨架（root/pelvis/spine/head/arm_l/forearm_l/arm_r/forearm_r/leg_l/shin_l/leg_r/shin_r）使用父级相对 rest 偏移，肘/膝/肩/髋按真实枢轴旋转；VAT delta 蒙皮在 CPU 采样与 GPU 着色器一致。
- 服务端状态接线（#209，复用既有 `EntityState.Anim` 8 bit 字段，无协议/golden 变更）：
  - 权威状态枚举 `idle=0 / run=1 / fire=2 / hit=3 / downed=4 / death=5`，优先级 `death > downed > hit > fire > run > idle`；
  - 开火被接受的 tick 刷新 `fire` 短 hold（0.2s，VAT fire 片段长度）；任意权威伤害触发 `hit` 短 hold（0.15s）；倒地/阵亡/救起/重生清除短暂 hold 并立即切换；移动按每 tick 位移速度（>0.1m/s）写入 `run`，静止写入 `idle`；
  - 每个快照阶段从权威状态推导，delta 仅在值变化时带 `Anim` 字段（1 字节），不改变关键帧布局、256 实体预算或 AOI 带宽测试；
  - 真人/Bot 共用同一 `Player`/快照路径，Bot 开火、受击、倒地、死亡、重生均随快照同步给 AOI 内监听者。
- 客户端状态解析（`EntitiesRenderer`）：
  - 显式 `anim` 低 7 位非 0 时直接选择对应索引（1 run / 2 fire / 3 hit / 4 downed / 5 death），不被本地速度/受击回退覆盖；
  - `flags & Dead` 或 `health <= 0` → `death`；`flags & Downed` → `downed`（与显式 4/5 一致，兼容旧快照）；
  - `anim=0` 时按速度自动 `run/idle`，生命值下降触发 0.22s `hit` 硬直（兼容仍发 0 的旧服务端/调试场景）；`fire` 由服务端 anim=2 或调试接口驱动；
  - 倒地/死亡/隐藏状态不渲染第三人称武器，避免悬空掉枪；开火状态驱动第三人称武器后移 0.035m / 上抬 0.012m / 枪口上抬 0.07rad；存活角色武器锚点对齐持枪手位（右侧 `0.20m` / 前 `0.10m` / 高 `1.20m`）。
- 调试/验收接口：`window.__worldDebug.setCharacterAnimOverride(index | null)`（0–5 或 null），便于截图验收关键姿态；`getModelLayerInfo()` 返回每兵种三角面/实例数。
- 缺失/损坏模型仍回退程序化占位（`buildCharacterGeometry()`），不阻塞进入对局；`getModelInfo().errors` 可查。

## 4. 验收证据（独立构建/独立栈，真实浏览器）

### 4.1 Preview 视觉证据（headless Chromium + SwiftShader，1280×720，golden-frontline high）

命令：

```bash
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4191
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/golden-character-check.mjs \
  --base http://127.0.0.1:4191 --out-dir docs/dev/golden-character
```

结果：`ok=true`、9 张截图、`errors=[]`、`failedRequests=[]`；5/5 兵种 `fallback=false`、动画均含 6 段、47 个第三人称武器层激活、Golden Scene 资产 `assetsLoaded=true`（12 贴图/6 模型/0 失败）。

| 文件 | 内容 |
| --- | --- |
| `01-character-closeup.jpg` | 近距离战术士兵：头盔/护目镜/面罩/防弹背心/弹匣袋/背包/无线电/护膝靴子、持枪姿态与蓝/红队伍标识 |
| `02-character-near.jpg` | 中近景：5 兵种混编、装备分区配色、第三人称步枪握持 |
| `03-character-crowd-mid.jpg` | 中景：240 角色 + 16 载具 + 240 第三人称武器 256 实体批次 |
| `04-fire-before-idle.jpg` / `05-fire-after-recoil.jpg` | 同机位 idle vs 开火后坐（角色后仰 + 武器后移上抬）对比 |
| `06-hit-flinch.jpg` | 受击侧倾/头部偏转 |
| `07-downed.jpg` | 倒地跪倒姿态（第三人称武器隐藏） |
| `08-death.jpg` | 仰面死亡姿态（第三人称武器隐藏） |
| `09-combat-crowd.jpg` | 多人交火/混编人群（蓝/红队伍条与臂章清晰） |
| `golden-character-evidence.json` | 模型层信息、三角面、动画名、渲染统计、预算判定、错误列表 |

旧基线对照（已入库）：`docs/dev/golden-scene/golden-path/05-capture-point.jpg`、`docs/dev/golden-gameplay/03-contact-engagement.jpg`（绿色方块人/蓝色臂块）、`docs/dev/visual-b/before-character-closeup.jpg`（整身红/蓝方块人）。本目录截图使用最新 main 的 Golden UI / CC0 第一人称枪 + 音频 / Golden Scene 场景基线（#197/#199/#200 已合入 main）。

### 4.2 真实浏览器金路径 E2E（独立 Compose 栈 `bb-g206`）

- 独立栈：`docker compose -p bb-g206 --env-file /tmp/opencode/bb-g206.conf up -d --build`（端口 HTTP 18096 / HTTPS 18486 / WT UDP 14496，`GAME_ROOM_PRESET=golden`；env 从既有模板复制仅改端口，权限 600，未提交/未输出密钥；测试后 `down -v` 清理）。未触碰共享 `battlebit`/其他并行栈。
- 命令：`E2E_BASE_URL=https://localhost:18486 E2E_GOLDEN_DIR=/tmp/opencode/gc-e2e PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e --workspace client -- e2e/golden-gameplay.spec.ts --workers=1`
- 结果：**1 passed（3.4m）**，完整金路径（登录→快速加入→接触战→击杀→占 A→死亡/重生→票尽结算）通过；页面错误 0、失败请求 0，证据 JSON 已归档 `golden-gameplay-e2e-evidence.json`。

## 5. 验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `cd server && go run ./cmd/model-gen -dir ../shared/models -check` | `ok: 111 generated files up to date` |
| `cd server && go run ./cmd/model-import verify -dir ../shared/models` | 通过（无原始资产、manifest/hash 一致） |
| `npm run bake:models:check` | 通过（baked 最新） |
| `cd server && go test ./... && go build ./...` | 全部包通过 / 构建通过（`modelgen` 增加 6 动画/12 关节/600–1500 tris 门禁） |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **122 files / 686 tests 通过**（新增角色状态映射/死亡隐藏武器/生命下降受击/override 用例；#209 另增服务端驱动 Anim→VAT 映射、重生恢复与第三人称开火后坐断言） |
| `npm run build` | 通过（39 sidecars 4002.6 KiB） |
| `npm run perf:budget` | 5/5 PASS（dist 14.25 MiB ≤15 MiB；entry 445.1 KiB gzip；entry+map/model 916.1 KiB gzip；最大非语音 JS 745.3 KiB；硬件项 environment-skipped） |
| `npm run perf:render:check` | 通过（默认基准 12 reports，硬件项 environment-skipped） |
| Go 动画状态测试（#209） | `TestPlayerAnimIdleRunFireHitDownedDeathRespawn`、`TestBotFireSetsFireAnimAndHumanSnapshotSyncs`：idle/run/fire 边沿+hold 衰减/hit/downed/death/respawn、Bot 开火与真人 delta 快照同步通过 |
| 金路径 E2E `golden-gameplay.spec.ts` | 1 passed（3.4m，独立栈；0 错误/0 失败请求） |
| 视觉验收脚本 `golden-character-check.mjs` | `ok=true`，9 截图，0 错误，5/5 无 fallback，实体 55 draws / 243,442 tris |

## 6. 未验证项 / 已知限制

1. **真机 GPU 帧率/后处理 p95 ≤2ms**：本机无独立 GPU，全部浏览器证据为 headless Chromium + ANGLE SwiftShader 软件渲染；`perf:budget` 硬件项标记 environment-skipped。软件帧率/后处理不代表 RTX 3060 / GTX 1050 / 核显，需真机复测。
2. **真实联机中 Bot/玩家动画姿态**：#209 已补齐服务端 `EntityState.Anim` 写入（复用既有 8 bit 字段，无协议/golden 变更），真实对局中开火/受击/倒地/死亡/重生会驱动对应 VAT 帧与第三人称武器姿态；仍需在真实 Compose 栈 + 真实浏览器中最终签收 Bot 交火姿态观感（自动化 Go/客户端单测与 headless 证据已覆盖状态接线与渲染映射）。
3. **外部 CC0 角色模型**：未接入外部下载角色，全部模型仍为 `project_generated` 自有生成；后续若替换需按 `docs/dev/guides/cc0-asset-policy.md` 落库并重跑 `model-import verify`/`bake:models`。
4. **LOD1 运行时切换 / 阴影 VAT**：保持现状（baked 仅 LOD0；阴影深度仍用绑定姿态），未在本票扩展。
5. **主观观感**：低模战术士兵细节已可近看，但方块低模风格仍与写实角色有差距；真机高刷手感/近景观感需用户本机签收。
