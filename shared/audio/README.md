# shared/audio

多人版音效资产目录（T37，策略见 ADR-9 与规格 §5.7）。

## 内容

- `slots.json`：音效槽位清单（`schemaVersion: battlebit.audio-slots/v1`），定义槽位 id、类别、是否关键音（`key`）、是否循环、是否空间化、并发上限、优先级、参考距离/最大距离/滚降、音量与合成配方。
- `manifest.json`：`battlebit.audio-manifest/v1`，逐槽位记录槽位元数据、音频文件相对路径、SHA-256、格式（WAV/PCM s16le、采样率、时长、峰值）、来源类型/来源说明/许可与处理步骤，以及合规声明（`rawGameAssetsIncluded=false`）。
- `<slot>.wav`：项目内程序化 DSP 合成音频（#168 升级后 53 个槽位，均为程序化 DSP 分层合成）。

## 当前资产来源与许可

当前所有槽位音频均由 `server/cmd/audio-import synthesize` 依据 `slots.json` 中的 `synth` 配方**确定性程序化合成**，不包含任何外部采样或游戏提取音频：

- `source.type = "procedural"`
- `source.origin = "project-generated"`
- `source.author = "battlebit project"`
- `source.license = "CC0-1.0"`（https://creativecommons.org/publicdomain/zero/1.0/）
- 每个文件的 SHA-256 与处理步骤（分层合成配方、响度归一/真峰值上限、编码）记录在 `manifest.json`。
- 响度：全部程序化槽位综合响度 -24 ± 2 LUFS、真峰值 ≤ -1 dBTP（BS.1770 风格 K-weighting + 400ms/100ms 门限 + 4× 过采样 sinc 真峰值；短于 400ms 提示音按整段单块近似），实测值记录在 `asset.format.integratedLufs/truePeakDb/loudnessMethod`。
- 变体：非循环槽位在 `slots.json`/`manifest.json` 带可选 `variation: { pitchSemitones, volumeDb }` 元数据，供运行时对重复播放做 ±变调/±音量抖动（T19 契约，向后兼容）；文件级变体如 `player_footstep` / `player_footstep_alt`。

这些合成音频作为原创作品以 CC0-1.0 献给公有领域，详见 `LICENSE.md`。

T38 已扩展完整槽位集（见 `docs/dev/sound-events.md`）；后续替换/增加槽位时：优先登记 CC0 资源（`source.type="cc0"`，必须记录 `sourceUrl`、`author`、`license: CC0-1.0`、SHA-256）；无合适 CC0 时用 `tools/audio-import` 将本地原版音效离线转换/处理为 `converted-original`（记录 `gameVersion` 与处理步骤）。原始解包音频、游戏包与解包工具不得入库。

## 校验

```bash
cd server
go run ./cmd/audio-import verify \
  -dir ../shared/audio \
  -tools ../tools/audio-import
```

CI 在 `go test ./...` 与上述 verify 步骤中校验文件哈希、manifest 槽位同步、来源/许可记录与原始资产禁用规则。

## 重新生成

```bash
cd server
go run ./cmd/audio-import synthesize -dir ../shared/audio
```

测试会校验已提交的 `<slot>.wav` 与 `manifest.json` 与生成结果逐字节一致；修改 `slots.json` 后需重新运行 `synthesize`。
