# 旧 400m 图渲染视觉检查清单（T11 / Issue #63）

验收范围：新客户端加载 `shared/maps/training-400m/baked/render.json` 后显示完整静态世界，不要求与旧渲染器像素级一致。
调试入口：运行 `npm run dev`（或 `npm run build && npm run preview`）打开页面，右上角「世界渲染统计」面板显示 10Hz 节流后的 draw calls / 三角形 / chunk / 网格分类 / 实例数 / GPU 统计，并提供关键机位按钮；浏览器控制台可通过 `window.__worldDebug` 查询统计、切换机位与读取已构建世界对象。

## 自动化与统计断言（`npm test -- run` 已覆盖）

- [x] 数据加载与校验：`world-loader.test.ts` 校验 `training-400m` 渲染包（16 chunk、9 prefab、201×201 高度场、3 据点、2 出生区）以及损坏包报错。
- [x] Chunk 划分与合批：每 chunk 生成地形切片网格；每 chunk 每材质至多 1 个静态合批 mesh；可破坏部件单独成 mesh 且不并入静态合批。
- [x] 实例去重：跨 chunk 大实例按实例 id 只渲染一次；实际渲染唯一实例 21 个（渲染包重复引用 > 21）。
- [x] 重复物体实例化：chunk `0_0` 的 4 根 A 点柱、chunk `-1_0` 的 3 级楼梯使用 `InstancedMesh`（共 2 个 InstancedMesh / 7 个实例）。
- [x] 视锥剔除与预算：鸟瞰与近距朝外机位比较，可见 chunk/mesh 数下降；可见 draw calls < 400、可见三角形 < 600k。
- [x] React/3D 边界：`world-store.test.tsx` 验证 100 次高频更新经 10Hz 节流每秒最多通知 10 次，React 组件不随每次更新重渲染；命令 API（CommandBus）切换机位可用。

## 关键要素与机位检查清单（人工/截图）

固定机位按钮对应 `buildCameraPresets()`（也见 `window.__worldDebug.getPresets()`）：

| 机位 / 检查项 | 操作 | 期望看到 | 结果 |
| --- | --- | --- | --- |
| 全图鸟瞰 `overview` | 点击「全图鸟瞰」 | 400×400m 平整草绿色地形；中心广场掩体、南北墙与建筑、东西墙与平台、四角无异常空洞；draw calls 与三角形在预算内 | 通过（headless 截图 + 统计核对） |
| 高空俯视 `overview-top` | 点击「高空俯视」 | 16 个 128m chunk 拼合为完整 400m 地形，无接缝错位/重叠 | 通过（headless 截图核对） |
| 中心广场（A 点）`center` | 点击「中心广场（A 点）」 | 中心两块混凝土掩体（`center-cover-1` 可破坏 8×2×4、`center-cover-2` 4×2×8） | 通过（headless 截图核对） |
| 北侧建筑/墙 `north` | 点击「北侧建筑/墙」 | 16×5×15 北建筑、40×4×2 北墙及阴影 | 通过（headless 截图核对） |
| 南侧建筑/墙 `south` | 点击「南侧建筑/墙」 | 与北侧对称的南建筑与南墙 | 通过（headless 截图核对） |
| 东侧平台/墙 `east` | 点击「东侧平台/墙」 | 2×4×40 东墙与 10×2×20 东平台 | 通过（headless 截图核对） |
| 西侧平台/墙 `west` | 点击「西侧平台/墙」 | 与东侧对称的西墙与西平台 | 通过（headless 截图核对） |
| 楼梯与散落箱 `stairs` | 点击「楼梯与散落箱」 | 3 级 4×0.5×4 阶梯（`InstancedMesh` 3 实例）与附近木箱 | 通过（headless 截图核对） |
| 据点 B `cp-b` | 点击「据点 B」 | 4 根 2×3×2 混凝土柱（`InstancedMesh` 4 实例）围合区域 | 通过（headless 截图核对） |
| 据点 C `cp-c` | 点击「据点 C」 | 西区空地、附近木箱与地形完整 | 通过（headless 截图核对） |
| 蓝/红出生区 `blue-spawn` / `red-spawn` | 点击对应按钮 | 出生区地面与朝向地图中心视野正常，无黑屏/缺块 | 通过（headless 截图核对） |
| 可破坏木箱 | 鸟瞰/`stairs`/`center` 周边 | 4 个 3×1.5×3 木箱分布在 (-60,-40)、(50,30)、(-70,50)、(40,-60)，独立于静态合批渲染 | 通过（headless 截图核对） |
| 光照与雾 | 任意机位 | 半球光 + 方向光 + 跟随阴影 + 远景雾生效，材质明暗层次可见，无纯黑/过曝 | 通过（headless 截图核对） |
| 调试统计面板 | 任意机位 | 显示 draw calls、三角形、chunk、网格分类、实例数、GPU 统计、材质列表与预算达标状态；切换机位后数值变化 | 通过 |
| 交互/机位切换 | 拖拽旋转、滚轮缩放、Canvas 聚焦后 WASD 平移、点击机位按钮 | 相机响应，UI 不卡顿；高频渲染数据不进入 React 状态树 | 通过（机位按钮与统计核对；拖拽/WASD 由逻辑测试与浏览器手动检查） |

## 调试统计基线（training-400m，构建后实测）

- 场景规模：16 chunk / 26 个渲染网格（16 地形 + 3 静态合批 + 5 可破坏 + 2 InstancedMesh）；21 个唯一 prefab 实例，其中 7 个由 InstancedMesh 承载（柱子 4 + 楼梯 3）
- 全图鸟瞰：26 draw calls、80,252 三角形（预算 400 / 600k）；近距机位如据点 B 为 9 draw calls / 41,100 三角形。
- 近距朝外：视锥剔除后可见 chunk/网格明显减少。
- UI 更新频率：世界每帧向 `WorldStore` 写入统计，React 每 100ms（10Hz）最多收到一次发布。

## 验证方式

```bash
npm run typecheck
npm test -- run
npm run build
# 启动预览后使用 headless Chromium 截图（SwiftShader WebGL）
npm run preview --workspace client -- --host 127.0.0.1 --port 4173
chromium --headless=new --no-sandbox --disable-gpu --enable-unsafe-swiftshader \
  --use-gl=angle --use-angle=swiftshader --window-size=1440,900 \
  --virtual-time-budget=6000 --screenshot=/tmp/opencode/render-overview.png \
  http://127.0.0.1:4173/
```

实际截图与 `window.__worldDebug` 统计通过 Playwright/CDP 或 Chromium headless 核对（截图属于临时验证产物，不入库）。
