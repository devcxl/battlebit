# 地图烘焙管线（T3 / Issue #55）

地图数据的唯一来源是 `shared/maps/<map>/source.json`。统一 Go 工具从同一份 source 确定性烘焙出：

- 服务端碰撞包：`shared/maps/<map>/baked/collision.json`
- 客户端渲染包：`shared/maps/<map>/baked/render.json`

两个包都带 `sourceHash` 与各自的 `contentHash`，重复烘焙字节完全一致；CI 通过固定期望哈希与 `map-tool verify` 双重校验。

## 目录

```text
shared/maps/
├── prefabs.json                 # 共享 prefab 库（建筑/掩体/楼梯/柱等部件定义）
└── training-400m/
    ├── source.json              # 旧 400m 地图转换后的统一 source
    └── baked/
        ├── collision.json       # 服务端碰撞包（入库，供后续任务消费）
        └── render.json          # 客户端渲染包（入库，T11 消费）
tools/map-import/
└── convert-legacy-world.mjs     # legacy/src/config/world.ts -> source.json 转换脚本
server/internal/mapbake/         # source/prefab 校验 + 确定性烘焙
server/internal/mapcollision/    # 碰撞包运行时查询（高度场/空间哈希/射线/AABB 扫掠）
server/cmd/map-tool/             # bake / verify / hashes CLI
```

## Source 格式（`source.json`）

| 字段 | 说明 |
| --- | --- |
| `formatVersion` | 当前为 `1` |
| `id` / `name` / `description` | 地图标识与展示名 |
| `terrain.size` | 地形边长（米，正方形），**参数化**，不假设 400m |
| `terrain.playableSize` | 可玩区边长（米），缺省等于 `size` |
| `terrain.resolution` | 高度场采样间距（米，默认 2）；`size / resolution` 必须为正整数 |
| `terrain.heightmap` | 高度场来源，二选一：程序化或高度图引用 |
| `prefabLibrary` | prefab 库路径，相对 source 文件所在目录（如 `../prefabs.json`） |
| `instances[]` | prefab 实例：`{id, prefab, position:[x,y,z], yawDeg?}` |
| `controlPoints[]` | 据点：`{id, name, position:[x,y,z], radius}` |
| `spawnZones[]` | 出生区：`{id, team:"blue"\|"red", min:[x,y,z], max:[x,y,z], points:[[x,y,z],...]}` |
| `vehicleSpawns[]` | 载具点：`{id, team, vehicle, position:[x,y,z], yawDeg?}` |

### 高度场来源

- 程序化：`{"kind":"procedural","generator":"flat"|"hills","seed":1337,"baseHeight":0,"amplitude":0,"frequency":0.02}`
  - `flat`：所有采样点等于 `baseHeight`。
  - `hills`：基于 `seed` 的确定性值噪声（3 个八度），值域 `baseHeight ± amplitude`，结果量化到 1mm。
- 高度图引用：`{"kind":"reference","path":"heights.f32"}`
  - 文件相对地图目录，小端 float32 原始数组，行主序（z 外层、x 内层），长度 `(size/resolution + 1)^2`。
  - 采样点从 `(-size/2, -size/2)` 开始，步长 `resolution`，`+Y` 向上。

## Prefab 格式（`prefabs.json`）

```json
{
  "formatVersion": 1,
  "prefabs": [
    {
      "id": "crate-3x1.5x3",
      "kind": "crate",
      "tags": ["destructible"],
      "parts": [
        {
          "id": "body",
          "material": "wood",
          "localBox": {"min": [-1.5, 0, -1.5], "max": [1.5, 1.5, 1.5]},
          "collidable": true,
          "destructible": true,
          "hp": 150,
          "debris": [{"min": [-1.5, 0, -1.5], "max": [0, 0.75, 0]}]
        }
      ]
    }
  ]
}
```

- 部件 `localBox` 以实例原点（底面中心）为参考系，实例按 `position` 平移、`yawDeg` 绕 Y 轴旋转。
- `destructible: true` 要求 `hp > 0`；`debris` 为预破碎碎块局部盒（供后续破坏与客户端碎块表现复用）。
- `collidable: false` 的部件不进入服务端碰撞包。

