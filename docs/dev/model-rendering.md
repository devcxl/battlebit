# 客户端数据驱动模型、VAT 烘焙与 GPU instanced skinning（T35 / Issue #87）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §5.2、§5.2.1、§5.3、§5.6
- 关联 ADR：ADR-6（客户端渲染重写）、ADR-8（原版模型转 JSON 模型数据管线）
- 已有基线：`docs/dev/render-benchmark.md`（T12 画质/插值/第一人称/基准）、`shared/models/README.md`、`tools/model-import/README.md`
- 代码：
  - `client/src/models/types.ts`：模型 JSON / manifest / registry / 烘焙产物类型
  - `client/src/models/validate.ts`：客户端 schema 校验（与 Go `server/internal/modelimport` 对齐）
  - `client/src/models/vat-baker.ts`：骨骼动画采样、VAT 烘焙、CPU 参考采样器、动画状态解析
  - `client/src/models/catalog.ts` / `default-catalog.ts`：烘焙目录加载与容错
  - `client/src/models/runtime.ts`：烘焙几何 → `BufferGeometry` + 实例属性
  - `client/src/render/vat-material.ts`：VAT `DataTexture` 与自定义顶点/片元着色器
  - `client/src/render/entities-renderer.ts`：角色/载具 VAT 实例化渲染 + 占位兜底
  - `client/src/render/first-person.ts`：第一人称独立武器层（数据驱动武器模型 + 占位兜底）
  - `client/scripts/bake-models.ts`：构建期确定性烘焙脚本
  - `client/src/models/mappings.ts`：兵种/载具类型/武器 id → 模型 key 映射与归一化
  - `client/src/models/report.ts`：模型包体/VRAM/256 场景估算
  - `client/src/ui/ModelPreviewPanel.tsx`：调试面板模型选择（兵种/武器）
  - `shared/models/registry.json`（58 条）、`shared/models/{characters,weapons,vehicles}/`、`shared/models/examples/synthetic_*.json`、`shared/models/baked/models.baked.json`
  - `server/internal/modelgen` / `server/cmd/model-gen`：T36 确定性模型生成器（`project_generated`）

## 1. 数据驱动管线

```mermaid
flowchart LR
  Reg["shared/models/registry.json<br/>槽位 -> manifest"] --> Man["<name>.manifest.json<br/>来源/改动/SHA-256/统计"]
  Man --> Mod["<name>.json<br/>battlebit.model/v1<br/>几何/骨骼/动画/材质/LOD"]
  Mod --> Val["schema 校验<br/>客户端 validate.ts + Go modelimport"]
  Man --> Val
  Val --> Bake["client/scripts/bake-models.ts<br/>校验 SHA -> LOD0 几何 + 动画采样"]
  Bake --> Out["shared/models/baked/models.baked.json<br/>baked 几何包 + VAT 数据 + 动画表"]
  Out --> Cat["client ModelCatalog<br/>默认读取 baked bundle"]
  Cat --> Ent["EntitiesRenderer<br/>单批 InstancedMesh"]
  Cat --> FP["WeaponLayer<br/>第一人称独立层"]
```

- **manifest 入口**：`shared/models/registry.json`（`battlebit.model-registry/v1`）共 58 条：`character:<class>`（5 兵种）、`weapon:<id>`（47 武器）、`vehicle:<type>`（3 载具）+ 旧 `character`/`vehicle`/`weapon` 3 条 synthetic 兼容键；manifest 继续使用 ADR-8 的 `battlebit.model-manifest/v1`，记录来源（T36 诚实记录为 `project_generated`，本机无原版资源）、游戏版本/生成器版本、输入哈希、模型文件、SHA-256、顶点/三角形/LOD 统计、改形改动与合规标记。
- **校验**：`server/internal/modelimport` 的 Go 实现仍是权威校验器（`./tools/model-import/model-import.sh verify -dir shared/models`）。客户端 `validate.ts` 镜像校验模型/manifest/registry/烘焙产物，供构建脚本与运行时兜底使用；烘焙脚本校验模型 SHA-256 与 manifest 一致，模型/类型/schemaVersion 一致。
- **替换模型**：替换 `shared/models/...` 下的 JSON 模型（并更新 manifest SHA/统计与 registry 指向）后运行 `npm run bake:models`（`npm run build` 也会自动执行）即可让客户端展示新模型。T36 完整模型集由 `cd server && go run ./cmd/model-gen -dir ../shared/models` 确定性生成；客户端没有任何硬编码角色/载具/武器网格（仅保留缺失时的程序化占位）。
- **合成 fixture**：`shared/models/examples/synthetic_character.json`（带骨骼与 `idle`/`run` 动画）、`synthetic_vehicle.json`、`synthetic_weapon.json` 均为手写合成数据，不含任何商业游戏原始资产；后两者与各自 manifest 由合成 fixture 规则生成，registry 保留旧键兼容。

