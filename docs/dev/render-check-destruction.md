# 破坏表现浏览器视觉检查（T22 / Issue #74）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §5.4、§5.6、§6.4
- 实现说明：`docs/dev/destruction-client.md`
- 服务端规则：`docs/dev/destruction.md`
- 检查环境：`npm run build && npm run preview --workspace client -- --host 127.0.0.1 --port 4173` + `/usr/bin/chromium` headless（SwiftShader，`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`），viewport 1280×800，Playwright 驱动，通过 `window.__worldDebug` 回放与服务器格式一致的破坏事件/关键帧（仅调试；真实状态由 `GameSession` 服务器可靠帧驱动）。

> 地图说明：旧 400m 训练图只有 5 个单部件可破坏物（`center-cover-1` + 4 个 `crate-*`，可破坏部件数 < `minPartsForRatioCollapse=2`，按服务器规则不会坍塌）。为不修改 `shared/maps/**` 与 T21/T11 哈希门禁，400m 验证部件破坏/碎块/重置；完整“部件破坏→坍塌→废墟”使用已有 `saltline-2km` 的 `cp-a-house`（关键承重墙 `wall-west` + 5 可破坏墙 + 非可破坏屋顶）。

## 1. 自动化检查步骤与结果

| 场景 | 操作 / 断言 | 期望 | 结果 |
| --- | --- | --- | --- |
| 400m 初始状态 | 打开 `/?debug=1`，`__worldDebug.getDestruction()` | `partCount=21`、`intact=21`、`mapId=training-400m`、`indexAligned=true` | 通过 |
| 400m 部件破坏 | `setPreset('center')` → `debugDestroyPart('center-cover-1/body')` | 部件 `state=2,hp=0,hidden=true,visualHidden=true`；可破坏混凝土合批网格消失（`destructible` 可见网格 3→2，整体可见三角形下降）；出现 8 个碎块（`active=8, allocated=8, spawned=8, runtimeObjectAllocations=0`） | 通过（截图 `t22-400m-before.png` / `t22-400m-debris.png` / `t22-400m-destroyed.png`） |
| 400m 碎块生命周期 | 等 1.7s（> 1.4s 生命周期） | 碎块 `active=0`，`mesh.visible=false`；部件保持被毁隐藏；销毁后 draw calls 16→15 | 通过 |
| 400m 碎块池复用 | `resetDestruction()` → `debugDestroyPart('crate-1/body')` | 碎块槽位复用：`spawned=16, allocated=8, reused=8, active=8, capacity=256`，碎块 draw=1 / 96 三角形 | 通过 |
| 400m 重置 | `resetDestruction()` | `intact=21, destroyed=0, rubbleBoxes=0, debris.active=0`；部件 `state=0,hp=400,hidden=false,visualHidden=false` | 通过 |
| 2km 部件破坏→坍塌 | 打开 `/?map=saltline-2km&debug=1`，`setCamera([-536,9,-370],[-548,2.5,-384])` → `debugDestroyPart('cp-a-house/wall-west')` → `debugCollapseInstance('cp-a-house',2,0.2)` | `wall-west` 被毁+隐藏；同实例其余 5 部件（4 墙 + roof）转 `state=3` 并隐藏；`collapsedInstances=1`、`rubbleBoxes=2`；出现 21 个碎块（`spawned=21, active=21`） | 通过（截图 `t22-salt-house-before.png` / `t22-salt-house-debris.png` / `t22-salt-house-rubble.png`） |
| 2km 坍塌废墟 | 等 1.8s 碎块消失 | 废墟盒 2 个（`rubble/cp-a-house/0,1`）：`min=(-554.4,1.564,-389.4) max=(-548,3.164,-378.6)` 与 `min=(-548,1.564,-389.4) max=(-541.6,3.164,-378.6)`；与 Go 服务端 `destruction.State` 实测输出一致；废墟半透明简化盒可见，房屋/屋顶消失；废墟 draw=1 / 24 三角形 | 通过 |
| 新加入关键帧恢复 | `stateA=getDestructionState()` → `resetDestruction()`（全完好）→ `applyDestructionKeyframe(stateA)` | `partStates`/`partHP`/`rubble` 与 `stateA` 逐项一致；`wall-west` destroyed 隐藏、`roof` rubble 隐藏；`rubbleRenderBoxes=2`、`debris.active=0`；`collapsedInstances=1` | 通过（截图 `t22-salt-newjoin.png`） |
| 调试 DOM 统计 | 页面「世界渲染统计」面板 | 显示破坏汇总 `data-testid="stat-destruction"`（完好/受损/被毁/废墟部件/废墟盒/坍塌/碎块），由 `WorldStore` 10Hz 节流更新 | 通过 |
| 控制台 | 页面错误检查 | 无渲染/WebGL/脚本错误（仅无后端时 `/api/health` 等 502/404 网络请求；不影响渲染） | 通过（记录网络错误为无后端环境预期） |

## 2. 性能预算与对象复用基线（浏览器实测）

| 场景 | Draw calls（统计 / GPU） | 可见三角形 | 破坏附加 draw/tri | 碎块池 | 预算 |
| --- | --- | --- | --- | --- | --- |
| training-400m 中心机位，初始 | 16 / 16 | 56,564 | 0 / 0 | 0 | 达标 |
| training-400m 破坏中心掩体，碎块播放中 | 16 / 16 | 56,648 | 1 / 96 | active=8 peak=8 allocated=8 | 达标 |
| training-400m 碎块结束 | 15 / 15 | 56,552 | 0 / 0 | active=0 | 达标 |
| training-400m 重置后破坏木箱（复用） | 15 / 15 | 56,552（统计帧） | 0 / 0（采样时已重置/更新） | spawned=16 allocated=8 reused=8 | 达标 |
| saltline-2km `cp-a-house` 坍塌中（`cp-a` 机位） | 49 / 49 | 68,352 | 2 / 276 | active=21 peak=21 | 达标 |
| saltline-2km 坍塌后废墟 | 48 / 48 | 68,100 | 1 / 24 | active=0 | 达标 |

- 预算门禁：draw calls < 400、可见三角形 < 600k（`computeFrameStats` 已将破坏附加 draw/tri 计入）。
- 对象池基线：碎块池构造后几何/材质/槽位/颜色缓冲均一次性分配；`runtimeObjectAllocations` 在所有浏览器场景保持 0；槽位复用时对象引用不变（见 `destruction-view.test.ts`）。
- 本机为 SwiftShader 软件渲染，上述 draw/tri 为确定性统计；帧率不作为硬件目标结论。

## 3. 复现命令

```bash
npm run typecheck
npm test -- run
npm run build
npm run preview --workspace client -- --host 127.0.0.1 --port 4173
# 另开终端使用 Playwright/Chromium（可复用仓库内 @playwright/test）：
# 1) 打开 http://127.0.0.1:4173/?debug=1
#    __worldDebug.debugDestroyPart('center-cover-1/body') 观察碎块/隐藏/统计
# 2) 打开 http://127.0.0.1:4173/?map=saltline-2km&debug=1
#    __worldDebug.setCamera([-536,9,-370],[-548,2.5,-384])
#    __worldDebug.debugDestroyPart('cp-a-house/wall-west')
#    __worldDebug.debugCollapseInstance('cp-a-house',2,0.2)
#    等待 1.8s 查看废墟；getDestructionState() 保存后 resetDestruction() +
#    applyDestructionKeyframe(stateA) 验证新加入恢复
```

截图与浏览器测量产物仅作临时验证，不入库；本文件记录检查项、数值与结论。
