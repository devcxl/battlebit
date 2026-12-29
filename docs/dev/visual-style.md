# BattleBit 低模战术精修视觉指南（视觉重构 A / #150）

本文件记录 2km `saltline-2km` 场景/光照/材质/渲染预算的落地方式、视觉检查清单与未验证项。方向来自决策票 #142：

- 保留低多边形轮廓与清晰敌我识别（蓝/红角色、载具、HUD 标记不依赖场景细节区分）；
- 提升地形层次、分区材质、道路/地表标线、远景/天空/大气与光照氛围；
- **先减负再提质**：在 256 实体 + 破坏/粒子压力下守住 draw calls <400、可见三角形 <600k、后处理 ≤2ms；
- 资源全部自有程序化生成（DataTexture / BufferGeometry / GLSL / Canvas 无关），不引入第三方或未授权资源，不修改地图烘焙源、碰撞包与协议（哈希门禁保持不变）。

## 1. 渲染减负（保留 400m 旧调试房行为）

| 项目 | 改造前（saltline-2km 鸟瞰） | 改造后 |
| --- | --- | --- |
| 地形 | 256 个 128m chunk 各自一个网格，全精度 4m 采样，524,288 三角形 | 16 个 512m tile（4×4 chunk 合并），每 tile 3 档 LOD（4m / 8m / 16m，距离阈值 320m / 800m）：LOD0 32,768、LOD1 8,192、LOD2 2,048 三角形；鸟瞰 32,768 三角形 |
| 静态部件 | 每 chunk 每材质 1 mesh（37 个） | 大图（>64 chunk）跨 chunk 按材质全局合批（3 个：concrete / metal / foliage） |
| 可破坏部件 | 每 chunk 每材质 1 mesh（67 个） | 大图跨 chunk 按材质全局合批（3 个），仍按 `instanceId/partId` 记录索引范围，`setPartVisualHidden` / `resetPartVisuals` 语义不变 |
| 纯静态重复 prefab | 每 chunk 一个 InstancedMesh（19 个） | 大图全局 `InstancedMesh`（1 个，瞭望塔 10 实例） |
| 鸟瞰 world 统计 | 379–383 draw calls / 528,440–529,321 三角形 | **23 draw calls / 36,920 三角形**（本机 Chromium + SwiftShader 实测） |
| 旧 400m 调试房 | 26 draw calls / 80,252 三角形（overview） | 保持 16 chunk 地形 + 按 chunk 合批/实例化：26 draw calls / 80,252 三角形不变 |

实现位置：

- `client/src/render/chunk-builder.ts`：`LARGE_MAP_CHUNK_THRESHOLD=64`、`TERRAIN_TILE_CHUNK_SPAN=4`、`TERRAIN_LOD_DISTANCES=[320, 800]`、`updateTerrainLod(world, camera)`（渲染循环每帧调用；`computeFrameStats` 也调用以保持一致统计）；大图静态/可破坏/纯静态实例全局合批，小图保留原按 chunk 逻辑。
- `client/src/render/stats.ts`：按 `world.renderables` 统计可见网格（含地形 LOD 可见性），chunk 可见数按逻辑 chunk 包围盒统计，仍报告 256 个 chunk；`world.totals.triangles` 保留逻辑全精度（地形 LOD0）便于对比。

## 2. 场景观感（程序化为主，无外部资源）

- **地形层次与可读性**（`terrain-style.ts`）：按高度/坡度/两级噪声生成顶点色（深草/草/浅草/干草/裸土/砂/岩石），据点和出生区叠加压实土色提升据点可读性；地形材质使用 64×64 可无缝平铺的程序化灰度细节 `DataTexture`（sRGB、RepeatWrapping），UV 按世界 12m 尺度平铺。
- **分区材质**（`material-batching.ts`）：`concrete`（斑驳+颗粒）、`wood`（木板条纹+木纹）、`metal`（拉丝+锈斑）、`foliage`（叶簇斑驳）各自生成 64×64 细节贴图，减少大片平色白盒。
- **道路与标线**（`scene-dressing.ts`）：根据据点与出生区自动生成最小生成树道路网 + 出生区接入线，二次贝塞尔轻微弯曲；路面（沥青 + 土路肩）与中心 3.2m 虚线均贴合高度场，仅视觉，不参与碰撞/不改变移动预测。
- **天空与远景**：渐变天空穹顶（`ShaderMaterial`，太阳光晕 + 3 octave 程序化云带，包含 `<tonemapping_fragment>` / `<colorspace_fragment>` 与主场景共用 ACES/sRGB 管线）；2km 图额外生成 128 段低模远山环（位于方形地形角点之外）与海面/低地外圈平原、低模云团。
- **近地细节**：实例化低模草丛（720 簇，3 三角形/簇）与岩石（240 个，20 三角形/个），按确定性种子分布，避开据点/出生区；不投射阴影，不参与碰撞。
- **未改内容**：地图 `source.json` / `baked/render.json` / `collision.json`、哈希门禁、协议、服务端 Bot/输入逻辑均未改动；据点/掩体的碰撞与可破坏数据保持原样。

