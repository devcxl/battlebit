# V2 音频升级：高质量 CC0 录音、战场环境声与混音资产重做（#217）

- 日期：2026-12-30
- 地图：#195；任务票：#217（已认领）
- 分支：`feat/v2-audio`（基于 `main` @ `5d52905`）
- 范围：仅音频资产/导入登记/manifest/音频运行时必要映射（新环境 loop 启停与映射）/音频测试与文档；未修改 UI 组件、场景/角色/第一人称渲染、服务端规则/协议、Go 权威逻辑或地图。
- 证据：`docs/dev/v2-audio/audio-report.json`（逐槽位来源/SHA-256/大小/响度/前后频谱摘要）、`docs/dev/v2-audio/signal-evidence.json`（浏览器信号路径）、`docs/dev/v2-audio/mixer-settings.jpg`（音频设置面板截图）；完整来源/许可/原始包 SHA-256 见 `shared/audio/NOTICE.md`、`shared/audio/manifest.json`。

## 1. 目标与结果摘要

用户真实试玩反馈仍「音效难听」。本次将 53 槽中的 45 个薄/假/合成槽位替换或重做为 CC0 真实录音/分层复合（含全部 9 类武器开火、换弹、空仓、切枪、开镜、命中/爆头/击杀提示、UI 点击/确认/错误、受伤/倒地/死亡、脚步/冲刺/跳跃/落地、子弹命中肉体/世界、爆炸、部件受损/摧毁/建筑坍塌/残骸、载具引擎/旋翼/喇叭/碰撞/车载武器、手雷/医疗），并**新增第 54 槽 `ambience_battlefield`**（远处战场枪声/爆炸环境 loop）。剩余 8 个 UI 播报/胜负 sting 保持确定性程序化 DSP。

关键指标（自动化已验证，非人耳主观听感）：

| 项目 | 升级前 | 升级后 |
| --- | --- | --- |
| 槽位数 | 53 | **54**（新增 `ambience_battlefield`，ambient/loop/non-spatial） |
| CC0 录音/复合槽位 | 16 | **46** |
| 程序化槽位 | 37 | **8**（`ui_countdown`/`ui_announce`/`ui_capture`/`ui_score`/`ui_match_end`/`ui_ticket_warning`/`ui_victory`/`ui_defeat`） |
| `shared/audio` 总体积 | 1,289,620 B（1.23 MiB） | **1,896,824 B（1.81 MiB）** |
| 响度/真峰值（`audio-import verify`） | 53 资产 -25.88..-23.99 LUFS，最大 -1.05 dBTP | **54 资产 -25.01..-23.98 LUFS，最大 -1.05 dBTP [compliant]** |
| 客户端 dist | 14.33 MiB（基线推算） | **14.91 MiB（预算 ≤15 MiB，PASS）** |
| 首屏 WAV 请求 | 0 | **0（未变；全部解锁后懒加载）** |

## 2. 素材升级与来源（授权清晰：全部 OpenGameArt CC0-1.0）

未使用任何版权不明素材、CC-BY/CC-BY-SA/OGA-BY 素材或游戏提取音频；未提交原始下载包/原始输入（仅留在 `/tmp` 离线处理）。完整 raw 包 SHA-256、作者、页面 URL、使用的成员文件见 `shared/audio/NOTICE.md`；逐槽位 `sourceUrl`/`author`/`license`/`description`/`processing`/输出 `sha256` 见 `shared/audio/manifest.json`。

