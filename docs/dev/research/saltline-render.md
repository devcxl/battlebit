# Saltline 程序化资源与渲染机制调研

- 日期：2026-12-28
- 调研对象：Saltline（单 HTML 浏览器 FPS，Claude Fable 5.2 实验产物）
- 票号：devcxl/battlebit#40（父地图 #39）
- 主要版本：
  - 镜像仓库 `realcodebear/saltline-fable-5.2`，commit `09c5177`（2026-11-11，仓库创建于 2026-11-10），文件仅 `README.md` 与 `index.html`
  - 镜像 `index.html`：1,423,569 字节，6,193 行；内嵌 three.js **r180**（`index.html:349` `var M2="180"`）
  - 线上试玩页 `https://saltline.games/play/index.html`：1,425,281 字节（比镜像多 GA 脚本与页面元数据；镜像 README 称游戏代码未改，本文未逐字节 diff 该差异）
- 方法：clone 镜像仓库；按 `<script>` 范围（`index.html:349–6190`）提取脚本，用 prettier 3.10.3 格式化辅助阅读；源码行号均指**镜像 `index.html` 物理行**，因游戏代码为压缩打包，多数逻辑落在少数超长行内，故同时给出符号名作为二级定位。所有事实均来自镜像源码、README、官方制作说明与仓库/站点公开元数据；未做运行时性能实测（详见 §5）。

---

## 0. 结论速览

| 票面问题 | 结论 |
| --- | --- |
| 1) 程序化生成 | **零外部模型/贴图/音频文件**。几何全部由代码用 box/beveled box/cylinder/lathe/tube/ribbon/自定义 BufferGeometry 拼装，再按材质合并；材质贴图由 GLSL `surf()` 程序化生成（GPU MRT 烘 3 张纹理：albedo/ORM/normal），贴花与文字用 Canvas 2D 绘制；音频由纯 Float32Array DSP 合成 57 种音效/音乐/IR，启动时分片或首次使用前生成 `AudioBuffer`。 |
| 2) 渲染与性能 | Three.js r180 手写渲染管线：前向 PBR + 自定义软阴影（PCSS 风格 Vogel 盘）+ 多通道后处理（半分辨率 AO、体积光、运动模糊、6 级 Bloom、自动曝光、AgX 调色、FXAA/锐化/颗粒）。性能手段以**静态网格按材质合并、标签图集、实例化粒子/弹壳/雨、对象池、固定 6 盏动态点光池、半分辨率平面反射、隔帧更新阴影、动态分辨率与画质降级**为主；**没有 LOD、没有遮挡剔除、没有地图分块/流式加载**。拖车的 readme 目标规模是单张 80×60m 可玩区域的小场景，不是大型战场。 |
| 3) 许可 | 镜像仓库**没有 LICENSE 文件**，GitHub API `license: null`；README 声明“游戏代码与原始 artifact 相同、版权归原作者、仅本地运行镜像，作者要求可下架”，**不构成任何复用授权**。线上站点 ToS 也仅声明站点内容受版权保护，无开源许可。唯一可确认的第三方许可：内嵌 three.js 为 MIT（但打包文件内未见许可声明文本）；字体经 Google Fonts 加载，具体许可需逐个复查。 |
| 4) 对本项目 | **值得借鉴**：静态网格按材质合批 + 文字/贴花图集、GPU 程序化 PBR 材质烘焙（离线/启动缓存）、`onBeforeCompile` 注入雨湿/宏观变化的低侵入材质补丁、实例化粒子/弹壳/弹丸与环形贴花缓冲、音频 DSP 预渲染 + 声音池与优先级抢占、画质档位/动态分辨率/失败降级兜底。**不宜照搬**：每帧整场景平面反射、全量体积光+AO+运动模糊+Bloom 的重后处理栈、固定不跟随的阴影包围盒、无 LOD/分块的静态大合并，以及“所有资源启动/首用时现算”的重启动开销；256 人多人大战场必须补 LOD/分块/GPU 实例化/网络层，不能以 Saltline 的单场景方案直接外推。 |

---

## 1. 几何、纹理、音频如何程序化生成

### 1.1 几何：代码拼装的低模场景

**通用几何工具**（`index.html:4180`，符号 `$e`/`Wi`/`ot`/`Fn`/`Dc`/`Lc`/`Ii`/`By`）：

- `$e`：BoxGeometry，按面法线重算“世界尺度” UV，避免拉伸；`Wi`：对 3/3/3 分段的 Box 做顶点内收与法线修正，生成**倒角盒**（beveled box），用于所有硬表面道具，少量面数换来高光倒角。
- `ot`：圆柱/圆台，按周长重写 UV；`Fn`：按 Catmull-Rom 曲线生成管状 `TubeGeometry` 并重写 UV，用于缆线、软管、栏杆；另用 `LatheGeometry`（`Ci`）、`ExtrudeGeometry`、平面条形拉伸（`la`）做轮胎、路锥、胎纹、卡片等。
- `Ii`：把大量几何体统一成可合并形态（补齐 uv/normal/color、剔除多余属性、混合索引/非索引时转非索引），最终 `sa(..., false)` 合并成一个 `BufferGeometry`。
- `By`：**按材质 uuid + castShadow/receiveShadow + layers 分桶后合并**静态物体；带 `userData.noMerge` 的子树（动态门、电梯、中继站等）、`SkinnedMesh`、`InstancedMesh`、多材质 Mesh 保持独立。
- `Lc`：为几何体写 vertex color；`Kn.finish`（`index.html:5442`）在合并前对顶点色叠加两级噪声与底部污渍/压暗，低成本做出“脏旧”变化。

**道具与地图**（`index.html:5442`，符号 `Gi`/`_i`/`Kn`/`ob`/`ab`/`cb`/`hR`/`fR`/`C1`）：

- 道具注册表 `Gi` 有 **36 条**尺寸/材质兜底配置（集装箱、路障、灯塔、围栏、货架、托盘、木箱、IBC 桶、叉车、电缆盘、轮胎堆、垃圾箱、发电机、油桶、沙袋等）。其中 **14 个**注册专用构建器（`_i(...)`：`bollard_mooring`、`bollard_post`、`catwalk`、`fence_panel`、`floodlight_stand`、`gate_arm`、`guard_booth`、`jersey_barrier`、`light_mast`、`reefer_unit`、`relay_node`、`shelf_rack`、`sign_post`、`stairs_metal`），其余走 `Yg.build` 的倒角盒兜底。
- `Kn` 构建器：维护变换栈、按材质分桶收集几何体，支持 `decal` / `label` / `cdecal`（贴合几何的贴花）、`finish` 提炼出带碰撞盒描述（`userData.colliders`）的 Group。
- 场景：集装箱堆场用数据表逐排 `stack()` 堆放（含朝向、颜色、锈蚀、门开度、冷藏箱附件等参数）；棚屋 `ab`、码头 `cb`、主地图 `hR`/`fR` 以盒体/梁/管/波纹板拼出；`C1`（level create）组装后把 `noMerge` 子树挪到 `dynRoot`，对文字做图集化 `rb`，再 `By` 合并整个 `staticRoot`，生成 `level-merged`。碰撞与导航数据同源：`ob` 将道具 `colliders` 变换为物理静态盒，并维护 0.5m 网格 `physics.nav`（`d3`，`index.html:5442`）。
- 远景：`xb`（船）、`vb`（货轮）、`z1`（龙门吊）、`Mb`（天际线/海堤/远处建筑）在 `index.html:5449`，用同一套基本体+顶点色批量生成，按材质合并后一次绘制；`wb` 用一份 12 只海鸥合批网格 + 顶点着色器按轨道参数与拍翅膀相位动画（单 draw call）。
- 角色与武器：敌人机身/四足犬由 `iu` 自定义骨骼装配器拼基本体（`j_` 海鸥/`Z_` 猎犬，`index.html:6054`），每个部件按骨骼槽位写 `skinIndex/skinWeight`，同骨架合成一个 `SkinnedMesh`，发光件/探照锥合并为第二个附加网格；玩家步枪 `w_`/`dm`、第一人称手部、枪口焰、瞄具镜片均为代码几何（`index.html:5928`/`6054`），配件瞄准镜等局部改由自定义片元着色器处理。

