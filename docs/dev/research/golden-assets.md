# Research：2 分钟金路径 CC0/合规资产选型与下载验证

- 票号：#196（地图 #195 子票）
- 分支：`research/golden-assets`（基线 `main` @ `0ca95f3`）
- 日期：2026-12-30
- 范围：只做选型、许可核对与真实下载解析验证；**不修改主分支业务代码，不把原始资产提交进仓库**。
- 下载验证目录：`/tmp/opencode/asset-scout/`（合计约 111 MB，未超 200 MB 预算）。
- 标注约定：**[事实]** 已实测/页面原文可查；**[建议]** 基于事实的接入方案；**[缺口]** 未找到满足条件的 CC0 资产。

---

## 1. 结论摘要

1. **第一人称武器 + 手持/前臂**：已下载验证 5 组 CC0 候选，其中首推 **OpenGameArt `Low Poly FPS Rifle and Hands`（Robin Lamb，CC0）**：`rifle.glb` 仅 56.9 KB，含枪 + 左右手 3 个网格、1 个 skin、`fire` 动画（2 条骨骼通道），492 三角形；`GLTFLoader` 可直接加载。次选 **Quaternius FPS Pack（6 把带动画枪，FBX/OBJ，CC0）**、**zisongbr `Low Poly Weapons Pack with rigged arms`（CC0，仅 .blend，需 Blender 转 GLB）**、**M4A1（CC0，FBX + 1K 贴图）**。
   - **[缺口]** 直接可下载的「写实/非低模」现代战术步枪 + 第一人称手/前臂 CC0 资产没有找到；现有 CC0 候选均为低模/风格化。若要彻底解决“玩具感”，建议低模枪做 PBR 材质重制 + 程序化后坐/换弹动画，或用 CC0 照片贴图自建高模手/枪；CC-BY 候选（如 OGA `low-poly-modern-weapons`）需署名，列为备选而非默认。
2. **场景模型/角色**：**Poly Haven（CC0）** 下载并校验 6 个可 tile 场景资产：混凝土路障、弹药箱、旧军用木箱、岩石、模块化堡垒、灌木（1K glTF，含 bin/法线/ARM 贴图，buffer 与图片路径全部核对通过）。角色方面 OGA 有 CC0 低模士兵（`.blend`），但当前项目已有 JSON/VAT 角色管线，优先保留并用 CC0 PBR 材质/贴图改善观感；如需士兵模型，需 Blender 转 GLB。
3. **场景材质/天空**：**Poly Haven CC0** 下载 4 套 2K PBR 贴图（沥青/草地/泥地/混凝土墙，各 Diffuse + nor_gl + ARM，2048×2048 JPEG）和 1 张 1K HDRI（`qwantani_afternoon_puresky`，Radiance HDR）。完全可自托管、可 tile、无需登录。
4. **音效**：下载并 ffprobe 解码验证 246 个音频文件（0 失败），覆盖真实枪声（OGA Gunshot Sounds 实弹录音、Free Firearm Library 的 AK47 单文件、手枪枪声）、空枪/气枪换弹、肉质/金属/石/木命中（qubodup Impact，与现有 `bullet_impact_flesh`/`bullet_impact_world` 精确对应）、脚步（Fantozzi 石/沙 + TinyWorlds 砂石/泥/木）、受伤/死亡人声、爆炸。除 UI、命中提示音、载具引擎/医疗等保留程序化合成外，其余关键槽位可替换为真实采样。
5. **合规**：全部首选资产为 **CC0-1.0**，无需署名、可商用、可修改、可自托管；已下载原件均未进入 git。备选含 CC-BY-SA（`handling-guns`、`q009s-weapon-sounds`）与 OGA-BY（`fleshy-fight-sounds`）已排除出首选，避免署名/同许可传染。Kenney 官网对脚本返回 403、Sketchfab 下载需登录、Free Firearm 完整 194 MB 包超预算，均已规避/记录。
6. **推荐首批接入**（详见 §8）：`rifle.glb` + 4 套 2K 地面/墙面贴图 + 1 张 1K HDRI + Poly Haven 路障/木箱/岩石/灌木 + 8 类真实音效（步枪/手枪/换弹/脚步/肉体命中/金属命中/受伤/爆炸）。工程上新增 `GLTFLoader`（three 0.185.1 自带，无新增依赖）直载首屏武器与场景道具；音效走 `tools/audio-import convert` 进入现有 53 槽 manifest；贴图优先离线压成 WebP/KTX2。

---

## 2. 下载验证命令与结果（实测）

### 2.1 第一人称武器/手（`/tmp/opencode/asset-scout/fp/`）

下载命令（OpenGameArt 直链，`-A "Mozilla/5.0"` 必需）：

```bash
cd /tmp/opencode/asset-scout/fp
curl -sL -A "Mozilla/5.0" https://opengameart.org/sites/default/files/rifle_0.zip -o fps_rifle_hands.zip
curl -sL -A "Mozilla/5.0" https://opengameart.org/sites/default/files/FPS%20Pack_0.zip -o quaternius_fps_pack.zip
curl -sL -A "Mozilla/5.0" https://opengameart.org/sites/default/files/Guns.zip -o pack_rigged_arms.zip
curl -sL -A "Mozilla/5.0" https://opengameart.org/sites/default/files/arms_low_poly_rigged.zip -o arms_rigged.zip
curl -sL -A "Mozilla/5.0" https://opengameart.org/sites/default/files/m4a1.zip -o m4a1.zip
```

验证结果：

| 候选 | 来源页面 / 作者 / 许可 | 下载文件 | 体积 | SHA-256 | 解析/结构验证 |
| --- | --- | --- | --- | --- | --- |
| **A. Low Poly FPS Rifle and Hands（首推）** | https://opengameart.org/content/low-poly-fps-rifle-and-hands / Robin Lamb / CC0 | `fps_rifle_hands.zip`；内含 `rifle/rifle.glb`(56,920 B)、`.fbx`(50,908 B)、`.obj`(29,127 B)、`.blend` | zip 162,255 B；glb 56,920 B | zip `fc6c9f95513dacbce7931bda65e373a29cedadcc9897cb33662851ab76c76a14`；glb `96fb56cca8bcc2c73e0c3870924d8b1bfd2986b5f4fc4aca3e8483d57e656b0c` | glb v2 头合法；3 mesh（Cube=枪、Cube.001/002=双手）、5 node、1 skin、1 animation `fire`（2 channel）、3 material、无内嵌贴图；共 492 tris / 682 verts；包围盒约 X±1.2、Y -1.4~2.9、Z -6.5~2.7（单位疑似 Blender 米尺度，接入时需归一化 + 校准 FP 相机） |
| **B. Quaternius FPS Pack（次选）** | https://opengameart.org/content/low-poly-animated-guns / quaternius / CC0 | `quaternius_fps_pack.zip`；6 把枪（P90/Pistol/Revolver/Rifle/Shotgun/SniperRifle）FBX/OBJ/blend | zip 1,098,036 B；FBX 85–156 KB/把 | zip `1af9e37e9852dea6bb5e1db8b93a057e067e740083a5ba48e6bb13fc8d19ccaf`；Rifle.fbx `e9b645b553bd3dd6083dd33a9952d1040c51a252b5d036c5e7c142938a0f00e0`；Pistol.fbx `fb8b6429c89a00cc836490a3303afd248fd89b2b667b908e2d7889c6210da226` | 6 个 FBX 均 `Kaydara FBX Binary`；页面声明为带动画枪（未在 Blender/Three 中做动画回放验证）；OBJ 样例 Rifle.obj 982 v / 954 f |
| **C. Low Poly Weapons Pack with rigged arms** | https://opengameart.org/content/low-poly-weapons-pack-with-rigged-arms / zisongbr / CC0 | `pack_rigged_arms.zip`；1 步枪 + 1 手枪 + 绑定手臂，分件（弹匣/枪管/瞄具等），仅 `.blend` | zip 828,663 B；blend 600,196 B | zip `5e769b4dc95b45c4064dd283f7168f86ff830403ad8044a1463a676891f5cae0`；blend `3ccaaedbdf76cee0277ad12cb7ec8254a799784ecb18b7849c2d99f3419635df` | 只有 .blend（无 glTF/FBX/OBJ）；**需 Blender 离线转 GLB**，本环境无 Blender，未做加载回放 |
| **D. Low Poly Arms (Rigged)** | https://opengameart.org/content/low-poly-arms-rigged / Drummyfish / CC0 | `arms_rigged.zip`；`arms_low_poly.fbx`(46,844 B)+ `.blend` + `Hand Texture.png` | zip 307,581 B | zip `a685cd52d98f884565ae2d0b29d93cecebeff614c4ee7f57055502267a86887a`；fbx `8f0bbb00f6253deb6ab474504b784b97df514aed8ab3f1da400f9c932d96ac1f` | FBX binary 头合法；平面色手部，无动画；可作 B/C 的补手臂 |
| **E. Low-Poly M4A1** | https://opengameart.org/content/low-poly-m4a1 / MallNinjaMax / CC0 | `m4a1.zip`；`M4A1.fbx`(32,684 B)+ `M4A1.blend` + `M4A1Diffuse.png`(1K 手绘) | zip 716,723 B | zip `439e1fd889cf11fa24fa845022ef53ce18b287362dac3da1bc1332cfe4ce9d11`；fbx `cf9289e3fb94aedc9fb44518bdb8cbee7810a09890344917719fbbd46912aa08` | FBX binary 头合法；仅枪身无手 |

> 备选（未下载，仅记录）：OGA `low-poly-modern-weapons` = **CC-BY 3.0**（需署名，非 CC0）；Poly Haven `bolt_action_rifle_7_62`（CC0，约 19,985 面，写实 PBR 但为老式栓动步枪、无手）。**[缺口]** 未找到可直接下载的写实现代步枪 + 第一人称双手 CC0 包。

### 2.2 场景模型（Poly Haven，`/tmp/opencode/asset-scout/models/`）

通过 Poly Haven 官方 API（`https://api.polyhaven.com/files/<id>` → `gltf.1k`，自动拉取 `.bin` 与 `textures/`）下载；全部 CC0：

