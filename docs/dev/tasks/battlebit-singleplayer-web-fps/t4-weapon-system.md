---
task_id: t4-weapon-system
title: weapon-system
depends_on: [t2-map-and-player, t3-render-minimal-loop]
acceptance:
  - "config/weapons.ts 定义 WeaponConfig 接口 + 步枪/冲锋枪/手枪三表（数值对齐技术方案 §8）"
  - "core/combat/hitscan.ts 支持射线 + 散布锥命中判定（玩家掩体/实体），种子化随机保证确定性"
  - "core/combat/damage.ts 实现伤害计算：距离衰减 + 护甲减伤 25%（破损后半减），TTK 数值被单测锁死"
  - "core/combat/weapons.ts 实现开火/换弹状态机/切枪/ADS，打空自动换弹、换弹可打断"
  - "玩家血量/护甲接入 damage，headless 可完成'瞄准→开火→击杀'闭环"
test_commands:
  - "npm test -- run"
verify_commands:
  - "npx vitest run src/config/weapons.test.ts"
  - "npx vitest run src/core/combat/damage.test.ts"
  - "npx vitest run src/core/combat/weapons.test.ts"
  - "npm run dev 手动打靶 checklist（本任务底部）"
tdd:
  mode: strict
  criteria:
    - id: c1
      description: "TTK 校准：步枪对 100 血无甲目标 TTK ≈ 0.3s（3 发命中）；冲锋枪 ≈ 0.27s；护甲减伤 25%"
      test_paths: ["src/config/weapons.test.ts", "src/core/combat/damage.test.ts"]
    - id: c2
      description: "换弹状态机：开火 → 打空自动换弹；换弹中切换武器打断换弹；换弹完成弹药恢复"
      test_paths: ["src/core/combat/weapons.test.ts"]
    - id: c3
      description: "hitscan 命中：正对命中盒最近者；散布锥内同种子同输入命中序列一致（确定性）"
      test_paths: ["src/core/combat/hitscan.test.ts"]
    - id: c4
      description: "距离衰减：falloff 阈值处伤害按 multiplier 衰减，远距离 TTK 变长"
      test_paths: ["src/core/combat/damage.test.ts"]
---

# T4 武器系统

## 范围

武器参数化 + hitscan 开火 + 换弹/切枪/ADS + 伤害计算。所有战斗数值进 `config/weapons.ts`（纯数据），全部逻辑在 `core/combat/`（headless 可测），渲染侧只做最小反馈（准星、开火特效留 T9/effects）。

产出文件（§3 目录）：

- `src/config/weapons.ts` — `WeaponConfig` 接口 + 三武器数据表（§8）
- `src/core/combat/weapons.ts` — 武器状态（弹药/换弹/切枪/ADS）与开火流程
- `src/core/combat/hitscan.ts` — 命中判定（复用 T2 raycast + spatial-hash）
- `src/core/combat/damage.ts` — 伤害应用（TTK/衰减/护甲）

## 实现要点

### 1. 武器配置（config/weapons.ts）

完全按 §8 接口与数据表：

| 字段 | 步枪 | 冲锋枪 | 手枪 |
|------|------|--------|------|
| damage | 34 | 24 | 30 |
| fireRate | 10/s | 15/s | 6/s |
| magSize | 30 | 32 | 15 |
| reloadTime | 2.2s | 1.8s | 1.2s |
| falloff | far=40m, multiplier=0.6（冲锋枪 30m/0.5，手枪 30m/0.6） |

- spread/recoil/adsSpeed/moveSpeedMultiplier 填合理初值，数值可在 playtest 打磨（T10）。
- 模块内导出 `WEAPONS` 表 + `getWeapon(id)`；纯数据可单测。

### 2. 伤害计算（damage.ts）

- `applyDamage(target, dmg, opts)`：先乘距离衰减（hitscan 传入命中距离），再扣护甲（减伤 25%；护甲 < 50 视为破损，减伤半减为 12.5%），剩余扣血。
- 常量放 `config/weapons.ts` 或 `damage.ts` 顶部；**TTK 由 c1 单测锁死**，改数值必须同步改测试。
- 死亡判定（hp ≤ 0）事件 `entity-died` 广播，重生/计分在 T5 消费。

### 3. 武器状态机（weapons.ts）

- 状态：`idle | firing | reloading`；`WeaponState { weaponId, magAmmo, reserveAmmo, ads, reloadTimer }`。
- 开火：按住连发（fireRate 节流），每次开火消耗弹药 → 生成一发 hitscan；打空自动进换弹。
- 换弹：固定时长（reloadTime），`switchWeapon`/再次开火可打断；换弹完成后 reserve → mag 填满。
- 切枪：`switchWeapon(id)` 主副武器互换；ADS：布尔状态，只切参数（spread/移速倍率），视场变化由相机读取（camera.setFov 接口）。
- `GameApi` 新增：`shoot(held)`、`switchWeapon(id)`、`reload()`、`setAds(bool)`（§2.1 命令式控制）。

### 4. hitscan（hitscan.ts）

- `fireShot(origin, dir, weapon, rng)`：按武器 spread（hip/ads）在射线周围生成散布锥方向（种子化随机，`rng()` 来自 GameCore 共享种子流——T1 提供或本任务在 engine 内补 `createSeededRng`）。
- 射线 vs 静态盒（T2 raycast）+ 射线 vs 动态实体（玩家/Bot AABB，本任务先支持玩家自己被打，Bot 实体 T6 接入）。
- 命中输出 `{ targetId?, boxId?, point, distance }` → damage.apply + `shot-fired` 事件（特效/音效在 T9）。

### 5. 玩家血量

- T2 player 的 `hp/armor` 生效：`player.takeDamage()` 调 damage 流程；`entity-died` 时玩家状态置 `alive: false`（重生逻辑 T5）。

## 验收标准

- tdd criteria c1-c4 全绿。
- 手动打靶 checklist：
  1. 左键按住全自动连发，弹匣打空自动换弹，R 手动换弹；
  2. 数字键 1/2 切主副武器，右键 ADS 准星收紧；
  3. 命中盒体出现反馈（简单命中标记可先用 console/临时代码，特效 T9）；
  4. 对敌方 Bot 尚未接入，可用临时静态目标（一个可命中的测试盒）验证射程衰减。

## 假设

- 首版 hitscan，无弹速/弹道下坠（§11 假设）；`projectile.ts` 不建（YAGNI）。
- 子弹对玩家自己的队伍不误伤（友军免伤，简化规则，T6 队友 Bot 依赖此约定）。
