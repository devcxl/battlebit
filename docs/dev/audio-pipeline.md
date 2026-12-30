# 音效资产管线与运行时音频引擎（T37 / #89）

关联：规格 §2.1、§5.3、§5.7；ADR-9（`docs/adr/2026-12-28-battlebit-audio-asset-policy.md`）；CC0 资源规范（`docs/dev/guides/cc0-asset-policy.md`）。

## 1. 策略摘要

1. **CC0 优先**：每个音效槽位先在 CC0 资源中匹配，登记来源 URL、作者、`CC0-1.0` 许可与 SHA-256。
2. **原版兜底**：无合适 CC0 时，从本地 BattleBit 原版游戏离线提取对应音效，经转换/处理（重编码、裁剪、变调、EQ、响度归一、去尾、重命名）为项目音频格式入库；manifest 记录游戏版本与逐项处理步骤。
3. **程序化兜底**：无原版/CC0 需求的通用提示音与当前初始槽位由项目内程序化 DSP 合成，作为原创作品以 `CC0-1.0` 献给公有领域。
4. **原始文件不入库**：原始解包音频、游戏包、未处理原始 fixture 与解包工具只允许在本地临时目录使用，不提交仓库、不随构建产物分发。
5. **风险声明**：原版音效转换/处理降低相似度但不保证不构成版权侵权；公开发布或商业化前需法务评估，必要时回退 CC0/程序化方案。

## 2. 目录与数据

```text
shared/audio/
├── slots.json          # 音效槽位清单（battlebit.audio-slots/v1）
├── manifest.json       # 逐槽位来源/许可/SHA-256/处理步骤/格式（battlebit.audio-manifest/v1）
├── LICENSE.md          # 许可证说明（当前程序化音频 CC0-1.0）
├── CC0-1.0.txt         # CC0 1.0 法律文本
├── README.md
└── <slot>.wav          # 与槽位对应的音频文件（#168 53 个；#217 升级后 54 个，46 CC0 + 8 程序化）
server/internal/audioimport/   # Go 实现：WAV 编解码、处理管线、合成、manifest 校验
server/cmd/audio-import/       # CLI：fixture / convert / synthesize / verify / inspect
tools/audio-import/            # README、转换配置示例、合成 fixture 参数与薄封装脚本
client/src/audio/              # 运行时 Web Audio 引擎、加载/兜底/声音池/混响/UI 控件
docs/dev/audio-pipeline.md     # 本文档
```

`slots.json` 槽位清单（T37 初始 14 个槽位如下；T38 扩展至 50 个，#168 补齐 3 个 UI 关键槽位并升级全部合成配方至 53 个，完整清单见 `docs/dev/sound-events.md`；#217 新增第 54 槽 `ambience_battlefield`，详见 `docs/dev/v2-audio.md`）：

