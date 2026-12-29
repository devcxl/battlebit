# 视觉重构验收 — 关键机位对比、预算与试玩回归（#152）

- 验收基线：最新 `main`（`ccf0eb0`，已含 #150 视觉 A PR #175、#151 视觉 B PR #177、#164 性能拆包 PR #178、#157/#158 UI/HUD PR #176/#179）
- 关联：#139（地图）、#142/#146/#148（决议）、#150/#151（视觉实施）、#164（懒加载/紧凑数据）
- 证据目录：`docs/dev/visual-acceptance/`（21 张 960×540 JPEG + `visual-acceptance.json` + `render-benchmark.json` + `loading-budget.json`，约 1.1 MB）
- 复现脚本：`client/scripts/visual-acceptance.mjs`（新增）、`client/scripts/render-benchmark.mjs`（支持 HTTPS 本地 Compose base）、`client/scripts/loading-budget.mjs`

## 1. 结论

**验收通过（范围：本机 headless Chromium + SwiftShader 软件 WebGL + 本地独立 Compose 栈）**。

- 视觉 A（2km 场景/天空/光照/材质/预算）与视觉 B（程序化模型/第一人称手部/ADS/动画）在最新紧凑懒加载 + 新 UI/HUD 管线下仍正确呈现：登录 → 快速加入 → 第一人称 hip/ADS/开火/换弹/切枪 → 2km 关键机位 → 旧 400m 调试房均走通；页面/控制台错误、失败请求、HTTP 错误均为 0，模型无 fallback、无加载错误；紧凑地图/模型按需请求且未请求原始 15MB 包。
- 预算计数：渲染基准 256 实体 + 80 破坏部件/3 坍塌压力场景下 **draw calls max 80（<400）、可见三角形 max 246,642（<600k）**；`low` 档后处理关闭且全面达标。**high/medium 后处理 p95 在 SwiftShader 下仍 >2ms（520–730ms），真机 GPU 帧率/后处理 ≤2ms 未验证**（本机无独立 GPU，SwiftShader 帧率不代表硬件目标）。
- 无阻塞性缺口。本报告剩余未验证项需真机 GPU 与真实扬声器签收。

## 2. 独立 Compose 栈与环境

未触碰共享 `battlebit` 栈（其占用 80/443/4433），使用独立 project `bb-t152` 与 `/tmp/opencode/bb152.env`（由 `/tmp/opencode/bbplay.conf` 复制并改端口；密钥仅存 `/tmp`，未输出/未入库）：

| 配置 | 值 |
| --- | --- |
| Compose project | `bb-t152` |
| Host 端口 | HTTP 18080 / HTTPS 18443 / WebTransport UDP 14433 |
| `GAME_ROOM_PRESET`（2km 验收） | `conquest-256`（`saltline-2km` / 256 人） |
| `GAME_ROOM_PRESET`（旧 400m E2E） | `debug-400m` + `GAME_ROOM_MAX_PLAYERS=32` + `GAME_MATCH_DURATION_SECONDS=75` + `GAME_ROOM_EMPTY_RECLAIM_DELAY=600s` |
| 浏览器 | `/usr/bin/chromium` headless + ANGLE SwiftShader（`--use-angle=swiftshader --enable-unsafe-swiftshader`） |

> 旧 400m 调试房回归按现有 E2E 方式：同一独立栈重建 `game` 服务切换 preset/短对局配置后运行 `playwright.playable.config.ts`；`GAME_ROOM_MAX_PLAYERS`/对局时长/空房回收需按 E2E 要求覆盖，否则默认 256/1800s/30s 会不满足 32 人调试房测试（属测试栈配置，不是应用回归）。

## 3. 最新 after 截图与前后对比

同机位、同曝光（`?quality=high`、ACES 曝光 1.0、960×540 JPEG 80）。历史 before/after 保留在 `docs/dev/visual-a/`、`docs/dev/visual-b/`；本次补充最新 main 的 after 与真实试玩验收截图：