## 烘焙产物

### 内容哈希

- `sourceHash` = SHA-256(`"battlebit-map-source-v1\nsource:"` + 规范化 source JSON + `"\nprefabs:"` + 规范化 prefab 库 JSON)。
- `contentHash` = SHA-256(清空 `contentHash` 字段后，整个包的紧凑 JSON)。`mapcollision.LoadCollision` 载入时会校验碰撞包 `contentHash`。
- 序列化统一使用固定字段顺序 + 2 空格缩进的 JSON，末尾换行；同一 source 重复烘焙产物字节与哈希一致。

### 服务端碰撞包（`collision.json`）

- `terrain`：`{size, resolution, samplesPerSide, heights[]}`，高度场行主序（z 外层、x 内层）。
- `bounds`：地形与静态盒体的整体包围盒。
- `playableSize`、`spatialHash.cellSize`（固定 8m，仅作元数据；运行时按包内值参数化构建）。
- `staticBoxes[]`：每个可碰撞 prefab 部件展开为一个世界空间盒体：`{id:"<instanceId>/<partId>", instanceId, prefabId, partId, min, max, destructible, hp?, material}`。
- `controlPoints` / `spawnZones` / `vehicleSpawns` 原样带入，供规则与载具系统使用。

### 客户端渲染包（`render.json`，供 T11 消费）

- `terrain`、`bounds`、`playableSize` 同上，客户端可直接按高度场生成地形网格。
- `chunkSize`：固定 `128`（米）。
- `chunkGrid`：`{minX, minZ, countX, countZ}`；chunk 坐标 = `floor(worldX / 128)`、`floor(worldZ / 128)`。
- `chunks[]`：覆盖地形范围的全部 chunk（含空 chunk）：
  - `id: "<cx>_<cz>"`、`coord: [cx, cz]`、`origin: [cx*128, 0, cz*128]`、`size: 128`
  - `instances[]`：与此 chunk 相交的 prefab 实例 `{id, prefabId, position, yawDeg?, bounds}`；跨越多个 chunk 的大实例会出现在每个相交 chunk 中（按实例 id 去重渲染）。
- `prefabs[]`：本图实际用到的 prefab 完整定义（含部件 `localBox`、材质、HP、预破碎碎块），客户端无需另读 prefab 库即可渲染。
- `controlPoints` / `spawnZones` / `vehicleSpawns` 一并输出，便于调试叠加层定位。
- 本包只描述静态世界；可破坏部件的运行时状态（位图/坍塌/废墟）由服务端权威同步，碎块不参与碰撞。

## 碰撞查询接口（`server/internal/mapcollision`）

`LoadCollision(data)` / `NewWorld(pkg)` 后提供：

- `HeightAt(x, z)`：高度场双线性采样，越界钳制到地图边缘。
- `QueryBoxes(min, max)`：静态盒体空间哈希（8m 单元，3D cell key，参数化无硬编码偏移）。
- `Raycast(origin, dir, maxDist)`：方向内部归一化；静态盒体走 3D DDA + slab 求交，地形走高度场 2D DDA + 二分求穿越点；返回最近命中 `{T, Point, Kind:"terrain"|"box", BoxID}`。
- `MoveBox(pos, halfWidth, height, delta, maxStep)`：玩家胶囊近似 AABB（`pos` 为脚底中心），X→Z→Y 逐轴扫掠 + 子步防穿墙（子步长 = 0.8×halfWidth，最小 0.05m），支持 `maxStep` 以内台阶自动上步（默认 `DefaultRadius=0.35`、`DefaultHeight=1.7`、`DefaultMaxStep=0.4`）；返回最终位置与各轴阻挡/上步标记。

所有尺寸、高度采样与空间哈希单元都由碰撞包数据参数化，测试覆盖 400m、600m、1024m 等尺寸。

## 旧 400m 地图转换记录

