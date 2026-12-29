# 模型资产转换/改形与性能验收报告（T36 / Issue #88）

- 日期：2026-12-28
- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §5.2.1、§7.1、§7.2、§7.4、§9.1（M3/M4）
- 关联 ADR：ADR-8（模型数据管线）、ADR-9（资产策略合规思路）
- 关联工具/代码：`server/internal/modelgen`、`server/cmd/model-gen`、`server/internal/modelimport`、`server/cmd/model-import`、`client/src/models/*`、`client/src/render/entities-renderer.ts`、`client/src/render/first-person.ts`、`client/src/ui/ModelPreviewPanel.tsx`
- 数据目录：`shared/models/characters`、`shared/models/weapons`、`shared/models/vehicles`、`shared/models/registry.json`、`shared/models/baked/models.baked.json`

## 1. 来源结论（如实记录）

> **本机未检测到 BattleBit Remastered 原版游戏安装或解包资源。** 已检查常见目录（`/data/Projects` 之外的 Steam 客户端目录 `~/.local/share/Steam`、home、`/data` 下 `.pak/.uasset` 等）与环境变量，未发现可用的原版模型/贴图/游戏包。没有联网下载或伪造“原版转换”来源记录。

因此本次交付的 55 个模型（5 兵种人物 + 47 武器 + 3 载具）是**项目自有的确定性离线生成模型集**，经 T34 的 `modelimport` 导入/改形管线产出：

- 生成器：`server/internal/modelgen`（`project-model-gen/1.4`，金路径角色升级），由 `server/cmd/model-gen` 调用。
- 每个模型先生成内存中的 `battlebit.raw-unpack/v1` 中间文档，再走 `ImportAndShape`（导入 → 改形 → schema 校验 → manifest SHA-256），**raw 中间文档不落盘、不入库**。
- manifest `source.kind = "project_generated"`、`source.gameVersion = "project-model-gen/1.2"`、`source.inputName = <id>.raw.json`、`source.inputSha256 = <raw 文档 SHA-256>`；`changes[0]` 为 `generate_raw`，记录生成器版本与基线说明；`compliance.rawGameAssetsIncluded = false`。
- 该来源类型已加入 Go/TS 校验器与 `shared/models/schema/manifest.schema.json` 枚举，不冒充 `local_game_unpack`。

### 真实原版离线包接入方式（后续替换路径）

工具链已支持 `battlebit.raw-unpack/v1` 输入，后续在**本地离线环境**放入原版解包适配器产生的 JSON 后即可替换为 `local_game_unpack` 模型（原始文件永不入库）：

```bash
# 1) 本地解包适配器产出 raw JSON（不入库，例如 /tmp/bb-unpack/assault.raw.json）
#    raw 文档包含 sourceKind=local_game_unpack、gameVersion=2.2.5-hotfix、原始 original:// 贴图引用等
# 2) 使用已有导入/改形 CLI（可复用 tools/model-import/config 中的改形规则）
./tools/model-import/model-import.sh import \
  -in /tmp/bb-unpack/assault.raw.json \
  -config /tmp/bb-unpack/shape.character-assault.json \
  -out shared/models/characters/assault.json \
  -manifest shared/models/characters/assault.manifest.json \
  -source-kind local_game_unpack \
  -game-version 2.2.5-hotfix
# 3) 校验与重新烘焙
./tools/model-import/model-import.sh verify -dir shared/models
npm run bake:models
# 说明：model-gen -check 用于校验当前 project_generated 模型集；若正式切换为
# local_game_unpack 产物，需同步调整生成器/CI 策略（原版 raw 输入不进入仓库）
```

- 原始解包文件/扩展名（`.glb/.gltf/.fbx/.uasset/.pak/.png/.dds` 等）会被 `model-import verify` 的 `CheckNoRawAssets` 扫描拒绝。
- 原版贴图引用 `original://` 必须经 `textures.policy=replace/strip` 改为 `procedural://`/`cc0://`，否则 schema 校验失败。
- 改形不是简单换名：当前生成/改形记录包含重命名（节点/骨骼/材质）、材质槽合并、去原贴图引用、比例调整、减面（collapse 策略）、移除未用动画/附件；真实原版包替换时同样必须执行这些实质改形并在 manifest 留痕。
- 若原版资源始终不可用或法务评估不通过，保留本报告交付的自有模型集（无需任何原版文件即可离线运行）。