| 机位/状态 | 最新 main after（本目录） | 对照基线 | 结果 |
| --- | --- | --- | --- |
| 2km 鸟瞰 `overview` | `saltline-2km-high-overview.jpg` | `visual-a/before-saltline-2km-high-overview.jpg` / `after-...` | 23 draws / 36,920 tris，256/256 逻辑 chunk，地形层次/道路/远山/天空正常 |
| 蓝方出生区 | `saltline-2km-high-blue-spawn.jpg` | `visual-a/*-blue-spawn.jpg` | 21 draws / 81,976 tris，道路/地表/树/远山无缺块 |
| 红方出生区 | `saltline-2km-high-red-spawn.jpg` | 与蓝方镜像 | 21 draws / 81,976 tris |
| 地图中心 | `saltline-2km-high-center.jpg` | `visual-a` 清单 | 17 draws / 98,360 tris，104/256 可见 chunk |
| 据点 A–E | `saltline-2km-high-cp-{a,b,c,d,e}.jpg` | `visual-a` cp-a/cp-c | 11–15 draws / 51k–98k tris；建筑材质/道路进入据点/标线正常 |
| 地面近景（cp-a） | `saltline-2km-high-ground-cp-a.jpg` | — | 12 draws / 88,120 tris；道路虚线与地面细节贴合，第一人称 M4A1 手部/武器正常 |
| 256 实体角色近景 | `saltline-2km-high-character-closeup.jpg` | `visual-b/before-character-closeup.jpg` / `after-...` | 5 兵种分区配色/头盔装备/队伍臂章可辨，无整身队伍色；无 fallback |
| 256 实体载具近景 | `saltline-2km-high-vehicle-closeup.jpg` | `visual-b/*-vehicle-closeup.jpg` | APC/卡车/直升机轮廓与识别条/轮组正常，无 fallback |
| 第一人称 hip | `play-02-joined-hip.jpg`（真实快速加入，含新 HUD） | `visual-b/before-fp-hip-m4a1.jpg` / `after-...` | M4A1 352 verts / 178 tris、双手 168 tris、水平 FOV 90°；新 HUD 正常 |
| 第一人称 ADS | `play-03-ads.jpg` | `visual-b/*-fp-ads-m4a1.jpg` | 真实右键按下：aiming=true、adsBlend=1、FOV×0.7（水平 67.36°），瞄具居中下方不挡准星 |
| 第一人称开火 | `play-04-fire.jpg` | `visual-b/after-fp-fire-m4a1.jpg` | 真实左键：shotCount=1、muzzleVisible=true、后坐偏移生效、弹药 30/120→25/120 |
| 第一人称换弹 | `play-05-reload.jpg` | `visual-b/after-fp-reload-m4a1.jpg` | 真实 R 键：HUD「换弹中」、reloadProgress≈0.34、枪身下沉/侧翻曲线生效 |
| 第一人称切枪 | `play-06-switch.jpg` | `visual-b/after-fp-switch-m4a1.jpg` | 真实 Q 键：M4A1→M9（274v/140t，双手手枪握持），HUD 显示 M9；Digit1 切回 M4A1 |
| 游戏菜单/配装 | `play-07-menu.jpg` | #157/#158 | 游戏菜单 + 配装面板正常打开 |
| 旧 400m 鸟瞰 | `training-400m-high-overview.jpg` | `visual-a/after-training-400m-high-overview.jpg` / `render-check-400m.md` | 26 draws / 80,252 tris / 16 chunk，与旧基线一致 |
| 旧 400m 调试叠加层 | `training-400m-high-debug-overview.jpg` | `render-check-2km.md` | 碰撞盒 21（5 可破坏）/高度场 5,100 段/据点 3/出生区 2（8 点）/载具点 6；叠加层独立 44 draws / 0 tris |

## 4. 真实浏览器试玩（bb-t152 `conquest-256`）

`visual-acceptance.json` 记录完整状态与请求（21 张截图，`errors=[]`）：

1. 大厅：真实 UI 填写用户名/密码登录 → 显示「快速加入」/服务器列表/配装（`play-01-lobby.jpg`）。
2. 快速加入：点击「快速加入」→ `connected` → 自动进入第一人称（`getFirstPerson()=true`），地图 `saltline-2km`，HUD 显示 M4A1、据点、票数等（`play-02-joined-hip.jpg`）；WebSocket 连接正常、本地预测位姿非空。
3. 第一人称：
   - hip：`modelName=m4a1`、`usingFallback=false`、hands 168 tris。
   - ADS：真实右键按下，`aiming=true`、`adsBlend=1`、`fovScale=0.7`、`horizontalFov=67.36`，截图正常后松开右键回 hip。
   - 开火：真实左键按下，`shotCount` 增加、`muzzleVisible=true`、`recoil` 位移/俯仰非零、HUD 弹药下降；为在 SwiftShader 慢帧下截到静帧，仅截图瞬间调慢 kick 衰减/枪口火光时长（默认值随后恢复，单测覆盖默认参数）。
   - 换弹：真实 R 键，HUD `hudReloading=true`、`reloadProgress≈0.34`、`reloadBlend≈0.27`，换弹曲线动作可见。
   - 切枪：真实 Q 键，服务器切到 M9（`weaponId=m9`，274v/140t，`fallback=false`，HUD 显示 M9），真实 Digit1 切回 M4A1（352v/178t）。
   - 菜单：游戏菜单/配装面板可打开（按钮位于 canvas 层下，脚本用等效 DOM click 触发；真实 UI 点击由 `ui-hud.spec.ts`/`ui-lobby.spec.ts` 覆盖）。