**事实边界**：场景没有加载任何 `.glb/.obj/.png/.jpg/.mp3/.wav`；`README` 明确“Models, sounds and textures are all made in code”，`how-saltline-was-made` 也确认“几何体、材质纹理与声音都由代码生成”。

### 1.2 纹理：GPU 程序化材质烘焙 + Canvas 2D 贴花/标牌

**(a) 程序化 PBR 材质管线**（`index.html:4737–5268` GLSL 表面库；`5283` `c3`/`l1`；`5442` `Gg`/`A`；`5439` `h3`）：

1. 表面库 `Tn` 提供约 30 个 `surf(vec2 uv)` GLSL 函数（`asphalt`、`concrete`、`brick`、`epoxy`、`paint`、`hull`、`galv`、`metal`、`brushed`、`rust`、`diamond`、`corrugated`、`chainlink`、`hazard`、`gunmetal`、`polymer`、`carbon`、`fabric`、`armor`、`wood`、`plastic`、`tarp`、`cardboard`、`rope`、`tire`、`glass`、`water` 等，`index.html:4822–5268`）。公共前缀含 PCG 哈希、value noise、fbm、Voronoi、划痕、掉漆/锈蚀/流锈模型（`paintDmg`），并把颜色统一转线性空间（`pow(..., 2.2)`）。
2. 片元着色器 `e3`（GLSL 起始于 `index.html:4737`）用 **3 个 MRT 输出**：
   - `o0`：`sqrt(albedo)` 压缩到 0..1（避免 8-bit 暗部断层）+ alpha 覆盖/遮罩；
   - `o1`：ORM（AO/roughness/metalness）；
   - `o2`：高度拆成高/低两通道（16-bit 精度放在 2×8bit）。
3. `A(set)`（`index.html:5442`）：首次用到某个材质集时，用离屏 WebGLRenderTarget 生成 3 张 `D×D` 纹理（`D` 由画质 `tex` 档位决定：low 512 / medium·high 1024 / ultra 2048，`asphalt` 为 hero 提升到 2048；图元分辨率按 `c3` 的 0.25–1 缩放）。
   - 第 1 遍：MRT 渲染 `surf()`；
   - 第 2 遍：`i3` 法线片元用高度图中心差分生成切线空间法线贴图，`uK` 依据 `bump` 与平铺尺寸缩放；
   - `s3`/copy 片元分别输出 sRGB albedo 与线性 ORM（albedo 平方还原 + 色彩空间转换）。
   - 中间 MRT 目标按尺寸缓存并于 4 秒无使用后释放（`Gg.update`），最终 3 张贴图长期缓存于材质集 `p`。
4. 材质注册表 `l1`（`index.html:5283`）定义 **48 个命名材质实例**，引用 29 个纹理集（如 `paint_red` 用共享 `paint` 集 + tint 色，`concrete_dirty` 用 `concrete` 集 + 脏污参数）。`Gg.get` 基于 `MeshStandardMaterial` 缓存材质，按配置开启顶点色、双面、透明、alphaCut、triplanar，并设置 `customProgramCacheKey` 复用 shader 变体。
5. 统一材质补丁 `h3`（`index.html:5439`，GLSL 在 `5314–5442`）：通过 `onBeforeCompile` 注入 `map_fragment`/`roughnessmap_fragment`/`metalnessmap_fragment`/`normal_fragment_maps`/`aomap_fragment`，实现：
   - 全局 `uSlWet` 湿润度：朝上面、垂面流痕、近地溅湿、近景水珠，动态降 roughness/提饱和，与全局天气联动；
   - 世界空间 macro 噪声（色差、粗糙度、污垢斑块）；
   - triplanar 投影（枪械、敌人等硬表面小件免 UV 展开）；
   - alphaCut 铁丝网**距离自适应阈值 + 子像素抖动**，避免远处消失或糊成白片。

**(b) 贴花、标牌与贴图图集**（`index.html:5283` `l3`/`rb`；`5928` `Hb`/`j1`）：

- `l3`：用 Canvas 2D 程序化绘制危险标识、编号、污渍、锈流、箭头、贝奇4 标识等约 20+ 种贴花与文字标签；每张先按 hash 种子绘制，再用 `Ks()` 做随机磨损（擦除点、划痕、污渍），生成 `CanvasTexture`（`colorSpace=sRGB`、开 mipmap、各向异性≤8，计入字节统计）。文字标签在 `document.fonts.load` 完成后 120ms 重新栅格化，保证字体加载后贴图更新。
- `rb`：关卡完成后扫描所有 `label` 材质网格，做**标签图集**（0.5 缩放、最大宽 2048、4px padding、2 次幂高度），重写 UV、统一材质为 `label_atlas`，让上百块文字牌可被 `By` 合并成 1 个 draw call；标签贴图版本变化时节流刷新一次。
- **地面专用数据图**（`index.html:5463`）：`Rb(1024/512)` 在 CPU 用解析函数+噪声生成 80×80m 的 RGBA 遮罩（积水高度、干湿、油渍、磨损/裂缝）；`Pb(2048/1024)` 用 Canvas 2D 画地面标线（直线、掉头箭头、文字编号、斑马线等）成 RGB 贴图；`Cb(512/256)` 生成可平铺的细节噪声与法线贴图。`Rb` 的结果还会被玩家取水洼判断与雨滴溅落逻辑采样。
- **粒子/贴花图集**（`index.html:5928`）：`Bb(128)`、`Ob(128)` 用 CPU 生成 4×2 / 4×2 的软粒子/闪光/烟环/残骸贴图；`Hb(256)` 用 Canvas 2D 生成 4×2 的弹孔/木屑/焦痕/玻璃裂痕图集（albedo + 粗糙度 + 法线），供单个动态贴花网格 `j1` 使用。

### 1.3 音频：纯代码 DSP 合成

源码位置：`index.html:5928`（生成器、`Go` 定义表、`u_` 音频引擎；`Fr` 音乐参数）。

