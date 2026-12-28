# shared/audio

多人版音效资产目录（T37，策略见 ADR-9 与规格 §5.7）。

## 内容

- `slots.json`：音效槽位清单（`schemaVersion: battlebit.audio-slots/v1`），定义槽位 id、类别、是否关键音（`key`）、是否循环、是否空间化、并发上限、优先级、参考距离/最大距离/滚降、音量与合成配方。
- `manifest.json`：`battlebit.audio-manifest/v1`，逐槽位记录槽位元数据、音频文件相对路径、SHA-256、格式（WAV/PCM s16le、采样率、时长、峰值）、来源类型/来源说明/许可与处理步骤，以及合规声明（`rawGameAssetsIncluded=false`）。
- `<slot>.wav`：当前初始槽位的项目内程序化 DSP 合成音频（T38 扩展后 50 个槽位，均为程序化 DSP 合成）。

## 当前资产来源与许可

当前所有槽位音频均由 `server/cmd/audio-import synthesize` 依据 `slots.json` 中的 `synth` 配方**确定性程序化合成**，不包含任何外部采样或游戏提取音频：

- `source.type = "procedural"`
- `source.origin = "project-generated"`
- `source.author = "battlebit project"`
- `source.license = "CC0-1.0"`（https://creativecommons.org/publicdomain/zero/1.0/）
- 每个文件的 SHA-256 与处理步骤（合成配方、归一化、编码）记录在 `manifest.json`。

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