| 资产 | 页面 | 作者 | 体积（含贴图） | glTF 校验 | tris | SHA-256（gltf） |
| --- | --- | --- | --- | --- | --- | --- |
| Concrete Road Barrier | https://polyhaven.com/a/concrete_road_barrier | Amal Kumar | 3,750,787 B | buffer+image 存在且字节数一致 | 60,928 | `c371e87d303fff3f0c9fbe88520f7837514364e5c66aac3244e115ffa673d061` |
| Modular Fort 01 | https://polyhaven.com/a/modular_fort_01 | Rico Cilliers | 10,638,723 B（3 套材质，22 mesh） | 通过 | 28,218 | `829ac97d4c5c5672d3055d772e0ef4b545ad93cb4b639296f34e3ddf04cf9faf` |
| Old Military Crate | https://polyhaven.com/a/old_military_crate | Jack Mavar | 2,495,423 B | 通过 | 10,476 | `ef4b69dca61542c4d724c4807233161129150220695742b5137ed65d8d2e1f24` |
| Rock 07 | https://polyhaven.com/a/rock_07 | Jenelle van Heerden | 2,184,088 B | 通过 | 14,844 | `efcc2dcaa133ff8ad5c865dc2135772e8f5dbc83fa38db2ee2cf25382436b6e6` |
| Shrub 03 | https://polyhaven.com/a/shrub_03 | Rico Cilliers | 1,628,793 B | 通过 | 8,287 | `b76d7c14bc027e834e82d3f984c32b5d060e62908aa90ff9420a637ca253a8ea` |
| Ammo Box | https://polyhaven.com/a/ammo_box | DanKit | 1,472,675 B | 通过 | 4,382 | `05dd0a1f2a09d170c1274e7d28d001177920d5c325de6c7460f10d4f314b5638` |

**角色/士兵**（已下载 zip，未入库）：OGA `low-poly-modern-soldier-rigged`（erik90mx，CC0，仅 `.blend`，zip 1.4 MB）、`low-poly-soldier-with-weapons`（Snabisch，CC0，`.blend`+png，222 KB）。**[建议]** 金路径阶段保留现有 `shared/models` JSON/VAT 角色（已有 idle/run、队伍色与 256 人合批），先用 Poly Haven PBR 环境资产 + 灯光/贴图提升质感；若必须换角色模型，需 Blender 转 GLB 并接 `SkeletonUtils`。

### 2.3 场景材质 / HDRI（`/tmp/opencode/asset-scout/textures/`、`hdri/`）

| 资产 | 页面 / 作者 / 许可 | 文件与体积 | 校验 |
| --- | --- | --- | --- |
| Asphalt 02（沥青） | https://polyhaven.com/a/asphalt_02 / Rob Tuytel / CC0 | `asphalt_02_{Diffuse,nor_gl,arm}_2k.jpg`：3,075,676 / 4,943,950 / 1,299,186 B | `file`：3 张均 2048×2048 JPEG；可 tile（Poly Haven 扫描材质） |
| Grass Ground（草地） | https://polyhaven.com/a/grass_ground / Charlotte Baglioni / CC0 | `grass_ground_*_2k.jpg`：3,787,330 / 5,968,024 / 3,850,286 B | 2048×2048 JPEG |
| Brown Mud 03（泥地） | https://polyhaven.com/a/brown_mud_03 / Rob Tuytel / CC0 | `brown_mud_03_*_2k.jpg`：2,133,326 / 3,728,131 / 1,074,767 B | 2048×2048 JPEG |
| Concrete Wall 004（混凝土墙） | https://polyhaven.com/a/concrete_wall_004 / Dario Barresi + Charlotte Baglioni / CC0 | `concrete_wall_004_*_2k.jpg`：2,014,170 / 4,317,287 / 3,639,198 B | 2048×2048 JPEG |
| Qwantani Afternoon Pure Sky（天空 HDRI） | https://polyhaven.com/a/qwantani_afternoon_puresky / Greg Zaal + Jarod Guest / CC0 | `qwantani_afternoon_puresky_1k.hdr`：1,086,770 B | `file`：Radiance HDR；符合项目环境贴图 ≤1024 规范（2K 源可后压） |

贴图 SHA-256（按 Diffuse/nor_gl/arm 顺序）：
- asphalt_02：`28f5ba86…7b6c28c` / `ffe49db7…46bc6f21` / `ed70e886…a849fea`（完整值见 §6 资产清单命令可复算）
- grass_ground：`4272bddc…e028258` / `effa95c0…ee7f3` / `79554d3c…1b500ac994694b5673`
- brown_mud_03：`57a87dae…73f400b` / `4d9ea1c9…0b33880` / `29dae9a0…42f06992`
- concrete_wall_004：`f0d2060e…947ee39` / `c8df927b…e4ca80` / `4e6c5b8e…4ffb6ec`
- HDRI：`fe51588d9957afe0fc24b24433df8bebff507be9b6630211d6f618e15f3921a9`

> 说明：为节省体积，表格只列关键前缀；按 §6 命令对 `/tmp` 文件重新 `sha256sum` 可得到完整 64 位值。原始资产不以二进制提交进仓，后续落库时应写入 `ASSET_MANIFEST.json` 的完整 SHA-256。

### 2.4 音效（`/tmp/opencode/asset-scout/audio/`）

全部用 OpenGameArt 直链下载；`ffprobe` 递归检查 246 个 wav/ogg/mp3/flac：**246 可解码，0 失败**（含各 zip/7z 解包样本）。代表文件：

| 类别 / 建议替换槽位 | 来源 / 作者 / 许可 | 文件 | 大小 | 时长/格式 | SHA-256 |
| --- | --- | --- | --- | --- | --- |
| 步枪开火群 `weapon_fire_rifle`、`weapon_fire_carbine`/`dmr`/`lsg` | https://opengameart.org/content/gunshot-sounds / Tabasco / CC0 | `sounds.zip` → `sounds/sks.wav`、`cz.wav`、`mosin.wav`、`shotty.wav` | zip 5,504,243 B | sks 15.52s wav、cz 6.84s、mosin 14.71s、shotty 0.70s（实弹多发型，需切片取单发） | sks `236b1fbc…e83da61a4`；cz `4a8594b3…f594fce713`；mosin `ece6fff8…24a39719`；shotty `2e4b51fa…97afa02f` |
| 步枪单发采样 `weapon_fire_rifle` | https://opengameart.org/content/the-free-firearm-sound-library / Ben Jaszczak et al. (bart) / CC0 | `ak47.ogg`（完整 Prepared SFX Library.7z 194 MB 超预算未下） | 326,358 B | 9.95s ogg（AK47 连发/多段，需裁切） | `5914c1b1…f4cd6beb` |
| 手枪开火 `weapon_fire_pistol` | https://opengameart.org/content/gunshots / kurt / CC0 | `22_Pistol.wav`、`22_Magnum.wav` | 818,432 / 830,924 B | 2.13s / 2.16s wav（多次射击，需切片） | `32f12645…c3a9f4ebb` |
| 换弹 `weapon_reload`、`weapon_switch`/`dry_fire` 机械层 | https://opengameart.org/content/gun-reload-sounds / SpringySpringo / CC0 | `assaultriflereload1.wav`、`gunreload1.wav`、`shotguncock.wav`（气枪录制） | 274,476 / 278,572 / 83,628 B | 1.56s / 1.58s / 0.47s wav | `efb2d724…ea23016f`；`685cac6a…84035c50`；`33e00732…23e24371` |
| 命中肉体 `bullet_impact_flesh` | https://opengameart.org/content/impact / qubodup / CC0 | `qubodupImpact.7z` → `qubodupImpactMeat01/02.ogg`（另有 metal/stone/wood） | 7z 130,980 B；ogg 9,939 B | ogg（另有 flac 无损） | 7z `98d72b55…ccd97b`；Meat01 `1a3ef408…1ca1379` |
| 命中金属/世界 `bullet_impact_world` | 同上 qubodup / CC0 | `qubodupImpactMetal.ogg` / `Stone.ogg` / `Wood.ogg` | 7,518 B（metal） | ogg | Metal `a76a4dd2…0cd46786` |
| 金属/物体受击补充 | https://opengameart.org/content/hit-sounds / pauliuw / CC0 | `hits.7z` → `Hits/Metal Hit.wav`、`Hit.wav` 等 | 7z 564,371 B | wav | Metal Hit `231415c4…e65cb478` |
| 脚步 `player_footstep`、`player_footstep_alt`、`player_sprint` | https://opengameart.org/content/fantozzis-footsteps-grasssand-stone / Fantozzi (qubodup) / CC0；https://opengameart.org/content/different-steps-on-wood-stone-leaves-gravel-and-mud / TinyWorlds / CC0 | `Fantozzi-footsteps.7z`（StoneL/R1-3、SandL/R1-3，ogg+flac）；`DifferentSteps_0.zip`（gravel/stone/mud/wood/leaves） | 476,363 / 77,711 B | 12 步 + 8 步，ogg/flac | 7z `415d360e…d1840fd`；zip `987d072b…b9c33b`；StoneL1 `2d85768f…a3a9555d4` |
| 受伤 `damage_taken` | https://opengameart.org/content/player-hit-damage / GreyFrogGames / CC0 | `playerhit.mp3` | 6,332 B | mp3 | `c12aba70…f047bef166` |
| 死亡/痛呼 `player_death`、`player_downed` | https://opengameart.org/content/grunts-male-death-and-pain / thebardofblasphemy / CC0；https://opengameart.org/content/15-vocal-male-strainhurtpainjump-sounds / qubodup / CC0 | `death pain grunts.wav`；`slightscreams.7z` | 4,380,108 B / 1,444,637 B | wav / flac | grunts `3f00fba8…902779586` |
| 爆炸 `explosion`、`part_destroyed`、`structure_collapsed` | https://opengameart.org/content/explosions-4 / EZduzziteh / CC0 | `explosion1_0.ogg`、`explosion2.ogg`、`explosion3.ogg` | 69,362 / 14,874 / 32,713 B | 4.04s / 0.65s / 1.69s ogg | explosion1 `5fb4f29c…26f37401`；explosion3 `ffacf6f1…f9f75b23` |
| 破坏/碎屑 `rubble_debris` | https://opengameart.org/content/75-cc0-breaking-falling-hit-sfx / rubberduck / CC0；https://opengameart.org/content/100-cc0-metal-and-wood-sfx / rubberduck / CC0 | `sfx_breaking_and_falling.zip`、`100-CC0-wood-metal-SFX.zip` | 1,624,406 / 1,990,361 B | ogg | 见 /tmp 原档 |

**保留程序化合成的槽位（首批不改）**：`ui_*`、`hit_marker`、`headshot_marker`、`kill_confirm`、`weapon_ads`、`weapon_dry_fire`（可为 reload 的机械层叠加）、`ambience_wind`（可由 HDRI/环境声另行处理）、`vehicle_*`、`medical_*`、`grenade_*`、`player_jump/land`。UI 提示音属于短促合成风格，真实采样收益低；载具/医疗可后续专项补录。
**规避许可**：`handling-guns`、`q009s-weapon-sounds`（CC-BY-SA 3.0），`fleshy-fight-sounds`（OGA-BY 3.0）未纳入首选。

---

## 3. 现有工程约束核对