- **合成原语**（`49179–48900` 附近，均在 `index.html:5928` 行内）：`St(sr,len)` 分配 `Float32Array`；`Qn` 白噪声；`tn`/`di` 手写 biquad（lp/hp/bp）滤波器；`at` 噪声脉冲包络；`ei` 指数/线性扫频正弦；`dn` 模态正弦串（金属撞击/UI 音）；`Jc` 随机短脉冲串；`Se` 叠加混音；`Wo` tanh 饱和；`em` 首尾淡入出；`Rv/Zc` 环形交叉淡化做无缝循环。
- **音色表 `Go`** 共 **57 条**：43 个短音效（步枪近场/远场尾音、换弹三段、干火、脚步三类、落地/跳、受伤/耳鸣、6 类材质命中、玻璃、子弹掠空、跳弹、海鸥/猎犬开火与死亡、爆炸、雷声、雾笛、海鸥叫、旗绳、集装箱撞击、UI 音、中继电流/断电、目标/完成/死亡提示音等）+ 4 条循环环境（雨、室内雨、风、海）+ 2 条敌人循环（旋翼、伺服）+ 1 条中继嗡鸣 + 5 条自适应音乐层（drone/ost/perc/brass/motif）+ 2 条混响脉冲响应（室外/棚内）。每条有 `n`（随机变体数）、采样率（44.1k/32k/22.05k 区分近景/中景/远景以省内存和算力）、峰值、总线、最大并发、优先级、参考距离/滚降、是否循环等元数据。
- **生成与调度**：
  - `r_`/`a_` 把生成器包成可单步推进的序列（生成器函数用 `yield` 让出，避免长阻塞）。
  - 初始化时，标记 `boot: 1` 的 6 条近场关键音（步枪 shot/tail、干火、脚步三类）立即同步生成；`nC` 高优先级列表 + 其余音效进入队列，`setTimeout` 每 12ms 处理，每片最多 6ms，生成后按需归一化到目标峰值并缓存为 `AudioBuffer`。首次播放遇到未生成音效会插入队列头部并异步回调重放（长于 2.5s 的大音效如雷/爆炸/死亡不自动补播）。
  - 每个变体由字符串 FNV-1a 哈希 + 变体偏移派生确定性随机种子，保证同键同性。
- **混音图**（`u_`）：主总线 → 带阈值参数的 `DynamicsCompressor` → 胶水压缩/软削波 `WaveShaper`（2x 过采样）→ 输出；分 bus（world/near/amb/dry/music）；两路卷积混响（`ConvolverNode`）用合成的 `ir_outdoor`/`ir_shed` 脉冲，另有室内/室外的音量与混响发送交叉淡化、耳鸣低通滤波、暂停淡出；`setVolume` 控制主音量。
- **空间与降载**：3D 音使用 `PannerNode`（敌人循环/关键世界音用 HRTF，其余 equalpower，inverse 距离模型按每条音配置 ref/rolloff）；非循环音用预分配的**声音池**（world 22、near 12、dry 8、music 3 槽），按同名并发上限+优先级+起始时间抢占；循环音统一 250ms 节流更新距离/俯仰；敌人旋翼/伺服只为最近 6 个且 <90m 的敌人启用。
- **自适应音乐**：`Fr = {bpm:100, bar:2.4s, loopBars:8, sr:32000}`；5 条 8 小节无缝循环层，按游戏状态（title/intro/playing/dead/complete）与强度 `intensity` 目标权重在 `update` 中以指数缓动交叉淡化；`setIntensity` 由玩法（警觉、波次、目标全部切断等）驱动。
- **事件驱动**：用 `events.on` 把 `weapon:fire`、`weapon:reload`、`impact`、`player:step`、`enemy:fire`、`explosion`、`objective:done`、`thunder` 等事件映射到 `ze()` 播放，带 20–40ms 级节流、随机音高抖动、表面映射（脚步声与命中声按 `surface` 查表，水洼会把脚步切成 `step_water`）。
- **调试**：`OfflineAudioContext(2ch, sampleRate)` 的 `selfTest` 用加速步进（每 20ms 切片 suspend/resume）在离线上下文跑一段脚本化战斗并返回峰值/过载/NaN/RMS 统计；`debug()` 返回已生成 buffer 数、排队数、生成耗时、活跃 voice 数等。

---

## 2. 渲染机制与性能优化

### 2.1 管线总览

```
每帧 render.frame(dt)
  └─ pre-pass: 地面平面反射（zb，仅 layer 0，半分辨率/按画质，质 0.5/1.0 关闭）
  └─ 主渲染: scene → 自定义 HDR RenderTarget (MSAA samples 0/2/4)
        ├─ 世界相机 (fov 74, layers 0, near 0.08 far 900)
        ├─ 清 depthRange(0, 0.05) 后以 viewCamera (fov 54, layers 1) 渲染第一人称武器/手
        └─ 隔帧更新 sun.shadowMap (ultra 每帧)
  └─ 后处理链 jy (全部全屏三角形，单个 `post-*` ShaderMaterial，toneMapped=false):
        depth half → AO(半分辨率) → AO 可分离模糊
        → 体积光(半分辨率，支持室内尘盒) + 可分离模糊
        → composite (AO+体积光+自动曝光) → (可选) 运动模糊
        → bloom 6 级下采样/上采样 + 水平拉丝(streak)
        → 自动曝光 (1×1 ping-pong，含太阳可见性)
        → grade (曝光/AgX 混合/色差/暗角/低血量/受击/ADS/噪点/闪光/饱和度/淡出)
        → final (锐化 + FXAA + 胶片颗粒 + dither)
  └─ 失败兜底：后处理初始化失败或运行时抛错 → 关闭后处理回到前向直出（ACES）
```

源码：画质档位与自动选择 `index.html:4180`（`Pr`/`zy`）；渲染器创建与主循环 `index.html:4733`（`Hg`）；后处理 `index.html:4732`（`jy`）+ 着色器物理行 `4286–4731`；阴影 `index.html:4285`（`Gy`/`qy`）。

### 2.2 合批、实例化、对象池与剔除

| 机制 | 实现 | 源码指针 | 备注 |
| --- | --- | --- | --- |
| 静态合批 | 整张地图按材质/阴影标志/layer 合并为每材质 1 个 Mesh（`By`+`Ii`） | `index.html:4180` `By`/`Ii`；`5442` `C1` | 大幅降低 draw call；但单个超大 Mesh 无内部裁剪，牺牲剔除粒度 |
| 标签图集 | 所有标牌文字合入 1 张 atlas（最大 2048），统一材质 | `index.html:5442` `rb`；`C1` 调用 | 避免大量小透明网格 |
| 贴花合并 | 地图静态贴花并入其父构建器材质桶；子弹贴花用固定容量 160 的环形缓冲单 Mesh（每帧重写动态顶点/UV） | `index.html:5442` `Kn.add`/`_f`；`5928` `j1` | 贴花容量满时按最旧覆盖 |
| 实例化 | 弹道 32 发 `InstancedMesh`（`Sr`，`bo` 动态用法）；弹壳 60 发 `InstancedMesh`；雨滴/溅水 ~9000·rain 与 ~900·rain 实例化面片（`instanceCount` + 顶点着色器循环）；静态天空海鸥 12 只单 Mesh 顶点动画 | `index.html:6054`；`5928` `Z1`；`5814` `Nb`/`Fb`；`5449` `wb` | 仅动态小对象用实例化，静态场景靠合批而非实例化 |
| 粒子池 | 两个固定容量粒子池：受光 1400（烟雾/火花，用场景深度做软粒子）、加色 3040（发光/枪口/曳光；底层实例缓冲容量 3200），各对应 1 个自定义 `InstancedBufferGeometry` 全屏面片 Mesh（4 个实例属性流每帧上传，`setUsage(DynamicDrawUsage)`） | `index.html:5928` `Rf`、`Ev`、`Cf` | 双 draw call，无 GC 分配；粒子按相机距离排序（受光池） |
| 灯光池 | 预创建 6 盏 `PointLight`，`flash()`/`acquire()` 池化复用，有 TTL/强度衰减；`lightPool.flash` 用于枪口焰/爆炸 | `index.html:4733` `Hg` 中 `x` | 不产生额外 shader 变体；点光不投影 |
| 实体池 | 海鸥 10、猎犬 8 预实例化（自建骨骼 `Group`+`SkinnedMesh`，停用时 `visible=false`）；最多 5 个残骸；32 发敌方弹丸对象池 | `index.html:57434` `Ui`；`6054` `Em` | 无运行时 new 骨骼/几何；池满时海鸥不生成、猎犬回收最旧残骸 |
| 自定义骨骼 | `iu`：基本体按骨骼槽位写 `skinIndex/weight`，构建时合并为单 SkinnedMesh；`pm` 创建 `Bone/Skeleton`；不依赖 GLTF/AnimationMixer | `index.html:6054` `iu`/`pm` | 海鸥/猎犬动画为程序化骨骼驱动 |
| 三角形裁剪 | Three 默认视锥剔除；但不少大型/合批网格、粒子、雨、海、天空显式 `frustumCulled=false`，并使用固定大包围球 | `index.html:4733`、`5928`、`5814` | **无 LOD、无遮挡剔除、无区域分块**（游戏部分未检索到 LOD 使用） |
| 贴图内存 | 材质按需烘 29 套纹理集，中间 MRT 缓存 4s 后释放；贴图有 `tex` 分辨率档位、各向异性上限 8；`Gg.stats()` 统计 textureMB/decalMB/genMs | `index.html:5442` `Gg` | 未在正常 boot 调 `prewarm()`（仅存在函数），各材质在对应模块创建时首次生成 |
| 材质组件补丁 | 所有 PBR 材质共用一套 `onBeforeCompile` 注入，按 `SL_FX/SL_TINT/SL_TRIPLANAR/SL_ACUT` 编译变体，`customProgramCacheKey` 缓存 | `index.html:5439`/`5314–5442` | 控制 program 数量 |