| 类别 | 槽位 | 主源（CC0-1.0） |
| --- | --- | --- |
| 9 类武器开火 | `weapon_fire_{rifle,carbine,pdw,smg,lsg,lmg,dmr,sniper,pistol}` | **The Free Firearm Sound Library**（Ben Jaszczak, Brian Nelson, Kevin Heras, Matthew Nanney；96 kHz/24-bit 户外近距录音：AR-15 D_32P/D_24P、PPSh P_30P、Carl Gustav M45 G_31P、Benelli Nova O_21P、AK-47 C_28P、Savage 10 T_27P、Tikka W_29P、Walther PPQ X_39P） |
| 换弹/空仓/切枪/开镜 | `weapon_reload`、`weapon_dry_fire`、`weapon_switch`、`weapon_ads` | StarNinjas 2 Gun Reloads + BMacZero gun-reload-sound-effects + HaelDB footsteps-leather-cloth-armor + hazmat-harry metal-impact-sounds + qubodup click |
| 命中/爆头/击杀 | `hit_marker`、`headshot_marker`、`kill_confirm` | hazmat-harry metal clink、qubodup dingClicks、rubberduck metal hit + 项目短促合成 ping/低频层 |
| UI 点击/确认/错误 | `ui_click`、`ui_confirm`、`ui_error` | Robin Lamb UI pack（click_2）、qubodup dingClicks（positive/negative） |
| 受伤/倒地/死亡 | `damage_taken`、`player_downed`、`player_death` | qubodup 15-vocal-male-strainhurtpainjump-sounds（真实痛呼）、hazmat-harry thud2、thebardofblasphemy 死亡人声（#199 已有 CC0） |
| 脚步/冲刺/跳/落地 | `player_footstep`、`player_footstep_alt`、`player_sprint`、`player_jump`、`player_land` | Thimras metal-footsteps-on-concrete（48 kHz/24-bit 混凝土军靴步）、HaelDB cloth/leather、项目低频 thump |
| 子弹命中 | `bullet_impact_flesh`、`bullet_impact_world` | qubodup impact（肉/石/金属）、rubberduck rock hit、hazmat-harry clink |
| 爆炸/破坏/残骸 | `explosion`、`part_damaged`、`part_destroyed`、`structure_collapsed`、`rubble_debris` | EZduzziteh explosions-4、NenadSimic muffled distant explosion、Musheran low-rumbling、rubberduck breaking/falling |
| 载具 | `vehicle_engine`、`vehicle_engine_heli`、`vehicle_horn`、`vehicle_collision`、`vehicle_weapon` | GGBotNet car-sound-effects-pack（真实引擎 loop + 喇叭）、WuxiaScrub helicopter-sfx、Musheran low-rumbling、rubberduck metal hit/falling、FFSL AK-47 弹药重音 |
| 手雷/医疗 | `grenade_throw`、`grenade_bounce`、`medical_bandage_use`、`medical_revive`、`medical_kit_place` | HaelDB cloth/leather、hazmat-harry clink/thud、qubodup dingClicks |
| 环境 | `ambience_wind`、**`ambience_battlefield`（新增）** | Bashar3A mild-wind-background-noise（真实风声）、Musheran low-rumbling、NenadSimic 远处爆炸、FFSL 枪声经合成户外混响/衰减后叠入 |

### 2.1 素材处理与听感改善手段

- **枪声**：FFSL 为 96 kHz/24-bit 立体声实测录音，左右声道呈空间去相关（部分负相关），直接混单声道会抵消低频；处理时选能量更高通道、截取单发+自然户外尾音（保留 crack/尾音），叠加项目合成的 32–95 Hz 降频低频 thump（不同武器不同基频与衰减），再经 `tanh` 软限幅压缩峰值（提高中低频能量密度，避免只靠峰值“尖而薄”），最后走 `audio-import convert`（EQ：高通 30 Hz、75 Hz lowshelf +2.5 dB、180 Hz peak +1.5 dB、2.8 kHz crack +2 dB、6.5 kHz highshelf -2 dB；归一 -24 LUFS、真峰值 ≤ -1 dBTP、22050 Hz PCM16）。9 类武器使用不同枪型/口径录音，听感区分更明显；`slots.json` 既有 `variation` 元数据 + 运行时 ±1 半音/±2 dB 限幅继续消除连发重复感。
- **换弹/切枪/武器操作**：真实换弹序列（5 个机械动作点）替换原单段长噪声；切枪=布料/皮革 + 金属 clink + click；空仓=真实机械 click + 低频体；开镜=低调布料+click。
- **命中/爆头/击杀提示**：金属 transient/真实 chime + 短促合成音，分别做高通/高架衰减（6–7 kHz -2.5~-3 dB）与不同时长/音高，保持可辨识且不刺耳。
- **爆炸/破坏**：真实爆炸录音 + 远处爆炸低频 boom + low-rumbling 底噪 + 合成 62→32 Hz sub thump，软限幅后低频占比显著提高（爆炸 <80 Hz 从 1% → 23%，80–250 Hz 从 5% → 34%）；建筑坍塌用多层 rock breaking/falling + rumble + 远爆复合，时长 1.7 s。
- **脚步**：原 Fantozzi 石步频谱偏亮（centroid ~3964 Hz，2–6 kHz 占 48%，<80 Hz 0%）；换为 Thimras 混凝土军靴步 + 布料 + 低频 thump，centroid 降至 2530 Hz，<80 Hz 11%、80–250 Hz 16%。
- **循环音**：风/战场/引擎/旋翼均用等功率交叉淡化（equal-power crossfade）做无缝 loop（首尾衔接为原始连续采样，无爆音）；环境/载具 loop 用 16000 Hz mono 控制体积；战场环境 6.0 s 循环含 6 次远处枪声与 2 次远处爆炸 + 风声/低频底噪，槽位 `volume=0.28`，GameSession 以 `options volume=0.5`（有效增益 0.14）低音量铺底，不压关键音。
- **体积控制**：枪声等关键瞬态保持 22050 Hz；环境/载具 loop 用 16000 Hz；单槽时长按“单发+尾音/循环周期”收紧，避免整体体积与 dist 预算超限。