## 2. 构建期烘焙与 VAT 布局

`client/scripts/bake-models.ts`（Node 22+ `--experimental-strip-types`，无额外依赖）读取 registry → manifest → model JSON，输出确定性的 `shared/models/baked/models.baked.json`：

- 只烘焙 **LOD0**（`lods` 中 `level=0` 的 meshes；无 `lods` 时取全部 meshes），合并为一份扁平几何：`positions`、`normals`、`uvs`、`indices`、每顶点 4 组 `skinJoints`/`skinWeights`、`bounds`。
- 材质取 LOD0 首个 mesh 引用的材质槽：`baseColorFactor` / `metallicFactor` / `roughnessFactor` / 纹理 URI（`procedural://` 或 `cc0://`）。
- 多材质模型（#151 起角色/载具 4 槽、武器 3 槽）额外烘焙可选 `colors[]`（每顶点 RGBA）：RGB 为分区材质基础色，A 为队伍色遮罩（`team` 槽为 1，其余为 0）；单材质 legacy fixture 不输出 `colors`。几何坐标/法线/UV 量化到 4 位小数、颜色 3 位小数，烘焙 JSON 以紧凑数值数组序列化（`models.baked.json` 1.99MB raw / 141KB gzip）。
- 骨骼动画按固定 `VAT_FPS=20` 采样，每段动画帧数 `max(2, round(duration * 20) + 1)`，包含首尾帧；无骨骼/无动画模型生成静默 `idle` 动画（2 帧/隐式 1 关节恒等矩阵）。
- 顶点蒙皮约定：模型 JSON 无 inverse bind matrix，烘焙时关节动画变换相对静止姿态计算增量矩阵 `delta = world(t) * inverse(world_rest)`；顶点按 `skinJoints`/`skinWeights` 线性混合 `delta * position`。静止时刻（t=0）delta 为单位阵，绑定姿态即几何原始位置。
- **VAT（Vertex Animation Texture）**：每个动画帧把全部关节的 delta 4×4 矩阵按列打包到纹理，每个关节 4 个 RGBA 纹素（4 列），纹素内容为矩阵该列的 4 个分量；因此纹理宽度 `jointCount * 4`、高度为所有动画帧行数；JSON 中保存为 `vat.data`（RGBA float 扁平数组），运行时转为 `THREE.DataTexture`（`RGBAFormat` + `FloatType` + `NearestFilter`，`flipY=false`）。
- 动画表 `animations[]` 记录 `name`、`duration`、`frameCount`、`startRow`，供着色器根据实例动画状态定位帧行并循环插值。最多支持 `MAX_VAT_ANIMATIONS=8` 段动画。
- 烘焙结果所有浮点值四舍五入到 6 位小数，重复运行输出字节一致；`npm run bake:models:check --workspace client` 可校验产物是否最新（vitest 也会对 fixture 重新烘焙并与提交产物对比）。

## 3. GPU instanced skinning 运行时

- `EntitiesRenderer` 从烘焙目录读取角色/载具/武器模型（T36 起按 5 兵种/3 载具/47 武器分层）：
  - 角色按 `classId`（或实体 id 确定性映射）使用 `character:<class>` 模型，5 层、每层容量 512 的 `InstancedMesh`；载具按 `vehicleType` 使用 `vehicle:<type>` 模型，3 层、每层容量 128；第三人称武器按 `weaponId` 使用 `weapon:<id>` 模型，按需为出现过的武器创建 47 层（容量 512）并挂在角色右手位置。没有对应 inventory 模型时兼容旧 `character`/`vehicle`/`weapon` 单层路径；模型缺失/损坏回退程序化占位。
  - 256 压力场景（240 角色 + 16 载具 + 240 第三人称武器）：实体 55 draw calls（5+3+47）/ 146,098 三角形（#151 细节升级后；旧 T36 为 45,332）；叠加 training-400m 世界高画质实测 69 draw calls / 202,602 三角形，仍远低于 400 / 600k 预算。
  - 实例属性：`instanceMatrix`（位置 + yaw 朝向，沿用 T12 插值/缓冲区动态更新逻辑）、`instanceColor`（队伍颜色）、`aAnimState`（动画索引）、`aTimeOffset`（每实例时间偏移，由实体 id 确定性哈希得到 `[0,1)` 秒）。
  - 几何属性：`position` / `normal` / `uv` / 索引来自 JSON 烘焙数据；`aSkinIndex`（四元关节索引）/ `aSkinWeight`（四元权重）来自模型 JSON skin。