### 2.3 光照、阴影与环境

- **主光**：1 盏 `DirectionalLight`（暖色，强度 9，方向固定 `(0.916,0.225,0.331)` 归一化），无半球光/多平行光；另有 6 盏池化非投影点光做枪口焰/爆炸/海鸥探照灯。
- **阴影**：单级 shadow map（`mapSize` 取 `quality.shadow` 与设备上限较小值：1024/2048/4096；`PCFShadowMap` 基类），但把 Three 的 `shadowmap_pars_fragment` 中 `getShadow()` **运行时整段替换**为自写着色器（`qy`，`index.html:4285`）：
  - 根据关卡包围盒 8 角点与光源方向自动计算正交阴影相机范围（`Gy`），只包住场景一次，不随玩家移动；边界 ±1m 扩展、near/far 加余量。
  - 先 8 次 Vogel 盘**遮挡物搜索**（IBL 忽略式硬阴影测试），再用阻塞物平均深度估算半影宽度（与距离相关的 PCSS 风格），随后 16 次 Vogel 盘 PCF（low 10 次）；用屏幕导数 `dFdx/dFdy` 计算接收面深度梯度做斜率偏置（上限 0.6m），用 interleaved gradient noise 旋转采样盘。
  - `shadowMap.autoUpdate=false`，主渲染中**每两帧更新一次**（弹射/测试/ultra 例外）；阴影贴图纹理同时被体积光 pass 采样做 light shaft 遮挡。
- **环境光照**：`Hy`/`Wy` 生成程序化天空球 shader（`SALTLINE_SKY`，`index.html:4196–4285`）：fbm 云层、背光云边、太阳光晕/日盘、闪电、地平线暖/冷过渡；`Vy` 用 128px CubeRenderTarget 渲染 `uEnv=1` 版本天空再做 PMREM 放入 `scene.environment`（基础强度 2）；`onLevelReady` 额外在棚屋内捕获一次 128px cube + PMREM 作为 `interiorEnv`，玩家进入 `interiorBoxes` 时切换到室内环境并下调 `environmentIntensity`；枪械视角加水雾/受湿效果。
- **雾/大气**：未使用 Three `Fog`；远处大气透视由体积光后处理里的解析远景雾（`uFarHaze`，按高度密度与地平线颜色）和海洋 shader 的 haze mix 完成。

### 2.4 后处理细节与成本

- 全屏 pass 统一由 `jy` 创建：`cr` 正交相机 + 覆盖屏幕的三角形，每个 pass 是独立 `ShaderMaterial`（`name: "post-"+key`，`depthTest/depthWrite=false`）。
- 渲染目标：主场景 `RGBA16F`（`HalfFloatType`，`samples=msaa`，带 depthTexture）；`depthCopy`（额外深度拷贝用于软粒子）；半分辨率 `depthHalf`、`aoA/B`、`volA/B`；6 级 `down` + 5 级 `up` Bloom；`streakA/B`、`adapt[2]`、`dirt`；LDR 目标。
- 各阶段：
  - **AO**（`Y6`）：半分辨率，用半分辨率线性深度重建位置/法线（邻域最小深度差），12 taps（test/low 8，ultra 16）半球加权，随后两 pass 1D 可分离模糊 + 深度容差；`quality.ao` 可关。
  - **体积光**（`$6`）：半分辨率，`VOL_STEPS` 取 `quality.volSteps`（test 10 / low 12 / medium 16 / high 24 / ultra 40），每步用太阳 shadow map 采样可见性（`sunVis`），双 Henyey-Greenstein 相位 + 高度密度函数；棚屋 `interiorBoxes` 额外提高尘密度 6 倍；拳头/远处使用解析雾延伸；近眼加权增强；随后 1D 模糊 + 深度容差。
  - **Composite**（`Z6`）：合并 HDR 颜色、深度、AO、体积光并做曝光/太阳自适应。
  - **运动模糊**（`j6`）：仅 `motionBlur=true`（high/ultra 及 `?mb=1`），重投影上一帧 VP 矩阵，`uShutter` 钳到 ≤0.5，按深度/速度采样。
  - **Bloom**：6 级双边上/下采样，阈值/亮度过滤在首级；附加水平 anamorphic streak（两次横向模糊）；镜头脏污图 `dirt` 用噪声生成 512×288。
  - **自动曝光**：1×1 ping-pong `adapt` buffer，按上一帧亮度同太阳可见性做速率可调指数适应，可关闭（`autoExposure`）。
  - **Grade**（`nA`）：色彩空间/AgX 混合、太阳眩光、镜头脏污、streak、flare、色差、暗角、受击/低血量/ADS 效果、闪光、淡出、饱和度、闪电；**Final**：锐化 + FXAA + 动态胶片颗粒 + dither。
- 降级：后处理任何着色器编译/运行时抛错都会 `console.error` 并永久切回前向直出（`_ = false`）；`?post=0` 可整体关闭后处理；`?ao/vol/bloom/mb` 可单项覆盖调试。

### 2.5 湿地、海面、雨与反射

- **地面**（`Ib`，`index.html:5643`；数据图见 §1.2b）：190×320m 单平面 + 单一 `MeshStandardMaterial` 通过 `onBeforeCompile` 注入巨型 shader（`44700–44930`）：
  - 6m 伸缩缝/沥青裂缝/修补/油渍/标线与标线剥落、混凝土/沥青分区、颗粒细节、车辙抛光；
  - 连续积水梯度：基于 `uMask` 高度图 + 世界空间噪声算积水/浸湿带/潮气/干区，给 roughness 0.055（水）→0.72（干），并生成积水边缘、路面标线磨损、动态雨滴涟漪（三组哈希网格环）；细节法线按距离淡出；
  - 反射：3 次 `textureLod` 采样半分辨率平面反射纹理，按粗糙度决定 mip 模糊度与纵向拉伸；积水近镜面、湿润沥青只做模糊竖条光晕；水洼/浸湿/积水权重由 `uReflOn` 控制。
