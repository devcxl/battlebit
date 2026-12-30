# V3 World：美术方向重置（#225，第二轮实质整改）

关联：wayfinder 地图 #195、任务票 #225；前置 [v2-world.md](v2-world.md)。分支 `feat/v3-world` 已 rebase 到 `origin/main`（`fe76121`，已合入 V3 FP #227），提交 `cec94ac` 后的整改在同一分支 force-push。
范围仍限场景/美术/光照/地图生成与烘焙：`client/src/render/golden-*.ts`、`golden-textures.ts`、`terrain-style.ts`、`scene-dressing.ts`（仅 golden 分支）、`chunk-builder.ts`、`tools/map-import/generate-golden-frontline.mjs`、`shared/maps/golden-frontline`、相关测试与文档。**未改** UI/`app.css`、第一人称枪手文件、角色 modelgen、音频、服务端规则/协议。未新增外部资产文件；墙皮、立面图集、招牌图集均为运行时自生成 `DataTexture`。

## 1. 结论

- **鸟瞰不再是草坪撒房子**：地图生成器新增连续街区（2-4 层联排住宅/店面/街尾与后排街区、侧街街区、外围仓库群），实例 217 → **285**；叠加层补齐连续街区：人行道/路缘/排水、前院与巷道铺装、院落/广场/停车位、沿街围墙/摊位/路灯/信号灯/广告牌/消防栓/邮箱、集装箱堆场、8 辆可辨识箱式卡车 + 13 辆废车。鸟瞰呈现明确街区轮廓 + 外围田地拼块、林带/深色松树与阔叶树丛、工业罐/筒仓与 68 座外围城镇建筑剪影。
- **建筑不再是发白纸盒/空白侧墙**：自建立面图集（4×4 窗/门/卷帘/店面/砖补丁/通风口/污渍，alpha 镂空，仅 2 tri/窗）贴在所有立面；民居 2-4 层（加建上部纯视觉楼层，下部保持 5m 可碰撞预制体），四面都有窗/通风口/落水管/空调/砖补/弹痕/招牌；仓库有下层窗带、卷帘门、钢梯（贴墙支撑，无悬空梁）、天窗/通风机/屋顶水箱与屋顶标牌。修复了第二轮初版立面 +X 面绕序被剔除、立面 z 偏移埋进墙内、侧墙无窗等问题。
- **墙皮/屋顶材质收敛**：去掉大块迷彩状斑块，改为中等明度灰泥/混凝土：细颗粒 + 模板分缝 + 细竖向雨痕 + 墙脚污渍；配色改为混凝土暖灰/砖红/橄榄灰/木棕；平屋顶统一从暗灰/棕红屋顶色派生，去掉浅蓝金属屋顶；金属反射降到 0.16/环境 0.12；仓库立柱调暗。城市配色不再整体蒙粉/薄荷。
- **地面/道具/植被**：地面铺装/院落/广场/土路/外围田地全部改为**贴合地形的细分双面贴花**（修复了第二轮贴花被剔除/坡面裁切的问题），出现连续浅灰人行道、前院铺装、街区巷道、A 点混凝土广场与外围条纹农田；弹坑改为 12 边不规则三层土环 + 碎砖土块（不再是棕色大煎饼）；瓦砾改小碎砖/混凝土/钢筋；CC0 碎石/环境小石头调暗缩小（不再白水晶）；草簇缩小为 0.16-0.36m 暗橄榄草丛；灌木成簇；树改深色 3-4 层松 + 多面体阔叶树冠。新增交通灯、广告牌（双面内容）、消防栓、红/蓝邮箱、集市棚、停车位、卡车/拖车等暖色/生活痕迹。
- **光照更有层次**：保留白天方向，暖白高位日光 4.35 + 冷天光 0.86（low 1.24 补偿无 IBL）、蓝灰雾 115→1050m、更深蓝天空渐变、exposure 1.10、HDRI 仅 high/medium 做 IBL（0.34）；所有档位可见程序化天空与云带。
- **预算/验收**：golden 场景统计 high `drawCalls 37 / triangles 147,424`，auto/low `34 / 141,672`；正式基准 6 份报告 `ok=true`，**maxDrawCalls 212 < 400，maxTriangles 586,942 < 600,000**（余量 13,058）；旧图回归 `ok=true`（12 份，maxDraw 81 / maxTris 395,778，不变）。`perf:budget` 5/5 PASS：dist **15,252,272 B（14.55 MiB ≤ 15 MiB，余量 476,368 B）**。`npm test -- run` **124 files / 713 tests passed**；`typecheck`/`build`/Go test+build/三图 verify/模型与音频 verify/security-check 全通过。独立栈 `bb-t225` 真实 Chromium 1440×900 四档采集（整合 V3 FP #227 枪+手；仅评审场景）：0 page/console error、0 failed request、0 HTTP≥400；四档均已 `down -v` 清理。

