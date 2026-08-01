---
task_id: t9-hud-menu
title: hud-menu
depends_on: [t4-weapon-system, t5-capture-scoring-match]
acceptance:
  - "GameEngineProvider（React context）在 mount 创建引擎实例并启动 rAF，unmount 销毁（§2.1.4）"
  - "HUD 显示血量/护甲/弹药/准星/据点进度/击杀，通过 useSyncExternalStore 订阅快照"
  - "HUD 降频：血量/弹药变化事件 + 100ms 节流轮询，不随每帧渲染（§2.1.3）"
  - "主菜单（开始游戏）、暂停（P/Esc）、结算界面（胜负 + 统计 + 重开按钮 startMatch）"
  - "重开：重置 GameCore 全状态并重新生成 Bot/据点，可连续打多局"
  - "Playwright 冒烟：页面加载 → 主菜单 → 开局 → HUD 元素出现"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx playwright test e2e/smoke.spec.ts（若 T1 已配置 Playwright；否则先配置）"
  - "npm run dev 人工 playtest checklist（本任务底部）"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "HUD 快照提取：snapshot.ts 的 extractHud() 只含 UI 需要字段（hp/armor/mag/reserve/points/kills），无实体引用"
      test_paths: ["src/core/engine/snapshot.test.ts"]
    - id: c2
      description: "命令 API 完整：move/look/shoot/reload/switchWeapon/ADS/throwGrenade/startMatch 均为纯命令（不可变参数），在下一 fixed step 消费"
      test_paths: ["src/core/engine/api.test.ts"]
    - id: c3
      description: "重开幂等：startMatch(seed) 连续调用两次，两次初态一致且旧实体全部清除（无内存泄漏式残留）"
      test_paths: ["src/core/engine/game.test.ts"]
---

# T9 HUD + 菜单

## 范围

React UI 壳全量：HUD（血量/护甲/弹药/准星/据点进度/击杀）、主菜单/暂停/结算、重开。UI 只做"订阅快照 + 发命令"，零游戏逻辑（§2 三层架构）。

产出文件（§3 目录）：

- `src/ui/App.tsx` + `src/ui/GameEngineProvider.tsx` — 引擎生命周期桥
- `src/ui/hud/{Hud,Crosshair,PointBanner,KillFeed}.tsx`
- `src/ui/menus/{MainMenu,PauseMenu,EndScreen}.tsx`
- `src/ui/hud/hud-snapshot.ts` — useSyncExternalStore 订阅封装

## 实现要点

### 1. 引擎生命周期桥（GameEngineProvider，§2.1.4）

- context 持有引擎实例；`useEffect` mount 创建 + 启动 rAF，unmount 销毁（`engine.dispose()` 停止循环）。
- 引擎自身与 React 完全解耦（headless 测试依赖此特性），Provider 只是桥。

### 2. HUD 快照降频（§2.1.3）

- `core/engine/snapshot.ts` 增加 `extractHud()`：返回纯值对象 `{ hp, armor, magAmmo, reserveAmmo, weaponId, ads, kills, points: [{id, owner, progress}], matchState }`（c1 单测锁定字段白名单，防实体引用泄漏）。
- 引擎侧按需推送：血量/弹药变化 → 立即 emit `hud-changed`；据点进度/击杀 → 事件驱动；另加 100ms 节流轮询兜底。
- UI 用 `useSyncExternalStore(subscribe, getHud)` 读取，React 渲染频率上限 ≈ 10Hz，不随帧渲染。

### 3. 命令 API（§2.1.2）

- `GameApi` 统一暴露：`move/look/shoot/reload/switchWeapon/setAds/throwGrenade/startMatch`；键盘/鼠标事件 → 命令，引擎下一 fixed step 消费（c2 单测：命令在 step 内生效而非即时）。

### 4. 界面

- **主菜单**：标题 + "开始游戏"按钮 → `startMatch(seed)`（seed 随机）；显示操作说明。
- **HUD**：左下血量/护甲条；右下弹药（mag/reserve）+ 当前武器名；中央准星（hip 大/ADS 小）；顶部据点进度横幅（3-4 个点，owner 色 + 进度条）；右上击杀计数；击杀信息流（KillFeed，事件驱动）。
- **暂停**：P/Esc 切换，覆盖层含"继续/重新开始/返回主菜单"；暂停时 rAF 继续但引擎 `step` 跳过（引擎提供 `setPaused`）。
- **结算**：`match-ended` 事件 → 胜负横幅 + 统计（击杀/死亡/占领数）+ "再来一局"（`startMatch(newSeed)`）。

## 验收标准

- tdd criteria c1-c3 全绿。
- Playwright 冒烟：`e2e/smoke.spec.ts` 加载页面 → 断言主菜单 → 点开始 → 断言 HUD 元素（血量条/准星）出现。
- 人工 playtest checklist：
  1. 从主菜单开局，HUD 元素齐全且数值随开火/受伤变化（≈10Hz 刷新无闪烁）；
  2. P/Esc 暂停/继续；死亡后 3s 重生动画（如有）；
  3. 打满一局（可用临时调低 killLimit 验证）→ 结算界面正确 → 再来一局可继续；
  4. 长时间挂机无内存持续上涨（React 侧无泄漏的粗略检查）。

## 假设

- React 18 + `useSyncExternalStore` 可用（T1 已引入 React）。
- 暂停实现为引擎级 `setPaused`（不销毁渲染器），界面层与逻辑层暂停状态一致。