- **平面反射**（`zb`，`index.html:5650`）：每帧在 pre-pass 中把主相机关于 `y=0.01` 平面镜像，重设透视矩阵裁剪到水面、用 `layers.set(0)` 隐藏第一人称武器，再 `renderWorld` 渲染场景到 `planarReflection` 目标；反射目标尺寸 = 主分辨率 × `quality.planar`（0/0.5/1.0，`low` 关闭、`ultra` 全分辨率），渲染时临时隐藏 apron/sea/rain/splash 自身；相机低于地面时关闭反射。
- **海面**（`kb`，`index.html:5701`）：非均匀网格（由码头向远海按几何级数放大间距，覆盖 880m；远距离粗、近处 0.75m 网格），顶点着色器叠加 3 个主波 + 6 个小波的 Gerstner 近似位移；片元按距离衰减法线与细节，叠加岸墙/船体泡沫、风斑、涌浪、太阳 glitter、距离 haze；波浪参数同时在 CPU 端复算用于声音/浮力/碰撞高度（`Lb`）。
- **雨**（`Nb`，`index.html:5814`）：实例化面片（默认 9000 条雨丝 + 260 滴檐口滴水 + 900 个地面溅水，按画质 `rain` 0.4–1 缩放）；顶点着色器在相机周围 26×15×26m 周期盒内运动并用 `mod` 环绕相机，室内盒子与屋顶天窗列表决定可见性；溅水只在积水/室外区域生成；粒子按屏幕像素尺寸做近大远小并带相位/衰减；伴随随机雷声事件触发天空闪电（`uFlash`）与音频。
- **天空/鸟群**：程序化天空 shader + 12 只合批海鸥顶点动画，见 §2.3/§1.1。

### 2.6 启动加载流程与单 HTML 打包

**启动阶段**（`QC`，`index.html:6182`；顺序与进度文案可见）：

1. 解析 URL 参数（`q`/`seed`/`bench`/`shot`/`show` 等调试/截图/基准模式）、创建事件总线、种子 RNG、`quality=zy(...)` 自动选档（移动端→low；SwiftShader/llvmpipe/软件/Mali/Adreno/PowerVR/非 Arc Intel→medium；否则 high）。
2. `await` 分阶段构建，每阶段之间 `await KC()`（`setTimeout 0`）让出主线程刷新启动进度条：`Waking the renderer`（`Hg`，创建 renderer/场景/相机/灯光/后处理/默认材质）→ `Mixing paint, rust and rain`（`Gg` 材质与贴花工厂、`d3` 物理/导航、`Yg` 道具工厂、输入）→ `Stacking containers`（`C1` 关卡、`By` 合并、标签图集、物理 build）→ `Raising the cranes`（`pv` 远景 backdrop）→ `Flooding the apron`（`O1` 地面/海/雨/数据图/反射 pre-pass）→ `Loading tracers and smoke`（`Cf` 特效池）→ `audio`（`c_` 创建 AudioContext + 关键音同步合成 + 队列）→ `player`/`combat` → `Checking the rifle`（`dm` 武器模型/状态机）→ `Waking the Harbormaster`（`Em` 敌人池与 AI）→ `hud`/`game` 逻辑 → `Waiting for first light`（`onLevelReady`：阴影更新、捕获室内 env probe、`renderer.compileAsync(scene, camera)` 预编译着色器、重置动态分辨率）→ `Ready`（隐藏启动画面，启动 `renderer.setAnimationLoop`）。
3. 每个子系统用 `r(name, ..., fn, required)` 包裹：非必需模块失败时回退 `dr` 中提供的 stub（`ground`/`backdrop`/`fx`/`audio`/`hud`/`weapon`/`enemies` 等），只有 `render` 与 `level` 必需；`bM` 显示 fatal。
4. 循环内按序更新 `input → game → player/weapon/enemies → fx/ground/level/backdrop/mats → audio → hud → render.frame`，所有子系统 `update` 独立 try/catch 并只报错一次；`renderer.setAnimationLoop` 在 WebXR 之外等价 rAF 循环，dt 钳制 0.05s；暂停时跳过世界更新但继续渲染。
5. 设置持久化到 `localStorage`（键 `saltline.settings.v1`，设置画质时实时 `render.setQuality`，重建阴影贴图/MSAA/后处理尺寸）。

**单 HTML 打包特征**：

- 一个 ~1.4MB `index.html`，内联 `<style>`（CSS 变量主题/HUD/菜单/触屏控件模板字符串）与一个 `<script>`（IIFE 压缩 bundle，包含 three.js r180 全部代码 + 游戏代码，无 source map 请求）。
- 运行时**无外部资源请求**（除 Google Fonts 样式表/字体文件；站点版还会加载 GA `gtag.js`，镜像版已移除统计脚本）。游戏内纹理/几何/音频均现算；`README` 明确除字体外无外部资源。
- 字体：通过 `<link>` 从 `fonts.googleapis.com` 加载 Big Shoulders Display、IBM Plex Mono、Barlow Condensed（`index.html:6`），既用于 DOM/CSS HUD，也被 Canvas 2D 标签/贴花栅格化使用。
- 调试/基准钩子：`window.__G`、`__stats()`、`window.__setShot`、`window.__ready`、`__frames`、`#bench` 模式（沿 `cinematicPath` 自动巡航并统计帧时间 p99/avg、计数器、GPU 信息）；`?shot=1` 测试画质、`?q=` 强制档位等。

### 2.7 动态分辨率与性能降级

- `Hg` 的 `S` 动态分辨率控制器（`index.html:4733`）：仅在有后处理且非截图/`?dynres=0` 时启用；前 3.5s 稳定期后按 45 帧或 900ms 窗口平均帧时间调整 `scale`：>21.5ms 降 0.1~0.2 直至 0.6，<17.4ms 升 0.1；降档后升档等待时间指数退避；连续两次在 0.6 档仍 >26ms 则自动把画质降一级（ultra→high→medium→low）并触发 UI 更新。
- 分辨率上限按画质像素预算：low 1e6、medium 1.5e6、high 2.3e6、ultra 3.7e6；DPR 钳制 ≤2；后处理渲染目标与 MSAA 目标按预算缩放，但 canvas CSS 尺寸不变。
- 画质档位字段（`Pr`，`index.html:4180`）：`scale`、`msaa`（0/2/4）、`shadow`（1024–4096）、`tex`（256–2048，决定材质烘培与地面遮罩/细节分辨率）、`volSteps`（10–40）、`ao`、`planar`（0/0.5/1）、`bloom`、`motionBlur`、`rain`（0.4–1）。
- 手动设置（`localStorage`/设置面板）覆盖自动档；`?ao=0&vol=0&bloom=0` 等 URL 可单独关项，便于排查性能。

### 2.8 性能机制的评价与未覆盖项

