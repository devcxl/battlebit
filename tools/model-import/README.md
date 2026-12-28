# tools/model-import

离线模型导入、改形与 manifest 校验工具链（T34 / ADR-8 / 规格 §5.2.1）。

工具实现位于 `server/internal/modelimport`（schema、校验、导入与改形管线）与 `server/cmd/model-import`（CLI），随现有 `go test ./...` / `go build ./...` 在 CI 中自动验证。

## 合规边界

- **原始游戏资源不入库、不分发**：原始解包模型、贴图、音频、游戏包（如 `.glb/.gltf/.fbx/.uasset/.pak/.png/.dds` 等）以及解包工具本身只允许在本地离线使用，不得提交到仓库或打包进构建产物。
- 仓库中只保留转换并改形后的自有 JSON 模型（`shared/models/`）、schema/校验代码、manifest 与本目录的合成 fixture/配置。
- 贴图引用只允许 `procedural://` 或 `cc0://` 方案；原始贴图引用（`original://...`）会被校验器拒绝，改形阶段必须去除或替换。
- `model-import verify` 会扫描模型目录，拒绝禁止扩展名的原始/二进制资源、未关联 manifest 的模型、manifest 与模型哈希不一致，以及声明包含原始资源的 manifest。
- 改形降低相似度但不当然消除版权/衍生作品风险；公开发布或商业化前需做授权与法务评估（见 ADR-8 与 manifest 的风险声明）。

## 目录

```text
tools/model-import/
├── config/shape.example.json                 # 改形规则示例
├── fixtures/synthetic_character.raw.json     # 手写合成 fixture（非原版资源）
├── model-import.sh                           # 薄封装脚本（调用 Go CLI）
└── README.md
server/internal/modelgen + server/cmd/model-gen  # T36 确定性模型集生成器（5 人物/47 武器/3 载具）
shared/models/{characters,weapons,vehicles}/    # T36 改形产物 + manifest（source.kind=project_generated）
```

`shared/models/examples/` 中存放由该 fixture + 示例配置生成的示例产物与示例 manifest；Go 测试会校验它们保持同步。

## 使用

从仓库根目录运行：

```bash
# 导入 raw 中间文档 -> 改形 -> 校验 -> 写模型与 manifest
./tools/model-import/model-import.sh import \
  -in tools/model-import/fixtures/synthetic_character.raw.json \
  -config tools/model-import/config/shape.example.json \
  -out shared/models/examples/synthetic_character.json \
  -manifest shared/models/examples/synthetic_character.manifest.json

# 校验模型与 manifest（含哈希、来源、改动记录、合规标记）
./tools/model-import/model-import.sh validate \
  -model shared/models/examples/synthetic_character.json \
  -manifest shared/models/examples/synthetic_character.manifest.json

# 对整个模型目录做合规与一致性校验（CI/本地门禁）
./tools/model-import/model-import.sh verify -dir shared/models

# T36：重新生成/校验项目自有完整模型集（5 兵种 + 47 武器 + 3 载具 + registry）
cd server
go run ./cmd/model-gen -dir ../shared/models
go run ./cmd/model-gen -dir ../shared/models -check
go run ./cmd/model-import verify -dir ../shared/models

# 对已有合法模型再次改形（例如只做重命名/删动画）
./tools/model-import/model-import.sh shape \
  -in shared/models/examples/synthetic_character.json \
  -out /tmp/reshaped.json \
  -config tools/model-import/config/shape.example.json \
  -game-version 2.2.5-hotfix \
  -source-kind local_game_unpack
```

也可以直接在 `server/` 下运行 `go run ./cmd/model-import ...`。

## Raw 中间文档

本地解包适配器（不入库）应输出 `schemaVersion: "battlebit.raw-unpack/v1"` 的 JSON 中间文档，字段与自有模型 schema 基本一致，额外包含：

- `sourceKind`: `local_game_unpack`、`synthetic_fixture` 或 `project_generated`
- `gameVersion`: 来源游戏版本（如 `2.2.5-hotfix`）