## 3. 前后关键槽位对比（自动化信号/频谱/响度数据）

数据来自 `shared/audio` 离线 WAV 的 FFT 频段能量、峰值、crest 与 `audio-import` 响度；非人耳听感评估。完整逐槽位数据见 `docs/dev/v2-audio/audio-report.json`。

| 槽位 | 升级前（时长/大小/响度/真峰值） | 升级后（时长/大小/响度/真峰值） | 频谱变化（前 → 后，FFT 能量占比） |
| --- | --- | --- | --- |
| `weapon_fire_rifle` | 0.90 s / 39,734 B / -23.99 LUFS / -7.63 dBTP | 1.10 s / 48,554 B / -24.01 LUFS / -1.91 dBTP | centroid 2124→1525 Hz；<80 Hz 0%→13%；2–6 kHz 48%→18%；中频 46%→58% |
| `weapon_fire_pistol` | 0.34 s / 15,038 B / -25.41 / -1.08 | 0.80 s / 35,324 B / -25.01 / -1.08 | centroid 3159→1648 Hz；<80 Hz 4%→20%；中频 38%→41% |
| `weapon_fire_carbine` | 0.28 s 合成 / 12,392 B / -24.00 / -13.31 | 1.00 s / 44,144 B / -24.00 / -3.18 | 真实 AR-15 录音替代合成 |
| `weapon_fire_sniper` | 0.72 s 合成 / 31,796 B / -24.00 / -11.23 | 1.35 s / 59,580 B / -24.35 / -1.07 | 真实 Tikka .30-06 近距录音+thump |
| `weapon_reload` | 1.45 s / 63,990 B / -24.88 / -1.05 | 1.25 s / 55,170 B / -23.99 / -2.37 | 真实多步换弹（air 20%→13%，中低频增强） |
| `hit_marker` | 0.08 s 合成 / 3,352 B / -24.00 / -13.06 | 0.11 s / 4,896 B / -23.99 / -12.05 | 金属 clink+双音 ping，centroid 2421→3864 Hz（高频占比受控 -2.5 dB shelf） |
| `headshot_marker` | 0.13 s 合成 / 5,778 B / -24.00 / -14.69 | 0.17 s / 7,542 B / -24.00 / -11.26 | 真实 chime+金属 snap+高频 ping，高架 -3 dB |
| `kill_confirm` | 0.24 s 合成 / 10,628 B / -24.00 / -17.81 | 0.42 s / 18,566 B / -24.01 / -8.27 | 真实双 chime+低频体，延音更长 |
| `ui_click` | 0.06 s 合成 / 2,690 B / -24.00 / -10.56 | 0.14 s / 6,218 B / -23.99 / -10.69 | 真实 UI click |
| `ui_confirm` | 0.22 s 合成 / 9,746 B / -24.00 / -15.95 | 0.36 s / 15,920 B / -24.04 / -6.06 | 真实 chime（高架衰减避免刺耳） |
| `player_footstep` | 0.37 s / 16,490 B / -23.99 / -5.02 | 0.22 s / 9,746 B / -24.02 / -5.52 | centroid 3964→2530 Hz；<80 Hz 0%→11%；2–6 kHz 48%→27% |
| `player_sprint` | 0.55 s / 24,300 B / -25.88 / -1.05 | 0.38 s / 16,802 B / -24.01 / -5.29 | 重型军靴+thump（centroid 3665→2240 Hz） |
| `explosion` | 2.60 s / 114,704 B / -24.00 / -3.22 | 2.00 s / 88,244 B / -24.00 / -9.19 | centroid 3276→812 Hz；<80 Hz 1%→23%；80–250 Hz 5%→34%；crest 19.6→11.9 dB |
| `structure_collapsed` | 1.45 s 合成 / 63,990 B / -24.00 / -12.10 | 1.70 s / 75,014 B / -24.00 / -2.14 | 真实多层坍塌+rumble+远爆 |
| `ambience_wind` | 1.00 s 合成循环 / 44,144 B / -24.00 / -11.94 | 4.10 s 真实风声 loop / 131,244 B / -24.08 / -1.06 | 真实风声，16 kHz 无缝 loop |
| `ambience_battlefield` | —（新增） | 6.00 s / 192,044 B / -24.02 / -8.09 | 远处枪声/爆炸+风/低频底噪，16 kHz 无缝 loop |
| `vehicle_engine` | 1.00 s 合成 / 44,144 B / -24.00 / -14.39 | 2.00 s 真实引擎 loop / 64,044 B / -24.03 / -12.19 | 真实引擎+rumble，16 kHz 无缝 loop |
| `vehicle_engine_heli` | 1.00 s 合成 / 44,144 B / -24.00 / -10.21 | 2.45 s 真实直升机录音 loop / 78,444 B / -24.02 / -9.79 | 真实旋翼录音，16 kHz 无缝 loop |
| `vehicle_horn` | 0.60 s 合成 / 26,504 B / -24.00 / -17.93 | 0.50 s 真实喇叭 / 22,094 B / -24.00 / -7.82 | 真实汽车喇叭录音 |