- 有效手段：静态合批 + 标签图集 + 粒子/落雨实例化 + 固定池化（灯、粒子、弹壳、敌人、弹丸、voice）+ 半分辨率 AO/体积光 + 隔帧阴影 + 动态分辨率/自动降档 + 后处理失败回退。场景总几何量不算大（可玩区 80×60m，主关卡一栋棚屋 + 集装箱堆场 + 码头，远景低模剪影），因此即使在较重的多 pass 后处理下仍可能保持桌面性能（**未实测**）。
- 明显成本/限制：半分辨率平面反射每帧重画一遍主场景（虽然只有 medium/high 0.5、ultra 1.0）；后处理链路在任何帧都可能达到 10+ 全屏 pass（AO 2 次模糊 + 体积光 2 次模糊 + bloom 下 6 上 5 + streak 2 + grade/final 等，外加 shadow map 半频更新）；无 LOD、无遮挡剔除、无分块流式加载，关卡是一整块静态合并网格；单体材质烘焙在首次用到材质集时同步 GPU 渲染，可能造成启动/加载阶段峰值；静态阴影盒只覆盖本关固定范围，放置到大型地图不适用；移动端只是降档到 low（关 AO/planar/motionBlur，降低纹理/阴影/雨/AO taps），仍保留体积光和 Bloom。
- 未提供：运行时性能剖面数据、GPU 时间线、draw call/三角形精确计数（代码有 `render.stats()`/`level.stats` 输出但本次未运行抓取）、不同硬件档位帧率、多人扩展测试。

---

## 3. 许可证 / 可复用边界

| 对象 | 证据 | 结论 |
| --- | --- | --- |
| 镜像仓库 `realcodebear/saltline-fable-5.2` | 仅 `README.md` + `index.html`；GitHub API（2026-12-28 查询）`license: null`，`/license` 返回 404 | **无 LICENSE，默认全部权利保留**。README 原句：*"All credit for the game goes to its original author. This repo is a mirror so people can run it locally. If you are the author and want it taken down, open an issue."* 以及 *"Nothing in the game code"*（相对原 artifact 只移除 frame runtime、加 doctype/charset/viewport）。未授予复制、修改、再分发、商用的许可。 |
| 游戏代码与程序化生成资源（几何/纹理/音频/关卡/文字） | 同上；`how-saltline-was-made` 说明原始 artifact 由 Claude Fable 5.2 在一次实验中产出，模型/音频/纹理都由代码生成；来源链接为 X 帖与 claude.ai artifact（本次未验证 X/artifact 内容与相关平台条款） | **不能把其源码、贴花/标牌布局、关卡数据或音频合成代码直接拷入本项目**。可通过阅读学习技术思想后**独立重写**；这是工程合规判断，非法律意见；若要直接复用，需联系原作者获得明确书面许可。 |
| 线上站点 `saltline.games` 内容 | ToS 第 22 条：*“本服务及其原创内容、功能和特性归我们所有，受国际版权、商标和其他知识产权法律保护。”*（2026-12-28 抓取 `https://saltline.games/zh/terms-of-service`） | 站点页面/指南文字同样非开源；仅可作为资料引用，不复制其文案/图形。 |
| 内嵌 three.js r180 | `index.html:349` `var M2="180"`；three.js 上游为 MIT 许可 | 打包文件内**未检索到** `MIT License`/`Permission is hereby granted`/`Copyright` 文本（0 处匹配）。若本项目引用/复制该 bundle 内的 three.js 需遵守 MIT 并保留版权与许可声明；本项目已通过 npm 依赖 three@0.185.1，无需也不应提取其副本。 |
| Google Fonts 家族 | `index.html:6` 加载 Big Shoulders Display、IBM Plex Mono、Barlow Condensed | 运行时从 Google Fonts 加载；各字体许可本次未逐一下载 OFL 文件核验，**复用前应核对上游许可**（通常为 SIL OFL 1.1，但需确认）。本项目资源规范要求本地化并登记许可，不建议运行时依赖 CDN。 |
| 本项目内部复用边界建议 | 本项目 `docs/dev/guides/cc0-asset-policy.md`：只接 CC0/等效公共领域、资源本地化、登记清单与 SHA-256 | Saltline 任何代码/资产均不符合该策略；本报告中的“借鉴”均为**重写设计思路**，不复制代码、不下载其 HTML/贴花/音频，不将 Saltline 文本/商标纳入仓库。 |

---

## 4. 对本项目（Three.js，多人 256 人 FPS 大战场）的借鉴判断

背景对照：battlebit 当前是 Three.js + React 三层架构（ADR-1），单人 32 bot、400×400m 地图（技术方案 §4.2 性能预算：draw calls <500、三角形 <300k、后处理 ≤2ms、32 角色 <2k 面/角色共享材质）；本票及后续方向面向**多人 256 人 FPS 大战场**。Saltline 是一个**单关卡小区域、全静态美术、零网络同步**的垂直切片；其渲染/程序化技术应拆成“可直接独立实现”“需改造后用于大战场”“不建议照搬”三类。

### 4.1 建议借鉴（按优先级）

| 优先级 | 机制 | Saltline 做法 | 对 battlebit 的落法（需独立重写） |
| --- | --- | --- | --- |
| P0 | 静态地图按材质合批 + 文字/贴花图集 | `By`/`Ii` 分桶合并每材质 1 mesh；`rb` 标牌 atlas；静态贴花并入父材质 | 现有 `world-builder` 每个 Box 一个 Mesh，可加 `StaticBatcher`（按 Material/阴影标志合并、动态/可破坏物 `noMerge`）；文字牌/据点标识先 Canvas 文本图集再合并，目标 draw calls 大幅低于当前预算且可支撑大战场静态掩体。注意保留可破坏物/碰撞与渲染同源，合批只作用于静态部分。 |
| P0 | 实例化动态批次与对象池 | 粒子双池（1400/3200）单 InstancedBuffer 网格、弹壳 60 实例化、雨滴 instanced、弹丸 32 实例、6 点光池、敌人/残骸池 | 256 人战场更依赖：角色用 InstancedMesh/InstancedSkinnedMesh（或共享材质+GPU 顶点动画/低模 LOD 实例化），枪口焰/弹壳/子弹/命中粒子全部固定容量实例化池 + 环形缓冲；点光池限制为最近 N 盏爆炸/枪口光；避免每帧 new Vector3/Geometry（满足零 GC 目标）。 |
| P0 | 画质档位 + 动态分辨率 + 自动降档 + 降级兜底 | `Pr` 5 档；像素预算/DPR≤2/MSAA 目标/分辨率 0.6–1.0 自适应；帧时间持续超标自动降档；后处理 init/运行失败回落前向；模块失败 stub | 直接扩展现有 renderer：定义 `low/medium/high` 档（dpr cap、shadow map、MSAA、粒子密度、视野距离/后处理开关），按帧时间 EMA 动态降分辨率与逐项关闭（Bloom→阴影→粒子密度，与现有规格 §4.2 降级策略一致）；把后处理/反射/体积光做成可失败跳过的可选栈，避免低端机白屏。 |
| P1 | `onBeforeCompile` 统一 PBR 材质补丁 | 一次注入实现雨湿、宏观变化、triplanar、alphaCut 距离稳定 | 适合低美术成本大战场：用程序化顶点色 + 材质补丁（磨损/污渍/湿地面/距离雾）提升低模观感；注意项目若走 CC0 角色/武器 GLB，保留贴图路径同时叠加世界空间 macro/湿润参数；所有注入必须用 `customProgramCacheKey` 控变体数。 |
| P1 | GPU 程序化材质烘焙（按需/缓存/分级） | 29 套基础纹理集，MRT 输出 albedo/ORM/高度→法线，源码可读 | 如无现成贴图或需统一的低模材质集，可参考“高度/粗糙度/遮罩→烘焙 PBR 三图”流程，用小尺寸（256/512）缓存并在空闲时预烘，避免首帧卡顿；本项目的 CC0 资产规范优先使用已登记资源，程序化材质可作为兜底/大面积地表细节。 |
| P1 | 音频合成与池化/优先级 | 57 条 DSP 定义，分片生成、变体、声音池、优先级抢占、双卷积混响、自适应音乐层 | 项目若需不依赖外部音频包，可只保留少量离线预生成音效（枪声/命中/脚步/爆炸/UI）与声音池+同音并发上限+距离衰减；256 人大量枪声必须按“每类最大同时发声数+优先级+最近 N 声源”裁剪，避免 256 人同时开火压垮 WebAudio；不要每条音都做重型卷积混响。 |
| P1 | 第一人称武器独立相机/层 + depthRange 压缩深度 | 主相机 fov 74 layer 0；viewCamera fov 54 layer 1，在清 depthRange(0,0.05) 后叠加渲染，枪模不穿墙 | 项目已有 `first-person-weapon.ts`，叠加 `layers` + 第二相机可以彻底避免贴墙穿模，同时分别调世界/枪械 FOV；需确保后处理深度/AO 对武器 pass 的合理处理（Saltline 武器也在同一 HDR target 内进入后处理）。 |
| P1 | 隔帧/按需更新阴影 + 静态合批只用一次预计算 | `shadowMap.autoUpdate=false`，每两帧（ultra 每帧）更新；阴影相机由关卡包围盒静态拟合 | 多人大战场若用级联/跟随阴影，应改为**按需/隔帧**或 CSM 分片，不要把 400m 地图塞进单张 4096 shadow map；对静态场景可先烘一张静态阴影贴图，动态角色再叠加一层小范围动态阴影，降低每帧阴影成本。 |
| P2 | 角色程序化骨骼/低模构建参考 | `iu` 写 skinIndex/weight 合并，单 SkinnedMesh | 若 256 人动画成为瓶颈，可参考“程序化骨骼+合并网格”思路探索 GPU 顶点动画/实例化蒙皮；但更现实的是保留 CC0 GLB + AnimationLOD（远处冻结/低频更新骨骼/切静态低模实例）。 |
| P2 | 启动进度条与分阶段 `await` 让出主线程 | 每阶段 `setTimeout(0)` + 文案进度，失败模块 stub | 在 400m 程序化地图构建较长时可借鉴分阶段 `await`、模块独立 try/catch 与 stub 兜底，避免长时间白屏；与多人匹配/加载进度可结合。 |