## 2. 第二轮整改前后（第一轮 PR #228 → 本轮）

| 问题（第一轮） | 第二轮处理 |
| --- | --- |
| 鸟瞰 80% 橄榄绿空草地 + 零星小房 | 生成器城镇网格 + 侧街/仓库群（95 民居、19 仓库，285 实例）； battlefield 铺装/田地/外围 68 建筑 + 12 簇产业建筑 + 罐区/林带；鸟瞰见 `after-high-aerial.jpg`/`after-low-aerial.jpg` |
| 墙皮发白粉彩 + 大块淡灰斑块 + 空白侧墙 | 新墙纹理去掉大斑块（中等明度细颗粒/分缝/细雨痕）；调色板压到混凝土暖灰/砖红/橄榄；双楼层+3-4 层上部体块；四面 facade（含门/窗/随机破损/木板窗/百叶/店面/卷帘）；修复 +X 面绕序剔除与 z 偏移错误 |
| 屋顶浅蓝塑料感 + 白色悬空梁/板 | 屋顶改暗灰/棕红（prism/平屋顶从屋顶色派生）；金属去蓝低反射；仓库室外钢梯改为贴墙平台+支撑柱+斜梁+休息平台，去掉悬空横梁；billboard 发光灯盒去掉；路灯灯罩压暗避免远处看成白色浮条（注：远处灯头与灯杆在遮挡后会像浮条，属透视遮挡，非悬空几何） |
| 弹坑像棕色煎饼、石头像白水晶、零散塑料树/锥 | 弹坑 12 边不规则三层土环 + 小碎块；瓦砾改小砖/混凝土/钢筋；scene-dressing 环境石头 golden 专用暗色+缩小（220→140 且 0.2-0.55m 高）；草簇缩小暗橄榄；灌木成簇；松树深色分层 + 阔叶混交 |
| 地面稀疏假 | 人行道/路缘/排水改贴地双面贴花（连续 172 段）；建筑院落/前院/巷道/侧街铺装、A 广场、B/C 土路、12 块外围条纹田地；修复 decal 法线朝下被剔除导致整片不可见的问题；新增停车位、交通灯、广告牌、消防栓/邮箱/集市棚/集装箱堆叠/卡车 |
| 整体偏粉彩/平 | 新 `GOLDEN_LIGHTING`：sun 4.35 / hemi 0.86（low 1.24）/ exposure 1.10 / env 0.34 / fog 115→1050；地形 splat 降泥权重、提高草地/泥地对比；材质分区更明确 |
| 预算超 600k 风险 | golden overlay 从 219k 逐步压到 147k：立面/窗用图集 quad，裁剪民居/仓库冗余盒体、沙袋/瓦砾/外景建筑数量、GLB 道具数（barrier 11 / crate 8 / rock 4 / shrub 4 / ammo 2 / fort 4），降低远景/植被/贴花面数 |

## 3. 本轮迭代（改 → 1440×900 拍图自查 → 再改）

