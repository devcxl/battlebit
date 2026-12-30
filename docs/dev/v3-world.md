# V3 World：美术方向重置（#225）

关联：wayfinder 地图 #195、任务票 #225；前置 [v2-world.md](v2-world.md)。分支 `feat/v3-world`（基于 main `33e180f`）。
本票只改场景/美术/光照/地图生成与烘焙：`client/src/render/**` 的 golden 相关模块、`tools/map-import/generate-golden-frontline.mjs`、`shared/maps/golden-frontline` 及对应测试/文档。**未改** 第一人称枪/手（#226）、UI/`app.css`、角色 modelgen、音频、服务端规则/协议、旧图 `saltline-2km`/`training-400m` 数据。未新增外部资产，无新增版权素材；墙面细节贴图为运行时自生成 `DataTexture`。

## 1. 结论

- **视觉方向从「黄昏橙泥地 + 荧光玩具城」重置为「克制低饱和的白天军事小镇」**：温暖白色高位日光（`sunColor 0xfff4e2` / 强度 4.15 / offset `[104,148,78]`）、冷天光半球补光、蓝灰空气透视、程序化蓝天+柔和云带在所有档位统一可见；HDRI 仅作为 high/medium 的 PMREM IBL，不再把天空/色调压成灰白或黄昏橙。
- **auto/low 档不再昏暗橙泥地**：low/软件档跳过 HDRI/PMREM、法线/粗糙度与部分散件，但保留同一高空日光、更亮的半球补光（1.38）、程序化蓝天、地形 diffuse splat、街道/建筑/掩体/植被骨架。默认 auto 在软件渲染下自动落到 low，截图与 low 一致、明亮可读。
- **街道与小镇结构**：生成器在主干道两侧新增两排 2 层民居与街尾/后排房屋（实例 203 → 217，去除与新屋冲突的装饰松树）；场景叠加层新增连续人行道/路缘/排水篦、路灯、公交站、路牌/电箱、交通锥、院落围墙/木门、垃圾箱、轮胎堆、木材堆、集市棚、院落/广场/土路地面贴片；鸟瞰不再是空草地。
- **建筑立面升级**：民居改为双楼层立面（双层窗、阳台门、腰线/檐口/基座/转角收边、门廊雨棚、招牌、暖通外机、落水管、屋顶水箱/后棚、砖补丁/污渍）；仓库新增下层窗带、墙面标牌/污渍、双侧屋顶天窗与通风机、全部门/卷帘/钢梯/管线/屋顶设备；混凝土墙改用自生成低对比灰泥/模板缝贴图替换高对比 CC0 混凝土照片（近景不再像大理石/迷彩石）；集装箱/屋顶金属降低金属度与环境反射，去掉亮青与蓝色塑料感。
- **植被/配色/生活痕迹**：调色板整体降饱和（橄榄灰、炭黑、混凝土暖灰、沙土、暗松绿）；树冠改为更深的分层松树（prefab 方块树冠在 golden 跳过并由程序化松冠替换），灌木为多面体深绿灌丛；道路/地面保留并增强标线、裂缝、油渍、轮胎印、弹坑、瓦砾与 13 辆废车（含 4 辆镇边新增），外围村落剪影 56→64、松树/灌木/沙袋/拒马/铁丝网/油桶齐备。
- **预算/性能**：golden overlay 三角形 **151,068**（低于 V2 的 178,706）；基准 6 份报告 `ok=true`，`maxDrawCalls 206 < 400`、`maxTriangles 585,090 < 600,000`；`perf:budget` 5/5 PASS（dist 14.36 MiB ≤ 15 MiB，余量约 670 KB，未新增资产字节）；旧图回归 `ok=true`（12 份报告，maxDraw 81 / maxTris 395,778）。
- **验收**：独立栈 `bb-t225`（`GAME_ROOM_PRESET=golden`，HTTP 18115 / HTTPS 18415 / WT 14415，用完已 `down -v` 清理）真实 Chromium 1440×900 采集 auto/medium/high/low：0 page/console error、0 failed request、0 HTTP≥400；`npm test -- run` 123 files / 709 tests passed；`typecheck`/`build`/Go test+build/三图 `map-tool verify`/模型与音频资产 verify/`security-check` 全部通过。

## 2. 视觉规范（V3）

