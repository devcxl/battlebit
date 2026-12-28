# shared/models

人物/枪械/载具的**改形后自有 JSON 模型数据**与 manifest（ADR-8、规格 §5.2.1）。

> 合规边界：本目录只允许存放转换并改形后的 JSON 模型数据与 manifest。原始游戏/解包资源（`.glb/.gltf/.fbx/.uasset/.pak/.png/.dds` 等）不入库、不随构建产物分发；贴图只允许 `procedural://` 或 `cc0://` 引用。改形降低相似度但不保证免责，公开发布或商业化前需法务评估。

## 结构

- `schema/model.schema.json`：模型 JSON 的 JSON Schema（编辑器提示用；权威校验器为 `server/internal/modelimport` 的 Go 实现）。
- `schema/manifest.schema.json`：manifest JSON 的 JSON Schema。
- `examples/synthetic_character.json`、`examples/synthetic_character.manifest.json`：由 `tools/model-import` 合成 fixture + 示例改形配置生成的示例产物，Go 测试会校验其与工具输出同步。
- `examples/synthetic_vehicle.json`、`examples/synthetic_weapon.json` 及对应 manifest：T35 合成载具/第一人称武器 fixture（手写合成数据，非原版资源）。
- `registry.json`：客户端模型槽位（`character` / `vehicle` / `weapon`）到 manifest 的映射（`battlebit.model-registry/v1`）。
- `baked/models.baked.json`：客户端构建期烘焙产物（`battlebit.model-baked-bundle/v1`），由 `client/scripts/bake-models.ts` 从 registry → manifest → 模型 JSON 生成，包含 LOD0 合并几何、skin 权重/关节、材质、动画帧表与 VAT 数据（每个动画帧每关节 4 个 RGBA 矩阵列纹素）。构建命令：`npm run bake:models`（`npm run build` 自动运行；`npm run bake:models:check --workspace client` 校验一致性）。管线说明见 `docs/dev/model-rendering.md`。
- 后续 T35/T36 的正式模型按 `shared/models/<type>/<name>.json` 与同目录 `<name>.manifest.json` 组织。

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

- `source.kind`：`local_game_unpack`（本地离线转换）或 `synthetic_fixture`（合成测试 fixture）
- `source.gameVersion`：来源游戏版本
- `source.inputName` / `source.inputSha256`：原始中间文档名与哈希（不保存原始内容）
- `model`：模型名/类型、相对路径 `file`（禁止绝对路径与 `..`）、SHA-256、schema 版本、顶点/三角形数量与 LOD 数量
- `changes[]`：每项改动（`rule` + `summary`），如重命名、材质简化、贴图替换/剥离、比例调整、减面、删除动画/附件
- `compliance.rawGameAssetsIncluded`：必须为 `false`；附带风险声明

## 校验命令

```bash
./tools/model-import/model-import.sh validate -model shared/models/examples/synthetic_character.json -manifest shared/models/examples/synthetic_character.manifest.json
./tools/model-import/model-import.sh verify -dir shared/models
```

`verify` 会检查：目录内无禁止扩展名的原始/二进制资源、manifest 合法且与模型哈希/统计一致、模型 schema 合法、每个模型文档都有对应 manifest、无 raw 解包文档混入。CI 的 `go test ./...` 会自动运行这些检查的对应测试（仅依赖合成 fixture）。