## 3. 光照与后处理

- `client/src/render/lighting.ts`：集中定义 `WORLD_LIGHTING`（太阳色/强度/方向、半球天空/地面色、雾色、天空/云色、ACES 曝光 1.0、阴影参数：2048/1024 由画质档控制，阴影相机覆盖玩家附近 ±60m，near 10 / far 420，bias -0.0005 / normalBias 0.02）。
- `world-renderer.ts`：主世界 HemisphereLight + DirectionalLight 由共享配置创建；方向光/目标点跟随当前相机焦点，阴影隔帧更新（按档位 2/4 帧）；雾按地图尺寸派生（`size*0.45` ~ `size*1.85`）。
- **武器层统一**（`first-person.ts` 光照部分）：武器层方向光/半球光颜色与主世界一致（强度略降至 0.9× / 0.95× 防止近景过曝）；#151 已沿用该配置接入程序化手部/武器细节、ADS 与动画基线，见 `docs/dev/visual-b.md`。
- **色调映射/色彩空间修复**（`postprocess.ts`）：场景先渲染到离屏目标（three 对 render target 不做 tone mapping / sRGB 编码），全屏输出 pass 末尾统一包含 `#include <tonemapping_fragment>` 与 `#include <colorspace_fragment>`，使用 renderer 的 ACES 曝光与 sRGB 输出，修复此前 high/medium 档输出偏暗/线性未映射的问题；前向 low 档仍由渲染器直接应用 ACES + sRGB，与后处理档位观感一致（实测 low/high 同机位均值 RGB 差 <1/255）。
- **画质档位不变**（`quality.ts`）：low 前向无后处理、无阴影；medium 后处理 + 1024 阴影；high 后处理 + Bloom + 2048 阴影；自动降档阶梯保持 `bloom → shadowQuality → particles → resolution → shadowsOff`。
- **后处理轻量单 pass**：Bloom 仍为 4 邻域亮度混合（仅 high）；新增单 pass FXAA-lite 亮度边缘混合（medium/high，约 4 次额外采样，`setFxaa(false)` 可关闭）；失败自动回退前向渲染并报告 `fallback`。

## 4. 视觉检查清单（关键机位，同机位同曝光）

截图证据位于 `docs/dev/visual-a/`（960×540 JPEG，控制体积）；均为本机 headless Chromium + SwiftShader，`?quality=high`，ACES 曝光 1.0，隐藏 UI 面板便于观察场景：

| 机位 | 改造前（main） | 改造后（feat/visual-scene） | 期望检查项 | 结果 |
| --- | --- | --- | --- | --- |
| `overview` 鸟瞰 | `visual-a/before-saltline-2km-high-overview.jpg`（high 后处理未做色调映射，整体偏暗；378 draws / 528,440 tris） | `visual-a/after-saltline-2km-high-overview.jpg`（23 draws / 36,920 tris） | 地形层次/斑块、道路网络连接 5 据点与两端出生区、远山/海面环绕、无缺块/裂缝、预算大幅下降 | 通过 |
| `blue-spawn` 蓝方出生区 | `before-saltline-2km-high-blue-spawn.jpg` | `after-saltline-2km-high-blue-spawn.jpg`（21 draws / 81,976 tris） | 出生区地表色、道路与中心虚线、树/建筑细节贴图、远山与天空层次 | 通过 |
| `cp-a` Harbor | `before-saltline-2km-high-cp-a.jpg` | `after-saltline-2km-high-cp-a.jpg`（11 draws / 61,496 tris） | 据点压实土色可读性、道路进入据点、建筑材质细节、近景地面细节 | 通过 |
| `cp-c` Crossroads | `before-saltline-2km-high-cp-c.jpg` | `after-saltline-2km-high-cp-c.jpg`（15 draws / 88,120 tris） | 据点建筑群可读性、道路交叉、远山轮廓、无 z-fighting 标线 | 通过 |
| `training-400m` overview 回归 | —（与 main 一致：26 draws / 80,252 tris） | `visual-a/after-training-400m-high-overview.jpg` | 旧调试房仍可加载并保留机位/碰撞/调试叠加层；无远山环（小图不生成） | 通过 |

其他机位（`center` 17 draws / 98,360 tris，`cp-b` 15 / 51,256，`cp-d` 12 / 69,688，`cp-e` 11 / 61,496，`red-spawn` 21 / 81,976）逻辑与蓝方/据点机位一致。

人工检查要点：