- three 版本：`client/package.json` 为 `"three": "^0.185.1"`，`@types/three ^0.185.3`。`GLTFLoader` 位于 `three/examples/jsm/loaders/GLTFLoader.js`，随 three 包附带，不需要新增依赖；当前 client  model管线为 `shared/models` JSON → `bake-models.ts` → `models.baked.json`（VAT），未检出既有 GLTFLoader/DRACO/KTX2 引用。**[事实]**
- 音频管线：`shared/audio/slots.json` 共 53 槽，`shared/audio/manifest.json` 逐槽记录来源/许可/SHA-256/响度；`tools/audio-import/audio-import.sh convert -in <src.wav> -out shared/audio/<slot>.wav -manifest shared/audio/manifest.json -config ...` 负责裁剪/EQ/响度归一（-24±2 LUFS、真峰值 ≤ -1 dBTP）与校验。入口文件允许 `.wav/.ogg/.opus`。**[事实]**
- 资产规范：`docs/dev/guides/cc0-asset-policy.md` 要求 CC0-1.0、本地自托管、`ASSET_MANIFEST.json` 记录来源/作者/许可/日期/SHA-256/改动、环境贴图最大边 1024、GLB 失败回退程序化。当前仓库已有 `shared/models` 例外规则（多人版模型允许原版改形），但本轮新资产仍以 CC0 为准，不引入未确认许可二进制。**[事实]**
- 加载风险：`rifle.glb` 无内嵌贴图、材质无 texture，需要接入时赋 PBR 材质（或从 `M4A1Diffuse`/自定义调色）；手部与枪共用 1 skin，可整体挂 FP 相机 rig 并用 `AnimationMixer` 播 `fire`；模型尺寸未换算，需按相机 near/far 做缩放/偏移测试（避免 #139 式 ADS 遮挡中心）。**[判断]**

---

## 4. 推荐落库目录与资产清单格式（不直接执行）

**[建议]** 保持主分支不动，由后续 Task 按以下布局落库：

```
client/public/assets/cc0/                 # 或 client/src/assets/（按三选一最终架构）
├── models/fp/rifle_hands.glb             # 首选 A（约 57 KB）
├── models/props/{barrier,fort,crate,rock,shrub,ammo_box}.glb  # Poly Haven 转单文件 GLB 或直放 gltf+bin+textures
├── textures/{asphalt_02,grass_ground,brown_mud_03,concrete_wall_004}/   # 离线 WebP 1K/2K
├── env/qwantani_afternoon_puresky_1k.hdr  # 1K，符合 1024 规范
└── licenses/ASSET_MANIFEST.json + CC0-1.0.txt
shared/audio/<slot>.wav                    # 经 audio-import convert 处理后的产物
```

`ASSET_MANIFEST.json` 每条至少含：`id/name`、`files[{path,sha256,bytes}]`、`source{site,url,page}`、`author`、`license:"CC0-1.0"`、`downloadDate`、`localChanges`、`role(fps_weapon|prop|texture|hdri)`。原始 zip/7z/blend 不入库、不进构建产物；贴图/模型由构建脚本或一次性转换生成发行格式。

---

## 5. 推荐接入方式（THREE 0.185.1）

1. **第一人称武器（首批最高优先）**：
   - 新增 `GLTFLoader` 加载 `rifle_hands.glb`；`SkinnedMesh` + `AnimationMixer` 播 `fire`；用代码补 idle sway、ADS 位移（把枪/手整体作为相机子节点，调整到屏幕右下、准星不被遮挡）、换弹/切枪的位移+旋转 tween（`mixer` 只负责 fire 脉冲）。
   - 材质层：替换为 `MeshStandardMaterial`（金属度/粗糙度分层：枪身 metalness 0.6–0.8、roughness 0.35–0.5；手部肤色 roughness 0.7），叠加环境贴图（HDRI PMREM）提供高光，解决低模“平”和“玩具感”。
   - 加载失败回退现有程序化枪（保留 `first-person-weapon` 兜底）。
2. **场景道具/角色**：
   - Poly Haven glTF 直接 `GLTFLoader.parse` 或离线压成 `.glb`；路障/木箱/岩石/灌木用 `InstancedMesh`/克隆复用几何与贴图，控制 draw call 与贴图内存。
   - 现有 JSON/VAT 角色链路保持不动；若后续换 GLB 角色再用 `SkeletonUtils.clone` + 共享骨架动画，避免 256 人每实例独立重资源。
   - 贴图离线转 WebP（或后续 KTX2 + `KTX2Loader`）；首批只用 `GLTFLoader`，不引入 DRACO/KTX2 依赖，保持包体与复杂度低。
3. **环境与地面**：
   - 用 4 套 2K 贴图做 `MeshStandardMaterial`（`map`+`normalMap`+`aoMap`+`roughnessMap`+`metalnessMap` 从 ARM 通道拆分）或 `MeshPhysicalMaterial`；地面 UV 按世界尺度平铺（如 2m/4m tile），用混合 splat 或分区材质打破“大片纯色草地”。
   - HDRI 经 `PMREMGenerator` 生成环境贴图，方向光+阴影参数与 `qwantani_afternoon_puresky` 太阳方向对齐。
4. **音效接入**：
   - 将选定样本先转为 WAV 单声道/48k（或按 convert 配置）→ `tools/audio-import/audio-import.sh convert` 写回 `shared/audio/manifest.json` 对应槽位，记录 `source.type=external_sample`、`origin=opengameart`、作者与 CC0 证据、处理步骤（trim/slice/pitch/EQ/loudness）；`audio-import verify` 通过后再跑 client 音频单测。
   - 枪声多发型先离线切片为单发 0.4–1.0s；同槽位可做 3–4 个随机变体由现有 variation/池机制播放；换弹保留整段机械序列或拆为 `weapon_reload` + `weapon_switch` 层。
   - 预计首批 12–16 个槽位（步枪/手枪/换弹/脚步×2/冲刺/世界命中/肉体命中/受伤/死亡/爆炸/碎屑）即可显著替换合成音，其余继续程序化。

**体积预算（建议）**：
- 运行时分发：FP 模型+材质 ≤ 0.5 MB；场景模型（6 个 GLB + 1K 贴图）≤ 15–20 MB，建议精简到 路障+木箱+岩石+灌木+弹药箱 ≈ 12 MB；4 套地面/墙贴图离线 WebP 1K ≈ 6–10 MB（2K ≈ 15–25 MB）；HDRI 1K ≈ 1.1 MB；音频首批 12 槽 WAV ≈ 4–8 MB（也可 OGG 进一步压缩）。首屏关键路径只预加载 FP + 1 张 HDRI + 地面材质，场景按需/空闲加载，保证不阻塞进入 Match。

---

## 6. 复现/校验命令（供后续 Task 复核）

```bash
# 1) SHA-256 清单（/tmp 下所有已下载文件）
find /tmp/opencode/asset-scout -type f ! -name '*.zip' ! -name '*.7z' -print0 | sort -z | xargs -0 sha256sum > /tmp/opencode/asset-scout/SHA256SUMS.txt
find /tmp/opencode/asset-scout -maxdepth 2 -name '*.zip' -o -maxdepth 2 -name '*.7z' | sort | xargs sha256sum >> /tmp/opencode/asset-scout/SHA256SUMS.txt

# 2) GLB 结构校验（示例：rifle.glb）
python3 - <<'PY'
import json,struct
b=open('/tmp/opencode/asset-scout/fp/fps_rifle_hands/rifle/rifle.glb','rb').read()
assert b[:4]==b'glTF'
off=12; j=None
while off<len(b):
    clen,ctype=struct.unpack('<I4s',b[off:off+8])
    if ctype==b'JSON': j=json.loads(b[off+8:off+8+clen])
    off+=8+clen
print(len(j['meshes']), len(j['skins']), [a['name'] for a in j['animations']])
PY

# 3) glTF buffer/image 完整性校验
for m in /tmp/opencode/asset-scout/models/*/*.gltf; do
  python3 -c "import json,sys,os; p=sys.argv[1]; j=json.load(open(p)); d=os.path.dirname(p); assert all(os.path.exists(os.path.join(d,b['uri'])) and os.path.getsize(os.path.join(d,b['uri']))==b['byteLength'] for b in j['buffers']); assert all(os.path.exists(os.path.join(d,i['uri'])) for i in j.get('images',[]) if 'uri' in i); print('OK',p)" "$m"
done

# 4) 音频解码校验（递归全部）
find /tmp/opencode/asset-scout/audio -type f \( -name '*.wav' -o -name '*.ogg' -o -name '*.mp3' -o -name '*.flac' \) -print0 \
 | xargs -0 -I{} sh -c 'ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "{}" >/dev/null || echo BAD "{}"'
# 实测：246 文件全部通过，0 BAD

# 5) 图片/HDRI 类型校验
file /tmp/opencode/asset-scout/textures/*.jpg /tmp/opencode/asset-scout/hdri/*.hdr
```

**本次实测输出摘要**：
- `rifle.glb`：`3 meshes, 1 skin, ['fire']`，无独立内嵌贴图；glTF 头 `glTF v2 56920`。
- 6 个 Poly Haven glTF：buffer byteLength / 贴图 URI 全部 `OK`；tris 见 §2.2。
- 贴图 12 张全部 `2048x2048 JPEG`；HDRI 为 `Radiance HDR image data`。
- 音频：246 个文件 `ffprobe` 通过，0 失败（含 `playerhit.mp3`、`ak47.ogg`、各 wav/ogg/flac）。

---

## 7. 不能用的来源 / 许可与风险

- **排除**：CC-BY-SA 3.0（`handling-guns`、`q009s-weapon-sounds`）、OGA-BY 3.0（`fleshy-fight-sounds`）、GPL 素材；CC-BY 3.0（`low-poly-modern-weapons`）仅在可接受署名时备选。
- **无法自动验证/未采用**：Kenney 官网（脚本请求 403，虽为 CC0 但本轮不依赖）；Sketchfab CC0 模型需账号 OAuth 下载，未作为可复现资产；Free Firearm `Prepared SFX Library.7z` 194 MB 超出下载预算，仅取同库 `ak47.ogg` 单文件。
- **风险**：低模 FP 模型与“成品写实”仍有差距，需靠 PBR 材质、HDRI 反射、相机动画、后处理与场景密度共同提升，必要时自建高模手/枪（以 CC0 照片贴图为素材）；OGA 页面许可为上传者声明 CC0，落库时必须保存页面快照/许可证文本与 SHA-256 以便审计；枪械造型为通用现代步枪，无真实商标/厂商标识风险；无人物面部/真实人身识别风险（角色为低模/程序化）。

---

## 8. 推荐结论（给后续 Task 的可执行清单）

### 首选资产包（第一批）