- `vat-material.ts` 自定义 `ShaderMaterial`：
  - 顶点着色器读取实例 `aAnimState` / `aTimeOffset` 与全局 `uTime`，按 `uAnimInfo[anim]` 的 `startRow/frameCount/duration` 计算当前帧（向上取整帧间插值 `alpha`）；
  - 对每个顶点按 `aSkinIndex`/`aSkinWeight` 最多 4 个关节分别采样 VAT 纹理中两帧的 4 列纹素，插值重建 delta 矩阵并做线性混合蒙皮（`position` 与 `normal` 均应用 delta 旋转），再乘实例矩阵/模型矩阵；
  - 片元着色器：legacy 模型使用 `uBaseColor × instanceColor`；分区模型启用 `USE_PART_COLOR`，用 `aPartColor.rgb`（顶点分区色）乘 `mix(1, instanceColor, aPartColor.a)`（仅队伍标识顶点受队伍色影响），再叠加半球环境 + 方向光；`uTime` 每帧由 `EntitiesRenderer.update({elapsedSeconds})` 更新。
- 动画状态：
  - `entity.anim` 低 7 位（`0x7f`）作为显式状态，与角色动画表/VAT 顺序对齐：`0 idle / 1 run / 2 fire / 3 hit / 4 downed / 5 death`，其余按索引钳制；位 7（`0x80`）保留为 T12 载具占位标记（服务端不设置）。服务端在既有 `EntityState.Anim` 字段填写权威状态（开火/受击短 hold、倒地/死亡、重生恢复、移动/静止；无协议/golden 变更），客户端显式非 0 值优先消费。
  - 状态 0（旧服务端/静止）且水平速度 > 0.1 时自动切到 `run`（若模型存在同名动画），否则 `idle`；生命值下降在状态 0 时兜底触发 0.22s `hit`；模型无对应动画时回退到 `animations[0]`。
  - CPU 参考采样器 `sampleVatVertex` / `sampleVatJointMatrix` 与着色器采用相同帧插值/矩阵布局，测试断言 idle/run 顶点位移（躯干关节 ±0.01m、头部随骨骼层级继承位移）、循环与时间偏移。
- 车辆模型同样走 VAT 管线；T36 载具带车轮/旋翼关节与 `idle`/`run` 动画（合成载具无骨骼时烘焙为恒等 1 关节动画 `idle` 2 帧）。
- 阴影：`castShadow` 仍开启；当前阴影深度材质使用绑定姿态几何，未实现 VAT 深度变形（见未验证项）。

## 4. 第一人称武器独立层（#151 升级）

- `WeaponLayer` 保持 T12 独立 `Scene` + 独立 `PerspectiveCamera(near=0.01, far=10)`；主场景渲染后调用 `renderer.clearDepth()` 再渲染武器层（`autoClear=false`），武器网格永不加入世界场景，因此不会被墙体/世界几何深度裁剪，也不参与静态合批。
- 武器材质显式 `depthTest=true` / `depthWrite=true`，使用烘焙分区顶点色（`vertexColors`），沿 #150 `WORLD_LIGHTING` 光照（方向光 0.9×、半球光 0.95×，主光方向取 `sunOffset` 归一化）；`isWeaponLayerIsolated(layer, worldScene)` 断言独立场景、分离网格、near 范围与 `depthTest`。
- 武器几何数据驱动：`WorldRenderer` 以 `weaponId`（默认 `m4a1`）构造 `WeaponLayer`，按 `weapon:<id>` 读取 47 把武器模型；未指定 `weaponId` 或不存在 inventory 时兼容旧 `weapon` 槽位（`synthetic_weapon`）；缺失或构建失败回退程序化占位枪模。
- **手部/手臂**（`first-person-hands.ts`）：程序化低模手套+袖口/前臂（168 tris），按武器包围盒贴合握把/护木，手枪双手握持；随武器网格变换并接收同场光照。
- **FOV / ADS**：水平 FOV 90° 基线（`verticalFovForHorizontal`），ADS `fovScale=0.7`（16:9 水平约 67.4°），ADS 位置按模型包围盒将武器顶部放到画面中心下方（中心不遮挡，投影单测断言全部武器顶点 NDC y < -0.02）。
- **动画基线**（`weapon-animation.ts`）：bob/sway/recoil kick/muzzle flash/ADS 过渡/reload/switch 默认曲线，可配置/可关闭/低动态；`WorldRenderer` 通过 `GameSession.getLocalWeaponAnimationState()` 读取服务器权威 `reloading/switching` 状态与武器时长，并用 `CombatEffects.getFireCount()` 触发本地开火 kick；协议与服务端状态未被修改。接口、默认参数与调试 API 详见 `docs/dev/visual-b.md`。
- 调试 API：`window.__worldDebug.setWeaponId(id)` / `setCharacterClass(id)` / `getModelInfo()` / `getModelLayerInfo()` / `getWeaponAnimation()` / `triggerWeaponFire()` / `triggerWeaponReload()` / `triggerWeaponSwitch()` / `setWeaponAnimationConfig()` / `setReducedMotion()` / `resetWeaponAnimation()`；视觉检查脚本 `client/scripts/visual-b-check.mjs`。
- 视觉检查证据：`docs/dev/visual-b/`（hip/ADS/开火/换弹/切枪/角色/载具近景 before/after 960×540 JPEG）；`?reducedMotion=1` 或 `prefers-reduced-motion` 可启用低动态。