- [x] 天空/远山/云与雾色衔接，无纯黑/过曝/天球穿帮；天空穹顶随相机移动地平线保持水平。
- [x] 道路/虚线贴合地形，无跨图长三角形或明显漂浮（标线三角形最大边 <5m 已加单元测试）。
- [x] 地形 LOD：鸟瞰全部使用最粗 LOD（32,768 三角形），近地机位附近 tile 使用 LOD0、远处 LOD2；无明显裂缝（若真机发现接缝可后续加裙边）。
- [x] 敌我识别：角色/载具/HUD 标记未改动，场景色调不抢占蓝/红识别色。
- [x] 三档画质切换与自动降级逻辑未回归（`quality.test.ts` 通过）；`?quality=low|medium|high` 与 `?map=training-400m|saltline-2km` 组合可加载。
- [x] 400m 旧图碰撞/调试叠加层/机位/统计不回归（26 draws / 80,252 tris 与旧基线一致）。
- [ ] **真机 GPU 帧率与后处理 p95 ≤2ms 待复测**：本机 SwiftShader 仅验证计数/正确性/稳定性；high/medium 后处理在软件渲染下 p95 仍 >2ms（见下），需在 RTX 3060 / GTX 1050 / 核显上用 `client/scripts/render-benchmark.mjs` 复测并归档。
- [x] **真实浏览器第一人称试玩与动态压力**（#152 验收）：真实 Chromium/SwiftShader + 本地独立 Compose 栈走通登录→快速加入→hip/ADS/开火/换弹/切枪→2km 关键机位→旧 400m，errors=0；256 实体+破坏压力基准 draw max 80 / 三角形 max 246,642；证据与未验证项见 `docs/dev/visual-acceptance.md`。真机 GPU 观感/帧率仍未验证。

## 5. 基准与预算

- 256 实体 + 破坏压力基准（2km/400m × high/medium/low × center/overview，1280×720，SwiftShader）结果归档于 `docs/dev/visual-a-render-benchmark.json`，可用以下命令复现：

```bash
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4174
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/render-benchmark.mjs \
  --base http://127.0.0.1:4174 --out docs/dev/visual-a-render-benchmark.json \
  --maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview \
  --entities 256 --duration 4000 --warmup 500
```

- 基准结论（SwiftShader 软件渲染，帧率/后处理耗时不代表硬件目标）：

| 地图 | 档位 | 机位 | draw calls max | 三角形 max | 后处理 p50/p95 (ms) | 预算 |
| --- | --- | --- | --- | --- | --- | --- |
| saltline-2km | high | center | 74 | 145,876 | 4.7 / 8.9 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | high | overview | 80 | 84,436 | 5.5 / 9.1 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | medium | center | 74 | 145,876 | 3.9 / 8.5 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | medium | overview | 80 | 84,436 | 12.6 / 565（软件偶发峰值） | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | low | center / overview | 74 / 80 | 100,544 / 39,104 | —（关闭） | ✅ 达标 |
| training-400m | high | center / overview | 70 / 78 | 101,872 / 80,204 | 4.4–6.1 / 12.2–14.2 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | medium | center / overview | 70 / 78 | 101,872 / 80,204 | 4.2–7.2 / 8.8–11.4 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | low | center / overview | 70 / 78 | 56,540 / 80,204 | —（关闭） | ✅ 达标 |

  - draw calls：2km 全档位最大 80（改造前 399，预算 400），大量余量；400m 与旧基线一致。
  - 可见三角形：2km 最大 145,876（改造前 575,956，预算 600k）；为后续模型/特效/破坏内容留出余量。
  - 后处理：本机 SwiftShader high/medium p95 仍为软件光栅化限制（>2ms），low 关闭后处理；真实 GPU 待复测。
  - 全部 12 组页面错误 0、模型无 fallback、破坏/废墟压力已启用（部分组碎块池峰值 active=256）。
- 单元测试覆盖：`chunk-builder.test.ts`（16 地形 tile × 3 LOD、全局合批、鸟瞰/近地 LOD 切换与预算）、`scene-dressing.test.ts`（天空/山/道路/标线/实例、地形顶点色与贴图、光照共享）、`postprocess.test.ts`（输出 pass 色调映射/色彩空间、FXAA 开关）、`quality.test.ts`（三档与降档阶梯）、`destruction-view.test.ts`（可破坏合批隐藏/重置语义不变）。

## 6. 已知限制

- SwiftShader 下帧率与后处理耗时不代表硬件目标；真机 GPU 复测是后续验收项（#152）。
- 远山环/外圈海面/道路/草丛/岩石为纯视觉程序化内容，不参与碰撞与服务端逻辑；仍保持与现有烘焙地图碰撞一致（建筑/掩体/可破坏物布局未变）。
- LOD 切换目前按 tile 中心距离阈值切换，未做裙边/接缝混合；本机关键机位未见明显裂缝，真机若发现可后续补裙边。
- 后处理 FXAA-lite 为单 pass 轻量边缘混合，不是完整 FXAA；如需更强抗锯齿可在真机预算允许时升级。
