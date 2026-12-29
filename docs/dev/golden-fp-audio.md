# Golden FP/Audio — CC0 第一人称武器/手与真实感音效接入（#199）

- 地图：#195；上游研究：#196（`docs/dev/research/golden-assets.md`，样本 `/tmp/opencode/asset-scout/`）
- 分支：`feat/golden-fp-audio`（基线 `main` @ `0ca95f3`）
- 范围：第一人称武器层渲染/动画与 `shared/audio` 关键槽位真实采样；未修改服务端权威规则、地图/场景布局、UI 组件/CSS、协议与现有 53 槽 schema；`world-renderer.ts` 仅加最小 GLB 懒加载开关/调度。
- 并行分支注意：Golden UI (#197) 改 `client/src/ui/**`/CSS，Golden Gameplay (#198) 改服务端/地图/场景/renderer；本分支仅触及 `client/src/render/{first-person.ts,first-person-gltf.ts,first-person-gltf.test.ts,first-person.test.ts 未改}`、`client/src/render/world-renderer.ts`（构造器内 GLB 开关与 `requestIdleCallback` 调度）、`client/src/assets/**`、`shared/audio/**`、音频测试/文档与 `server/internal/audioimport/process_test.go`（同步测试适配 CC0 槽位）。

## 1. 第一人称 CC0 武器/手资产

### 1.1 资产与许可

| 项 | 值 |
| --- | --- |
| 资产 | Low Poly FPS Rifle and Hands（`rifle.glb`） |
| 作者 | Robin Lamb |
| 来源 | https://opengameart.org/content/low-poly-fps-rifle-and-hands（zip `https://opengameart.org/sites/default/files/rifle_0.zip`） |
| 许可 | CC0-1.0（全文 `client/src/assets/licenses/CC0-1.0.txt`，公告 `NOTICE.md`，清单 `client/src/assets/licenses/ASSET_MANIFEST.json`） |
| 落库路径 | `client/src/assets/models/fp/rifle_hands.glb`（仅此单文件；原始 zip/blend/fbx/obj 未入库） |
| 体积 / SHA-256 | 56,920 B / `96fb56cca8bcc2c73e0c3870924d8b1bfd2986b5f4fc4aca3e8483d57e656b0c` |
| 内容 | 3 个 glTF mesh（枪身 2 材质 primitive + 双手）、1 skin、`fire` 动画（0.29s，骨骼旋转脉冲）、运行时 4 个 SkinnedMesh、492 tris / 922 verts、无贴图 |
| 本地改动 | 仅运行时归一化与 PBR 材质重赋；几何/UV/权重/动画未改 |

### 1.2 加载、归一化与回退

- 加载：`client/src/render/first-person-gltf.ts` 动态 `import('three/examples/jsm/loaders/GLTFLoader.js')`（three@0.185.1 自带，无新增依赖）加载本地 `rifle_hands.glb?url`；`world-renderer.ts` 在首帧构造后用 `requestIdleCallback(timeout 1500)`（无则 `setTimeout 0`）调度 `weaponLayer.loadRifleAsset()`，不阻塞首屏/Match 进入；Vite 将 GLB 作为独立资源输出（dist `rifle_hands-*.glb` 56.92 kB，已关闭 `assetsInlineLimit`）。
- 失败回退：加载/解析/准备失败时记录 `modelErrors` 与 `getAnimationDebug().gltf.failed/error`，完全保留现有 baked JSON 程序化武器与程序化双手；`?fpGltf=0` 或 `WeaponLayer` 默认 `enableGltf=false` 为 kill-switch（截图 before 即用此参数）。
- 归一化：原始 GLB 约 9.26 单位长、枪口朝 -Z；运行时旋转/缩放为武器本地米制空间：长度 0.72 m（`RIFLE_TARGET_LENGTH`），枪顶 y=+0.075，枪口 z=-0.62，枪身中心 x≈0；手部/前臂跟随同一 wrapper。
- 材质/光照：按原材质名替换为 `MeshStandardMaterial`（`DoubleSide`，因原 glTF 为 `doubleSided:true`）：枪身 `gunmetal`（metalness 0.35 / roughness 0.42）、枪托/护木 `polymer`（0.06 / 0.68）、双手 `glove`（0.02 / 0.86）；沿用 #150 `WORLD_LIGHTING` 武器层方向主光 0.9× + 半球光 0.95×（未改主世界光照，未加环境贴图/后处理依赖）。颜色按 sRGB 线性空间校验，避免无 envMap 时高 metalness 发黑。
- 构图：hip `(0.235, -0.15, -0.48)`，微转 `(0.02, 0.09, -0.02)`；ADS `x=0, z=-0.34`，`y = -max(模型顶 y, GLB 顶 y) - 0.02`，保证枪顶位于屏幕中心下方（准星区域无遮挡）；ADS 仍走 `fovScale=0.7`。手枪/左轮类（`pistol|eagle|revolver|magnum`）保留程序化模型与双手，长枪使用 GLB。
- 动画整合：`WeaponAnimator` 程序化曲线（idle bob/sway、ADS 过渡、开火后坐/枪口火光、reload/reload、switch lower/raise、sprint、减少动态 0.25×、`enabled=false` 关闭）继续驱动武器层根节点；`notifyFire` 同时触发 GLB `fire` `AnimationMixer` clip、`update(dt)` 推进 mixer（`enabled=false` 时 timeScale=0）；reload/switch/ADS 仍由服务端权威状态驱动（`reloading/switching/aiming`），仅本地表现，不改变弹道/命中/服务器规则。
- 调试：`window.__worldDebug.getWeaponAnimation().gltf` 暴露 `{enabled, loaded, active, failed, error, animations, fireClip, meshCount, vertexCount, triangleCount}`；`getModelInfo().weapon` 语义保持不变。

## 2. 真实感 CC0 音效（16 槽位）

### 2.1 接入方式与合规

- 全部样本来自 #196 验证的 OpenGameArt CC0-1.0 文件，在 `/tmp/opencode/golden-audio/raw/` 离线用 ffmpeg 切片/转 WAV（原始输入不入库），再经 `tools/audio-import/audio-import.sh convert -source-kind cc0 -license CC0-1.0 -slots shared/audio/slots.json -manifest shared/audio/manifest.json` 走统一管线：highpass 45/70 Hz → 响度归一目标 -24 LUFS（真峰值上限 -1 dBTP）→ 余弦 fade → 22050 Hz 16-bit PCM mono；`weapon_fire_pistol` / `part_destroyed` 因瞬态峰值在 -1 dBTP 下无法达到 -24±2 LUFS，离线额外用 ffmpeg `acompressor` 降波峰（已在 manifest `source.description` 记录），再走同一 convert 管线。
- `shared/audio/slots.json` 未改动（53 槽 schema/类别/关键音/空间化/变体保持兼容）；仅替换 16 个槽位 WAV 与其 `manifest.json` 条目（`source.type=cc0`、author、sourceUrl、CC0-1.0、licenseUrl、inputSha256、逐项 processing、实测响度字段）；其余 37 槽保持 `procedural` 确定性 DSP（UI/命中/爆头/击杀 marker、其余武器/载具/医疗等）。
- 首屏零 WAV/#164 懒加载、#168/#169/#184 总线/变体/触发/兜底/事件映射未改代码；16 槽总大小 607,742 B，`shared/audio` 总计约 1.45 MB。

### 2.2 槽位清单（manifest.json 为权威记录）

| 槽位 | 作者 / 来源（OGA CC0） | 源文件与切片 | 输出时长 | 字节 | 响度 LUFS / 真峰值 dBTP |
| --- | --- | --- | ---: | ---: | --- |
| `weapon_fire_rifle` | Tabasco / https://opengameart.org/content/gunshot-sounds | `sks.wav` 0.27–1.17s 单发 | 0.900 | 39,734 | -23.99 / -7.63 |
| `weapon_fire_pistol` | kurt / https://opengameart.org/content/gunshots | `22_Pistol.wav` 0–0.34s + acompressor | 0.340 | 15,038 | -25.41 / -1.08 |
| `weapon_reload` | SpringySpringo / https://opengameart.org/content/gun-reload-sounds | `assaultriflereload1.wav` 0–1.45s | 1.450 | 63,990 | -24.88 / -1.05 |
| `weapon_dry_fire` | SpringySpringo / gun-reload-sounds | `shotguncock.wav` 0.02–0.19s 首击 | 0.170 | 7,542 | -24.07 / -10.94 |
| `weapon_switch` | SpringySpringo / gun-reload-sounds | `gunreload1.wav` 1.18–1.50s 机械声 | 0.320 | 14,156 | -24.02 / -10.52 |
| `bullet_impact_flesh` | qubodup / https://opengameart.org/content/impact | `qubodupImpactMeat01.ogg` | 0.500 | 22,094 | -23.99 / -2.74 |
| `bullet_impact_world` | qubodup / impact | `qubodupImpactMetal.ogg` | 0.497 | 21,966 | -24.12 / -4.59 |
| `damage_taken` | GreyFrogGames / https://opengameart.org/content/player-hit-damage | `playerhit.mp3` | 0.095 | 4,240 | -24.27 / -13.35 |
| `player_downed` | thebardofblasphemy / https://opengameart.org/content/grunts-male-death-and-pain | `death pain grunts.wav` 0.45–1.90s 痛呼 | 1.450 | 63,990 | -24.00 / -13.46 |
| `player_death` | thebardofblasphemy / grunts | 同文件 3.95–6.05s 死亡 | 2.100 | 92,654 | -24.01 / -10.31 |
| `player_footstep` | Fantozzi (qubodup) / https://opengameart.org/content/fantozzis-footsteps-grasssand-stone | `Fantozzi-StoneL1.flac` | 0.373 | 16,490 | -23.99 / -5.02 |
| `player_footstep_alt` | Fantozzi (qubodup) / fantozzis-footsteps | `Fantozzi-StoneR1.flac` | 0.357 | 15,774 | -24.00 / -4.77 |
| `player_sprint` | TinyWorlds / https://opengameart.org/content/different-steps-on-wood-stone-leaves-gravel-and-mud | `gravel.ogg` 0–0.55s | 0.550 | 24,300 | -25.88 / -1.05 |
| `explosion` | EZduzziteh / https://opengameart.org/content/explosions-4 | `explosion1.ogg` 0–2.60s | 2.600 | 114,704 | -24.00 / -3.22 |
| `part_destroyed` | rubberduck / https://opengameart.org/content/75-cc0-breaking-falling-hit-sfx | `bfh1_rock_breaking_01.ogg` + acompressor | 1.147 | 50,608 | -24.01 / -3.59 |
| `rubble_debris` | rubberduck / 75-cc0-breaking-falling-hit-sfx | `bfh1_rock_falling_01.ogg` | 0.917 | 40,462 | -24.13 / -1.08 |

完整 64 位 SHA-256/processing 步骤见 `shared/audio/manifest.json`。

### 2.3 保留程序化合成的槽位（理由）

- `hit_marker`/`headshot_marker`/`kill_confirm`、全部 `ui_*`：短促 UI/提示音风格，合成音清晰可控，真实采样收益低（#196 建议）。
- 其余武器开火（carbine/pdw/smg/lsg/lmg/dmr/sniper）与 `weapon_ads`、`player_jump`/`player_land`、手雷/医疗/载具/环境风、`structure_collapsed`/`part_damaged`：本期为首批 16 槽控制体积与回归面；对应槽位继续沿用 #168 确定性 DSP，后续可按同一 `convert` 管线按需替换。
- 许可规避：#196 标记的 CC-BY-SA/OGA-BY 素材（`handling-guns`、`q009s-weapon-sounds`、`fleshy-fight-sounds`）未使用。

## 3. 测试与验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- run` | 121 files / 676 tests 通过（新增 `first-person-gltf.test.ts`：归一化/PBR/材质名/fire clip、懒加载挂载、ADS 投影不遮中心、hip 右下、加载失败回退、kill-switch；`loudness.test.ts` 扩展 16 CC0 槽位/37 程序化/LUFS 与真峰值断言） |
| `npm run build` | 通过（GLB 独立输出 56.92 kB；three 自带 GLTFLoader 打入 three chunk） |
| `npm run perf:budget` | 全部 PASS：dist 11.97 MiB / entry 429.8 KiB gzip / entry+map/model 858.0 KiB gzip / largestNonVoiceJS 722.2 KiB |
| `cd server && go test ./... && go build ./...` | 通过（`process_test.go` 适配：程序化槽位仍逐字节同步，CC0 槽位由 `VerifyAudioDir` 校验 hash/格式/响度） |
| `./tools/audio-import/audio-import.sh verify -dir shared/audio -tools tools/audio-import` | 通过：`53 assets measured, integrated -25.88..-23.99 LUFS (target -24±2), max true peak -1.05 dBTP [compliant]`；tools 目录无音频 |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_AUDIO_URL=http://127.0.0.1:4191 npm run test:e2e:audio` | **6 passed**（零首屏 WAV 懒加载、事件映射、500 回退、总线/变体/声像/ducking、无 WebAudio 降级、触发补齐） |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_VOICE_URL=http://127.0.0.1:4192 npm run test:e2e:voice` | **6 passed** |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node client/scripts/golden-fp-check.mjs --base http://127.0.0.1:4183 --out-dir docs/dev/golden-fp --prefix after --gltf 1` | 7 张截图，`errors=[]`；`gltf {loaded:true, active:true, failed:false, fireClip:'fire', meshCount:4, vertexCount:922, triangleCount:492}`；手枪 `active:false` |
| 同上 `--prefix before --gltf 0` | 7 张截图，`errors=[]`；程序化基线 `gltf.enabled:false` |

- 截图使用独立 `vite preview` 端口 4183（headless Chromium + SwiftShader，`?map=training-400m&quality=high`，1280×720 JPEG q82），未触碰共享栈/最终试玩栈，未读取或提交 `/tmp/opencode/bbplay.conf`/`.env`；截图前隐藏 DOM 覆盖层（SwiftShader 帧率提示 toast 可能在个别截图中仍以系统浮层形式出现，不影响 WebGL 画面）。
- `docs/dev/golden-fp/` 证据（472 KB）：`before-fp-{hip,ads,fire,reload,switch,closeup,hip-pistol}-*.jpg` + `before-fp-check.json`；`after-fp-{hip,ads,fire,reload,switch,closeup,hip-pistol}-*.jpg` + `after-fp-check.json`。
  - 对比结论：before 为方块程序化枪/橄榄色方块手；after 为 CC0 步枪+双手（枪身/护木/手套材质区分、瞄具/枪管/握持可辨），hip 位于右下、ADS 枪顶在中心下方（准星无遮挡）、开火有枪口火光与后坐、reload 下沉侧翻、switch lower/raise；手枪保留程序化模型。
- 未改地图/服务端权威逻辑/协议/UI；未重跑依赖完整后端的 `feel-a/feel-b/ui-hud` E2E（本分支无完整共享栈，也未触碰共享栈）。

## 4. 未验证项 / 限制

- 无独立 GPU：截图为 headless Chromium SwiftShader（软件渲染），帧率/观感不代表真机 GPU；未做真实扬声器/耳机主观试听（16 个真实采样仅经响度/真峰值/流程自动化验证，听感待人工验收）。
- GLB 仍为低模 CC0 素材（无写实贴图/高模手），通过 PBR 材质/光照/动画改善观感；若需写实级仍建议后续自建高模或补充 CC0 贴图。
- `fire` 动画仅 0.29s 骨骼轻微旋转（原资产自带），开火冲击主要由程序化 recoil/枪口火光承担；未改主相机后坐/散布/hit-stop。
- 其余 37 槽仍为程序化合成；载具/医疗/环境等真实采样未在本期替换。
- 与 #197/#198 并行分支的 `world-renderer.ts` 若发生构造器附近冲突，需在 PR 合并前 rebase main 解决（本分支仅改动 GLB 懒加载 20 行内）。