## 4. 运行时与契约兼容

- **新增环境 loop**：`shared/audio/slots.json` + `manifest.json` 新增 `ambience_battlefield`（`category=ambient`、`loop=true`、`spatial=false`、`volume=0.28`、`priority=2`、`maxConcurrent=1`）；`client/src/audio/asset-urls.ts` 映射资源 URL；`client/src/audio/event-mapping.ts` 登记 `ambience_battlefield` 事件映射。
- **GameSession 播放入口**（仅音频运行时映射）：`client/src/net/game-client.ts` 在已连接对局中与 `ambience_wind` 一同启动 `ambience_battlefield`（`volume: 0.5`，有效增益约 0.14），断线/离开/死亡等沿用 `stopAudioLoops()` 停止并清理；静音/切后台沿用现有 named-loop 的静音停止、取消静音 reconcile、`visibilitychange` suspend/resume 逻辑，不新增 AudioBuffer/节点分配。
- **懒加载/首屏零 WAV**：#164 契约未变；新 slot `key=false`，页面加载/解锁前不请求任何 WAV；解锁后关键 5 槽优先加载，其余（含 54 槽与 `ambience_battlefield`）异步懒加载；单槽失败/未就绪仍回退 `synthesis.ts` 确定性 DSP（新 slot 按 ambient 类别生成 fallback）。
- **schema/verify 兼容**：54 槽全部满足既有 `battlebit.audio-slots/v1` / `battlebit.audio-manifest/v1`；`variation` 元数据/总线/优先级/空间化/循环/并发字段未破坏；`audio-import verify` 校验 slots/manifest 同步、文件 SHA-256/格式/响度/来源许可与无原始音频；Go `TestSynthDeterminismAndCommittedSharedAudioSync` 通过（剩余 8 个 procedural 槽位与生成结果逐字节一致，46 个 CC0 槽位由 VerifyAudioDir 校验）。客户端 `loudness.test.ts` 已更新为 54 槽/46 CC0/8 procedural 合同。

