# tools/audio-import

离线音效导入、转换、程序化合成与 manifest 校验工具链（T37 / ADR-9 / 规格 §5.7）。

工具实现位于 `server/internal/audioimport`（schema、校验、处理管线、合成与验证）与 `server/cmd/audio-import`（CLI），随 `cd server && go test ./...` / `go build ./...` 在 CI 中自动验证。

## 合规边界

- **原始音频不入库、不分发**：从本地 BattleBit 原版游戏离线提取的原始音频、游戏包（`.pak/.ucas/.utoc/.uasset/.upk/.fsb/.bank/...`）、解包工具以及未处理的原始音频 fixture 都不得提交到仓库，也不得打包进构建产物。
- 本目录**不提交任何音频文件**：`fixtures/synthetic_tone.spec.json` 只是合成 fixture 的参数描述，测试与手动示例通过 `audio-import fixture` 将其生成到临时目录（如 `/tmp`）。
- `shared/audio/` 只保留项目自有音频数据、manifest 与许可证说明（当前 54 槽：46 个 CC0 录音/复合 + 8 个程序化合成；来源明细见 `shared/audio/NOTICE.md` 与 `docs/dev/v2-audio.md`）：
  - `cc0`：登记来源 URL、作者、许可 `CC0-1.0` 与 SHA-256；
  - `converted-original`：本地原版音效离线转换/处理产物，必须记录 `gameVersion` 与至少一项转换处理步骤（重编码/裁剪/变调/EQ/响度归一/去尾/重命名等），不包含原始输入；
  - `procedural`（`origin: project-generated`）：项目内程序化 DSP 合成，以 `CC0-1.0` 献给公有领域。
- `audio-import verify` 拒绝：禁止扩展名的原始/游戏包文件、疑似未处理的 `.raw.` 文件、未被 manifest 引用的音频文件、缺失或非法来源记录/许可、manifest 与文件哈希不一致、原始解包文档、`compliance.rawGameAssetsIncluded=true`，以及 `slots.json` 与 manifest 槽位元数据不一致。
- 原版音效转换/处理降低相似度但不保证不构成版权侵权；公开发布或商业化前需做授权与法务评估（见 ADR-9 与 manifest 的 `riskNotice`）。

## 目录

```text
tools/audio-import/
├── audio-import.sh                          # 薄封装脚本（调用 Go CLI）
├── config/convert.example.json              # 转换处理配置示例
├── fixtures/synthetic_tone.spec.json        # 合成 fixture 参数描述（非音频文件）
└── README.md
```

`shared/audio/` 包含 `slots.json`（槽位清单）、`manifest.json`（逐槽位来源/许可/SHA-256/处理步骤/格式）与对应的 `<slot>.wav`。

## 使用

从仓库根目录运行：

```bash
# 1) 生成合成 fixture 原始 WAV 到临时目录（不要写入仓库）
./tools/audio-import/audio-import.sh fixture \
  -spec tools/audio-import/fixtures/synthetic_tone.spec.json \
  -out /tmp/raw-fixture.wav

# 2) 走 converted-original 转换管线 -> 处理后的 WAV + manifest
./tools/audio-import/audio-import.sh convert \
  -in /tmp/raw-fixture.wav \
  -out /tmp/audio-out/weapon_fire_example.wav \
  -manifest /tmp/audio-out/manifest.json \
  -config tools/audio-import/config/convert.example.json \
  -source-kind converted-original \
  -game-version 2.2.5-hotfix \
  -slot weapon_fire_rifle

# 3) 校验输出目录（哈希、来源、合规）
./tools/audio-import/audio-import.sh verify -dir /tmp/audio-out

# 4) CC0 资源导入登记示例（需提供来源 URL 与作者）
./tools/audio-import/audio-import.sh convert \
  -in /tmp/cc0-source.wav \
  -out shared/audio/example.wav \
  -manifest shared/audio/manifest.json \
  -source-kind cc0 \
  -source-url "https://example.org/asset" \
  -author "Author Name" \
  -license CC0-1.0 \
  -slot example_slot

# 5) 重新生成项目内程序化 CC0 资源与 manifest（共享数据源为 shared/audio/slots.json）
./tools/audio-import/audio-import.sh synthesize -dir shared/audio

# 6) 校验 shared/audio 与 tools 合规（CI 门禁）
./tools/audio-import/audio-import.sh verify \
  -dir shared/audio \
  -tools tools/audio-import

# 检查 WAV 元数据
./tools/audio-import/audio-import.sh inspect -in shared/audio/ui_confirm.wav
```