| 槽位 | 类别 | 关键音 | 循环 | 空间化 | 并发上限 | 优先级 | 说明 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ui_click` | ui | 否 | 否 | 否 | 3 | 6 | UI 点击 |
| `ui_confirm` | ui | **是** | 否 | 否 | 2 | 8 | 用户手势解锁后播放的关键确认音 |
| `ui_error` | ui | 否 | 否 | 否 | 2 | 7 | UI 错误/拒绝 |
| `weapon_fire_rifle` | weapon | **是** | 否 | 是 | 8 | 9 | 步枪开火 |
| `weapon_fire_pistol` | weapon | 否 | 否 | 是 | 6 | 8 | 手枪开火 |
| `weapon_reload` | weapon | **是** | 否 | 是 | 2 | 6 | 换弹机械声 |
| `weapon_dry_fire` | weapon | 否 | 否 | 是 | 2 | 4 | 空仓击发 |
| `player_footstep` | movement | **是** | 否 | 是 | 4 | 5 | 脚步 |
| `player_jump` | movement | 否 | 否 | 是 | 2 | 4 | 跳跃/翻越 |
| `hit_marker` | combat | **是** | 否 | 否 | 4 | 10 | 命中反馈 |
| `damage_taken` | combat | 否 | 否 | 否 | 3 | 8 | 受伤反馈 |
| `explosion` | combat | 否 | 否 | 是 | 4 | 9 | 爆炸 |
| `vehicle_engine` | vehicle | 否 | 是 | 是 | 2 | 5 | 载具引擎循环 |
| `ambience_wind` | ambient | 否 | 是 | 否 | 1 | 2 | 环境风声循环 |

每个槽位在 `manifest.json` 中扩展记录：

- 槽位元数据（与 `slots.json` 保持一致，CI 校验同步）
- `asset.file`：相对 `shared/audio/` 的输出音频路径（仅允许 `.wav`/`.ogg`/`.opus`）
- `asset.sha256`：文件 SHA-256（verify 时重新计算比对）
- `asset.format`：容器、编码、采样率、声道、时长、峰值；新增可选响度字段 `integratedLufs`、`truePeakDb`、`loudnessMethod`（旧 manifest 缺失时仍可校验，向后兼容）
- 槽位可选 `variation`：`{ "pitchSemitones": 0.x, "volumeDb": 0.x }`，声明运行时对重复音播放的 ±变调与 ±音量抖动上限（T19 契约，见 §2.1）
- `asset.source`：来源类型（`cc0` / `converted-original` / `procedural`）、来源说明、作者/来源 URL、许可、游戏版本（`converted-original` 必填）等
- `asset.processing`：逐项处理步骤（至少一项；`converted-original` 必须包含非登记类的转换步骤）
- 顶层 `compliance`：`rawGameAssetsIncluded=false`、原始音频策略与风险声明

### 2.1 变体（variation）元数据

- `slots.json` 与 `manifest.json` 中每个重复播放的一次性槽位（非循环）可携带可选字段：
  `"variation": { "pitchSemitones": 0.4, "volumeDb": 1.2 }`，语义为播放时在 `[-pitchSemitones, +pitchSemitones]` 半音与 `[-volumeDb, +volumeDb]` dB 内随机抖动，避免“机枪重复音”。
- 校验范围：`pitchSemitones ∈ [0, 3]`，`volumeDb ∈ [0, 6]`，且至少一项非 0；循环槽位不得声明（保持无缝循环音高稳定）。
- 向后兼容：字段为可选 JSON 扩展，旧 `slots.json`/`manifest.json` 无该字段仍通过校验；当前运行时不读取该字段（T19 负责接入），不改变加载/兜底逻辑。
- 文件级变体沿用既有独立槽位模式（如 `player_footstep` 与 `player_footstep_alt`，由事件映射 `variants[]` 随机选择）；`variation` 元数据补充同一槽位重复播放时的微抖动。

### 2.2 响度与真峰值规范

- 目标（对应 `audio-design` / ASWG-R001）：真峰值 **≤ -1 dBTP**，综合响度 **-24 ± 2 LUFS**（PC/主机/电视/扬声器档位）。
- 管线实现（纯 Go 标准库，无第三方依赖，`server/internal/audioimport/loudness.go`）：
  - **K-weighting**：bilinear 变换的 BS.1770 参数（高架 1681.97 Hz +4 dB、高通 38.135 Hz），支持任意采样率（当前 22050 Hz）；
  - **门限**：400 ms 块 / 100 ms 步进，-70 LUFS 绝对门限与 -10 LU 相对门限；短于 400 ms 的单击/提示音按整段作为单块测量（manifest 处理步骤与测试标注短音频近似）；
  - **真峰值**：4× 过采样 + 8-tap Hann 窗 sinc 插值（零填充边界）估计采样间峰值；
  - 诚实标注：这是 BS.1770 风格的纯 Go 近似实现（`loudnessMethod=bs1770-style-k-weighting-400ms-gating-4x-sinc-true-peak`），不是认证参考表；生成器与校验器使用同一实现，并保留 0.05 dB 量化余量确保 16-bit PCM 编码后仍 ≤ -1.0 dBTP。
- `synthesize` 对每个槽位执行 `loudness_normalize_lufs`（目标 -24 LUFS、真峰值上限 -1 dBTP），并把实测 `integratedLufs` / `truePeakDb` / `loudnessMethod` 写入 manifest；`convert` 新增可选配置 `targetLoudnessLufs` 与 `maxTruePeakDb`（未设置时保持原有 RMS/峰值归一语义，但 RMS/峰值归一同样以真峰值上限约束输出）。
- `audio-import verify` 会重算每个已记录响度字段的 WAV，校验字段一致、真峰值 ≤ -1 dBTP；对 `procedural` 槽位额外强制综合响度在 -24±2 LUFS 内，并输出汇总行（实测数量、LUFS 范围、最大真峰值、合规状态）。`inspect` 输出单文件 `integrated`、`truePeak`、`shortClip`、测量方法与合规判定。

### 当前已入库音频来源（#217 升级后）

- **54 个槽位**全部通过 `audio-import verify`（slots/manifest 同步、SHA-256、格式、响度与来源合规）：
  - **46 个 CC0 录音/复合槽位**：真实 CC0-1.0 录音（The Free Firearm Sound Library、StarNinjas、BMacZero、HaelDB、hazmat-harry、qubodup、Robin Lamb、rubberduck、Thimras、NenadSimic、EZduzziteh、Musheran、GGBotNet、WuxiaScrub、Bashar3A、thebardofblasphemy 等）经离线 ffmpeg 切片/分层/合成低频 thump/软限幅后，再经 `tools/audio-import convert -source-kind cc0` 做 EQ/响度归一（-24 LUFS、真峰值 ≤ -1 dBTP）/重采样入库；manifest 记录 `source.type=cc0`、作者、`sourceUrl`、license、`inputSha256`、处理步骤与实测响度；原始下载包/原始输入不入库，raw 包 SHA-256/作者/许可明细见 `shared/audio/NOTICE.md`。其中 #217 新增 `ambience_battlefield` 环境 loop（54 槽）；关键枪声等 22050 Hz，环境/载具 loop 为 16000 Hz 无缝交叉淡化 mono。
  - **8 个程序化合成槽位**：`ui_countdown`、`ui_announce`、`ui_capture`、`ui_score`、`ui_match_end`、`ui_ticket_warning`、`ui_victory`、`ui_defeat`，由 `audio-import synthesize` 按 `slots.json` 的 `synth` 配方确定性合成（`source.type=procedural`、`origin=project-generated`、`author=battlebit project`、`license=CC0-1.0`），不含外部采样；Go 同步测试逐字节校验。
- 逐槽位前后对比、来源许可表、验证结果与试听要点见 `docs/dev/v2-audio.md` 与 `shared/audio/NOTICE.md`。

## 3. 工具：`tools/audio-import`

Go 实现位于 `server/internal/audioimport` + `server/cmd/audio-import`，随 `go test ./...` / `go build ./...` 进入 CI。用法详见 `tools/audio-import/README.md`，常用命令：

```bash
# 生成合成 fixture 原始 WAV 到临时目录（严禁提交）
./tools/audio-import/audio-import.sh fixture \
  -spec tools/audio-import/fixtures/synthetic_tone.spec.json \
  -out /tmp/raw-fixture.wav