## 5. 自动化验证与证据

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 音频合规/响度/许可 | `cd server && go run ./cmd/audio-import verify -dir ../shared/audio -tools ../tools/audio-import` | 通过：`54 assets measured, integrated -25.01..-23.98 LUFS (target -24±2 LUFS), max true peak -1.05 dBTP (ceiling -1.0 dBTP) [compliant]`；slots/manifest 同步、hash/来源/许可合规；tools 目录零音频 |
| Go 测试/构建 | `cd server && go test ./... && go build ./...` | 全部包 `ok`（含 audioimport、协议 golden）；构建通过 |
| 客户端类型检查 | `npm run typecheck` | 通过 |
| 客户端单测 | `npm test -- run` | **122 files / 696 tests passed** |
| 客户端构建 | `npm run build` | 通过（54 WAV 仍为独立资源、未内联 JS） |
| 性能预算 | `npm run perf:budget` | **5 项全 PASS**：dist **14.91 MiB**（≤15 MiB）、entry 459.4 KiB gzip、entry+map/model 930.5 KiB gzip、无 15MB JSON、最大非语音 JS 784.6 KiB |
| 浏览器 audio E2E | 独立 `vite preview` 端口 4391（未触碰共享栈/密钥/`.env`），`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_AUDIO_URL=http://127.0.0.1:4391 E2E_AUDIO_EVIDENCE_DIR=../docs/dev/v2-audio npx playwright test --config playwright.audio.config.ts` | **6 passed**（懒加载零首屏 WAV/关键音优先、事件映射/音量静音、500 回退 DSP、总线/变体/声像/ducking/反馈缩放/可见性暂停恢复+信号证据、无 WebAudio 降级、#184 触发补齐含 ambience/vehicle loops） |
| 浏览器 voice E2E | 独立 preview 端口 4392，`E2E_VOICE_URL=http://127.0.0.1:4392 npx playwright test --config playwright.voice.config.ts` | **6 passed**（loopback/双标签 WS 回退/RNNoise 回退/Opus 不可用/麦克风拒绝） |

浏览器信号证据 `docs/dev/v2-audio/signal-evidence.json`（headless Chromium + SwiftShader，独立 preview）：
- Master 后 Analyser 数字采样峰值：`peakBefore=0.33095 → mute 后 0 → unmute 后 0.26551`（数字采样峰值，不是 BS.1770 真峰值/综合响度；用于信号路径/静音恢复验证）；
- 总线：SFX 滑条 0.5 → gain 0.25 → -12.04 dB；Master 0.8 → gain 0.64；刷新持久化；
- 空间：右 pan +0.75 / 左 -0.75；变体超限限幅为 ±1 半音 / ±2 dB；ducking 不覆盖玩家滑条；反馈缩放下限 0.4；可见性暂停 `play` 返回 `paused`、恢复后 `ui_confirm` 播放成功。
- `docs/dev/v2-audio/mixer-settings.jpg`：真实浏览器音频设置面板截图（1280×720 JPEG q72）。`docs/dev/audio-triggers/trigger-evidence.json` 为本次 E2E 重跑更新。

注：首次将 audio 与 voice E2E 并行运行时，CPU 资源竞争导致运行 90 s 的 mixer 用例超时；单独顺序重跑 audio E2E 6 项全部通过（voice E2E 也单独 6 项通过），无代码改动。

## 6. 人工试听要点（本环境无扬声器/耳机，**未验证主观听感**）

> 以下「自动化已验证」只证明响度/真峰值/频谱/信号路径/事件映射与无异常；**是否好听、是否有真实 FPS 冲击力仍必须由人耳确认**。本环境无真实音频输出设备，不能宣称主观听感通过。