## 2. 模型清单（5 / 47 / 3）

### 2.1 兵种人物（5）

| 模型 id | 名称 | 定位 | 改形减面后三角形 | 骨骼/动画 |
| --- | --- | --- | --- | --- |
| `assault` | Assault | 突击/破障 | 742 | 12 关节；`idle/run/fire/hit/downed/death` |
| `medic` | Medic | 医疗/救援 | 785 | 12 关节；`idle/run/fire/hit/downed/death` |
| `engineer` | Engineer | 反载具/维修 | 807 | 12 关节；`idle/run/fire/hit/downed/death` |
| `support` | Support | 压制/补给 | 828 | 12 关节；`idle/run/fire/hit/downed/death` |
| `recon` | Recon | 侦察/狙击 | 813 | 12 关节；`idle/run/fire/hit/downed/death` |

每个兵种有独立的比例、轮廓/头盔/装备几何（胸挂/医疗包/工具包/弹药包/侦察斗篷+天线）、分区材质（`primary/detail/accent/team`）与队伍标识（臂章/头盔环带/胸背贴片）；全部带 LOD0/LOD1 元数据、骨架 skin 权重、VAT 动画数据。Squad Leader 不是可选兵种（仅队长身份）。

### 2.2 武器（47，9 类）

| 类别 | 数量 | 模型 id（显示名） |
| --- | --- | --- |
| AR（Automatic Rifles） | 13 | `acr`(ACR)、`ak15`(AK15)、`ak5c`(AK5C)、`ak74`(AK74)、`aug_a3`(AUG A3)、`f2000`(F2000)、`fal`(FAL)、`famas`(FAMAS)、`g36c`(G36C)、`hk419`(HK419)、`m4a1`(M4A1)、`scar_h`(SCAR-H)、`sg550`(SG550) |
| Carbines | 2 | `as_val`(AS Val)、`scorpion_evo`(Scorpion EVO) |
| PDW | 3 | `groza`(Groza)、`honey_badger`(Honey Badger)、`p90`(P90) |
| SMG | 6 | `kriss_vector`(Kriss Vector)、`mp5`(MP5)、`mp7`(MP7)、`pp19`(PP19)、`pp2000`(PP2000)、`ump45`(UMP-45) |
| LSG | 2 | `l86a1`(L86A1)、`mg36`(MG36) |
| LMG | 2 | `m249`(M249)、`ultimax_100`(Ultimax 100) |
| DMR | 5 | `g3`(G3)、`m110`(M110)、`mk14_ebr`(MK14 EBR)、`mk20`(MK20)、`svd`(SVD) |
| Sniper | 7 | `l96`(L96)、`m200`(M200)、`msr`(MSR)、`r700`(R700)、`rem700`(REM700)、`ssg69`(SSG 69)、`sv98`(SV-98) |
| Pistol | 7 | `desert_eagle`(Desert Eagle)、`glock18`(Glock 18)、`m9`(M9)、`mp443`(MP 443)、`rsh12`(Rsh12)、`unica`(Unica)、`usp`(USP) |
| **合计** | **47** | （对应 BattleBit 2.2.5 Wiki 47 行武器表；`r700`/`rem700` 为 Wiki 表内两个条目，其余为 46 个具名武器家族） |

- 不同类别使用不同枪身/枪管/枪托/弹匣/瞄具/脚架/握持比例参数，并用 id 哈希做确定性尺度与附件微调；每个模型 140–222 三角形（合计 8,468）、3 个材质分区（`primary/detail/accent`：机匣/金属/木制或战术附件）、程序化贴图引用、2 级 LOD 元数据。
- 第一人称与第三人称武器均按 `weapon:<id>` 映射模型（`client/src/models/mappings.ts`）。