| 优先级 | 资产 | 用途 | 落库建议 |
| --- | --- | --- | --- |
| P0 | `rifle.glb`（OGA Low Poly FPS Rifle and Hands，Robin Lamb，CC0，56.9 KB，492 tris，含 `fire` 动画+双手） | 第一人称步枪 + 手 | `client/public/assets/cc0/models/fp/rifle_hands.glb`，GLTFLoader + PBR 材质 + 程序化 ADS/idle/reload |
| P0 | `qwantani_afternoon_puresky_1k.hdr`（Poly Haven，CC0，1.1 MB） | 天空/环境反射 | `.../env/` + PMREM |
| P0 | Poly Haven 2K 贴图 4 套：`asphalt_02`、`grass_ground`、`brown_mud_03`、`concrete_wall_004`（各 Diffuse/nor_gl/arm，CC0） | 地面/道路/墙体真实材质 | 离线转 1K/2K WebP，`.../textures/`，ASSET_MANIFEST 记录 SHA-256 |
| P0 | Poly Haven 道具：`concrete_road_barrier`、`old_military_crate`、`ammo_box`、`rock_07`、`shrub_03`（CC0，1K glTF） | 掩体/场景密度/掩体轮廓 | 转 GLB/实例化；先上 路障+木箱+岩石+灌木（约 10 MB） |
| P0 | 音效首批：`gunshot_sounds`（步枪单发切片）、`22_Pistol`/`cz`（手枪）、`assaultriflereload1`/`gunreload1`（换弹）、`qubodupImpactMeat`（肉体命中）、`qubodupImpactMetal/Stone`（世界命中）、`Fantozzi`/`DifferentSteps`（脚步）、`playerhit` + `death pain grunts`（受伤/死亡）、`explosions-4`（爆炸）、`breaking_and_falling`（碎屑） | 替换 12–16 个合成音槽 | 经 `audio-import convert` 进 `shared/audio` + manifest，保留程序化 UI/提示音 |

### 备选

- 第一人称：Quaternius FPS Pack（6 把带动画枪 + Pistol/Rifle 全身）作风格/多武器扩展；zisongbr 绑臂包（需 Blender 转 GLB）；M4A1（CC0，带 1K 手绘贴图）；Drumpyfish 绑定手臂（补手）。
- 场景：Poly Haven `modular_fort_01`（模块化堡垒，10.6 MB，适合作为据点建筑模块）；OGA 低模士兵（需 Blender 转换，非首批）。
- 贴图/天空：Poly Haven 其它材质（`concrete_block_wall`、`wood_planks` 等）按需补充；`industrial_sunset_puresky` 作黄昏备选。
- 音效：`gun-shot` 库中 mosin/shotgun 作狙击/霰弹扩展；rubberduck 100-CC0 金属/木作环境互动。

### 诚实缺口与替代

- **写实第一人称现代步枪+手臂 CC0**：直接可下载源中缺失；低模素材需靠 PBR 材质/动画/后处理补足，或后续自建/委托（以 CC0 照片纹理为底）。
- **带动画的写实士兵 CC0 GLB**：未找到直接 GLB；保留现有 JSON/VAT 士兵，或 Blender 转换 OGA 低模士兵（无现成动画，需复用/重定向）。
- **真实感 UI/命中提示音**：保留程序化合成；只有武器/环境/命中/人声等用真实采样。
- **载具/医疗/环境循环**：本轮未验证合适 CC0 样本，继续现有合成/后续专项。

---

## 9. 未验证项 / 下一步

- [未验证] `rifle.glb` 实际挂到 Three 0.185.1 场景后的缩放、朝向、骨骼 `fire` 动画观感与 ADS 遮挡（需在后续 Task 用本机 Chromium 9222 真实试玩验收）。
- [未验证] Quaternius FBX 动画是否可直接被 `FBXLoader` 读取（需 Blender/浏览器导入实测）。
- [未验证] 贴图 WebP/KTX2 离线压缩后的实际体积与加载耗时。
- [待执行] 按 §6 生成完整 `SHA256SUMS.txt` 并随落库 PR 写入 `ASSET_MANIFEST.json`；用 `audio-import verify` 与 `client` 构建/单测回归。

---

## 附录：已下载验证文件完整 SHA-256