# converted-original 转换管线：重编码/裁剪/变调/EQ/响度/去尾/重命名 + manifest
./tools/audio-import/audio-import.sh convert \
  -in /tmp/raw-fixture.wav \
  -out /tmp/audio-out/weapon_fire_example.wav \
  -manifest /tmp/audio-out/manifest.json \
  -config tools/audio-import/config/convert.example.json \
  -source-kind converted-original \
  -game-version 2.2.5-hotfix \
  -slot weapon_fire_rifle

# CC0 资源导入登记
./tools/audio-import/audio-import.sh convert \
  -in /tmp/cc0-source.wav -out shared/audio/example.wav \
  -manifest shared/audio/manifest.json \
  -source-kind cc0 -source-url "https://..." -author "Author" -license CC0-1.0 \
  -slot example_slot

# 重新生成项目内程序化 CC0 资源与 manifest
./tools/audio-import/audio-import.sh synthesize -dir shared/audio

# 校验 shared/audio 与 tools 合规（CI 门禁）
./tools/audio-import/audio-import.sh verify \
  -dir shared/audio -tools tools/audio-import

# 查看 WAV 元数据与响度/真峰值合规
./tools/audio-import/audio-import.sh inspect -in shared/audio/ui_confirm.wav
```

### 转换处理阶段（固定顺序）

`trim`（裁剪）→ `trim_tail`（按 dBFS 阈值去尾并保留 padding）→ `pitch_shift`（变速重采样变调）→ `eq`（biquad：peak/lowshelf/highshelf/highpass/lowpass/bandpass）→ `loudness_normalize_lufs`（可选，按 `targetLoudnessLufs` 综合响度归一 + `maxTruePeakDb` 真峰值上限）→ `loudness_normalize`（RMS 归一 + 真峰值上限）→ `normalize_peak`（真峰值归一）→ `fade`（边缘淡化）→ `reencode_resample`（重采样；输出统一 16-bit PCM mono WAV）→ `true_peak_limit`（如需要，淡化/重采样后的真峰值安全上限）→ `rename`（重命名记录）。

`convert` 同时在 manifest 记录输入文件名与输入 SHA-256（输入原始文件本身不入库）。

### 合规校验规则（`audio-import verify` + Go 测试）

- **禁止原始音频/游戏包入库**：`shared/audio` 拒绝 `.pak/.ucas/.utoc/.uasset/.umap/.upk/.fsb/.bank/.bnk/.wem/.mp3/.flac/...` 与疑似未处理 `.raw.` 文件，拒绝原始解包文档与 `rawGameAssetsIncluded=true`。
- **禁止未登记音频**：`shared/audio` 下所有 `.wav/.ogg/.opus` 文件必须被 manifest 引用且哈希/格式一致，否则失败。
- **工具目录零音频**：`tools/audio-import` 下禁止提交任何音频/游戏包文件；合成 fixture 只生成到临时目录。
- **来源记录完整**：每个槽位必须有来源记录与许可；`cc0` 需 `sourceUrl` + `author`；`converted-original` 需 `gameVersion` 且至少一项转换步骤。
- **槽位一致**：`slots.json` 与 `manifest.json` 槽位元数据必须一致。
- **CI**：`.github/workflows/ci.yml` 在 `go test ./...` 之外增加 `audio-import verify` 步骤，同时校验 `shared/audio` 与 `tools/audio-import`。

## 3.5 运行时总线混音/空间化/事件联动增强（#169）

#169 在既有 Web Audio 引擎上补齐 Master / SFX / UI / Voice / Ambience 总线（滑条 `gain²→dB`、0 静音并持久化）、语音独立 duck 节点（不覆盖玩家滑条、关键反馈绕过 duck）、立体声声像/距离衰减/混响、重复音采样池 + `variation` ±1 半音/±2 dB、切标签页暂停恢复、无音频设备降级提示、#154 反馈强度缩放与完整事件映射；并保持 #164 的“首次手势解锁后懒加载 WAV、失败回退程序化 DSP”契约（新增 #168 UI 槽位仍为非 key 懒加载）。详细架构、响度/真峰值验证方式、事件覆盖表、语音体验与试听清单见 `docs/dev/audio-b.md`。

## 4. 运行时音频引擎（`client/src/audio/`）

实现基于 Web Audio API，但通过 `AudioContextLike` 抽象允许注入 fake 上下文做单元测试：

- `manifest-data.ts` / `asset-urls.ts`：直接导入 `shared/audio/manifest.json` 与各 WAV 的 Vite 资源 URL（构建时作为独立文件输出，不内联到 JS）。
- `engine.ts`：`AudioEngine`
  - **加载策略**：`start()` 先加载所有 `key=true` 关键槽位；关键音就绪后再异步启动其余槽位加载，不阻塞 `start()`。`whenKeyReady()` / `whenAllReady()` 可用于测试/调试。
  - **同步兜底**：资源缺失、fetch/解码失败、或播放时槽位仍在加载中，立即用 `synthesis.ts` 的纯 JS 程序化 DSP 生成对应槽位的 fallback `AudioBuffer`，不抛异常、不崩溃；失败状态记录在 debug 状态中。
  - **声音池与并发**：全局 `maxVoices`（默认 24）与槽位 `maxConcurrent` 上限；槽位内达到上限时抢占该槽位最旧声音。
  - **优先级**：全局池满时，若新声音优先级严格高于池中最低优先级，则抢占其中最早的声音；否则丢弃新声音并计入 `totalDropped`。
  - **距离衰减**：`spatial=true` 且传入 `position` 时按监听者位置计算距离，`distance >= maxDistance` 丢弃；否则按 `ref / (ref + rolloff * (max(distance, ref) - ref))` 衰减；非空间槽位忽略距离。监听者默认原点，可用 `setListener()` 更新或通过 `PlayOptions.listener` 临时覆盖。
  - **轻量混响**：可选（默认开）单个 `ConvolverNode` + 生成的 0.45s 衰减噪声 impulse + 0.18 send；`createConvolver` 不存在或创建失败时自动降级为干声，不影响播放。
  - **音量与静音**：`setMasterVolume`、`setCategoryVolume(category, volume)`、`setMuted`，master/category 增益节点串联。
  - **用户手势解锁**：`unlock()` 必须在点击等用户手势调用栈内调用（同步触发 `AudioContext.resume()`），等待关键音就绪后标记已解锁；未解锁时 `play()` 返回 `reason: "locked"`。
  - **隐私/健壮**：无 `AudioContext` 环境（如部分测试/jsdom）优雅降级，`play()` 返回 `no-context`，不抛错。
- `AudioControls.tsx`：嵌入 `App.tsx` 面板的控件；显示上下文状态、关键音就绪数、活跃声音、兜底次数；点击「启用音效并播放关键音」按钮（`data-testid="audio-unlock"`）触发 `unlock()` 并播放关键槽位 `ui_confirm`。
- 调试 API：`window.__battlebitAudio` 暴露 `getDebugState()`（上下文状态、解锁状态、槽位加载状态、活跃声音、丢弃/抢占/兜底计数、`lastPlayed`）、`play(slotId, options)`、`unlock()`、`setMasterVolume()`、`setMuted()`；E2E 与线上排查共用。

### 测试与 E2E

- Go：`cd server && go test ./...`（`internal/audioimport` 与 `cmd/audio-import` 覆盖 WAV 编解码、合成 fixture 转换全流程、CC0/converted-original/procedural 来源校验、已提交 `shared/audio` 与生成结果逐字节同步、合规拒绝场景、CLI 端到端；#168 新增响度测量/线性度/短音频/真峰值过采样/归一与上限、变体元数据与向后兼容、53 槽位响度合规测试）。
- 客户端单测（vitest）：`client/src/audio/engine.test.ts` 覆盖音效清单/manifest、关键音优先加载、其余异步加载、缺失/失败兜底、程序化 DSP 确定性、声音池与槽位并发上限、优先级抢占/丢弃、距离衰减与超出距离、监听者位置、用户手势解锁、音量控制、混响降级、无 AudioContext 降级。
- 浏览器 E2E：`client/e2e/audio.spec.ts` + `client/playwright.audio.config.ts`（自动构建并 preview，Playwright Chromium 启动参数含 `--autoplay-policy=no-user-gesture-required`，但测试仍通过真实按钮点击手势触发解锁）。运行：

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:e2e:audio
```

