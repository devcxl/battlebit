# 2km 新图 Saltline 与调试叠加层（T33 / Issue #85）

本任务新增官方 128v128（256 人）Conquest 地图 `saltline-2km`、对应 Room 配置与客户端开发模式调试叠加层；旧 400m 训练图保留为 ≤32 人调试房。所有地图尺寸、可玩边界、地形高度、据点、出生区、载具点均由 `source.json` 烘焙包驱动，服务端与客户端不硬编码 400m 常量。

## 地图内容（`shared/maps/saltline-2km`）

- 源格式：`source.json`（`prefabLibrary: "../prefabs-2km.json"`，**独立 prefab 库**，不改动 `prefabs.json`，因此旧 400m 的 source/collision/render 哈希保持不变）。
- 可由脚本确定性重建：`node tools/map-import/generate-saltline-2km.mjs`（高度采样与 Go `hills` 生成器一致）。
- 地形：`size=2048`（2km×2km），`playableSize=1536`（约 1.5km 可玩区），高程场 `resolution=2`（2m 碰撞高度场，1025×1025 采样），`renderResolution=4`（客户端渲染网格 4m 采样，控制 256 个 128m chunk 的可见三角形预算）；程序化 `hills`（seed 20261228、baseHeight 4、amplitude 5、frequency 0.0015）。
- 5 个据点（`initialOwner` 为新增可选字段）：

| 据点 | 名称 | 位置 (x,z) | 半径 | 初始归属 |
| --- | --- | --- | --- | --- |
| A | Harbor | (-500, -420) | 70 | blue |
| B | Quarry | (-120, 120) | 65 | neutral |
| C | Crossroads | (220, -220) | 70 | neutral |
| D | Ridge | (-300, 480) | 75 | neutral |
| E | Airfield | (480, 420) | 80 | red |

- 两端出生区：`blue-spawn` 西侧 x∈[-716,-566]、z∈[-104,104]；`red-spawn` 东侧镜像 x∈[566,716]，各 8 个出生点。
- 载具点 8 个（双方各 2 装甲车 `apc`、1 卡车 `truck`、1 直升机 `helicopter`），`cooldownSeconds` 为新增可选字段（120/180/240）。
- 155 个 prefab 实例：双方基地与 5 个据点周边的仓库/民居/掩体/瞭望塔/集装箱/屏障/木箱/树木。新增 prefab 定义在 `prefabs-2km.json`：`tree-pine`、`house-12x5x10`、`warehouse-24x8x16`、`bunker-10x3.5x8`、`barrier-4x1.2x1`、`container-6x2.6x2.5`、`watchtower-4x9x4`（另复用 crate/pillar）。
- 烘焙产物：`baked/collision.json`（261 个静态盒体，其中 202 个可破坏部件）与 `baked/render.json`（256 个 128m chunk、8 个实际使用 prefab）。重复烘焙字节与哈希一致，固定期望哈希在 `server/internal/mapbake/bake_test.go`。
- 旧 `training-400m` 调试图在 T30 增加 2 个运输卡车刷点（`blue-truck-1`/`red-truck-1`）、T32 再增加 2 个直升机刷点（`blue-heli-1`/`red-heli-1`，冷却 240s）、T31 再增加 2 个装甲车刷点（`blue-apc-1`/`red-apc-1`，冷却 120s，朝向地图中心）并同步重烘焙，固定哈希已更新；其余内容不变。

### 新增可选 Source/Baked 字段（旧格式兼容）

| 字段 | 说明 |
| --- | --- |
| `terrain.renderResolution` | 可选，客户端地形渲染采样间距（米，须为 `resolution` 的正整数倍且整除 `size`）；缺省等于 `resolution`，旧 400m 包不包含该字段，哈希不变。 |
| `controlPoints[].initialOwner` | 可选，`neutral` / `blue` / `red`；缺省按 neutral 展示。 |
| `vehicleSpawns[].cooldownSeconds` | 可选非负整数刷新冷却（秒）。 |

## 烘焙与 CI 门禁

```bash
# 重新生成新图 source（若调整生成参数/布局）
node tools/map-import/generate-saltline-2km.mjs
# 烘焙与校验两张图
cd server
go run ./cmd/map-tool bake   --source ../shared/maps/saltline-2km/source.json
go run ./cmd/map-tool verify --source ../shared/maps/training-400m/source.json
go run ./cmd/map-tool verify --source ../shared/maps/saltline-2km/source.json
go run ./cmd/map-tool hashes --source ../shared/maps/saltline-2km/source.json
```

CI（`.github/workflows/ci.yml`）除 `go test ./...` 固定哈希门禁外，分别 verify 两张地图。当前固定哈希：

- `sourceHash`: `38b84f9631464955ee61884314ec5a2ef31067882933a68d0f8e03c6b89d0531`
- `collision.contentHash`: `53e6c107c2bb86bbc34cafd617b2cedd2e37d2cfa293d5940a5fa770b4052f81`
- `render.contentHash`: `a75e374d23a9dfe0e53a58d12860c1cf3e53fe56e5ab4de3c83080d9f79c12be`

## 服务端 Room 配置

`server/internal/game` 提供两个官方预设（`RoomPoolConfigForPreset`），并支持 `GAME_ROOM_*` 单项覆盖：