4. 加载与错误：
   - 首屏 `battlebit:interactive=720ms`、`battlebit:world-ready=1807.6ms`，首屏核心传输 349,905B、地图+模型 436,929B，首屏 WAV=0，紧凑资源 `render.meta.json`/`terrain.bin.gz`/`models.baked.json.gz` 均请求，原始 `render.json`/`collision.json` 未请求。
   - 试玩阶段点击用户手势后，游戏内音效懒加载触发 53 个 WAV 请求（首屏/匿名仍为 0，符合 #164 懒加载设计）；无 console/page error、无失败请求、无 HTTP ≥400；模型 `errors=[]`、所有活跃层 `fallback=false`。

## 5. 旧 400m 调试房回归

- URL `?map=training-400m&quality=high&debug=1`：统计 26 draws / 80,252 tris / 16 chunks，与 `docs/dev/visual-a/` 与 `render-check-400m.md` 基线一致；调试计数 21 盒（5 可破坏）/5,100 高度场段/3 据点/2 出生区/8 出生点/6 载具点；叠加层独立 44 draws / 0 tris，关闭后主统计不变；紧凑地图按需加载且未请求 `saltline-2km` 数据，无原始包/WAV 请求。
- 真实房间回归：独立栈切到 `debug-400m` 后运行 `client/e2e/playable.spec.ts`（登录→服务器列表→加入/离开→移动/射击→占点→世界标记→32 容量/第 33 人排队→对局结算）：**1 passed（1.8m）**，覆盖旧 400m 调试房完整可玩循环。

## 6. 渲染基准（256 实体 + 破坏/粒子压力，SwiftShader）

`render-benchmark.mjs` 对 `bb-t152` HTTPS 栈运行：256 实体（240 角色 + 16 载具）+ 可破坏部件 PartDestroyed（2km 80 个；400m 可用 5 个全部）+ 3 次 StructureCollapsed（碎块池压力），1280×720，duration 4000ms / warmup 500ms，12 组页面错误均为 0、模型无 fallback：

| 地图 | 档位 | 机位 | draw max | 三角形 max | 后处理 p50/p95 (ms) | 预算 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| saltline-2km | high | center / overview | 74 / 80 | 246,642 / 185,202 | 15.6/599.4 · 15.9/652.6 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | medium | center / overview | 74 / 80 | 246,642 / 185,202 | 13.5/520.9 · 9.9/573.2 | draw ✅ tri ✅ post ❌（软件） |
| saltline-2km | low | center / overview | 74 / 80 | 246,642 / 185,202 | 0 / 0（关闭） | ✅ 达标 |
| training-400m | high | center / overview | 70 / 78 | 203,118 / 226,782 | 12.2/640.9 · 16.9/585.9 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | medium | center / overview | 70 / 78 | 203,118 / 226,782 | 17.2/642.3 · 12.6/730.4 | draw ✅ tri ✅ post ❌（软件） |
| training-400m | low | center / overview | 70 / 78 | 203,118 / 226,782 | 0 / 0（关闭） | ✅ 达标 |

- 破坏压力：2km `debrisActive=256/256`、`rubbleBoxes=8`；400m `debrisActive=40`、`rubbleBoxes=1`；破坏批次 draw calls=2。
- 与 #150/#151 基线一致：draw calls 远低于 400、可见三角形最大 246,642 远低于 600k；实体批次 55 draws / 146,098 tris 未随 #151 模型细节增加 draw calls；2km 关键机位 11–23 draws / 36,920–98,360 tris。
- **SwiftShader 下 high/medium 后处理 p95 仍远超 2ms（520–730ms，p50 10–17ms），帧率约 1.4–2.1fps，仅反映软件光栅化限制；`low` 档关闭后处理达标。真机 GPU 帧率与后处理 ≤2ms 必须复测。**

## 7. 包体、模型与加载预算