### 4.2 需改造后才能借鉴（成本/边界敏感）

- **后处理栈（AO+体积光+运动模糊+Bloom+自动曝光+AgX+FXAA）**：视觉效果强但 pass 数多。battlebit 规格 §4.2 后处理预算 ≤2ms（FXAA + 可选 Bloom）。建议只保留 1–2 个低成本 pass（FXAA 合成到最终输出 + 可选轻量 Bloom），AO/体积光/运动模糊做成显式高档位可选项；不要让默认档位为 256 人帧率赌博。若用体积光，必须用半分辨率 + 步数档位并复用半分辨率深度。
- **地面湿滑/平面反射**：湿地面与半分辨率平面反射是 Saltline 氛围核心，但每帧额外渲染一整遍场景在 256 人战场代价不可接受。可改为：局部/静态 cubemap 或 SSR-lite、仅接触阴影/高光补丁；或者把平面反射限制在低分辨率 + 隔帧 + 仅静态层 + 不渲染角色/特效。优先实现雨天粗糙度变化与程序化水洼遮罩，不默认做全场景反射。
- **PCSS 软阴影**：16+8 次采样（每帧半频）在单场景可行；大战场 + 多人动态物体下应评估改为普通 PCF/VSM 或 CSM，仅在近处高精度层使用软阴影；同时注意 Saltline 的静态包围盒阴影只适用固定小关卡，battlebit 的 `renderer.ts` 已跟随玩家（10m 对齐）——继续使用跟随/级联，但可按需更新。
- **程序化材质烘焙与图集生成**：材质烘焙在首次使用时同步占用 GPU/CPU，音频初始化会同步生成 6 条关键音并后台生成其余；在多人首屏/移动端需改为加载阶段异步预烘或 Web Worker/OffscreenCanvas 生成 Canvas 贴图，限制单帧 6ms 预算并带进度；否则会与入场/匹配加载竞争主线程。
- **标签图集与 Canvas 字体**：动态游戏（后续多地图/据点状态变化）需要处理图集重排与内存；建议仅在关卡静态标牌使用，动态文字交给 React HUD/DOM 或独立小贴图池。

### 4.3 不建议照搬

| 机制 | 原因 |
| --- | --- |
| 整关静态大合并、无 LOD/分块/遮挡剔除 | Saltline 地图 80×60m 可玩区一次合并可行；400×400m 以上大战场需要按网格/区域分块（BVH/四叉树/Chunk）做视锥+遮挡剔除、距离 LOD、实例化重复物体（集装箱/树木/掩体），否则单一巨网无裁剪、显存与渲染都不可控。 |
| 每帧整场景平面反射 | 相当于渲染成本翻倍；256 人场景 + 动态角色不适合默认开启。 |
| 启用 10+ 后处理 pass 的默认配置 | 规格预算 2ms 不支持；低端/移动端会直接掉帧。应按档位裁剪并使 AO/体积光/运动模糊默认关闭或仅高档。 |
| 静态一次性阴影包围盒 | 只覆盖单关卡固定范围；大战场需 CSM/跟随/分片或静态烘焙 + 动态小范围阴影组合。 |
| 单 HTML 内联全部 three.js + 无外部资源策略 | 本项目是 Vite + React + npm three，在线多人需版本缓存/代码分割/CDN 策略；内联单文件并非目标，仅可借鉴“无外部运行时资产依赖”的离线/自包含检验思路（项目已有 CC0 资源本地化规范，方向不同）。 |
| 资源全部运行时现算（尤其音频 57 条全量合成、材质按需烘） | 启动/首用卡顿风险；多人多地图场景应在构建期/空闲预生成或降载。 |
| 12/16 次 PCSS + 半分辨率 AO + 16 步体积光全开作为唯一实现 | 成本高且与现有规格冲突；作为可选高档，不作为基线。 |

### 4.4 对 256 多人大战场的额外工程提醒（Saltline 未覆盖）

- **角色与动画**：256 人若每人独立 `SkinnedMesh` + AnimationMixer 如同 Saltline 的 10+8 敌人池的放大版，CPU 蒙皮/动画更新与 draw call 会爆炸；需共享几何/材质、InstancedMesh/GPU skinning、动画 LOD（远处降频/静态姿态/完全冻结）、可见人数上限与距离剔除；网络快照插值在渲染层做，避免每帧改骨骼层级导致 GC。
- **网络同步**：Saltline 完全单机无网络层；battlebit 多人需服务器权威快照/插值/外推，渲染层只读快照（现有 ADR-1 分层适合，继续坚持）。
- **动态世界**：传统载具/可破坏物需要更新合并/实例化策略，不能静态合并进不可变大网格；可破坏物分块/分离 Mesh 或实例化碎片池，保持碰撞与渲染同源。
- **启动与内存预算**：程序化贴图/Canvas 图集必须在加载阶段预算内完成（可 Web Worker/OffscreenCanvas + 进度），否则多人首次进入对局时卡顿；显存需按设备上限（移动端 ≤ 256MB 级纹理预算）限流，而非仅靠 `tex` 档位。
- **性能验证**：Saltline 提供 `#bench`/`__stats()` 的风洞思路值得复用：battlebit 已有性能预算，建议加入自动巡航基准/帧时间 p99 日志（类似 `eP`/`#bench`），在不同设备档位实测后再决定是否开启 AO/体积光/反射等高档效果。