### 2.3 载具（3）

| 模型 id | 名称 | 规格 | 改形减面后三角形 | 关节/动画 |
| --- | --- | --- | --- | --- |
| `apc` | 装甲车 | 9 座，25mm 自动炮 | 695 | 10 关节（车体+8 轮）；`idle`/`run` |
| `truck` | 卡车 | 6 座，运输 | 650 | 8 关节（车体+6 轮）；`idle`/`run` |
| `helicopter` | 直升机 | 8 座，两侧 M134 | 397 | 4 关节（车体/主旋翼/尾旋翼）；`idle`/`run` |

### 2.4 Registry 与兼容

`shared/models/registry.json`（`battlebit.model-registry/v1`）共 **58** 个条目：

- 生产模型：`character:<class>` 5 个、`weapon:<id>` 47 个、`vehicle:<type>` 3 个（共 55 个模型 + 55 个 manifest）。
- 兼容旧键：`character` / `vehicle` / `weapon` 仍指向 `examples/synthetic_*.manifest.json`，T35 既有 fixture、测试与缺失模型兜底路径保持可用。

### 2.5 材质分区与队伍标识（#151）

- 生成器 `project-model-gen/1.3` 保留多个材质槽：角色/载具 `primary/detail/accent/team`，武器 `primary/detail/accent`；未用槽 `orig_unused_mat` 仍由 `simplify_materials` 丢弃并在 manifest 留痕。
- 烘焙时输出可选 `colors[]`（每顶点 RGBA）：RGB = 分区材质基色，A = 队伍色遮罩（`team` 槽为 1，其余为 0）。VAT 着色器仅在 A=1 的标识部件（角色臂章/头盔带/胸背板、载具识别条/徽标）乘 `instanceColor`，不再整身染蓝/红；武器使用顶点色做材质分区。旧 synthetic fixture 无 `colors`，保持原有 `uBaseColor × instanceColor` 路径。
- 烘焙几何量化 4 位小数、颜色 3 位小数并紧凑序列化数值数组，`models.baked.json` 由 3.27MB 降至 1.99MB（gzip 141KB）。

## 3. 改形与来源审计

- Go 测试 `server/internal/modelgen` 验证：数量 5/47/3、id 唯一、9 类武器、registry 58 条、55 个生产 manifest 均为 `project_generated`、记录 `inputName`/`inputSha256`/模型 SHA-256、`rawGameAssetsIncluded=false`、必需改形规则齐全、提交产物与生成器输出字节一致、`VerifyModelsDir` 通过。
- 每个生产 manifest 的 `changes[]` 至少包含：
  `generate_raw`、`import_raw`、`rename_node`、`rename_bone`（人物/载具）、`rename_material`、`simplify_materials`、`replace_textures`、`adjust_proportions`、`decimate`（`strategy collapse`）、`remove_animation`（人物/载具）、`remove_attachment`。
- 合规检查：`model-import verify` 递归拒绝禁止扩展名原始/二进制资源、未关联 manifest 的模型、哈希/统计不一致、声明包含原始资源的 manifest。

复现命令：

```bash
cd server
go run ./cmd/model-gen -dir ../shared/models          # 重新生成全部模型 + manifest + registry
go run ./cmd/model-gen -dir ../shared/models -check   # 校验提交产物最新
go run ./cmd/model-import verify -dir ../shared/models
go test ./internal/modelgen ./internal/modelimport ./cmd/model-import
```

## 4. 体积、包体与 VRAM 估算

### 4.1 仓库/构建体积