- `npm run perf:budget` 全部 PASS：`dist` 11.28 MiB（≤15）、入口关键 gzip 374.0 KiB（≤1.5MiB）、入口+默认地图/模型 gzip 802.2 KiB（≤1.5MiB）、无原始 15MB `render.json`/`collision.json`、最大非语音 JS 632.3 KiB（≤1MiB）。
- 紧凑资源（`client/public/`，构建生成不入库）：saltline `render.meta.json` 58,361B、`collision.meta.json` 78,206B、`terrain.bin.gz` 288,554B、`source.order.json` 7,582B；`models.baked.json.gz` 139,689B（原始 baked 1,991,844B；`shared/models/` 总计 9,222,962B ≈8.80 MiB）。
- 模型面数：58 个模型合计 23,791 verts / 12,181 tris；生产 55 个模型 23,759 verts / 12,157 tris（角色 5 类约 1,947 tris、武器 47 把 8,468 tris、载具 3 种 1,742 tris）；运行时无 fallback。
- 加载预算 `loading-budget.json`（3 次）：首屏可交互 795.7 / 200.7 / 179.4 ms（≤2s），世界就绪 1,692.4 / 755.5 / 761.4 ms（≤5s），核心传输 349,905B、地图+模型 436,929B、首屏 WAV=0，全部检查 true，console/page error 与失败请求 0。

## 8. 检查与回归命令结果

```bash
npm run typecheck                 # ✅ 通过
npm test -- run                   # ✅ 94 files / 518 tests passed
npm run build                     # ✅ bake+data+tsc+vite+precompress 通过
npm run perf:budget               # ✅ 5/5 PASS
cd server && go test ./... && go build ./...   # ✅ 全部包通过
```

E2E（独立栈 `bb-t152`，`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium`）：

- `e2e/perf-loading.spec.ts`（5/5）、`e2e/ui-hud.spec.ts`（2/2）、`e2e/ui-lobby.spec.ts`（2/2）：**9 passed（2.1m）**，覆盖紧凑懒加载/加载失败重试/模型降级重试/音频解锁后加载、HUD 三视口/真实鼠标、快速加入单一流程/菜单/设置。
- `e2e/playable.spec.ts`（`debug-400m` 栈）：**1 passed（1.8m）**。
- `visual-acceptance.mjs --base https://localhost:18443 --out-dir docs/dev/visual-acceptance`：21 张截图，`errors=0`。
- `render-benchmark.mjs --base https://localhost:18443 --out docs/dev/visual-acceptance/render-benchmark.json --maps saltline-2km,training-400m --qualities high,medium,low --presets center,overview --entities 256 --duration 4000 --warmup 500`：12 组完成，errors=0。
- `npm run perf:loading -- --base https://localhost:18443 --out docs/dev/visual-acceptance/loading-budget.json --runs 3`：全部检查 true（输出路径相对 client workspace，已归档到 `docs/dev/visual-acceptance/`）。

## 9. 文档/清单核对

- 修复 `docs/dev/new-map.md` 仍描述 2km 渲染包走 `?raw` 的过时说明 → 改为 #164 紧凑按需加载。
- 修复 `docs/dev/render-check-2km.md` 重复的 `center` 行，并补充 #152 复验引用。
- 更新 `docs/dev/visual-style.md`：真实第一人称/动态战斗压力在真实浏览器（SwiftShader）已补测通过；真机 GPU 项继续保持未勾选并指向本报告。
- 更新 `docs/dev/visual-b.md`：真实联机第一人称动作已由 #152 在真实浏览器 SwiftShader 路径验证；真机 GPU 观感/帧率仍未验证。
- 新增本报告 + `client/scripts/visual-acceptance.mjs`；`render-benchmark.mjs` 增加 HTTPS 本地栈支持。

## 10. 未验证项与剩余风险

- **真机 GPU 帧率、后处理 p95 ≤2ms**：本机只有 SwiftShader，软件后处理 p95 远超 2ms；需在 RTX 3060 / GTX 1050 / 核显上用同一脚本复测并归档。
- **真实扬声器听感/混音**：本票只确认首屏零 WAV、解锁/手势后懒加载与程序化兜底；键鼠/头显设备下音频主观项待用户签收。
- **移动端/低端机加载与触控**：本报告仅本机回环 + 桌面视口（960×540/1280×720/1440×900 由 E2E 覆盖部分）。
- SwiftShader 下 high/medium 后处理耗时是软件光栅化限制，不应当作硬件结论；`low` 档、draw calls、三角形、破坏碎块池计数均达标。
- #150 已知限制（tile LOD 无裙边、FXAA-lite 轻量实现、远山/草丛等纯视觉不参与碰撞）保持不变，不影响本次验收结论。