验证：点击 `audio-unlock` 后 `AudioContext` 状态为 `running`、`lastPlayed.slotId === "ui_confirm"` 且 `played === true`、关键槽位全部就绪、无页面异常。

## 5. T38 扩展结果

完整 53 槽位、事件映射表、变体/节流/并发/性能预算与测试见 `docs/dev/sound-events.md`。以下为原扩展指引（保留）。

## 6. #168 程序化音效升级结果

- **槽位变化**：保留 T37/T38 的 50 个槽位 ID、类别、空间化与关键音标志不变；新增 3 个非空间 UI 槽位 `ui_ticket_warning`（票数警告）、`ui_victory`（胜利）、`ui_defeat`（失败），共 53 个；全部 `procedural` / `project-generated` / `CC0-1.0`，无原版提取、无原始文件入库。
- **合成升级**：全部合成配方改为确定性分层 DSP（高/低通与带通滤波噪声、瞬态 click/snap、基频或降频 body、机械/金属/布料/颗粒/尾音层、轻 tanh 饱和）；9 类武器开火、爆炸、破坏、脚步、UI/载具等参数按类别区分；循环音（引擎/直升机/风）用整数周期谐波 + 周期性噪声纹理保证无缝循环。
- **变体**：50 个非循环槽位声明可选 `variation`（pitchSemitones/volumeDb）；文件级变体沿用 `player_footstep` / `player_footstep_alt`。
- **响度**：全部 53 个槽位实测综合 -24.00 LUFS、真峰值 -17.93..-4.34 dBTP（上限 -1 dBTP），manifest 记录实测字段；`verify` 汇总输出合规。
- **体积**：`shared/audio` 旧 960K / 新约 1.2M（#168）；`#217` V2 音频升级后 54 槽约 1.81 MiB（46 个 CC0 录音/复合 + 8 个程序化合成），仍满足客户端 dist ≤ 15 MiB 预算；首载懒加载由 #164/T19 负责，详见 `docs/dev/v2-audio.md`。

- 在 `shared/audio/slots.json` 增加完整游戏槽位，并在 Go 合成器或 `convert` 管线中登记来源。
- 新槽位优先走 CC0 导入登记；无合适 CC0 时走 `converted-original` 转换管线（务必仅使用本地原版文件并只在临时目录保存原始输入）。
- 修改 `slots.json` 或生成配方后运行 `audio-import synthesize -dir shared/audio` 更新文件与 manifest；提交前运行 `verify` 与全部测试。