| 项目 | 规范 |
| --- | --- |
| 色彩主调 | 低饱和军事写实：橄榄灰 `#7f8373`、混凝土暖灰 `#b8b5aa/#cdc4b1`、砖红 `#b08570`、沥青炭黑 `#3c4246`、沙土 `#b2a482`、暗松绿 `#223429~#314831`；淘汰荧光绿、亮青、纯橙大色块 |
| 队伍色 | 蓝 `#3f7fb8` / 红 `#b54843` 仅用于旗帜、基地门架横幅、A/B/C 标识与 HUD；中立方旗用灰 `#a9b0a6`；场景不做大面积队伍色 |
| 材质 | 墙面：自生成 256px 灰泥/模板缝贴图 + 顶点色分级（低对比）、CC0 concrete 法线弱化到 0.28、粗糙度 1；金属：金属度 0.1/环境反射 0.16，低饱和褐/灰/橄榄色；玻璃：深色、低反射；地形：草地/泥地 diffuse splat，橄榄草占主导、泥地/压实土仅作斑块与道路/院落过渡 |
| 光照/天空 | 白天高位暖白主光（约 46° 高度角）+ 冷天光半球；暖蓝灰雾 `c9d8e4`（150→1250m）；程序化蓝天穹顶与云带所有档位可见；high/medium 用 HDRI 仅做 PMREM IBL（强度 0.42）；exposure 1.16、ACES；high 阴影 2048，medium 1024，low 无实时阴影但补光提升到 1.38 |
| 比例/密度 | 主街两侧 2 层民居（12×5×10m）连续围合，仓库 24×8×16m 作为街区地标，巷道/院落以围墙、木门、棚屋、垃圾箱、轮胎堆、废车、沙袋、拒马、铁丝网填充；A 点 36m 据点半径内保持十字路口 + 中央广场 + 四角掩体/集装箱/瞭望塔，外围 64 座建筑剪影 + 5 组筒仓 + 松林带 + 远山雾围合 |
| 细节层级 | 近景：窗框/窗台/百叶/玻璃/门扇/雨棚/阳台/AC/落水管/招牌/污渍/屋顶设备/路缘/路灯/标牌；中景：完整立面分层、院墙、车辆残骸、植被；远景：剪影 + 窗带 + 屋顶体块 + 雾。全档保留 main 结构/街道骨架，low 只裁剪贴图与散件不裁剪建筑/街道/远景观感 |

## 3. 每轮截图迭代（问题 → 修复）

截图自检均为 1440×900 Chromium + SwiftShader，本地预览与独立栈各多轮；只看真实渲染帧并读图。

1. **R1（首改）**：切白天光照 + 低饱和调色板 + 三层行道树/路灯/人行道/路牌/摊位/院落围墙/地面贴片。问题：天空仍灰白、建筑墙面因顶点色调过暗而近黑、远山/屋顶发蓝、树仍偏绿、低档无 IBL 偏暗。
2. **R2**：提亮调色板与日光（exposure 1.16 / sun 4.15 / hemi 1.08 / low 1.38）、压低 prefab 金属反射（metalness 0.1/env 0.16）、sky 改蓝、加小地图生成两排 2 层民居+街尾/后排屋、修复灌木多面体。问题：CC0 混凝土照片近景像大理石/迷彩石；屋顶天窗/仓库细节不够；低档仍偏灰；道路两侧人行道断成孤立块。
3. **R3**：用自生成低对比灰泥/模板缝墙贴图替换混凝土照片与 `fort_wall` 贴图；仓库加下层窗带/标牌/污渍；人行道改为连续；广场/院落/土路贴片打破草地；新增仓库默认屋顶天窗/通风机。问题：三角形从 179k 涨到 250k，基准概览 684k 超 600k；`aerial` 机位在自动降档瞬间抓到清屏黑帧（软件渲染帧率 <1fps，与场景无关，最终采集等 1500ms 后正常）。
4. **R4**：按预算裁剪：民居改「临街完整立面 + 精简侧/背窗」；仓库/掩体/集装箱细节收敛；残骸/松树/灌木/外围建筑数量下调；GLB 道具由 2 crate/位改为隔位 1 个、ammo 每 8 位、灌木/岩石减少；生成器新增民居保留。问题：航拍仍偏「稀疏草地」、局部树冠 cube 残留、低档集装箱过黑。
5. **R5**：golden 跳过 prefab `tree-pine` 方块树冠并由程序化分层松冠替换；灌木更暗；集装箱再降饱和；外围房屋屋顶/墙体调暗；加入道路肩/院落碎石贴片；低档半球补光提高；屋顶/水塔/外景复核。问题：偶发黑帧（采集等待修复），其余通过。
6. **R6（最终）**：最终微调（连续人行道、仓库屋顶体块、仓库/民居三角形再裁剪、GLB 道具预算），全档真实栈重拍确认 0 error / 0 failed request。

对照清单自评：无平色纯色方盒（近景均有墙贴图/分层窗/收边/细节，仓库近景见 `after-high-warehouse.jpg`）；无荧光塑料树（暗松绿分层松+多面体灌木，见 `after-high-aerial*.jpg`）；无大片空草地（街道、院落、广场、土路、外围村落/林带/雾，见鸟瞰）；无灰暗泥地（auto/low 为明亮白天，见 `after-auto-*`/`after-low-*`）；未见明显贴图拉伸/白模（世界尺度 UV + 程序化墙面/地形 splat）。