1. **A**：新增 `golden-textures.ts` 墙纹理+立面图集，重写 `golden-structures.ts`（2-4 层、四面立面、屋顶/仓库细节）；生成器加街区网格（217→285）；战场层加街道家具/铺装/卡车/外围簇/弹坑重做。自查发现立面 +X 面绕射被剔除、z 偏移 4.86 埋进墙里导致空白墙，修复绕序并把立面贴到 z=5.0 外表面。
2. **B**：首轮截图显示砂浆墙仍有大斑块、停车场地板是悬空大平板、人行道是厚板在坡上翘起、A 点贴花被剔除、屋顶灰蓝、`.rock` 白色。修正：墙纹理去大斑块；停车场改贴地 quad；人行道改贴地细分 decal；decal 材质改 DoubleSide；屋顶从屋顶色派生；环境石头调暗缩小；草簇缩小；删除未贴图后院棚屋（会形成大块空白盒）；仓库立柱调暗；钢梯补支撑。
3. **C**：进一步压预算（结构 65k→54k、战场 108k→70k、道具 35k→22k），同时补侧墙中窗、窗台/管线/弹孔/招牌、随机店面；自查 393,349→586,942 tris 满足 <600k；四档真实栈拍图确认无 console/HTTP 错误。
4. **D**：真实栈高画质图出现 a-house 外墙缺失（后续确认是当时比赛房间已运行一段时间、bot 把可破坏墙体打掉；非渲染 bug——重启 game 后同机位墙面完整）。随后每档截图前重启 game 获得干净房间；low aerial 首次黑帧为 SwiftShader 首帧未完成，延长等待重拍后正常并隐藏 quality notice。
5. **E（最终）**：复查四档截图：鸟瞰已为连续街区+田地/林带/外围建筑；第一人称出生/推进/A 点/街景无空白大墙/无大片空草坪；弹坑/碎石/塑料树问题消除；auto/low 与 high 亮度一致、密度与街道骨架完整；保留的远景灯头遮挡为正常透视。

## 4. 视觉规范（V3 第二轮定稿）

| 项目 | 规范 |
| --- | --- |
| 配色 | 混凝土暖灰 `#99958a~#a69c87`、砖红 `#9a6d56`、橄榄灰 `#7f8577`、木棕/屋顶棕红 `#4d382f~#593a30`、深灰屋顶 `#3d4042`、沙土/铺装 `#777061/#857c69`、暗松绿 `#1c2d22~#293f2c`、阔叶 `#2f3f28~#404c2e`；队伍色只在旗帜/门架/据点标识 |
| 材质 | 墙面：256px 自生成灰泥（细颗粒/模板缝/细雨痕/墙脚污渍，中等明度）+ 立面图集；金属 metalness 0.16/roughness 0.7/env 0.12；玻璃深色低反射；地形 splat 橄榄草主导+斑块；铺装/田地/院落均为地形贴合双面贴花 |
| 光照/天空 | 暖白高位日光 4.35 + 冷天光 0.86（low 1.24）；蓝灰雾 `#b9cbd9` 115→1050m；程序化蓝天+柔云全档可见；HDRI 仅 high/medium PMREM 0.34；exposure 1.10；high 阴影 2048、medium 1024、low 无实时阴影但保持高对比 |
| 街区/比例 | 主街两侧贴街 2 层+后排 2-4 层联排/店面/仓库（街区网格 x=-82..82、z=±19/±27/±39/±52/±65/±78/±90，侧街 x=±93/106/119，外围仓库 z=±102 与 x=±134）；A 点 36m 十字路口 + 广场；外围 68 座城镇剪影簇 + 罐区 + 条纹农田 + 林带 |
| 细节层级 | 近景：立面图集门窗/百叶/破损/店面/卷帘、墙裙、空调、落水管、电箱、邮箱、弹痕、招牌、屋顶设备、路灯/信号灯/广告牌/消防栓/市场棚；中景：整栋 + 院落铺装 + 废车/卡车/集装箱堆；远景：剪影 + 窗带 + 屋顶体块 + 雾。全档保留建筑/街道/植被/战场骨架 |

## 5. 变更文件