中间文档可暂存 `original://...` 贴图引用，改形阶段必须去除/替换后才会通过校验。合成 fixture 只用于测试，不依赖任何原版游戏文件。

## 改形规则（JSON 配置）

示例见 `config/shape.example.json`，字段均可选，按以下顺序执行：

| 配置 | 作用 |
| --- | --- |
| `renames.nodes / bones / materials` | 重命名节点、骨骼、材质槽 |
| `materials.remap` | 材质槽简化：合并/重映射材质，并自动丢弃未被网格引用的材质槽 |
| `textures.policy` | `strip` 清空全部贴图引用；`replace` 按 `replacements` 替换，未匹配的原始引用默认剥离；空策略也会剥离原始引用并保留 `procedural://`/`cc0://` |
| `textures.replacements` / `keepUnmatched` | 原贴图引用到 `procedural://`/`cc0://` 的映射；`keepUnmatched=true` 时遇到未匹配原始引用直接报错 |
| `proportions.scale / nodeScale` | 比例与细节调整：全局或按节点缩放顶点位置、重算法线并同步骨骼位移 |
| `simplify.triangleRatio / minTriangles / strategy` | 减面：`uniform`（默认，均匀采样三角形）、`cluster`（网格顶点聚类）或 `collapse`（最短边折叠，T36 生成模型使用，保持低模闭合轮廓）；压缩/重映射顶点、法线、UV、骨骼权重 |
| `animations.remove / keep / removeUnused` | 移除显式指定、不在保留列表、或未被 `metadata.usedAnimations` 引用的动画 |
| `attachments.remove / removeUnused` | 移除显式指定或 `used=false` 的附件 |

改形完成后会重新计算包围盒并执行完整 schema 校验；任何导致非法模型（索引越界、重复命名、非归一权重、非法贴图 URI 等）的配置都会失败。

## 输出

- 模型 JSON：`schemaVersion: "battlebit.model/v1"`，包含几何（顶点/法线/UV/索引）、骨骼权重、动画、材质槽、LOD、附件与元数据，结构说明见 `shared/models/README.md` 与 `shared/models/schema/`。
- manifest JSON：`schemaVersion: "battlebit.model-manifest/v1"`，包含来源（`local_game_unpack` / `synthetic_fixture` / `project_generated`）、游戏版本、输入哈希、模型文件相对路径与 SHA-256、逐项改动记录，以及 `compliance.rawGameAssetsIncluded=false`。

## 真实原版离线包接入（合规边界）

本机没有原版游戏资源时，仓库交付 `project_generated` 模型集（由 `model-gen` 确定性生成，来源如实记录，不伪造原版转换）。拿到本地原版离线解包产物后：

1. 本地解包适配器输出 `battlebit.raw-unpack/v1` JSON（放 `/tmp` 等仓库外目录，不入库）；
2. 用 `model-import import`（或 `shape`）配合改形配置产出 `shared/models/<type>/<id>.json` 与 manifest，`-source-kind local_game_unpack -game-version <版本>`；
3. 确保去原贴图引用（`procedural://`/`cc0://`）、重命名、减面、材质简化、比例/细节调整与动画/附件裁剪均执行并写入 manifest；
4. 运行 `model-import verify` 与 `npm run bake:models`（若正式切换为 `local_game_unpack` 产物，需要同步调整 `model-gen -check`/CI 策略，避免把本地原版输入纳入仓库）。

原始模型/贴图/游戏包（`.glb/.gltf/.fbx/.uasset/.pak/.png/.dds` 等）与解包工具本身永远不入库、不随构建产物分发。

## 测试

```bash
cd server
go test ./...
```

测试仅使用合成 fixture 与临时目录，不读取任何原版游戏文件。覆盖：

- 合成 fixture 完整 `import -> shape -> validate -> manifest` 流程与示例产物同步；
- 改形规则可配置（重命名、减面比例、材质合并/丢弃、贴图替换/剥离、比例缩放、动画/附件裁剪）；
- manifest 来源/版本/改动/哈希校验；
- `verify` 拒绝原始游戏二进制资源（如 `.glb`）入库、拒绝原始 resource 声明与未关联模型。