| 项目 | 体积 | 说明 |
| --- | --- | --- |
| `shared/models/` 总计 | 11,440,278 B（约 10.91 MiB） | 含 examples/baked；完整精度模型 JSON（#206 角色升级后） |
| 生产模型 JSON + manifest（55+55 文件） | 8,939,418 B（约 8.53 MiB） | characters/weapons/vehicles（#206 角色升级后） |
| `shared/models/baked/models.baked.json` | 2,459,693 B（约 2.35 MiB；gzip 189,004 B ≈ 185 KiB） | 58 模型（含 3 个 synthetic legacy），LOD0 几何 + 分区颜色 + VAT（#206 角色升级后） |
| 客户端 `dist/assets/index-*.js` | 3,549,713 B（约 3.39 MiB；gzip ≈516 kB） | 含世界包、baked 模型 bundle、React/Three 等（#151 后） |
| 生产模型几何统计 | 27,851 顶点 / 14,209 三角形 | 5 人物 3,975 tris（#206 战术士兵）+ 3 载具 1,742 tris + 47 武器 8,468 tris |

### 4.2 VRAM 估算（baked catalog 全部模型 + 最大实例缓冲）

| 项 | 字节 | 约 |
| --- | --- | --- |
| 几何（position/normal/uv/4 关节索引+权重 float32 + uint32 index + 分区顶点色，58 模型） | 2,048,940 B | 1.95 MiB |
| VAT 浮点纹理（RGBA32F，58 模型全部动画帧） | 201,792 B | 0.19 MiB |
| 实例缓冲（5 角色层×512 + 3 载具层×128 + 47 武器层×512，每实例 matrix16+color3+anim1+time1 = 84 B） | 2,268,672 B | 2.16 MiB |
| **合计估算** | **4,519,404 B** | **约 4.31 MiB** |

> 实例缓冲按当前渲染器实际分配的层/容量上限估算（武器层按角色容量 512 以覆盖同一武器 240+ 实例的最坏情况）；实际 GPU 驱动开销、WebGL 内部对齐/framebuffer/阴影贴图未计入（另有 T12 阴影 2048 map 等渲染预算）。

### 4.3 256 压力场景实体统计（240 角色 + 16 载具 + 240 第三人称武器）

| 项 | 数值 |
| --- | --- |
| 角色：5 兵种批次（48×5 = 240 实例） | 5 draw calls / 190,800 三角形（#206 战术士兵） |
| 载具：3 类型批次（APC 6、卡车 5、直升机 5） | 3 draw calls / 9,405 三角形 |
| 第三人称武器：47 武器批次（240 实例按 id 确定性分配） | 47 draw calls / 43,237 三角形 |
| **实体合计** | **55 draw calls / 243,442 三角形** |
| 叠加 training-400m 静态世界（高画质视觉检查帧统计） | 69 draw calls / 202,602 三角形 |
| 预算 | draw calls <400 ✅、三角形 <600k ✅ |

## 5. 256 压力场景性能实测（headless Chromium + SwiftShader 软件渲染）

环境：`/usr/bin/chromium` headless，`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`，GPU 字符串 `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`，viewport 1280×720，`?quality=<tier>` + `runBenchmark({entities:256,durationMs:1200,warmupMs:300})`（240 角色 + 16 载具，benchmark 场景同时驱动 5 兵种/3 载具/47 武器模型批次）。**软件渲染帧率不代表 RTX 3060 / GTX 1050 / 核显硬件目标。**

| 档位 | fps | p50 (ms) | p95 (ms) | draw calls max | 三角形 max | 后处理 p50/p95 (ms) | 预算判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| high | 9.7 | 96.7 | 228.9 | 71 | 101,896 | 3.4 / 10.7 | draw/tri 达标；后处理 p95 未达标（SwiftShader） |
| medium | 12.1 | 81.8 | 94.7 | 71 | 101,896 | 2.5 / 3.7 | draw/tri 达标；后处理 p95 未达标（SwiftShader） |
| low | 7.8 | 114.4 | 236.7 | 71 | 101,896 | —（关闭） | draw/tri/后处理 达标；帧率未达硬件目标 |

未达标项/硬件限制（如实记录）：