## 5. 缺失/失败回退

- `createModelCatalog` 不会抛出：bundle 缺失、schema 错误、单个模型校验失败都会跳过该模型并把原因写入 `catalog.errors`；`getDefaultModelCatalog()` 读取打包进客户端的 `shared/models/baked/models.baked.json`。
- `EntitiesRenderer` 模型为空或几何/材质构建异常时回退 T12 程序化占位几何 + `MeshStandardMaterial`，仍以单批 `InstancedMesh` 渲染全部实体；`WeaponLayer` 同理回退程序化枪模。
- 回退不阻塞 `WorldRenderer` 构造或进入对局；`getModelInfo()` / `modelErrors` / 调试界面可查看 fallback 与错误原因。测试覆盖空 catalog、损坏 bundle、损坏模型、缺失 weapon 模型及 256 实体 fallback 渲染。

## 6. 性能与实测

### 6.1 256 压力场景统计（自动化测试与浏览器实测一致）

- 场景：`BenchmarkScenario({entities:256})` = 240 角色（5 兵种均匀分布）+ 16 载具（3 类型循环）+ 240 第三人称武器（47 武器按 id 分配），实体带确定性 `classId`/`vehicleType`/`weaponId`。
- #151 实体几何：角色 374–413 三角形/实例 × 240 = 93,456；载具 695/650/397 三角形 × 6/5/5 = 9,405；第三人称武器 140–222 三角形 × 240 = 43,237；合计 **146,098 三角形**，实体 draw calls = **55**（角色 5 + 载具 3 + 武器 47，材质分区通过顶点色合批，不增加 draw call）。
- 与 training-400m 静态世界叠加（高画质视觉检查帧统计 202,602 三角形 / 69 draw calls），满足预算 draw calls <400、可见三角形 <600k。旧 T36 基线 45,332 三角形保留作对比。
- 旧 T35 单批基线（仅 synthetic_character/synthetic_vehicle 2,976 三角形 / 2 draw calls）保留在 legacy catalog 路径与测试中；完整报告见 `docs/dev/model-assets-report.md`。
- 所有实例属性/矩阵每帧写入动态缓冲区；GPU 端仅更新 `uTime` uniform，无逐实例几何/骨骼矩阵上传。CPU 每帧成本与 T12 占位路径一致（每实体一次矩阵/颜色/两个动画属性写入）。

### 6.2 本地 headless Chromium（SwiftShader 软件渲染）实测

环境：`/usr/bin/chromium` headless + `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`；GPU `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`；viewport 640×360，DPR=1；`?benchmark=1&entities=256&duration=1.5&warmupMs=300`。**软件渲染帧率不代表 RTX 3060 / GTX 1050 / 核显目标。**

| 档位 | 帧数 | fps | p50 (ms) | p95 (ms) | p99 (ms) | draw calls | 三角形 | 后处理 p50/p95 (ms) | 预算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| high | 25 | 15.0 | 44.9 | 134.0 | 455.2 | 28 | 83,228 | 1.3 / 2.6 | draw/tri 达标；后处理 p95 未达标（SwiftShader） |
| medium | 25 | 16.1 | 41.8 | 117.1 | 468.8 | 28 | 83,228 | 1.4 / 4.4 | draw/tri 达标；后处理 p95 未达标（SwiftShader） |
| low | 23 | 14.3 | 66.1 | 146.6 | 196.2 | 28 | 83,228 | —（关闭） | 达标 |