- `client/src/render/golden-textures.ts`（新）：自生成墙纹理 + 立面图集（窗/门/卷帘/店面/砖/通风/木板窗/污渍/涂鸦） + 图集索引。
- `client/src/render/golden-structures.ts`：重写建筑/仓库/掩体/集装箱/瞭望塔/塔柱 + 门架；民用 2-4 层，四面立面，图集 quad 替代盒体窗；仓库钢梯/天窗/标牌；屋顶派生暗色；新材质 6 网格（matte/metal/wall/facade/lit/signs）。
- `client/src/render/golden-battlefield.ts`：连续贴地人行道/路缘/排水；前院/巷道/侧街/广场/田地贴花与 DoubleSide 修复；停车位、交通灯、广告牌、消防栓/邮箱、集市棚；集装箱堆叠、卡车、废车；弹坑/瓦砾/树/灌木/草簇/外围建筑簇/罐区。
- `client/src/render/golden-scene.ts`：新 `GOLDEN_LIGHTING`；导入自生成墙纹理并删除旧本地版本；去除大块地形泥权重、提对比；金属/混凝土/山体/外围平原/岩石灌木材质；道具数量裁剪（barrier 11 / crate 8 / rock 4 / shrub 4 / ammo 2 / fort 4）。
- `client/src/render/golden-tint.ts`：中明度混凝土/砖/木屋顶/暗金属/暗集装箱调色板。
- `client/src/render/scene-dressing.ts`：golden 草簇缩小并改为暗橄榄；环境石头 golden 专用暗色/缩小/减量（旧图路径不变）。
- `tools/map-import/generate-golden-frontline.mjs` + `shared/maps/golden-frontline/{source.json,baked/*}`：街区网格（285 实例，95 民居/19 仓库/10 瞭望塔等），保持出生→A ~40m、A/B/C 位置与占点/规则数据不变；烘焙哈希更新。
- 测试：`server/internal/mapbake/bake_test.go` 新哈希；`client/src/render/compact-data.test.ts` 新哈希与 285 实例；`client/src/render/golden-scene.test.ts` 新道具数、结构网格、光照/雾参数。
- `docs/dev/v3-world/`：四档最终真实栈截图（含 V3 FP 枪+手）、证据 JSON、渲染/加载预算报告。

## 6. 截图与证据（`docs/dev/v3-world/`）

真实独立栈 `bb-t225`（`GAME_ROOM_PRESET=golden`，HTTP 18115 / HTTPS 18415 / WT 14415；每档截图前重启 game 保证房间干净），Chromium headless 1440×900 + ANGLE SwiftShader，真实 UI 注册→登录→加入→第一人称；HUD/隐藏 UI 各一张，场景机位 1440×900。

| 档位 | tier | HDRI/IBL | 贴图/模型 | 出生 renderer（calls / tris / goldenScene） | 错误 |
| --- | --- | --- | --- | --- | --- |
| high | high | loaded/true | 12 / 6 | 95 / 210,039+ / golden 37 / 147,424 | 0/0/0 |
| medium | medium | loaded/true | 12 / 6 | 同量级，golden 37 / 147,424 | 0/0/0 |
| low | low | skipped/false | 4 / 3 | 更低，golden 34 / 141,672 | 0/0/0 |
| auto | low（软件回退） | skipped/false | 4 / 3 | 同 low | 0/0/0 |

- 第一人称（**整合 V3 FP #227 新枪/手**，仅评审场景）：`after-{high,medium,low,auto}-spawn-first-person-hud.jpg`、`after-{high,medium,low,auto}-spawn-first-person-clean.jpg`
- high 场景：`after-high-approach.jpg`、`after-high-a-point.jpg`、`after-high-street.jpg`、`after-high-alley.jpg`、`after-high-warehouse.jpg`、`after-high-house.jpg`、`after-high-aerial.jpg`、`after-high-aerial-reverse.jpg`
- 三档对照：`after-medium-{a-point,aerial}.jpg`、`after-low-{a-point,aerial}.jpg`、`after-auto-{a-point,aerial}.jpg`
- 第一轮对照保留：`before-v2-high-spawn.jpg`、`before-v2-high-aerial.jpg`
- 证据：`scene-evidence-{high,medium,low,auto}.json`（errors/failedRequests/httpErrors 均为空；含 joinInfo/atmosphere/warmup/各机位渲染统计）
- 预算：`render-benchmark.json` / `render-budget-summary.json`、`legacy-render-benchmark.json` / `legacy-render-budget-summary.json`、`loading-budget-golden-frontline.json`