路径相对 `/tmp/opencode/asset-scout/`（完整清单可复算；下表为验证快照）。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `audio/22_Magnum.wav` | 830924 | `132a491a1e52c30042cac867ff461fc895c1a31b5420dfff24f5af0f2185d5cc` |
| `audio/22_Pistol.wav` | 818432 | `32f12645134c1d8716f84ea984677ba0ae2cceab5fbc7db736c7754c3a9f4ebb` |
| `audio/ak47.ogg` | 326358 | `5914c1b1367d0f0e811fe2e01c2af468ba4a23994bba1dbed4bf77adf4cd6beb` |
| `audio/assaultriflereload1.wav` | 274476 | `efb2d724d634eabe6ba8d3065686abca848bb7497d4d43a5e4aed5e5ea23016f` |
| `audio/breaking_falling.zip` | 1624406 | `e6ee04d91c5f4d30cfda1260d2c9d1faf96fda36319287215fbd07bcb1a80451` |
| `audio/breaking_falling/bfh1_breaking_01.ogg` | 48222 | `a714412c46a3409b0de3f10c681f780f534eb81b4b95522ab1f666ec3cbcf900` |
| `audio/breaking_falling/bfh1_breaking_02.ogg` | 21954 | `ca1807a8008c74472042b8e1cc06ad723e00ff80a603879ebd7c2e5ba08573c4` |
| `audio/breaking_falling/bfh1_breaking_03.ogg` | 19730 | `3ad487a133b2d9641c92f8d7041c23f4e342eb6e5f89cdf35348c2486c25f1f1` |
| `audio/breaking_falling/bfh1_falling_01.ogg` | 48286 | `98dd38f5684f635755645aeb8e2cd2fd04e65913b35588a5e9444c351b56e2c2` |
| `audio/breaking_falling/bfh1_falling_02.ogg` | 45614 | `1d4d3def96f410f5af2681357e0dd198502549dbc82637bfdeafbe59ada7d006` |
| `audio/breaking_falling/bfh1_falling_03.ogg` | 39014 | `6eacbca2aa8fb1f67d953ba40a314abea1ab446d61d4232e8d6d54dc97257c8f` |
| `audio/breaking_falling/bfh1_falling_04.ogg` | 49591 | `e6b64465a5f48147dfa9b0ce1d25b8401799acfced320c167c9438790d436048` |
| `audio/breaking_falling/bfh1_falling_05.ogg` | 31488 | `b27b77d60c971c7064496a124b0aa91087fd602186f63ba31fca2e98949871f6` |
| `audio/breaking_falling/bfh1_falling_06.ogg` | 27461 | `9950100a25a6771513d405be0d37e52a50837e12b2865a6c2a9f9622598736a6` |
| `audio/breaking_falling/bfh1_falling_07.ogg` | 44299 | `9f369662ba8d6877740f443f404ed6f3505923c6bf17b2381548c6914054b5bf` |
| `audio/breaking_falling/bfh1_glass_breaking_01.ogg` | 27455 | `438c45398ee77a40d5cc6ffcc59db0cdc709dc6d0521da5e2896b4afc19fcacb` |
| `audio/breaking_falling/bfh1_glass_breaking_02.ogg` | 20727 | `35dcb1dc69338bad745e1cd56c676d04e4afb6687b9aa6d05ba83a255252747b` |
| `audio/breaking_falling/bfh1_glass_breaking_03.ogg` | 31276 | `065edd6caeb5846fa9cddbaeacbabcdea834e7c42182ff98297f2e49f126cc25` |
| `audio/breaking_falling/bfh1_glass_breaking_04.ogg` | 32779 | `b5038806325fa2f336a70cfb72c643d6eaa6e69df084988d4c63d65a0123000c` |
| `audio/breaking_falling/bfh1_glass_breaking_05.ogg` | 21425 | `9e788240282b05f4fd70414b133ab43f9f0c82e36f4879f7eefc9ed062850574` |
| `audio/breaking_falling/bfh1_glass_breaking_06.ogg` | 36433 | `5dad395c21e85d0750be4b1f9c110aeba366ee5da0dadae8c307497e0a4b4c0d` |
| `audio/breaking_falling/bfh1_glass_falling_01.ogg` | 20124 | `444d1d351eada5c0b8849420dd09fcd95024e28fc7423b3f41effd0df1729337` |
| `audio/breaking_falling/bfh1_glass_falling_02.ogg` | 39114 | `27d1c4f6ded6aab19ce3c573139c65ed756719d6e200ca08bd387d499e27e6e0` |
| `audio/breaking_falling/bfh1_glass_falling_03.ogg` | 25853 | `60311be4cc96c38de5d79377a5506977528f6c5830557ea5454003e558fc53f1` |
| `audio/breaking_falling/bfh1_glass_falling_04.ogg` | 29033 | `09c9e3e4b6b3ca5641a820a8709916f7d8ccc66611ac8c2b12f706409a1c2e29` |
| `audio/breaking_falling/bfh1_glass_hit_01.ogg` | 11267 | `eb32d258cb72a304a3571fb0849f4b89c212cf21f434aad304bfb7eacfe9cb49` |
| `audio/breaking_falling/bfh1_glass_hit_02.ogg` | 14091 | `451e56c4c581305c985ad58ca1e6b15cd7562a5ff1b2a49d66a732fec0ca9a0b` |
| `audio/breaking_falling/bfh1_hit_01.ogg` | 28246 | `56c627582671ee7f7910d87dee7a0a77814143e06b430cd10cd9e674ec1990d5` |
| `audio/breaking_falling/bfh1_hit_02.ogg` | 30619 | `a3bd154c391e65947dcd700dfa64b927676253a2e1d229e63443f0ef5f955474` |
| `audio/breaking_falling/bfh1_hit_03.ogg` | 19171 | `91ef5562417a631bdb306d3c70ec7d33a2d418f5266c1488695a993877af21f9` |
| `audio/breaking_falling/bfh1_hit_04.ogg` | 16929 | `7f91945ce8e8337c9be832d2e2b8c0c411723731e2f160b89801554ea6b7fdb9` |
| `audio/breaking_falling/bfh1_hit_05.ogg` | 8330 | `c3e1a46dcf5dc0c15706f3333bfccd0b8d491aa197bc39274a6b5588b3da1ffd` |
| `audio/breaking_falling/bfh1_hit_06.ogg` | 16231 | `25d4a1eb98a413a15618f5d4ea0dcc3358b7ceae90c609c34c6e56c5ab962c58` |
| `audio/breaking_falling/bfh1_hit_07.ogg` | 21880 | `ef0d78e6079b8e66eeded21564f076ee537b8cfa789b140cb0d9d9e10980e04c` |
| `audio/breaking_falling/bfh1_hit_08.ogg` | 19704 | `646d780521b035ad2f9865bf8f389c5ecaf895e373a0c50918a0bfc26002734e` |
| `audio/breaking_falling/bfh1_hit_09.ogg` | 10881 | `0ba19daecc3ba0329520fb1081ac34c9d05ec0dbc047bdd46c6b792742304150` |
| `audio/breaking_falling/bfh1_hit_10.ogg` | 13017 | `d940e43687f3bfd442a3796184b429add4afe6b5ac2e99a568ad2ce5eeb713b8` |
| `audio/breaking_falling/bfh1_hit_11.ogg` | 10651 | `2afec5267c68aeef3ffc20edd9364f20035b51bb61a0a25e0d4f4ce2eb4b381d` |
| `audio/breaking_falling/bfh1_hit_12.ogg` | 24811 | `ce5718e387153d651b8b54c92fdd281bd67a8136b3fad87d7d3bd2b403267969` |
| `audio/breaking_falling/bfh1_hit_13.ogg` | 15630 | `d22c573c32dd637caf531e0863de54e2b0bb7b0d22e555e16e9950e7e1f2fd2b` |
| `audio/breaking_falling/bfh1_metal_falling_01.ogg` | 42021 | `7071a56807c7ccf3aa4becba09abd08df0f3e1c844b1ce47d6975dcdfe49562d` |
| `audio/breaking_falling/bfh1_metal_falling_02.ogg` | 31167 | `e40e73a05a9b1ae7d45e24aa898bf610b32334dae80a5c00abe3e2ce0f7d207a` |
| `audio/breaking_falling/bfh1_metal_falling_03.ogg` | 13766 | `968284eeb6838bd6f41ec721a763d12eab5130b541f120aa1887008b0b1c73ae` |
| `audio/breaking_falling/bfh1_metal_falling_04.ogg` | 14609 | `bfa1a79f6f7f6f9e811d052fa5b6989ddf272243c98673bc107552caff1ed16a` |
| `audio/breaking_falling/bfh1_metal_falling_05.ogg` | 17013 | `476c97d3a5011977a01e3ed2774d1a879cb009879294a013976eb50d4864cb20` |
| `audio/breaking_falling/bfh1_metal_hit_01.ogg` | 11820 | `fcb2e28730c725b794af2e48c784ca933396cf5792f9e24869ed969ae4d888ed` |
| `audio/breaking_falling/bfh1_metal_hit_02.ogg` | 23524 | `e368991507cfb1ad84743fa64289bd8731acd1b8fa256db1612a30cd0c7d2725` |
| `audio/breaking_falling/bfh1_metal_hit_03.ogg` | 16778 | `9ae472059557118675f843f5a0a16eea20331d1d1ee2a60a1b4757580579f00f` |
| `audio/breaking_falling/bfh1_metal_hit_04.ogg` | 13131 | `9888a711535c4474f8599dbb427f591858ecf1a2fd77d1ed86e4234631d82e92` |
| `audio/breaking_falling/bfh1_metal_hit_05.ogg` | 15916 | `393a4e3c38aa1e3144fcc9972f68f25e38d1852e4793bbd9d0d88a467f319b6b` |
| `audio/breaking_falling/bfh1_metal_hit_06.ogg` | 18001 | `f571aff29262c66954900922cd70d1de25e0acd924c5d71c4536137d3659993b` |
| `audio/breaking_falling/bfh1_misc_01.ogg` | 23824 | `db71b0c607b0490b6269d1e2cac2550799d4895f41b187c0312527f3deab8c24` |
| `audio/breaking_falling/bfh1_misc_02.ogg` | 28709 | `8dbed98283390813efde7c3be859ccc5523bcce130ee50774e6e55fe280e8719` |
| `audio/breaking_falling/bfh1_misc_03.ogg` | 22266 | `955f4015607103faabc6f76c6751873ef971ee8eb18917dd6294d8a73394bffb` |
| `audio/breaking_falling/bfh1_misc_04.ogg` | 12814 | `e55447a96cd60338a7b8b937e7bd2330b13e0de10966360fd9d1a1eb5f8d8691` |
| `audio/breaking_falling/bfh1_misc_05.ogg` | 13658 | `ddfc012bf42c40bfb9cf89f7eb3d662085ede0d06d2a6baccd7bd871c1cc946e` |
| `audio/breaking_falling/bfh1_misc_06.ogg` | 41746 | `d3026063e187e19030960be623221b8bb32d70f60f9f63d8d50aa45e49ef6d2a` |
| `audio/breaking_falling/bfh1_misc_07.ogg` | 30071 | `f5a41f199e25cac839f7500441dba176f705c4fd14c9ce3f851d4e09adc71a90` |
| `audio/breaking_falling/bfh1_rock_breaking_01.ogg` | 30092 | `970cac3139e1530009ca87f8ee0dd800dc4da61917a5e62bdc83d475a9bf4da7` |
| `audio/breaking_falling/bfh1_rock_breaking_02.ogg` | 45809 | `3e06b794511f693b6aaca5eee1d47491bab74d814746a68de6c8bf4eec744ccc` |
| `audio/breaking_falling/bfh1_rock_breaking_03.ogg` | 26580 | `a4f7a3ccebff4e8211b6aa146b8ff708bdea1c4e41115ab3b8a0d0c33094d6ee` |
| `audio/breaking_falling/bfh1_rock_falling_01.ogg` | 36250 | `9e58d2d3302c1bad27267cef6a2b3b47bb636f49f77d8e4b986ac81a26e80d7b` |
| `audio/breaking_falling/bfh1_rock_falling_02.ogg` | 18412 | `c8421825c5e08e4bf4ed290232963aeffcf4e179c28d33a6714c5fb9704f799f` |
| `audio/breaking_falling/bfh1_rock_falling_03.ogg` | 40966 | `16080f9bc90924b0e4ede52922529e30e34e72af32a505b39bdfc5ebcbb9248c` |
| `audio/breaking_falling/bfh1_rock_falling_04.ogg` | 15560 | `a60fb182abebc50819d4794adbed365c940219307b713c3224d93b7f384635e9` |
| `audio/breaking_falling/bfh1_rock_falling_05.ogg` | 19534 | `5ccb5d99ae33341d9f80fe760174182f0d2d98477b8340ee51d3f7de31279693` |
| `audio/breaking_falling/bfh1_rock_falling_06.ogg` | 12935 | `73142e5b167bc8c3660f13e1282926139b52647af0305d0934f7c96aef7d8e75` |
| `audio/breaking_falling/bfh1_rock_falling_07.ogg` | 17452 | `66a659f0082ab3a282804a3ce5c42f096d41706fff1fa24a5328905fe41883fc` |
| `audio/breaking_falling/bfh1_rock_falling_08.ogg` | 19708 | `bb0f1bc082d00921eb08418eb7db4ce20ecadc4b0e4b58421e51f12b9dcbc2cb` |
| `audio/breaking_falling/bfh1_rock_falling_09.ogg` | 30700 | `3a85c1110c4c67837270ad78b8679a8afb48a1bad3ee6351ef4e360f28fa6096` |
| `audio/breaking_falling/bfh1_rock_hit_01.ogg` | 7792 | `a9c0d7e562bdcc7619bb100206305ac2300f9bb7e4533bdfbae46da4289fe994` |
| `audio/breaking_falling/bfh1_wood_breaking_01.ogg` | 13577 | `24e84b95c0fc94a1a5fb9e04edcdabbbfed987e787fcbd9c55c4651ced5c37f8` |
| `audio/breaking_falling/bfh1_wood_breaking_02.ogg` | 13262 | `6ff0b54f0efd9e0c87b6bfb0870b79f2d4328080c70da6824110460fcc1872c2` |
| `audio/breaking_falling/bfh1_wood_breaking_03.ogg` | 17119 | `0d230f703fe558b61e93cbd4d7cc6ebb5b73e752bcdd13f5c4347c013b405ca7` |
| `audio/breaking_falling/bfh1_wood_breaking_04.ogg` | 17223 | `11b697d90021f7e1639bb26c61465aa9bc03838a7b605d917a638dd92ee40ce8` |
| `audio/breaking_falling/bfh1_wood_falling_01.ogg` | 33543 | `36e5d8905268c641c3d391c10f0297b9c46ba30d3b551e24d59eafcf33643a10` |
| `audio/breaking_falling/bfh1_wood_falling_02.ogg` | 19812 | `8f72d144e2cd9058ee8e81ff6f27f936e5d33008b3580d6b6c02d58fa4268a59` |
| `audio/breaking_falling/bfh1_wood_hit_01.ogg` | 11603 | `841caeb101eeaebcb88afed9cd64db0de1b00c7f3b06835daefaabc95b970337` |
| `audio/breaking_falling/bfh1_wood_hit_02.ogg` | 13514 | `16851c45e3d7add9f7ff8fe18d7b43e2d7d368b9bd1260d198127851b17af6d7` |
| `audio/breaking_falling/bfh1_wood_hit_03.ogg` | 14848 | `3b9f304e4de3a54624cfa9e2b2326cfe4c202d3e368dd899e7dacb0d0be78f57` |
| `audio/death_pain_grunts.wav` | 4380108 | `3f00fba827f20ff9ccea1bc07d2c21ab8d3a36e81b48a6005cf8459f02779586` |
| `audio/differentsteps.zip` | 77711 | `987d072b7deaa65177e005ddd8185f2351be7c9a76cd7575dea560549c39b33b` |
| `audio/differentsteps/gravel.ogg` | 21087 | `34e6057ec1581b5cb8802e4942952b00b1dac235bfcb0ed8cff0ceb15a3ebbbf` |
| `audio/differentsteps/leaves01.ogg` | 11761 | `93b3bbcd06380eec54335d1869924db6ff2cc6c1cb103502133d78484c5ca836` |
| `audio/differentsteps/leaves02.ogg` | 11823 | `477c35bfd3f740915b24f93cb66364523217692d2749057f9b8be162eb8209f4` |
| `audio/differentsteps/mud02.ogg` | 9925 | `354682c2cb340cd787d892d31beb87c45dda94ca6e8363b16828ab2f1d129b82` |
| `audio/differentsteps/stone01.ogg` | 9329 | `99b04d784eb6b531777a64fb0e319f104eb7cdd6b625c1fac68f511605930a2c` |
| `audio/differentsteps/wood01.ogg` | 8569 | `482d97c5e1e6eb7b239be46f25d093ebebb94cefb56eedb04807b6a5dc68e972` |
| `audio/differentsteps/wood02.ogg` | 8672 | `588bb121bd3db005b4c2a5b55c1cf39b8ec620f820c2123ac1f62748d132dac2` |
| `audio/differentsteps/wood03.ogg` | 9832 | `9b677c284389163f132b94e1323ea713a4c7ac9d5fba849cf7cbf8b53a1627e2` |
| `audio/explosion1.ogg` | 69362 | `5fb4f29c68513ba69c8e4e4a0820596f609827435615a713b5a8487266f37401` |
| `audio/explosion2.ogg` | 14874 | `74de6dfd2c58d23886e14785fee7b876c02ef463fe24bb1e9ccf411d6997e246` |
| `audio/explosion3.ogg` | 32713 | `ffacf6f1f6cc8deb364cec27b1b0abcb5191d8c6b4f5dfa5b58b27aef9f75b23` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-SandL1.ogg` | 10440 | `fe6ec00cbe8790be0f37540cb8db8d245ca062337b121003685b6a96700cd0ae` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-SandL2.ogg` | 8922 | `68ba66063efa32b3a83979194582b1420f808cd217ccb5839c382d0e08522e18` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-SandL3.ogg` | 8246 | `0a526053424687c18735bca107b7234e48aceeb6bf12eec1f182d89aaf792b71` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-SandR1.ogg` | 9796 | `439ffe4d6fdf38194caf87e103897354756d69607bd4e48cef923e1ade68ee70` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-SandR2.ogg` | 8716 | `5eec48117da8fa433963ba06a93f67705f0bbd86ac3f473ab7b3bd120bf55fce` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-SandR3.ogg` | 8635 | `7498c4e50282acc4e7e0442a9f2e551fae685898f8261152dbc627f04901ddbe` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-StoneL1.ogg` | 8889 | `2d85768f04a85b6068f3548b33d6e0b0424c5e62b0941042d593affd3a9555d4` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-StoneL2.ogg` | 8516 | `1cdd36f02590d2b968b1dd311334e71db8514d7c276e62ad474d01c26b37d4de` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-StoneL3.ogg` | 8207 | `6e008bba3c24c6adc20151126768eba8c9259ec9f40b7c0b8399d60a9ca67812` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-StoneR1.ogg` | 8855 | `d6949efd0255d50efe4853cc077b18e3ee96b155707ccf4199fd530aaac82d58` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-StoneR2.ogg` | 8346 | `075c27afbf29b7771cb01a7bf51530b835e82c56698ca5551318fa0c6b7adb9f` |
| `audio/fantozzi/Fantozzi-footsteps/ogg/Fantozzi-StoneR3.ogg` | 8404 | `73bbdfc3d9e891bc1afbab7050de3bd59adf13cf5145ff3fb2f1fa7b251d6d82` |
| `audio/fantozzi_steps.7z` | 476363 | `415d360e0911c1c1c5355ee94023b772e6f4044f59b9b580610e7dbffd1840fd` |
| `audio/gunreload1.wav` | 278572 | `685cac6a184e3cc3ec09a25b6ddb1d6feffd86d469778f339aa423d384035c50` |
| `audio/gunshot_sounds.zip` | 5504243 | `5b3960083a94e18ee47bc84376615a476debc884b18f25b93ea4b6ab3f278e4f` |
| `audio/hits.7z` | 564371 | `dae519e8c09b5e362ae49d3b8e32c95bd6db455b4aa4c0a80f8365445f712e87` |
| `audio/playerhit.mp3` | 6332 | `c12aba70427ea721b4cd09443b098a2e0fd7aa2c24769d0f4aecabf047bef166` |
| `audio/qubodup_impact.7z` | 130980 | `98d72b55d6f78a32072439ed4d052fc43fdd80b8b409d18a9bb3150fc2ccd97b` |
| `audio/qubodup_impact/qubodupImpact/qubodupImpactMeat01.ogg` | 9939 | `1a3ef408f784204053bc1606c39bcad9dacce4bfb30f30980d0ba51ef1ca1379` |
| `audio/qubodup_impact/qubodupImpact/qubodupImpactMeat02.ogg` | 9750 | `44fb337b317e95c32531be17173b5a533e1513a80d5f889b477770a65fbc6b5e` |
| `audio/qubodup_impact/qubodupImpact/qubodupImpactMetal.ogg` | 7518 | `a76a4dd2ac5bf8df841a9af3c21fc55623900757556a64c2ff9804a70cd46786` |
| `audio/qubodup_impact/qubodupImpact/qubodupImpactStone.ogg` | 7854 | `d4d9026b983bfbe2fb54c6d767777d2ab63fced846d3529212350ced10c9aa9b` |
| `audio/qubodup_impact/qubodupImpact/qubodupImpactWood.ogg` | 7615 | `58aae44cb6edfe78d72a1854c83786fc8084ca87c6603d44905773e812cb101a` |
| `audio/shotguncock.wav` | 83628 | `33e007321ba83301c861aef573f2c40b70bc62f8f24c0164877e6dd123e24371` |
| `audio/slightscreams.7z` | 1444637 | `3220b234efed17305bef05fe82c5d2e2b38302ae02b0d188021af9b045499a1e` |
| `audio/wood_metal_100.zip` | 1990361 | `be6eba63b03409ac0c77787a956b1503a7c186403d04aef9725c52644a4b7878` |
| `audio/wood_metal_100/door_open_01.ogg` | 17265 | `58455b99af8f62b10559607435de0f72b9c798ebe085f49101df3c3d9ec043c7` |
| `audio/wood_metal_100/hammer_01.ogg` | 15402 | `ebbeac7365b2b4f4eaa6829a3c09e0be46e20950f8322eb5c72a616679d6c482` |
| `audio/wood_metal_100/hammer_02.ogg` | 12076 | `0e4a3eac2ffd7bd7f3d7dea84df761bd2ef1dbe754199d16f11aa8dd5a668781` |
| `audio/wood_metal_100/hammer_03.ogg` | 12435 | `98052d53c8a27747fe08cc0a7e0e7ff75a260bd6bea7b6de49968840dccda090` |
| `audio/wood_metal_100/hammer_04.ogg` | 12845 | `7fd6d4ab5a7fe6e0993b99fe91010271548bd319a50237f16120a431040ae169` |
| `audio/wood_metal_100/keys_01.ogg` | 18061 | `8bc33b2545a8bd9c1b0e2c47665c6bb9ca981ab972415f66a2d468d0b4921a5a` |
| `audio/wood_metal_100/keys_02.ogg` | 21599 | `ce802cc346ef49a71fcae75ec2a45bbf8c7a1cfe365d3d5b6755b902ce4b9523` |
| `audio/wood_metal_100/keys_03.ogg` | 20971 | `7feae62edb5f00bff8f798aca958413a058a3ec3c341677235834903291e6fe4` |
| `audio/wood_metal_100/keys_04.ogg` | 17603 | `22f7c1475af93208149c1219b1fc7fdfd746a5fed1b95a7fe60b130c0c27ee2d` |
| `audio/wood_metal_100/keys_05.ogg` | 26933 | `d31aef529ad99479417b4968fa239cf4841f0ae7eba23933b19a476c7c3d2f07` |
| `audio/wood_metal_100/keys_06.ogg` | 30051 | `9f637b55456930eddaa9432ace31009d37c543b64738fa1ab8452d58b1c82123` |
| `audio/wood_metal_100/keys_07.ogg` | 30494 | `6c759cbd2dd2d1ea7f11a84d1b40f9e9ac62d49faf260100760e2dc9c77c4a28` |
| `audio/wood_metal_100/lock_open_01.ogg` | 33021 | `f37728690c9559d32527b55e25102a1acb7beafdfab7ad12e099285d13d29e01` |
| `audio/wood_metal_100/metal_close_01.ogg` | 29099 | `f504b912782760ff3ec25814db6c27bd2d884a94cda2a94d0ffbec921ab478b6` |
| `audio/wood_metal_100/metal_falling_01.ogg` | 64014 | `84f68de4298918630f328087486619e4b80892f7655724f9d391af730b37cea0` |
| `audio/wood_metal_100/metal_falling_02.ogg` | 40266 | `df317939deadccb4c1b4c83f7b18d549cb0b4d46ed996607d703f1a6122fea6f` |
| `audio/wood_metal_100/metal_hit_01.ogg` | 12422 | `f5fd185fce454947c1d91ce6757e219c4d7c6c139d4aa9d419cd7a79c7f6df3b` |
| `audio/wood_metal_100/metal_hit_02.ogg` | 17378 | `9074c0828727bd00834cabcaaf5b8cbff2cfad7b45676b95d86c0919e444f8b1` |
| `audio/wood_metal_100/metal_hit_03.ogg` | 17431 | `9daf6e7e1fc1871acfb063cb25ce050faab559ee6c42fed84bf18a4067f26a4d` |
| `audio/wood_metal_100/metal_hit_04.ogg` | 15532 | `dfc5ebc2cafcf2670f3937882c5040abe5c8855885c886023592d9a0779dde48` |
| `audio/wood_metal_100/metal_hit_05.ogg` | 13937 | `04e4d0926afd4bcd7d451884e0a74cea7c9661f56e211aeb8a4ee07bbccf4715` |
| `audio/wood_metal_100/metal_open_01.ogg` | 47159 | `b68844e779fd0d4234bd2511d91db1c72cbf10fa9bc0bbd49f3be6bdb311eb6d` |
| `audio/wood_metal_100/metal_sheet_01.ogg` | 18428 | `114002a50404928b5e257d1d188d1da5f197c251868ef37182e9aba15bca7a72` |
| `audio/wood_metal_100/metal_sheet_02.ogg` | 20927 | `152604697b4a7e36f7b0644bb4ffc9fbb96831c2387313e9e14c732068420606` |
| `audio/wood_metal_100/metal_sheet_03.ogg` | 25381 | `f7938996a1271dcd4e54e0b3fcbbbaa9960ec93dcc745dd4d0dbd7d300b0a9bc` |
| `audio/wood_metal_100/metal_sheet_04.ogg` | 18350 | `4c3a2db2940ce846d745fea57407dd8644e60dc15ecc203dee2d02713ebb2fd4` |
| `audio/wood_metal_100/metal_sheet_05.ogg` | 15069 | `cea32d672ee3bbc4098cdfc9c5984858071b2a8255ff2abd30e4c900822dfd7f` |
| `audio/wood_metal_100/metal_sheet_06.ogg` | 26995 | `d420000a04be527a1cbd6ddf9f9d4a77e7929c8941364b2dc575c1254204a8c2` |
| `audio/wood_metal_100/metal_slam_01.ogg` | 24256 | `a335ccf202578bd740f930f0648a4dcbbbce3ebb2519335be023532578f56176` |
| `audio/wood_metal_100/metal_spring_01.ogg` | 30914 | `bc7d84bf0353ef884c62dc0a9ef29e05864d452ac8509a40e125fb9d7507f98f` |
| `audio/wood_metal_100/metal_spring_02.ogg` | 27119 | `373fb40c3f895e04623633057160a217005b04816a957094ae3c3d66fe21dca0` |
| `audio/wood_metal_100/misc_01.ogg` | 45207 | `8f3417358d867d09ca4a7eb103d1662e6091255efcfa18e3789fd7afdcad79b7` |
| `audio/wood_metal_100/misc_02.ogg` | 17054 | `1dd47726713d8d9e5bc862658866e028f758ee3a07649ec887ceab2b371e5eaf` |
| `audio/wood_metal_100/misc_03.ogg` | 29427 | `072f97bda14a9926ef01a6e7ef244e7fd0b24d2e58fd22b1a7a21776229f1bcf` |
| `audio/wood_metal_100/misc_04.ogg` | 27244 | `97fad46cfefc55a1693e1fefa7e6529754b8ec2d678bed36a914a2fd8f7cf808` |
| `audio/wood_metal_100/misc_05.ogg` | 31353 | `42f012188dec2887d97e2969c6f315c85ba8a9b91dd6115d8a00368d3581ad6d` |
| `audio/wood_metal_100/misc_06.ogg` | 31099 | `9f6d3a779148408b130a3e8bb2b214b61158afa90331e3570e05240dc426c519` |
| `audio/wood_metal_100/misc_07.ogg` | 40617 | `0441a1c4c5b4530d932c67b3786b94791bab65830b8b84f3a9eff6ad838ccae2` |
| `audio/wood_metal_100/misc_08.ogg` | 19377 | `eb874c92e07aa2498a521b1ad95b8711729abaef5457fb9cb0586f42f93b346e` |
| `audio/wood_metal_100/misc_09.ogg` | 32253 | `e3de74b187495c4b519e6dd9e00312208a69281ffffcde01ed6acc0324b605cf` |
| `audio/wood_metal_100/misc_10.ogg` | 22160 | `aecbdff15fad7a0c9c3cd9210eb8163df6519cb0508ddbdae27a140ff95d279c` |
| `audio/wood_metal_100/misc_11.ogg` | 26124 | `54e2662594ff34ae369c31908a9d1c67cf81f1a0efe74a60ae8ebdc0ee996544` |
| `audio/wood_metal_100/misc_12.ogg` | 16028 | `c6121995566e0f4757e022e3387dcee80e408fd5c8becae9b832741c9cfdf4ff` |
| `audio/wood_metal_100/misc_13.ogg` | 15643 | `4091e23723f5b3e689d5c87a84ba9f177890dbebffbf2adf10dc2a20aa91d465` |
| `audio/wood_metal_100/misc_14.ogg` | 24441 | `7afafe15f3fa05ae071faf5eeee8eb43f8fbec6dcf51ef908caf59273c88e532` |
| `audio/wood_metal_100/misc_15.ogg` | 23576 | `31bc6513d98c0c28b36f17f692d62071b46f17cba44766861b6f76949fe1383c` |
| `audio/wood_metal_100/misc_16.ogg` | 17712 | `db99816cdc8b8a6d6b86b37af7476a3fb04f1d7341c37be1b1c481eb76cbc7b0` |
| `audio/wood_metal_100/misc_17.ogg` | 15176 | `56aec918804e02916f0dc0f30a3e7c59163e69098832de2b5aa07ff2d6941626` |
| `audio/wood_metal_100/tools_01.ogg` | 23580 | `a679ab1a1d3fafcddf408e3f39fa55c23f5725ff84d8c9aff6e04511805616cc` |
| `audio/wood_metal_100/tools_02.ogg` | 19976 | `f38aa1f822bd1d4ba2fbf7df2a8c12ea27dbca537b81cf9032b8729fe7223822` |
| `audio/wood_metal_100/tools_03.ogg` | 22921 | `2e3e006dc02d0ddd462b7a961e86712922849862379ac4f9524bff876cac92e3` |
| `audio/wood_metal_100/tools_04.ogg` | 37563 | `38dff738edb9ad33e35dd65dedd1d3c07e5a04c4613631daa99b0a6a7bf2597b` |
| `audio/wood_metal_100/tools_05.ogg` | 22526 | `32e51e074cfbf11c1bef75ad827ffd07be6215ced153d6a7eda7954703c193ce` |
| `audio/wood_metal_100/tools_06.ogg` | 23192 | `a8ca49d4c86d295c983312b8859d4620db4fdf198142f3e6defe71db615c1acd` |
| `audio/wood_metal_100/tools_07.ogg` | 18065 | `bd0b8f1b7438bf1a2e69cfda7e760ba98ca8dbe37195a1fc8e922fadfc291138` |
| `audio/wood_metal_100/tools_08.ogg` | 20105 | `7b12fb3f6e7eb4207e76809cc8b875bbd9161b1b340a3f13349023ed127e109d` |
| `audio/wood_metal_100/tools_09.ogg` | 25340 | `81a2a696eff9980f31e4081470d4ce5de40477f52177aa9c0d7f7f18166a2086` |
| `audio/wood_metal_100/tools_10.ogg` | 23892 | `0ed377175537e140950a7656012d991910135925c8f2df93d6ed60819e51eedd` |
| `audio/wood_metal_100/tools_11.ogg` | 21243 | `04a8867b10ef3b694891cd3260747e7970de4eb0dea8db32f7935f24f44482a0` |
| `audio/wood_metal_100/tools_12.ogg` | 20291 | `27b4bc998d47d4e7c0bc91b1f7bd9529b9be6c0ef7fdc1540f5ecb885cc1774c` |
| `audio/wood_metal_100/wood_breaking_01.ogg` | 28031 | `83a0e17e536a17897d5915e88c9e70d0be06d0a43bb3a38f44314ada46b06a3e` |
| `audio/wood_metal_100/wood_breaking_02.ogg` | 24126 | `042e97ceaa551dd3fcccba0e9bdf1e8145133ac4d2ee0b0cbcd0ee698b7cb229` |
| `audio/wood_metal_100/wood_close_01.ogg` | 18325 | `e4cbbaa6331b42a32cc3a63d643f4849c65c39a45e7c57d568eb1790619af06d` |
| `audio/wood_metal_100/wood_close_02.ogg` | 17485 | `250275ce07101fa11ee8f371972e67e1024737a2d1d6b23a6772c2935b193f39` |
| `audio/wood_metal_100/wood_cracking_01.ogg` | 11910 | `ee00fa26ec72a2bd05adc71a4edf6627db2adedc6f0416ef6788c4790c1d2724` |
| `audio/wood_metal_100/wood_cracking_02.ogg` | 15144 | `128a798ebb92958c9bee5a71c420c3f61f59c241ecaca75f0bbde780bb086abd` |
| `audio/wood_metal_100/wood_cracking_03.ogg` | 14747 | `9d0a3e8ee99fbf4e83472fcc26a48f834a6ac01c60769b9712e93f1e2a7f3116` |
| `audio/wood_metal_100/wood_cracking_04.ogg` | 13788 | `9ac6d1ab3bce4a872bbde85fc1dc73f8243c1cfed95b0d135f3632be8b632e38` |
| `audio/wood_metal_100/wood_falling_01.ogg` | 27848 | `38c5307455f35c3b61e06fbd01cae41f245cd45b12807747bd5830b2ff7448d1` |
| `audio/wood_metal_100/wood_falling_02.ogg` | 23581 | `b5f8794539fb13d73444d1b955877dbf5e5bf4ad37723dc08e7d3eb1d75273f5` |
| `audio/wood_metal_100/wood_falling_03.ogg` | 22906 | `e844780ce472459cf1ee90e0cf8f49f05a0e0be5566ada20db42523f67fd0233` |
| `audio/wood_metal_100/wood_falling_04.ogg` | 18374 | `c0e6c75ce6eac3cd7a05008dff45e65dcd313d7d6706585de06d1948c01f3cf6` |
| `audio/wood_metal_100/wood_falling_05.ogg` | 32966 | `b3ed00cd0113912a28b65f56488ecf66002ab7f3dba68a675eca81684f9b10d5` |
| `audio/wood_metal_100/wood_falling_06.ogg` | 24754 | `663880c8e43f0f4fe9f001de8023f93ff874079fa84dde1d68aae0837c07a81f` |
| `audio/wood_metal_100/wood_hammer_01.ogg` | 14174 | `7af2b82ed659153da6c3dd69024e15bdb3c3c5b101c4086ee2181c1f846fe28a` |
| `audio/wood_metal_100/wood_hammer_02.ogg` | 13316 | `f3e8812f053d35d5ebbaec39c7d7136ccfcf4ad7b420beded1401c9aaca13625` |
| `audio/wood_metal_100/wood_hit_01.ogg` | 13573 | `cf3211d80094cd363e8e56906ad42a8baf10f31ef9e197f3f63464a957bade3a` |
| `audio/wood_metal_100/wood_hit_02.ogg` | 16082 | `533144d0633e756d91a7ee6d3a1f00bed81ad85d221232c5e4812e4fd7b14177` |
| `audio/wood_metal_100/wood_hit_03.ogg` | 16580 | `0f78a5cbe44d2ee45dfc1709f72af87bcbe5e3a8ad369b52535cfe6dbbd626a6` |
| `audio/wood_metal_100/wood_hit_04.ogg` | 16065 | `c7723f3c577cc6f46b091233fcb735016c6e15d462b371393baa4d265aef52b6` |
| `audio/wood_metal_100/wood_hit_05.ogg` | 9553 | `a6e1a4cfb65c4fc46248b3db84666275d466c2434c283028c7f0ce70035e75de` |
| `audio/wood_metal_100/wood_hit_06.ogg` | 13185 | `6224beb74c930ac6b88358ced7c024b23a50d71acfe565e83cc29ffbe383676e` |
| `audio/wood_metal_100/wood_hit_07.ogg` | 14805 | `80176bf1f0a503df1b802c758af2c62f72b6c93c586b8071615174fd7b5abfca` |
| `audio/wood_metal_100/wood_hit_08.ogg` | 17512 | `b91720c949e065eabf8980beefe95bc1ede281224d834838c32a6753f2ad93a1` |
| `audio/wood_metal_100/wood_hit_09.ogg` | 12494 | `7e90e5834792ea302ef767235b92862045b4075021c73bc2e0ee3f352bc5cdc1` |
| `audio/wood_metal_100/wood_misc_01.ogg` | 20566 | `29db37359c77f06c20e8c92148dfec69d3c50a174122505cf4d2b9726b14162c` |
| `audio/wood_metal_100/wood_misc_02.ogg` | 16143 | `458f522d941247ee447978307842c67aec08b421878c16d2d357172c7a579e9a` |
| `audio/wood_metal_100/wood_misc_03.ogg` | 19914 | `4e875c284377b8809e5b7acf7fa04aae1d8d44ada43d2592ca4e8802b8621bfe` |
| `audio/wood_metal_100/wood_misc_04.ogg` | 20676 | `75e5b460e59250b542eb315adc39899c624042d5b58dd92eef57c5a53d750bc4` |
| `audio/wood_metal_100/wood_misc_05.ogg` | 13593 | `b6cd88c1de4d423d8ba69e6b5aea2ab348baaacd5b411fd03a145699a3fb4169` |
| `audio/wood_metal_100/wood_misc_06.ogg` | 19364 | `b0f0ec852dbb8e108817411089c150bd40c93d326719bd2cf1561e87fded3e20` |
| `audio/wood_metal_100/wood_misc_07.ogg` | 20467 | `0868c3ad57a72cab43e8904a030156efe9169717d886517341f0abc2942d14eb` |
| `audio/wood_metal_100/wood_misc_08.ogg` | 15825 | `c2e09d4ee40480defa46d11d63fc80a578fe098985470afa8d2bb3ee1840732e` |
| `audio/wood_metal_100/wood_misc_09.ogg` | 31973 | `bae89cd81dbfae2feb52718bc8811ec773443ffd80cdc7ea8ec055f130cbb035` |
| `audio/wood_metal_100/wood_slam_01.ogg` | 13534 | `a6c0789f549c57bf2022d2bc131b5d78b66c2ea9483d7bf2f6d2d5f74302137c` |
| `audio/wood_metal_100/wood_slam_02.ogg` | 23991 | `73606869502682f640ebc0ab330c66801650a58a363f90c93c7882cd1abb587f` |
| `audio/wood_metal_100/wood_slam_03.ogg` | 20188 | `fe61f296255b041c3bad6bbde0c7cf1325965b252d03833fe35deebaa7a1bd76` |
| `audio/wood_metal_100/wood_slam_04.ogg` | 17868 | `a1b97f2f3821eb52ab42852fb4538b7bd0a6f080e1608fba0a813105ba85cace` |
| `audio/wood_metal_100/wood_squeak_01.ogg` | 21785 | `c6c90e02993b2e044937f344351b417aeff6841aa4cd683f208d85ececf23392` |
| `audio/wood_metal_100/wood_squeak_02.ogg` | 19159 | `841793c92034e419afec66538f7cf08f0f36f307aa3a1a5aaf7b664a0a178dee` |
| `fp/arms_rigged.zip` | 307581 | `a685cd52d98f884565ae2d0b29d93cecebeff614c4ee7f57055502267a86887a` |
| `fp/fps_rifle_hands.zip` | 162255 | `fc6c9f95513dacbce7931bda65e373a29cedadcc9897cb33662851ab76c76a14` |
| `fp/fps_rifle_hands/rifle/rifle.glb` | 56920 | `96fb56cca8bcc2c73e0c3870924d8b1bfd2986b5f4fc4aca3e8483d57e656b0c` |
| `fp/m4a1.zip` | 716723 | `439e1fd889cf11fa24fa845022ef53ce18b287362dac3da1bc1332cfe4ce9d11` |
| `fp/pack_rigged_arms.zip` | 828663 | `5e769b4dc95b45c4064dd283f7168f86ff830403ad8044a1463a676891f5cae0` |
| `fp/quaternius_fps_pack.zip` | 1098036 | `1af9e37e9852dea6bb5e1db8b93a057e067e740083a5ba48e6bb13fc8d19ccaf` |
| `hdri/qwantani_afternoon_puresky_1k.hdr` | 1086770 | `fe51588d9957afe0fc24b24433df8bebff507be9b6630211d6f618e15f3921a9` |
| `models/ammo_box/ammo_box_1k.gltf` | 8802 | `05dd0a1f2a09d170c1274e7d28d001177920d5c325de6c7460f10d4f314b5638` |
| `models/ammo_box/textures/ammo_box_arm_1k.jpg` | 583082 | `fc4ce56bc139d7482ea6e59e5410a19f58af07631d02840a6f0bbf08a1b33189` |
| `models/ammo_box/textures/ammo_box_diff_1k.jpg` | 461002 | `6a21a1ca96526f97bd05b52808986152d3266a056d1dbe90204bf191697f0f56` |
| `models/ammo_box/textures/ammo_box_nor_gl_1k.jpg` | 266201 | `5fc921d93f97646944b4bacae9e8eed1325091103766a8e6477c54bf199e5579` |
| `models/concrete_road_barrier/concrete_road_barrier_1k.gltf` | 2868 | `c371e87d303fff3f0c9fbe88520f7837514364e5c66aac3244e115ffa673d061` |
| `models/concrete_road_barrier/textures/concrete_road_barrier_arm_1k.jpg` | 619502 | `b940847648012f2db8c24b16e07ad1e39b3bd33ea493203364deca209606e4b4` |
| `models/concrete_road_barrier/textures/concrete_road_barrier_diff_1k.jpg` | 792641 | `88b2d79829ffec7b11ac4d9c8554328f30b665d2c17f634197fde4f1ca8696fe` |
| `models/concrete_road_barrier/textures/concrete_road_barrier_nor_gl_1k.jpg` | 961760 | `c1072f51ff5c3d7158f0fbb0aa26e82b816b745b9f03639c4816832af2b37c52` |
| `models/low_poly_soldier.zip` | 222398 | `2e96f96f77865009ad756b99b4212eb7fb6fe3faaed2a6e5372df052b12b7fdb` |
| `models/modular_fort_01/modular_fort_01_1k.gltf` | 71433 | `829ac97d4c5c5672d3055d772e0ef4b545ad93cb4b639296f34e3ddf04cf9faf` |
| `models/modular_fort_01/textures/modular_fort_01_plaster_arm_1k.jpg` | 872242 | `d51902ce06084dd828cf82d60fcbc733160cc27ada41d5e57b38bafbe5d12327` |
| `models/modular_fort_01/textures/modular_fort_01_plaster_diff_1k.jpg` | 995332 | `d453b45cec06da3da9e67b38d016f6358c7c310a99db9b066e07e3a494731f4d` |
| `models/modular_fort_01/textures/modular_fort_01_plaster_nor_gl_1k.jpg` | 1478355 | `567953f0b7da39f6d4f173cc98ff948d31e07b516c8d2e0e0b0ec69de35cab3e` |
| `models/modular_fort_01/textures/modular_fort_01_trim_arm_1k.jpg` | 807245 | `d6a9e67be3f171857bb06af436ebaefedd1fd3ca4e1212c8ad42be7ef6038c91` |
| `models/modular_fort_01/textures/modular_fort_01_trim_diff_1k.jpg` | 945345 | `fe5811560cf0471321fe6af08114f279a7f957412b8aa6e2c224112990760556` |
| `models/modular_fort_01/textures/modular_fort_01_trim_nor_gl_1k.jpg` | 1070875 | `c5a21bd71f1ed0186fedaad18edb74713527a9426f5d136a5b21c3e09a71e1c3` |
| `models/modular_fort_01/textures/modular_fort_01_wall_arm_1k.jpg` | 936858 | `6d3327658794a90fc1b52c19dfbb57059b7ea9801f59abd13417e4be7bf40a34` |
| `models/modular_fort_01/textures/modular_fort_01_wall_diff_1k.jpg` | 978641 | `8bdefadca0688e9b3fd91b4d12f341918b0a3670c25537c18a777fa51bb90bea` |
| `models/modular_fort_01/textures/modular_fort_01_wall_nor_gl_1k.jpg` | 1194253 | `6e8b0e1abac9c6ab0f9a36c04300ea3d0ca83dede3b49485c969a71494ce8d53` |
| `models/old_military_crate/old_military_crate_1k.gltf` | 10126 | `ef4b69dca61542c4d724c4807233161129150220695742b5137ed65d8d2e1f24` |
| `models/old_military_crate/textures/old_military_crate_arm_1k.jpg` | 704105 | `7b3a94f18f15783d9940fe4bd25316e8daffd0bdcbdfbe3e234b3cbb636bf5da` |
| `models/old_military_crate/textures/old_military_crate_diff_1k.jpg` | 709506 | `9e74a72787364fee09a450e442db97a687d237051e98f8ed709af516434e895d` |
| `models/old_military_crate/textures/old_military_crate_nor_gl_1k.jpg` | 742682 | `88935171626be79c4a44d0c52a33bc8d88b7b232ae48157d639a9ada0ab6e92b` |
| `models/rock_07/rock_07_1k.gltf` | 2979 | `efcc2dcaa133ff8ad5c865dc2135772e8f5dbc83fa38db2ee2cf25382436b6e6` |
| `models/rock_07/textures/rock_07_arm_1k.jpg` | 309735 | `1ed76e9a8542c76bdc6b7b018720ae1f52cd75d9f5ae719f613de3f5032cf4da` |
| `models/rock_07/textures/rock_07_diff_1k.jpg` | 635452 | `8ff1965aa1664cc4abcc0131c44ee2b97ab14d6e131d7a51429ff261eeb101c8` |
| `models/rock_07/textures/rock_07_nor_gl_1k.jpg` | 766986 | `57cb2210951aeb376164fce5f7c65f03e5599def04873b56cad0f173c275d78d` |
| `models/shrub_03/shrub_03_1k.gltf` | 7296 | `b76d7c14bc027e834e82d3f984c32b5d060e62908aa90ff9420a637ca253a8ea` |
| `models/shrub_03/textures/shrub_03_arm_1k.jpg` | 396238 | `3e2b16812a623037138eedace958210c5f3443a827bbe69663045bba5612f815` |
| `models/shrub_03/textures/shrub_03_diff_1k.jpg` | 481841 | `3cadc7aba46d3aabbd7d6d2b1d04aa32e2a7da0bc87c2d38ef3cb1ee42cb03ec` |
| `models/shrub_03/textures/shrub_03_nor_gl_1k.jpg` | 504734 | `ff856bacfce859b8a7555dd9a3b92fbd36b2e775d486be71df485afb4235d6c9` |
| `models/soldier.zip` | 1475745 | `d0a78d0da397d952f672803d54ea9ca7ade2f97bf6ae0ca00e7a8c3301ecbdc1` |
| `textures/asphalt_02_Diffuse_2k.jpg` | 3075676 | `28f5ba8690553f192c0e5e1a5ff40f34765b4b93f4cc7059b1a3e9c795b6c28c` |
| `textures/asphalt_02_arm_2k.jpg` | 1299186 | `ed70e88640e4ed51cf1c3e57cb20db26983599b20b867c2526439e3a2c849fea` |
| `textures/asphalt_02_nor_gl_2k.jpg` | 4943950 | `ffe49db71a0fd34c1e259625df66a302a237597d6ef655307987ec4e45bc6f21` |
| `textures/brown_mud_03_Diffuse_2k.jpg` | 2133326 | `57a87dae26769677578ab53b8829fe9b1e4dfec1ae1726f2942ce99fc73f400b` |
| `textures/brown_mud_03_arm_2k.jpg` | 1074767 | `29dae9a0c85cb0b91bd8c9b878d184f36363472212bd6a02662f415627f06992` |
| `textures/brown_mud_03_nor_gl_2k.jpg` | 3728131 | `4d9ea1c9321618dbde7bdb2287fae85b646e4bd7b27c294a3475096d30b33880` |
| `textures/concrete_wall_004_Diffuse_2k.jpg` | 2014170 | `f0d2060e3ef503a6458ed94c92d059d794be38b56b3a3965e113922a5947ee39` |
| `textures/concrete_wall_004_arm_2k.jpg` | 3639198 | `4e6c5b8e7420543309203881aa7361fe9ede93483887e7a30978279644ffb6ec` |
| `textures/concrete_wall_004_nor_gl_2k.jpg` | 4317287 | `c8df927b4923dabd7ea243f0bd497713ceefd43b8820ee0c2da05b8951e4ca80` |
| `textures/grass_ground_Diffuse_2k.jpg` | 3787330 | `4272bddc71a7fa659d1deeb13a9df8c42e68a5ac8cde7523187e4a081e028258` |
| `textures/grass_ground_arm_2k.jpg` | 3850286 | `79554d3cb2c1cbf4351960e16bc6bba004fa3112d256ff1b500ac994694b5673` |
| `textures/grass_ground_nor_gl_2k.jpg` | 5968024 | `effa95c06af273c974476d9a74a234668a1c9292f60fffb4fa40348d638ee7f3` |