- 本机仅有 SwiftShader 软件渲染，三档帧率均未达规格硬件目标（RTX 3060 high ≥60、GTX 1050 medium ≥60、核显 low ≥30fps），需在真实 GPU 机器复测。
- high/medium 后处理 p95 在 SwiftShader 下 >2ms（p50 接近预算），真实 GPU 上需复测；T35 已有同样软件渲染限制。
- 与 T35（2 实体 draw calls / 2,976 tris）相比，T36 为全部 55 个模型进入对局增加了实体批次（8 实例化网格 + 第三称武器层共 55 实体 draw calls）；#151 细节升级后实体为 55 draw calls / 146,098 三角形，叠加世界仍远低于 400 / 600k 预算。

## 6. 关键机位视觉检查清单与结果

自动化：Playwright + headless Chromium（SwiftShader）加载 `vite preview` 构建产物；检查结果如下（截图为本地临时文件，未入库）：

| 检查项 | 方法 | 结果 |
| --- | --- | --- |
| 5 兵种角色模型全显示、无白模/缺件 | 256 场景中按兵种激活 5 个 `character:<class>` 层（48 实例/层） | ✅ 5/5 `fallback=false`，名称 `assault/medic/engineer/support/recon` |
| 3 载具模型全显示 | 16 载具按类型激活 APC/卡车/直升机 3 层（6/5/5 实例） | ✅ 3/3 `fallback=false`，名称 `apc/truck/helicopter` |
| 47 武器模型（第三人称）全显示 | 240 实例按 id 分配使用全部 47 个 `weapon:<id>` 层 | ✅ 47/47 `fallback=false`，每层 5–6 实例 |
| 47 武器模型（第一人称）按玩家武器 id 切换 | 逐个调用 `__worldDebug.setWeaponId(id)` 遍历 47 把 | ✅ 47/47 加载成功且模型名与 id 一致、`fallback=false`、无错误 |
| 第一人称关键武器特写截图（M4A1/M200/Desert Eagle/M249/MP7/P90） | 切换武器 + 第一人称机位截图 | ✅ 模型正确显示；`isWeaponLayerIsolated() === true` |
| 256 压力场景近景截图 | benchmark 运行中第一人称/近景机位（#151 视觉检查脚本） | ✅ 240 角色 + 16 载具可见、无白模/破面；实体 55 draw calls / 146,098 tris；截图见 `docs/dev/visual-b/` |
| 模型信息与错误 | `__worldDebug.getModelInfo()` | ✅ `errors=[]`；characterLayers 5 / vehicleLayers 3 / weaponLayers 47 |
| 控制台/页面错误 | 监听 console error / pageerror | ✅ `pageErrors=0`；仅 API `/api/health` 502 与 favicon 404（无 WebGL/GLSL/shader 编译错误） |

补充说明：

- 角色/载具使用分区顶点色 + 队伍标识遮罩（#151）：仅 `team` 槽标识部件（臂章/头盔带/胸背贴片、载具识别条/徽标）乘队伍色（蓝/红），身体/装备/载具主体保持各自配色；不同兵种/类型的轮廓、比例、装备几何与材质分区彼此不同。
- 关键机位截图检查由临时脚本读取模型层信息 + 人工查看 1280×720 截图完成；由于本机无独立 GPU，帧率结论受 SwiftShader 限制。

## 7. 未验证项与后续

- 真实 GPU（RTX 3060 / GTX 1050 / 核显）三档 256 帧率与后处理 ≤2ms 未复测。
- 原版 BattleBit 模型/贴图的离线解包转换未执行（本机无原版资源）；当前交付为 `project_generated` 自有模型集，替换路径见 §1。
- 运行时 LOD1 切换尚未实现（baked 只取 LOD0；模型 JSON 保留 LOD 元数据）；多材质分区通过顶点色烘焙为单批渲染，金属度/粗糙度仍取 LOD0 首材质因子。
- 协议快照尚未新增兵种/载具类型/武器 id 字段；客户端对缺失字段使用实体 id 确定性映射，并在 `RenderEntity` 预留可选 `classId/vehicleType/weaponId`，待服务端 gameplay 票接入后直接生效。
- 真实登录/game 网关端到端联调画面不在 CI 中；由单元/渲染/烘焙测试 + headless 视觉检查覆盖。