---

## 5. 事实 / 推断 / 未知对照

| 类别 | 内容 |
| --- | --- |
| 已确认事实 | 源码为单 HTML（镜像 1,423,569 bytes）；three.js r180 内嵌；无外部模型/贴图/音频资源；材质由 GLSL `surf` 经 MRT 烘成 albedo/ORM/normal；贴花/标签/地面标线用 Canvas 2D；57 条音频全部由 Float32 DSP 合成；静态网格按材质合批，标签图集，粒子/弹壳/雨/弹丸实例化，实体/资源池化；后处理含 AO/体积光/Bloom/自动曝光/AgX/运动模糊/FXAA；阴影 PCSS 风格自定义 shader、隔帧更新；动态分辨率与自动降档；启动分阶段进度与模块 stub 回退；镜像仓库无 LICENSE（API license null）。 |
| 合理推断（有源码依据、未运行验证） | 桌面中档可跑 60fps 附近（场景小、合批好，但多 pass 后处理+平面反射有成本）；首次进入关卡的材质烘焙/音频合成可能带来可感知启动延迟；移动端 low 档仍保留体积光+Bloom 可能偏重；`prewarm()` 存在但 boot 未调用，材质集按模块构建顺序首次生成；节点/特效更新基于固定池，正常对局不产生大规模 GC。 |
| 未知/待验证 | 实际 draw call、三角形数量、各设备帧率/FPS 曲线、GPU 时间占比；线上版与镜像版的逐字节代码差异（README 声称游戏代码不变，未全量 diff）；原 artifact 的平台条款与原作者对代码/资产的明确授权意愿；字体文件各自的许可文本（仅确认 Google Fonts 加载路径）；`tools` 打包工具链（仅能从产物推断为压缩 IIFE，未找到构建配置）。 |
| 冲突/边界 | 票面称“独立 HTML”；制作说明补充：文件会加载 Google Fonts，站点版还会加载 GA/元数据，所以“独立”不等于“零网络请求”。另外项目方向为“多人 256 人 FPS 大战场”，而当前仓库 PRD/规格为“单人 32 bot”；本报告第 4 节按票面 256 人方向给建议，同时参考现有单人规格的渲染预算。 |

---

## 6. 来源

- 镜像仓库（主依据）：<https://github.com/realcodebear/saltline-fable-5.2>（commit `09c5177`，README 与 `index.html`，访问日期 2026-12-28）
  - 源码单文件：<https://github.com/realcodebear/saltline-fable-5.2/blob/09c5177/index.html>
  - 仓库元数据 API（`license: null`）：<https://api.github.com/repos/realcodebear/saltline-fable-5.2>
- 线上试玩页：<https://saltline.games/play/index.html>（访问 2026-12-28，含 GA/元数据包装）
- 制作说明（中文）：<https://saltline.games/zh/how-saltline-was-made>（访问 2026-12-28）
- 站点服务条款：<https://saltline.games/zh/terms-of-service>（访问 2026-12-28，第 22 条知识产权）
- 原始实验帖（README 与制作说明引用，本次未直接抓取）：<https://x.com/felixrieseberg/status/2119925633564463609>（2026-11-09）
- 原始 artifact（README 与制作说明引用，本次未直接抓取）：<https://claude.ai/artifact/BGY1SztrAYcJQHSsnHHGmp>
- three.js 上游与许可：<https://github.com/mrdoob/three.js>（MIT；内嵌版本 r180）
- 字体加载样式表：<https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@500;700;900&family=IBM+Plex+Mono:wght@400;500&family=Barlow+Condensed:wght@400;500;600&display=swap>

---

## 附录：关键源码指针速查（镜像 `index.html` 物理行）

| 主题 | 行 | 符号 / 片段 |
| --- | --- | --- |
| 全局常量/场景尺寸/太阳/天空色 | 4180 | `oi`、`Mn`、`en`、`Pi` |
| 画质档位 & 自动选档 | 4180 | `Pr`、`zy` |
| 几何图元与倒角盒/管/合并 | 4180 | `$e`、`Wi`、`ot`、`Fn`、`Ii`、`By` |
| 计分/输入/游戏逻辑前段 | 4180 | `Dc`、`Lc` 等工具 |
| 天空 GLSL 与网格 | 4196–4285 | `SALTLINE_SKY`（`H6`/`V6`） |
| 阴影拟合/PCSS 替换 | 4285 | `Gy`、`qy`、`Wy` |
| 后处理 GLSL | 4286–4731 | `SALTLINE_POST`、各 pass shader |
| 后处理创建/执行 | 4732 | `jy` |
| 渲染器创建/主渲染/动态分辨率/启动预设 | 4733 | `Hg`、`N`、`S`、视图模型 `depthRange(0,.05)` |
| 材质烘焙 GLSL 入口/MRT | 4737–4739 | `uniform vec4 uP`、`layout(location=0) out vec4 o0` |
| 程序化材质 surf 库 | 4822–5268 | `Tn.asphalt` … `Tn.water` |
| 贴花/标签/材质配置注册 | 5283 | `l3`、`c3`、`l1`、`fA` |
| 材质补丁 shader | 5314–5442 | `dA`/`pA`/`mA`/`gA`/`vA`/`xA`/`yA`/`bA` |
| 材质工厂、纹理烘焙、标签图集、道具、关卡 | 5442 | `Gg`、`A`、`h3`、`rb`、`Kn`、`Gi`、`ob`、`ab`、`cb`、`hR`、`fR`、`C1`、`d3` |
| 远景：船/吊机/天际线/海鸥合批 | 5449 | `xb`、`vb`、`z1`、`Mb`、`wb` |
| 地面遮罩/标线数据图 | 5463 | `Rb`、`Pb`、`Cb`、`Li`、`fa` |
| 湿地面材质（apron） | 5643 | `Ib` |
| 平面反射 | 5650 | `zb` |
| 海面 shader | 5701 | `kb`、`Lb` |
| 地面/海/雨/反射组装与更新 | 5814 | `O1`、`Nb`、`Fb` |
| 粒子/弹壳/贴花图集/特效管理 | 5928 | `Ev`、`Rf`、`Z1`、`j1`、`Hb`、`Bb`、`Ob`、`Cf` |
| 武器几何与第一人称状态机 | 5928 / 6054 | `w_`、`F_`、`dm` |
| 音频 DSP 原语/音色表/引擎/音乐/离线自检 | 5928 | `St`、`Qn`、`tn`、`di`、`Go`、`u_`、`Fr`、`selfTest` |
| 敌人骨骼装配器/海鸥/猎犬/敌人系统 | 6054 | `iu`、`pm`、`j_`、`Z_`、`Em`、`Ui` |
| 设置持久化/面板 | 6076 | `YC`、`Wf`、`fM="saltline.settings.v1"` |
| HUD 模板/启动流程/主循环/基准 | 6182 | `QC`、`Nr`、`r(...)`、`setAnimationLoop`、`eP` |