## 4. 变更文件

- `client/src/render/golden-scene.ts`：V3 日光/天空/雾/IBL 参数、程序化天空全档可见且 HDRI 仅 IBL、地形 splat 降泥/降饱和、道路/混凝土/金属材质、自生成墙贴图、fort_wall 贴图替换、道具布局裁剪（barrier 30 / crate 15 / ammo 4 / shrub 4 / rock 8）。
- `client/src/render/golden-tint.ts`：V3 低饱和材料调色板（混凝土/砖/木/金属/松绿/集装箱）。
- `client/src/render/golden-structures.ts`：双楼层民居立面、仓库/掩体/集装箱/瞭望塔/塔柱细节与材质收敛、屋顶天窗/通风机、玻璃反射调低、招牌图集降饱和。
- `client/src/render/golden-battlefield.ts`：连续人行道/路缘/排水、路灯、公交站、路牌、电箱、交通锥、院落围墙/木门、垃圾箱、轮胎堆、木料、集市棚、院落/广场/土路地面贴片、prefab 松冠替换、更暗松/灌木调色、外围建筑/树木/瓦砾/弹坑密度调整、13 辆废车。
- `client/src/render/terrain-style.ts`：golden 地表 `aSurf` 权重下调（草地主导，泥/土仅作斑块与据点压实土）。
- `client/src/render/scene-dressing.ts`：golden 草丛调色板改橄榄/干草色（旧图不变）。
- `client/src/render/chunk-builder.ts`：golden 模式跳过 prefab `tree-pine` 方块树冠（保留树干/碰撞），世界尺度墙面 UV tile 3.2→4.0。
- `tools/map-import/generate-golden-frontline.mjs` + `shared/maps/golden-frontline/{source.json,baked/*}`：新增街景民居/街尾/后排房屋（203→217 实例，移除冲突装饰树），重新 `map-tool bake`；更新 `server/internal/mapbake/bake_test.go`、`client/src/render/compact-data.test.ts` 哈希与实例数门禁、`golden-scene.test.ts` 新行为断言。
- `docs/dev/v3-world*`：本文档、视觉规范、前后对比、四档截图与证据、渲染基准与预算报告。

## 5. 真实独立栈与截图

独立 Compose 项目 `bb-t225`（复制自有 `bb-v2-feel.conf`，HTTP 18115 / HTTPS 18415 / WT 14415，新用户名/临时账户，不触碰共享栈 `bbplay.conf` 与密钥，未输出密钥；完成后 `down -v` 清理）。真实 UI 注册→登录→点击加入房间→进入 golden 第一人称；1440×900，`/usr/bin/chromium` headless + ANGLE SwiftShader。

| 档位 | 实际 tier | HDRI/IBL | 贴图/模型 | propCounts | worldReadyMs（软件） | 出生 renderer（calls / tris / goldenScene） | 错误 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| high | high | loaded / true | 12 / 6 | barrier30 crate15 rock8 shrub4 ammo4 fort4 | 22,042 | 115 / 226,646 / 35 / 151,068 | 0/0/0 |
| medium | medium | loaded / true | 12 / 6 | 同上 | 17,750 | 114 / 224,598 / 35 / 151,068 | 0/0/0 |
| low | low | skipped / false | 4 / 3 | barrier30 crate15 rock0 shrub0 ammo0 fort4 | 9,960 | 113 / 218,218 / 32 / 142,796 | 0/0/0 |
| auto（默认识别码，软件回退） | low | skipped / false | 4 / 3 | 同 low | 20,430 | 112 / 218,350 / 32 / 142,796 | 0/0/0 |

各固定机位 renderer 统计（calls 84–132、tris 203k–244k）全部 <400 calls / <600k tris；`scene-evidence-{auto,medium,high,low}.json` 记录 `errors=[]`、`failedRequests=[]`、`httpErrors=[]`。

截图清单（`docs/dev/v3-world/`）：