转换脚本：`node tools/map-import/convert-legacy-world.mjs`（读取 `legacy/src/config/world.ts`，去除 TS 类型后用 `vec3`/`aabb` 求值，再映射到统一格式，输出 `shared/maps/training-400m/source.json`）。

| legacy 数据 | 新格式映射 |
| --- | --- |
| `size=400`、地面平面 `y=0` | `terrain.size=400`、`playableSize=400`、`resolution=2`、`heightmap=procedural/flat/seed=1337` |
| 21 个静态盒体（无量纲类型字段） | 按包围盒尺寸 + 是否可破坏映射到 prefab 实例；实例位置 = 盒体底面中心 |
| `center-cover-1`（8×2×4，可破坏，8 碎块） | prefab `center-cover-8x2x4`（HP 400、concrete、8 debris 与 legacy fractures 一致） |
| `center-cover-2`（4×2×8） | prefab `center-cover-4x2x8` |
| 南北墙（40×4×2）、东西墙（2×4×40） | prefab `wall-40x4x2` / `wall-2x4x40` |
| 南北建筑（16×5×15） | prefab `building-16x5x15` |
| 东西平台（10×2×20） | prefab `platform-10x2x20` |
| 4 个 crate（3×1.5×3，可破坏，8 碎块） | prefab `crate-3x1.5x3`（HP 150、wood、8 debris 与 legacy fractures 一致） |
| 3 级楼梯（4×0.5×4，y=0/0.5/1） | prefab `stairs-step-4x0.5x4`，实例保留各自 y 位置（台阶高 0.5m，超过 0.4m 自动上步阈值，与 legacy 一致需跳跃/后续调整） |
| 4 根 A 点柱（2×3×2） | prefab `pillar-2x3x2` |
| 3 个据点坐标 | `controlPoints` A/B/C，半径 18m（设计参数） |
| 蓝/红各 4 个出生点 | `spawnZones` 按队伍合并为 zone（点包围盒外扩 10m，限制在地图内；保留原始 `points`） |
| 无载具 | `vehicleSpawns: []` |

Prefab HP（400/150 等）、据点半径 18m、出生区外扩 10m 均为本项目设计参数，不是 BattleBit 官方数值；后续平衡可在 `prefabs.json` / `source.json` 调整并重烘焙。

## 烘焙与校验命令

```bash
# 重新生成旧 400m source（若 legacy world.ts 变更）
node tools/map-import/convert-legacy-world.mjs

# 烘焙（默认输出到 <source 所在目录>/baked）
cd server
go run ./cmd/map-tool bake --source ../shared/maps/training-400m/source.json

# 校验已入库产物与最新 source 烘焙结果逐字节一致（CI 门禁）
go run ./cmd/map-tool verify --source ../shared/maps/training-400m/source.json

# 只打印哈希
go run ./cmd/map-tool hashes --source ../shared/maps/training-400m/source.json
```

## CI 哈希门禁与更新流程

CI（`.github/workflows/ci.yml`）执行：

1. `go test ./...`：`internal/mapbake` 测试固定断言 `training-400m` 的 `sourceHash`、`collision.contentHash`、`render.contentHash`，并校验重复烘焙字节一致、入库产物等于现场烘焙结果；`internal/mapcollision` 测试覆盖双线性采样、空间哈希、DDA+slab 射线、AABB 扫掠与台阶、参数化尺寸。
2. `go run ./cmd/map-tool verify --source ../shared/maps/training-400m/source.json`：校验入库 `baked/*.json` 与重新烘焙完全一致。

修改 `source.json` / `prefabs.json` 或烘焙逻辑后必须显式更新哈希门禁：

1. 运行 `go run ./cmd/map-tool bake --source ../shared/maps/training-400m/source.json` 重写 `baked/`。
2. 运行 `go run ./cmd/map-tool hashes --source ...` 获取新哈希。
3. 更新 `server/internal/mapbake/bake_test.go` 中的 `expectedLegacySourceHash` / `expectedLegacyCollisionHash` / `expectedLegacyRenderHash` 三个常量（在同一提交中显式体现变更）。