| # | 场景 | 自动化已验证 | 需人工试听 ⚠ |
| --- | --- | --- | --- |
| 1 | 逐槽试听 9 类开火（`weapon_fire_*`） | 真实 96 kHz/24-bit 录音派生、-24±2 LUFS、真峰值 ≤-1 dBTP、<80 Hz 13–21%（步枪/手枪/狙击）、crack/中频保持 | 步枪/卡宾/PDW/SMG/LSG/LMG/DMR/狙击/手枪是否各有辨识度；是否有低频 thump 与户外尾音、不薄不假不刺耳；连发（variation ±1 半音/±2 dB）是否不重复不疲劳 |
| 2 | 换弹/空仓/切枪/开镜 | 真实机械序列/click 复合、-24 LUFS、高架衰减 | 换弹动作点是否清晰自然；空仓/切枪是否干瘪或过响；开镜是否过频 |
| 3 | 命中/爆头/击杀提示 | 金属/真实 chime + 合成 ping、高架 -2.5~-3 dB、短时长 | 三者是否容易区分、爆头是否尖锐刺耳、击杀是否满足且不盖过枪声 |
| 4 | UI 点击/确认/错误 | 真实 UI click/chime、-24 LUFS | 点击是否清脆不廉价；确认/错误是否悦耳、不刺耳；首音延迟可接受 |
| 5 | 受伤/倒地/死亡 | 真实痛呼 + thud + 低频层 | 痛呼是否自然不夸张；倒地/死亡是否有重量感、与枪声层次分明 |
| 6 | 脚步/冲刺/跳/落地 | 混凝土军靴步+布料+thump，centroid 3964→2530 Hz | 是否像军靴踩地而非塑料/石头；草地/室内若有差异（当前单一材质）是否可接受；落地冲击是否合适 |
| 7 | 爆炸/建筑坍塌/残骸 | 爆炸 <80 Hz 23%、80–250 Hz 34%，crest 19.6→11.9 dB；坍塌/残骸真实多层 | 爆炸是否有胸腔低频冲击且不糊不削波；坍塌是否宏大；近爆/远爆层次 |
| 8 | 战场环境 loop + 风声 | 6 s/4.1 s 无缝交叉淡化、有效增益 0.14/0.19、首屏零 WAV、解锁后懒加载、断线停止 | 远处交火/爆炸是否让战场“有生命”但低音量不压关键音；循环是否有可察觉重复/接缝/抽吸；切后台恢复是否自然 |
| 9 | 载具引擎/旋翼/喇叭/碰撞/车载武器 | 真实引擎/直升机录音 loop、真实喇叭、无爆音接缝；GameSession loop 启停单测 | 引擎/旋翼是否连续无明显接缝、速度音量变化是否自然；喇叭是否有辨识度；碰撞/车载武器是否有重量 |
| 10 | 整体混音与语音 duck | 总线 sliders、duck -6/-9 dB、关键反馈旁路、Master limiter | 多人交火+语音时是否平衡、关键反馈不被淹没、duck 无抽吸、长时间游玩是否疲劳 |

## 7. 未验证项与限制

1. **主观听感未验证**：无真实扬声器/耳机/手机外放，无法验证“是否好听/是否够真实”；以上所有听感结论只能由人工试听后确认。当前素材为 CC0 公开录音+离线 DSP 复合，不是商业 3A 录音棚素材。
2. **响度测量限制**：`audio-import verify` 使用项目 Go 纯标准库 BS.1770 风格近似（K-weighting + 400 ms/100 ms 门限 + 4× 过采样 sinc 真峰值），不是认证参考表；完整 54 槽/混音后综合响度未用硬件回采。
3. **环境/载具 loop 采样率**：为控制 dist 体积（15 MiB 预算）使用 16000 Hz mono，高频细节低于 22.05 kHz 槽位；听感是否足够需人耳确认。
4. **单材质脚步**：未区分草地/雪地/金属等表面（当前全部使用混凝土军靴步+布料；场景无表面类型事件传入音频层）；如需表面感知需后续任务/协议扩展。
5. **枪声变体**：每个武器槽位为单文件+运行时 `variation`（±1 半音/±2 dB 硬限幅）；未做多 take 采样池（schema/verify 每槽单 file，新增多文件需扩展契约），长连发重复感需人工试听确认。
6. **未接入玩法槽位**：`grenade_throw`/`grenade_bounce` 仍无手雷玩法（#184 保留映射/调试），本次仅升级其素材；载具碰撞仍为客户端速度骤降启发式；载具喇叭仍为本地反馈。
7. **本票未运行**：未在共享全栈/双客户端实机对局中录制混音（只做独立 preview 的自动化 E2E 与单资产离线测量）；未改 UI/场景/角色/第一人称/服务端规则/协议；未合并/关闭 #217/#195。

## 8. 复现/维护提示

- 素材导入必须保留 `shared/audio/manifest.json` 的逐槽位来源/许可/SHA-256/处理步骤；新增 CC0 源请更新 `shared/audio/NOTICE.md` 并遵循 `docs/dev/guides/cc0-asset-policy.md`。
- `audio-import synthesize` 会按 `slots.json` 重生成全部槽位并覆盖 CC0 槽位；修改 `slots.json` 后需重新用 `audio-import convert -source-kind cc0` 导入所有 CC0 槽位（本次 46 个）并执行 `verify` 与 Go 测试。
- 若新增游乐器/环境/事件槽位，请同步 `slots.json`、`manifest.json`、`asset-urls.ts`、`event-mapping.ts`、`loudness.test.ts` 与 Go `slots_test.go` 覆盖要求。