| 文件 | 内容 |
| --- | --- |
| `before-v2-high-spawn.jpg` / `before-v2-high-aerial.jpg` | V2 对照（黄昏橙泥地、平色方盒、玩具城/绿海） |
| `after-{high,medium,low,auto}-spawn-first-person-hud.jpg` / `...-clean.jpg` | 真实第一人称出生（HUD / 隐藏 UI）：白天光、街道、建筑、路缘、门架、远山雾 |
| `after-high-approach.jpg` / `after-high-a-point.jpg` | 出生→A 推进与 A 点路口（建筑围合、集装箱、标线、残骸、围栏） |
| `after-high-street.jpg` / `after-high-alley.jpg` | 街道/人行道/集市棚/院落/巷道近景 |
| `after-high-warehouse.jpg` / `after-high-house.jpg` | 仓库（卷帘门/钢梯/天窗/通风机/招牌）与民居双楼层立面近景 |
| `after-high-aerial.jpg` / `after-high-aerial-reverse.jpg` | 鸟瞰正/反向：两排街屋、A 点、外围村落/筒仓/松林与雾 |
| `after-medium-a-point.jpg` / `after-medium-aerial.jpg` / `after-low-a-point.jpg` / `after-low-aerial.jpg` / `after-auto-a-point.jpg` / `after-auto-aerial.jpg` | medium / low / auto 三档对照；auto 与 low 明亮清晰、保留街道与建筑骨架 |
| `render-benchmark.json` / `render-budget-summary.json` | golden 正式基准（6 份）与预算检查 |
| `legacy-render-benchmark.json` / `legacy-render-budget-summary.json` | 旧图 `saltline-2km` + `training-400m` 回归基准与预算检查 |
| `scene-evidence-*.json` | 真实栈 joinInfo / atmosphere / warmup / 各机位渲染统计与零错误记录 |

## 6. 验证记录

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **123 test files / 709 tests passed** |
| `npm run build` | 通过（39 sidecars 4095.3 KiB） |
| `npm run perf:budget` | **5/5 PASS**：dist 15,058,225 B / 14.36 MiB ≤ 15 MiB（余量 670,415 B）；entry 489.7 KiB gzip；entry+map/model 946.2 KiB gzip；最大非语音 JS 846.9 KiB ≤ 1 MiB |
| golden `render-benchmark`（preview 127.0.0.1:4293，1440? 基准 1280×720，256 实体 + 破坏/粒子，8000ms/2000ms warmup）+ `render-budget-check` | `ok=true` reports=6 countsWithinBudget=6，**maxDrawCalls 206 < 400**，**maxTriangles 585,090 < 600,000**；软件 fps/后处理 p95 标记 environment-skipped（6 份） |
| 旧图 `render-benchmark`（`saltline-2km,training-400m`，5000ms/1000ms） | `ok=true` reports=12 countsWithinBudget=12，maxDraw 81 / maxTriangles 395,778 < 400 / 600k；环境跳过 12 |
| `npm run perf:render:check` | 通过（使用默认基准报告；硬件项环境跳过） |
| `cd server && go test ./... && go build ./...` | 全部通过 |
| `go run ./cmd/map-tool verify --source ../shared/maps/{golden-frontline,training-400m,saltline-2km}/source.json` | 三图 verified；golden sourceHash `bc485c43…` / collisionHash `cc605ace…` / renderHash `e6c8ff70…`；旧图哈希不变 |
| `go run ./cmd/model-import verify --dir ../shared/models` / `audio-import verify --dir ../shared/audio` / `bash scripts/security-check.sh` | 全部 OK（无新增资产，manifest 一致；security-check OK） |
| 独立栈 `bb-t225` 真实浏览器 1440×900 四档截图 | auto/medium/high/low 全部完成，0 page/console error、0 failed request、0 HTTP≥400；已清理栈 |

## 7. 未验证项 / 已知限制

1. **真机 GPU 帧率与后处理 p95**：本机仅 headless Chromium + SwiftShader，fps/后处理耗时为软件值并被预算规则标记 environment-skipped；draw/tri 硬预算在真实基准报告满足，建议在真机 GPU 复测 high 档稳定性。
2. **low 档取舍**：low/auto（软件）仍跳过 HDRI/PMREM、法线/粗糙度、小散件道具与实时阴影；保留统一白天光照、程序化天空、街道/建筑/植被/战场骨架与 diffuse splat。若要 low 也显示全部细节需重新评估性能与预算。
3. **风格化程度**：资产仍为既有 prefab 盒体 + 程序化几何/自生成贴图，属风格化低多边形写实，不是高精度扫描/建模；若需进一步贴近原版照片级写实，需要新增自建/CC0 建模与更高面数预算（会超出当前 600k 三角形预算与 15MiB 包体）。
4. **自动化 E2E**：`golden-gameplay.spec.ts` 在 SwiftShader + 高负载下加载慢/红队提前占点，V2 已按约定跳过；本票未重跑该长时 E2E，未改规则/协议/出生点/据点数据，仅新增建筑与视觉层（地图已重新烘焙并通过 hash/布局不变量测试）。`perf:loading` 未在本轮独立栈重跑（V2 基线 golden world-ready 3.56s；本轮真实栈软件加载 10–22s 含编译，已记录于 scene-evidence）。
5. **未改模块**：第一人称枪/手由并行 #226 负责；截图中枪械可能为旧版，本次只评审场景。UI/角色/音频/服务端规则未验证也未改动。