也可以直接在 `server/` 下运行 `go run ./cmd/audio-import ...`。

## 处理管线（converted-original）

配置示例见 `config/convert.example.json`（使用 `targetLoudnessLufs: -24` + `maxTruePeakDb: -1`），固定执行顺序：

| 阶段 | 配置字段 | 说明 |
| --- | --- | --- |
| 裁剪 | `trimStartSeconds` / `trimEndSeconds` | 按秒裁剪首尾（`trimEndSeconds=0` 到结尾） |
| 去尾 | `tailThresholdDb` / `tailPaddingMs` | 从末尾找到最后一个高于阈值（dBFS）的采样点，保留 padding 后截断静音/低电平尾巴 |
| 变调 | `pitchSemitones` | 变速重采样变调，同时改变时长 |
| EQ | `eq[]` | biquad：`peak` / `lowshelf` / `highshelf` / `highpass` / `lowpass` / `bandpass` |
| 响度归一 | `targetLoudnessLufs` / `maxTruePeakDb` / `normalizeRmsDb` / `maxPeakDb` / `normalizePeakDb` | 综合响度归一（BS.1770 风格，目标 -24±2 LUFS）+ 真峰值上限（≤ -1 dBTP）；也支持原有 RMS/峰值归一（均按真峰值上限约束，0.05 dB 量化余量） |
| 淡入淡出 | `fadeInMs` / `fadeOutMs` | 余弦边缘淡化，避免爆音 |
| 重编码/重采样 | `targetSampleRate` | 线性重采样；输出统一为 16-bit PCM mono WAV |
| 重命名 | `rename` | 记录输出文件名变更步骤 |

每一步都会写入 manifest 的 `asset.processing`；`convert` 同时在 manifest 记录输入文件名与输入 SHA-256（原始输入本身不入库）。

## 合成 fixture 与程序化资源

- `fixture` 从 `battlebit.audio-fixture-spec/v1` 参数确定性生成合成原始 WAV（含前导静音、正弦音与低电平噪声尾巴），仅用于验证裁剪/去尾/变调/EQ/归一/重编码流程；输出应放在临时目录。
- `synthesize` 读取 `shared/audio/slots.json` 中每个槽位的 `synth` 配方，确定性分层合成 16-bit PCM mono WAV，执行 `loudness_normalize_lufs`（综合 -24 LUFS、真峰值上限 -1 dBTP）并写入 `shared/audio/manifest.json`；所有合成文件来源登记为 `procedural` + `origin: project-generated` + `license: CC0-1.0` + SHA-256 + 实测响度字段（`integratedLufs`、`truePeakDb`、`loudnessMethod`）。
- `slots.json`/`manifest.json` 支持可选 `variation: { pitchSemitones, volumeDb }`（非循环重复音槽位的运行时 ±变调/±音量抖动元数据，T19 契约，向后兼容）。
- `verify` 重算响度/真峰值并强制校验（程序化槽位 -24±2 LUFS、全部已记录资产真峰值 ≤ -1 dBTP），输出汇总行；`inspect` 输出单文件 `integrated`/`truePeak`/`shortClip`/方法与合规判定。

## 测试

```bash
cd server
go test ./...
```

测试仅使用临时目录与合成 fixture，不读取任何原版游戏文件。覆盖：

- WAV 编解码与错误输入；
- 合成 fixture 的完整 `trim -> trim_tail -> pitch_shift -> eq -> loudness_normalize -> fade -> resample -> rename` 流程及 manifest 校验；
- CC0 / converted-original / procedural 来源与许可校验、转换步骤要求；
- `shared/audio` 已提交文件与 manifest 与 `synthesize` 输出保持同步；
- `verify` 拒绝未引用音频、禁止扩展名/游戏包、哈希不一致、缺失文件、原始解包文档与槽位元数据漂移；
- `tools/audio-import` 不允许提交音频 fixture。
