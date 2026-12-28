# shared/models

人物/枪械/载具的**改形后自有 JSON 模型数据**与 manifest（ADR-8、规格 §5.2.1）。

> 合规边界：本目录只允许存放转换并改形后的 JSON 模型数据与 manifest。原始游戏/解包资源（`.glb/.gltf/.fbx/.uasset/.pak/.png/.dds` 等）不入库、不随构建产物分发；贴图只允许 `procedural://` 或 `cc0://` 引用。改形降低相似度但不保证免责，公开发布或商业化前需法务评估。

## 结构

- `schema/model.schema.json`：模型 JSON 的 JSON Schema（编辑器提示用；权威校验器为 `server/internal/modelimport` 的 Go 实现）。
- `schema/manifest.schema.json`：manifest JSON 的 JSON Schema。
- `examples/synthetic_character.json`、`examples/synthetic_character.manifest.json`：由 `tools/model-import` 合成 fixture + 示例改形配置生成的示例产物，Go 测试会校验其与工具输出同步。
- `examples/synthetic_vehicle.json`、`examples/synthetic_weapon.json` 及对应 manifest：T35 合成载具/第一人称武器 fixture（手写合成数据，非原版资源）；registry 保留 `character` / `weapon` / `vehicle` 旧键兼容。
- `characters/*.json` + `*.manifest.json`：5 个兵种人物模型（`assault` / `medic` / `engineer` / `support` / `recon`），7 关节骨骼 + `idle`/`run` 动画；4 个材质分区（`primary/detail/accent/team`）与队伍标识部件。
- `weapons/*.json` + `*.manifest.json`：47 把武器模型（9 类：AR 13、Carbine 2、PDW 3、SMG 6、LSG 2、LMG 2、DMR 5、Sniper 7、Pistol 7），第一/第三人称按 `weapon:<id>` 使用；3 个材质分区（`primary/detail/accent`），含瞄具/枪口/弹匣/握把/枪托/脚架等细节。
- `vehicles/*.json` + `*.manifest.json`：3 个载具模型（`apc` / `truck` / `helicopter`），10/8/4 关节（APC 8 轮、卡车 6 轮、直升机主/尾旋翼）与 `idle`/`run` 动画；4 个材质分区与队伍识别条/徽标。
- `registry.json`：客户端模型槽位到 manifest 的映射（`battlebit.model-registry/v1`），共 58 条：`character:<class>` 5 + `weapon:<id>` 47 + `vehicle:<type>` 3 + 旧 `character`/`weapon`/`vehicle` 3。
- `baked/models.baked.json`：客户端构建期烘焙产物（`battlebit.model-baked-bundle/v1`），由 `client/scripts/bake-models.ts` 从 registry → manifest → 模型 JSON 生成，包含 LOD0 合并几何、skin 权重/关节、材质、可选分区顶点色 `colors`（RGBA，A=队伍色遮罩）、动画帧表与 VAT 数据（每个动画帧每关节 4 个 RGBA 矩阵列纹素）；几何量化到 4 位小数、数值数组紧凑序列化控制包体。构建命令：`npm run bake:models`（`npm run build` 自动运行；`npm run bake:models:check --workspace client` 校验一致性）。管线说明见 `docs/dev/model-rendering.md`、`docs/dev/visual-b.md`。
- T36 模型由确定性生成器 `server/internal/modelgen`（`project-model-gen/1.3`，#151 起）生成 raw-unpack 中间文档后，走 `modelimport` 导入/改形管线产出；来源如实记录为 `project_generated`（本机无原版游戏资源，未使用/未伪造原版转换来源）。分析报告见 `docs/dev/model-assets-report.md`。

## 模型 JSON（`battlebit.model/v1`）

| 字段 | 说明 |
| --- | --- |
| `schemaVersion` | 固定 `battlebit.model/v1` |
| `name` / `type` | 模型名；类型为 `character` / `weapon` / `vehicle` / `prop` |
| `metadata` | 描述、标签、`usedAnimations`（供裁剪未用动画） |
| `nodes` | 场景节点树，`parent=-1` 为根 |
| `meshes` | 索引三角形网格：`positions`、`normals`、`uvs`（与顶点等长）、`indices`（长度为 3 的倍数且不越界）、`material` 索引、可选 `skin`（每顶点最多 4 组 `joints`/`weights`，权重和为 1） |
| `materials` | 材质槽：基础色/金属度/粗糙度与 `textures[{slot, uri}]`，`uri` 仅允许 `procedural://`、`cc0://` |
| `skeleton` | 可选骨架：关节名、父关节、位移/旋转/缩放 |
| `animations` | 关节关键帧动画：`name`、`duration`、通道（`translation`/`rotation`/`scale`） |
| `lods` | LOD 组：`level`（从 0 递增）、`screenRatio`、`meshes` 索引 |
| `attachments` | 附件：`name`、`node`、`kind`、`used` |
| `bounds` | 所有顶点包围盒（导入/改形后自动重算） |

## Manifest（`battlebit.model-manifest/v1`）

示例见 `examples/synthetic_character.manifest.json`，关键字段：

- `source.kind`：`local_game_unpack`（本地离线转换）、`synthetic_fixture`（合成测试 fixture）或 `project_generated`（确定性项目生成器，无原始游戏资源）
- `source.gameVersion`：来源游戏版本
- `source.inputName` / `source.inputSha256`：原始中间文档名与哈希（不保存原始内容）
- `model`：模型名/类型、相对路径 `file`（禁止绝对路径与 `..`）、SHA-256、schema 版本、顶点/三角形数量与 LOD 数量
- `changes[]`：每项改动（`rule` + `summary`），如生成记录 `generate_raw`、导入 `import_raw`、重命名、材质简化、贴图替换/剥离、比例调整、减面（`uniform`/`cluster`/`collapse`）、删除动画/附件
- `compliance.rawGameAssetsIncluded`：必须为 `false`；附带风险声明

## T36 生成/改形与校验命令

```bash
cd server
go run ./cmd/model-gen -dir ../shared/models          # 确定性生成 55 模型 + manifest + registry
go run ./cmd/model-gen -dir ../shared/models -check   # 校验产物与提交一致
go run ./cmd/model-import verify -dir ../shared/models
cd ..
npm run bake:models
```

真实原版离线包（`.raw.json`）转换路径：`./tools/model-import/model-import.sh import -in <本地 raw.json> -config <shape.json> -out shared/models/<type>/<id>.json -source-kind local_game_unpack -game-version 2.2.5-hotfix`；原始 `.glb/.uasset/.pak/.png/.dds` 等永不入库。

## 校验命令

```bash
./tools/model-import/model-import.sh validate -model shared/models/examples/synthetic_character.json -manifest shared/models/examples/synthetic_character.manifest.json
./tools/model-import/model-import.sh verify -dir shared/models
```

`verify` 会检查：目录内无禁止扩展名的原始/二进制资源、manifest 合法且与模型哈希/统计一致、模型 schema 合法、每个模型文档都有对应 manifest、无 raw 解包文档混入。CI 的 `go test ./...` 会自动运行这些检查的对应测试（仅依赖合成 fixture）。