| 预设 | Map | Mode | MaxPlayers | FullPolicy | MaxRooms | InitialRooms |
| --- | --- | --- | --- | --- | --- | --- |
| `debug-400m`（默认） | `training-400m` | `conquest` | 32 | `queue` | 8 | 1 |
| `conquest-256` | `saltline-2km` | `conquest-256` | 256 | `new_room` | 4 | 1 |

- 环境变量：`GAME_ROOM_PRESET=debug-400m|conquest-256`，可选覆盖 `GAME_ROOM_MAP`、`GAME_ROOM_MAP_PATH`、`GAME_ROOM_MODE`、`GAME_ROOM_MAX_PLAYERS`、`GAME_ROOM_FULL_POLICY`、`GAME_ROOM_MAX_ROOMS`、`GAME_ROOM_INITIAL_ROOMS`、`GAME_ROOM_EMPTY_RECLAIM_DELAY`。
- 地图碰撞包解析：`RoomTemplate.MapPath` 优先；其次 `game.Config.MapPath`（`GAME_MAP_PATH`）；否则按 `RoomTemplate.Map` 查找 `shared/maps/<map>/baked/collision.json`（`room.FindMapPath`）。所有房间共享模板，尺寸/据点/出生区/载具点来自其碰撞包。
- 测试：`TestOfficialRoomPresets`、`TestConquest256RoomConfigUsesSaltlineMap` 验证 256 人房配置、`saltline-2km` 碰撞包与完整元数据；既有 `roompool_test.go` 验证 400m 32 人调试房/排队/回收仍通过。

## 客户端地图加载

- 注册表：`client/src/render/map-registry.ts`，内置 `training-400m`（默认）与 `saltline-2km`；两图渲染/碰撞包已改为 #164 的紧凑懒加载（`render.meta.json` + `terrain.bin.gz` + `source.order.json`，按地图 id 按需 fetch，不进入首屏 bundle），详见 `docs/dev/client-loading-budget.md`。`loadWorldPackageFromUrl(url)` 复用 `fetchWorldPackage` 可加载任意烘焙渲染包。
- URL 参数：`?map=saltline-2km`（缺省 `training-400m`）与 `?debug=1`；调试面板内也提供地图切换链接。
- 渲染器按包参数自适应：地形尺寸/可玩边界/机位（`camera-presets.ts` 按地形尺寸与据点/出生区生成）、雾距、相机远裁剪面、轨道相机最大距离与移动速度；地形 chunk 按 `terrain.renderResolution` 采样；128m chunk 材质合批与 `InstancedMesh` 适用于两张图。

## 调试叠加层（开发模式）

- 开启方式：
  - URL：`?debug=1`，可选 `&layers=collision,heightfield,controlPoints,spawnZones,vehicleSpawns` 或 `layers=all`；不带 `layers` 时全部图层开启。
  - 键盘：`F3` 切换叠加层总开关。
  - UI：右侧「调试叠加层」面板可切换总开关与每个图层（`data-testid="debug-toggle"` / `debug-layer-*`），并显示各层数据计数。
  - 控制台：`window.__worldDebug.getDebug()`、`setDebugEnabled(bool)`、`setDebugLayer(layer,bool)`、`toggleDebugLayer(layer)`、`getDebugRenderInfo()`。
- 图层内容（`client/src/render/debug-overlay.ts`）：
  - `collision`：从渲染包按与烘焙相同算法还原静态盒体（去重 chunk 引用），可破坏部件橙色、静态部件青色。
  - `heightfield`：地形高度场自适应密度网格线（2km 图 4,900 线段）。
  - `controlPoints`：据点圆圈（半径）与中心立杆，按初始归属着色。
  - `spawnZones`：出生区盒体与出生点十字标记（蓝/红）。
  - `vehicleSpawns`：载具点盒体 + 朝向箭头（蓝/红）。
- 统计隔离：调试叠加层为独立 `THREE.Scene`，在主场景渲染并采集 GPU 统计后清除深度单独绘制；主渲染 `drawCalls`/`triangles`（`computeFrameStats` 与 `stats.gpu`）不含叠加层，叠加载荷在 `debug.render` / `getDebugRenderInfo()` 单独记录，UI 明确标注“不计入主渲染统计”。

## 测试覆盖

- Go：`internal/mapbake` 新图确定性烘焙/固定哈希门禁/内容完整性（尺寸、256 chunk、5 据点含初始归属、2 出生区、8 载具点含 apc/truck/helicopter/冷却、静态/可破坏盒体）；`internal/mapcollision/saltline_test.go` 碰撞加载/高度场/盒体查询/射线/据点/出生区/载具点；`internal/game` 预设与 256 房间；旧 400m 哈希与测试未改动。
- Client：`world-loader.test.ts` 新图加载与字段校验；`map-registry.test.ts` 地图注册与 URL 参数；`chunk-builder.test.ts` 256 chunk/4m 渲染采样/InstancedMesh/预算；`debug-overlay.test.ts` 碰撞盒还原/图层计数/开关/URL 参数；`DebugOverlayControls.test.tsx` 面板开关经 CommandBus 映射；渲染清单见 `docs/dev/render-check-2km.md`。
