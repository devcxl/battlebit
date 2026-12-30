# shared/audio

多人版音效资产目录（T37，策略见 ADR-9 与规格 §5.7）。

## 内容

- `slots.json`：音效槽位清单（`schemaVersion: battlebit.audio-slots/v1`），定义槽位 id、类别、是否关键音（`key`）、是否循环、是否空间化、并发上限、优先级、参考距离/最大距离/滚降、音量与合成配方。
- `manifest.json`：`battlebit.audio-manifest/v1`，逐槽位记录槽位元数据、音频文件相对路径、SHA-256、格式（WAV/PCM s16le、采样率、时长、峰值）、来源类型/来源说明/许可与处理步骤，以及合规声明（`rawGameAssetsIncluded=false`）。
- `<slot>.wav`：项目内程序化 DSP 合成音频（#168 升级 53 槽；#217 V2 音频升级后 54 槽：46 个 CC0 录音/复合 + 8 个程序化合成）。

## 当前资产来源与许可

### 真实 CC0 采样/复合槽位（#199 16 个 + #217 升级后共 46 个）

- #199 首批 16 槽（OpenGameArt CC0-1.0）：`weapon_fire_rifle`、`weapon_fire_pistol`、`weapon_reload`、`weapon_dry_fire`、`weapon_switch`、`bullet_impact_flesh`、`bullet_impact_world`、`damage_taken`、`player_downed`、`player_death`、`player_footstep`、`player_footstep_alt`、`player_sprint`、`explosion`、`part_destroyed`、`rubble_debris`。
- #217 V2 音频升级后再替换/复合 29 个原程序化槽位（9 类武器开火全部、命中/爆头/击杀、UI 点击/确认/错误、开镜、跳/落地、部件受损/坍塌、载具引擎/旋翼/喇叭/碰撞/车载武器、手雷/医疗），并**新增第 54 槽 `ambience_battlefield`**（远处战场环境 loop）；共 **46 个 CC0 来源槽位**（真实录音 + 项目合成低频/尾音层），来源见 `NOTICE.md`，逐槽位作者/URL/许可/处理步骤/响度/SHA-256 见 `manifest.json` 与 `docs/dev/v2-audio.md`。
- 其余 **8 个 UI 播报/胜负 sting 槽位**仍为程序化 DSP 合成（`ui_countdown`、`ui_announce`、`ui_capture`、`ui_score`、`ui_match_end`、`ui_ticket_warning`、`ui_victory`、`ui_defeat`）：`source.type=procedural`、`origin=project-generated`、`author=battlebit project`、`license=CC0-1.0`，逐字节确定性由 Go 测试校验。
- 响度：全部 54 槽综合 -24±2 LUFS（实测 -25.01..-23.98）、真峰值 ≤ -1 dBTP（最大 -1.05 dBTP）；`audio-import verify` 重算校验。
- 首屏零 WAV / 解锁后懒加载 / 失败回退程序化 DSP 契约未变；页面加载不请求任何音频，解锁后关键 5 槽优先，其余（含 `ambience_battlefield`）异步加载。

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

测试会校验已提交的程序化槽位 `<slot>.wav` 与 `manifest.json` 条目与生成结果逐字节一致；CC0 槽位由 `audio-import verify` 校验 hash/格式/响度/来源。注意：`synthesize` 会重新生成全部槽位并覆盖 CC0 槽位，修改 `slots.json` 后若要保留 CC0 槽位，需重新用 `audio-import convert`（`-source-kind cc0`）导入这些槽位。