- 三档均 **0 条 shader/GLSL/WebGL 编译错误**；`__worldDebug.getModelInfo()` 返回 `synthetic_character` / `synthetic_vehicle` / `synthetic_weapon` 均 `fallback=false`，`errors=[]`。
- 首帧进入第一人称后 `isWeaponLayerIsolated() === true`，无 shader 错误。
- 与 T12 占位基线相比，世界 + 实体总三角形从 92,540 降至 83,228（实体渲染从 12,288 降至 2,976，单批不变），draw calls 保持 28；帧率/后处理在 SwiftShader 下受软件渲染限制（high/medium 后处理 p95 > 2ms），仍需真实 GPU 复测。

复现：

```bash
cd /data/Projects/battlebit-worktrees/t35-vat
npm run bake:models
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4173
# 另开终端用 headless Chromium + SwiftShader 打开
# http://127.0.0.1:4173/?benchmark=1&quality=high&entities=256&duration=1.5&warmupMs=300
# 等待 window.__renderBenchmark 出现后读取 JSON。
```

## 7. 测试与门禁

- `client/src/models/models.test.ts`：模型/ manifest / registry 校验与错误用例；烘焙输出形状（16 顶点 / 12 三角形 / 3 关节 / 2 动画 / VAT 12×42×RGBA）；提交的 baked bundle 与 fixture 重新烘焙一致；CPU VAT 采样断言 idle/run 顶点位移、骨骼层级、循环与时间偏移；动画状态解析；DataTexture/ShaderMaterial 属性；catalog 缺失/损坏容错；替换 fixture JSON 后几何/材质/索引变化。
- `client/src/models/model-assets.test.ts`：5/47/3 清单与 9 类武器、58 条 registry、映射/别名归一化、baked catalog 无缺失、分区颜色/队伍遮罩、baked 体积 <3MB、VRAM/256 场景估算（55 实体 draw calls / 146,098 三角形）。
- `client/src/render/vat-renderer.test.ts`：5 兵种/3 载具/47 武器模型层与 VAT 材质；`aPartColor`/`USE_PART_COLOR` 分区与队伍遮罩；256 角色 5 批 draw call 与预算；240 角色 + 16 载具 + 240 第三人称武器 55 draw calls / 146,098 三角形预算；实例动画状态/时间偏移属性与 `uTime` 更新及状态切换；缺失/损坏模型回退占位；替换模型几何/材质生效（无硬编码网格）。
- `client/src/render/entities-renderer.test.ts`：256 角色 5 兵种批次、3 载具批次、隐藏本地/容量/空更新、阴影/dispose、47 武器第三人称加载。
- `client/src/render/first-person.test.ts`：隔离/clearDepth、ADS 过渡与立即贴合、水平 FOV 90° 基线、ADS 中心不遮挡投影断言、手部/枪口火光、数据驱动武器模型与分区顶点色、按 weaponId 切换 47 武器模型、缺失回退、近远裁剪与隔离判定；`WeaponAnimator` bob/sway/recoil/ADS/reload/switch/低动态/可关闭曲线测试。
- Go：`cd server && go test ./... && go build ./...`（新增 `server/internal/modelgen` 覆盖 5/47/3 清单、registry 58 条、来源/改形/哈希审计、提交产物同步、`VerifyModelsDir(shared/models)`；`modelimport` 覆盖 `project_generated` 来源与 `collapse` 减面）。
- 构建：`npm run build` 自动执行 `npm run bake:models`，`npm run bake:models:check` 校验一致性；CI 增加 `go run ./cmd/model-gen -dir ../shared/models -check` 与 `go run ./cmd/model-import verify -dir ../shared/models`。

未验证项 / 限制：

- 真实 GPU（RTX 3060 high ≥60fps、GTX 1050 medium ≥60fps、核显 low ≥30fps）尚未复测；本地仅 SwiftShader 软件渲染数据。
- VAT 顶点着色器每顶点按有效权重关节采样浮点纹理；当前合成模型每顶点 1 个有效关节。真实模型多权重/大顶点数在低端 GPU 的顶点纹理采样开销未实测。
- 阴影深度尚未使用 VAT 变形（`castShadow` 使用绑定姿态）；多材质分槽仍合并为单批（取 LOD0 首个 mesh 材质）；仅烘焙 LOD0，运行时 LOD 切换未实现。
- 真实登录/game 网关端到端画面联调未在 CI 运行；当前由逻辑单测、烘焙测试与 headless 基准覆盖。