## 7. 验证记录

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | **124 files / 713 tests passed** |
| `npm run build` | 通过（39 sidecars 4125.8 KiB） |
| `npm run perf:budget` | **5/5 PASS**：dist 15,252,272 B / 14.55 MiB ≤ 15,728,640 B（余量 476,368 B）；entry 496.2 KiB gzip；entry+map/model 952.8 KiB gzip；最大非语音 JS 862.5 KiB ≤ 1 MiB |
| golden `render-benchmark`（preview 127.0.0.1:4293，1280×720，256 实体+破坏/粒子，8000ms/2000ms warmup）+ `render-budget-check` | `ok=true`，6 reports，6 within budget，**maxDrawCalls 212 < 400**，**maxTriangles 586,942 < 600,000**；软件 fps/后处理 6 项 environment-skipped |
| 旧图 `render-benchmark`（`saltline-2km,training-400m`，4000ms/1000ms） | `ok=true`，12 reports，12 within budget，maxDraw 81 / maxTris 395,778（与基线一致）；环境跳过 12 |
| `npm run perf:render:check` | 通过（默认基准；硬件项环境跳过） |
| `cd server && go test ./... && go build ./...` | 通过 |
| `map-tool verify` 三图 | golden verified：source `ab0e9f93…` / collision `1856ccee…` / render `38d1c9e3…`；training/ saltline 哈希不变 |
| `model-import verify` / `audio-import verify` / `scripts/security-check.sh` / `bake:models:check` | 全部 OK |
| 独立栈四档真实截图 | 0 page/console error、0 failed request、0 HTTP≥400；全部完成并已 `down -v` 清理 |
| `loading-budget-golden-frontline.json`（preview 软件环境） | worldReady **4.79s < 5s**，core/map transfer 均在预算，无 audio 提前请求；文件标 `ok=false` 仅因 preview 静态服务下 `/api/health` 502 + favicon 404 与软件交互 3.66s>2s（非栈内真实加载） |

## 8. 未验证项 / 仍可能不足

1. **真机 GPU 帧率/后处理 p95**：本机只有 SwiftShader，fps/后处理耗时被标记 environment-skipped；draw/tri 硬预算已满足，但建议真机 GPU 复测 high 档稳定性。
2. **low/auto 取舍**：low/auto 跳过 HDRI/PMREM、法线/粗糙度、实时阴影与小散件 GLB；已保留高对比日光、程序化蓝天、全部建筑/街道/植被/战场骨架、贴地铺装与 141k 场景三角，与 high 亮度一致但阴影层次较浅。
3. **截图房间干净度**：真实匹配中 bot 会打掉可破坏民居墙体；若截取过晚会出现“上方纯视觉楼层悬浮、下方预制墙已毁”的观感（纯视觉上层不会随碰撞墙消失）。本轮截图均在重启 game 后采集；后续可考虑把纯视觉上层绑定到墙体破坏状态或改为非可破坏/受击同步（不在本票范围）。
4. **风格化上限**：仍是低多边形盒体 + 程序化/自生成贴图，建筑细部依赖图集与盒体组合，不是高精度建模；远景仍能看出重复模块。继续提升需要新增 CC0/自建模型与更高面数/包体预算。
5. **自动化 E2E**：`golden-gameplay.spec.ts` 长时 E2E 未重跑（SwiftShader 慢且红队提前占点，V2 已约定跳过）；规则/协议/出生点/据点数据未改，地图通过哈希与布局不变量测试。`perf:loading` 仅在 preview 软件环境测得引用值（见上表），未在独立栈重跑带登录的加载基准。
6. **场景外模块**：UI/角色/音频/服务端规则未改；第一人称枪手为 #227 整合结果，本票只评审场景。
